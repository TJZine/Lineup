import { AppErrorCode } from '../../../types/app-errors';
import type { AudioTrack, PlaybackError, StreamDescriptor } from '../core/types';
import { AUDIO_TRACK_SWITCH_TIMEOUT_MS } from '../core/constants';
import type { AudioSettingsStore } from '../../settings/AudioSettingsStore';
import { isDtsFamilyAudioCodec } from '../../../shared/audioCodecSupport';
import { readAbortSignalReason } from '../../../utils/abortSignalReason';

/**
 * Not all browsers support this - used for HLS audio track switching.
 */
interface WebOSAudioTrack {
    id: string;
    enabled: boolean;
    kind: string;
    label: string;
    language: string;
}

interface WebOSAudioTrackList {
    length: number;
    [index: number]: WebOSAudioTrack | undefined;
}

interface HTMLVideoElementWithAudioTracks extends HTMLVideoElement {
    audioTracks?: WebOSAudioTrackList;
}

const AUDIO_TRACK_MAX_RETRIES = 1;

const TRACK_SWITCH_POLL_INTERVAL_MS = 100;

export type AudioTrackManagerDeps = {
    audioSettingsStore: Pick<AudioSettingsStore, 'readDtsPassthroughEnabledAndClean'>;
    isCodecNativelySupported: (codec: string) => boolean;
};

export class AudioTrackManager {
    private _videoElement: HTMLVideoElement | null = null;

    private _tracks: AudioTrack[] = [];

    private _activeTrackId: string | null = null;

    private readonly _audioSettingsStore: Pick<AudioSettingsStore, 'readDtsPassthroughEnabledAndClean'>;

    private readonly _isCodecNativelySupported: (codec: string) => boolean;

    constructor(deps: AudioTrackManagerDeps) {
        this._audioSettingsStore = deps.audioSettingsStore;
        this._isCodecNativelySupported = deps.isCodecNativelySupported;
    }

    public initialize(videoElement: HTMLVideoElement): void {
        this._videoElement = videoElement;
    }

    public setTracks(tracks: AudioTrack[], selectedId = this._activeTrackId): void {
        this._tracks = tracks;
        this._activeTrackId = selectedId ?? tracks.find((track) => track.default)?.id ?? tracks[0]?.id ?? null;
    }

    public getTracks(): AudioTrack[] {
        return [...this._tracks];
    }

    public getActiveTrackId(): string | null {
        return this._activeTrackId;
    }

    /**
     * Switch to a different audio track with retry-on-failure.
     * @throws PlaybackError if switch fails (TRACK_NOT_FOUND, CODEC_UNSUPPORTED, TRACK_SWITCH_TIMEOUT, TRACK_SWITCH_FAILED)
     */
    public async switchTrack(
        trackId: string,
        protocol: StreamDescriptor['protocol'] | undefined,
        signal: AbortSignal
    ): Promise<void> {
        signal.throwIfAborted();
        if (!this._videoElement) {
            throw this._createError(AppErrorCode.INITIALIZATION_FAILED, 'Video element not initialized');
        }

        const targetTrack = this._tracks.find((t) => t.id === trackId);
        if (!targetTrack) {
            throw this._createError(AppErrorCode.TRACK_NOT_FOUND, `Audio track ${trackId} not found`);
        }

        const videoWithTracks = this._videoElement as HTMLVideoElementWithAudioTracks;
        const audioTracks = videoWithTracks.audioTracks;

        if (!audioTracks || audioTracks.length === 0) {
            if (protocol === 'hls' && trackId !== this._activeTrackId) {
                throw this._createError(
                    AppErrorCode.TRACK_SWITCH_FAILED,
                    'Native audio tracks are unavailable for this HLS stream'
                );
            }
            // Direct playback publishes the requested choice for the existing reload path.
            this._activeTrackId = trackId;
            return;
        }

        // Plex source IDs need not appear in the native HLS rendition list.
        // Never disable the audible track when there is no matching target.
        if (!this._nativeTrack(audioTracks, trackId)) {
            throw this._createError(AppErrorCode.TRACK_SWITCH_FAILED, 'Requested native audio track is unavailable');
        }

        // Check codec support before attempting native track switching.
        if (targetTrack.codec && !this._isCodecSupported(targetTrack.codec)) {
            throw this._createError(
                AppErrorCode.CODEC_UNSUPPORTED,
                `Audio codec '${targetTrack.codec}' is not supported`
            );
        }

        const previousTrackId = this._activeTrackId;
        let lastError: PlaybackError | null = null;
        let isTimeoutError = false;
        let restoreFailure: string | null = null;

        for (let attempt = 0; attempt <= AUDIO_TRACK_MAX_RETRIES; attempt++) {
            try {
                await this._switchWithTimeout(audioTracks, targetTrack, signal);
                signal.throwIfAborted();
                this._activeTrackId = trackId;
                return;
            } catch (error) {
                signal.throwIfAborted();
                lastError = error as PlaybackError;

                // Preserve timeout failures instead of retrying into a generic switch failure.
                if ((error as PlaybackError).code === AppErrorCode.TRACK_SWITCH_TIMEOUT) {
                    isTimeoutError = true;
                    break;
                }
            }
        }

        if (previousTrackId && previousTrackId !== trackId) {
            try {
                this._restoreTrack(audioTracks, previousTrackId);
            } catch (restoreError) {
                restoreFailure = this._getErrorMessage(restoreError);
            }
        }

        if (isTimeoutError && lastError) {
            throw this._withRestoreFailure(lastError, restoreFailure);
        }

        throw this._createError(
            AppErrorCode.TRACK_SWITCH_FAILED,
            `Failed to switch to audio track ${trackId} after retry`,
            lastError,
            restoreFailure
        );
    }

    public restoreNativeSelection(selectedId = this._activeTrackId): void {
        this._activeTrackId = selectedId;
        const nativeTracks = (this._videoElement as HTMLVideoElementWithAudioTracks | null)?.audioTracks;
        if (!nativeTracks || selectedId === null) return;

        if (this._nativeTrack(nativeTracks, selectedId)) this._restoreTrack(nativeTracks, selectedId);
    }

    public unload(): void {
        this._tracks = [];
        this._activeTrackId = null;
    }

    public destroy(): void {
        this._videoElement = null;
        this._tracks = [];
        this._activeTrackId = null;
    }

    private _isCodecSupported(codec: string): boolean {
        const normalizedCodec = codec.toLowerCase().trim();
        if (isDtsFamilyAudioCodec(normalizedCodec)) {
            return this._audioSettingsStore.readDtsPassthroughEnabledAndClean(false);
        }
        return this._isCodecNativelySupported(normalizedCodec);
    }

    private _nativeTrack(tracks: WebOSAudioTrackList, id: string): WebOSAudioTrack | undefined {
        for (let index = 0; index < tracks.length; index++) {
            const track = tracks[index];
            if (track?.id === id) return track;
        }
        return undefined;
    }

    private async _switchWithTimeout(
        audioTracks: WebOSAudioTrackList,
        targetTrack: AudioTrack,
        signal: AbortSignal
    ): Promise<void> {
        const isEnabled = (): boolean => this._nativeTrack(audioTracks, targetTrack.id)?.enabled === true;

        this._restoreTrack(audioTracks, targetTrack.id);
        signal.throwIfAborted();
        if (isEnabled()) return;

        await new Promise<void>((resolve, reject) => {
            const cleanup = (): void => {
                clearInterval(checkInterval);
                clearTimeout(timeout);
                signal.removeEventListener('abort', onAbort);
            };
            const onAbort = (): void => {
                cleanup();
                reject(readAbortSignalReason(signal));
            };
            const checkInterval = setInterval(() => {
                if (isEnabled()) {
                    cleanup();
                    resolve();
                }
            }, TRACK_SWITCH_POLL_INTERVAL_MS);
            const timeout = setTimeout(() => {
                cleanup();
                reject(this._createError(AppErrorCode.TRACK_SWITCH_TIMEOUT, 'Audio switch timed out'));
            }, AUDIO_TRACK_SWITCH_TIMEOUT_MS);

            signal.addEventListener('abort', onAbort, { once: true });
        });
    }

    private _restoreTrack(
        audioTracks: WebOSAudioTrackList,
        trackId: string
    ): void {
        for (let i = 0; i < audioTracks.length; i++) {
            const track = audioTracks[i];
            if (track) {
                track.enabled = track.id === trackId;
            }
        }
    }

    private _getErrorMessage(error: unknown): string {
        return error instanceof Error ? error.message : String(error);
    }

    private _withRestoreFailure(
        error: PlaybackError,
        restoreFailure: string | null
    ): PlaybackError {
        if (!restoreFailure) {
            return error;
        }
        return {
            ...error,
            context: {
                ...(error.context ?? {}),
                restoreFailure,
            },
        };
    }

    private _createError(
        code: AppErrorCode,
        message: string,
        cause?: PlaybackError | null,
        restoreFailure?: string | null
    ): PlaybackError {
        const error: PlaybackError = {
            code,
            message,
            recoverable: false,
            retryCount: 0,
        };
        if (cause || restoreFailure) {
            error.context = {};
            if (cause) {
                error.context.cause = cause.message;
            }
            if (restoreFailure) {
                error.context.restoreFailure = restoreFailure;
            }
        }
        return error;
    }
}
