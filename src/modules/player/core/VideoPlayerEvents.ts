import { readAbortSignalReason } from '../../../utils/abortSignalReason';
import type { EventEmitter } from '../../../utils/EventEmitter';
import type {
    PlayerEventMap,
    PlayerStatus,
    VideoPlayerInternalState,
    TimeRange,
} from './types';

export class MediaReadinessError extends Error {
    constructor(message: string, readonly mediaErrorCode: number) {
        super(message);
    }
}

interface EventHandlerCallbacks {
    updateStatus: (status: PlayerStatus) => void;
    getState: () => VideoPlayerInternalState;
    setState: (update: Partial<VideoPlayerInternalState>) => void;
    onMediaError: (code: number) => void;
}

export class VideoPlayerEvents {
    private _videoElement: HTMLVideoElement | null = null;
    private _emitter: EventEmitter<PlayerEventMap> | null = null;
    private _callbacks: EventHandlerCallbacks | null = null;
    private _boundHandlers: Map<string, EventListener> = new Map();
    private _statusBeforeSeek: PlayerStatus | null = null;

    public attach(
        videoElement: HTMLVideoElement,
        emitter: EventEmitter<PlayerEventMap>,
        callbacks: EventHandlerCallbacks
    ): void {
        this._videoElement = videoElement;
        this._emitter = emitter;
        this._callbacks = callbacks;

        const handlers: [string, EventListener][] = [
            ['loadstart', this._handleLoadStart.bind(this)],
            ['canplay', this._handleCanPlay.bind(this)],
            ['playing', this._handlePlaying.bind(this)],
            ['pause', this._handlePause.bind(this)],
            ['seeking', this._handleSeeking.bind(this)],
            ['seeked', this._handleSeeked.bind(this)],
            ['ended', this._handleEnded.bind(this)],
            ['error', this._handleError.bind(this)],
            ['timeupdate', this._handleTimeUpdate.bind(this)],
            ['progress', this._handleProgress.bind(this)],
            ['waiting', this._handleWaiting.bind(this)],
            ['loadedmetadata', this._handleLoadedMetadata.bind(this)],
        ];

        for (const [event, handler] of handlers) {
            videoElement.addEventListener(event, handler);
            this._boundHandlers.set(event, handler);
        }
    }

    public detach(): void {
        if (!this._videoElement) {
            return;
        }

        for (const [event, handler] of this._boundHandlers) {
            this._videoElement.removeEventListener(event, handler);
        }
        this._boundHandlers.clear();
        this._videoElement = null;
        this._emitter = null;
        this._callbacks = null;
    }

    public loadAndWaitForCanPlay(
        signal: AbortSignal,
        timeoutMs = 30_000
    ): Promise<void> {
        const video = this._videoElement;
        if (!video) return Promise.reject(new Error('Video element not available'));

        return new Promise((resolve, reject) => {
            signal.throwIfAborted();
            const cleanup = (): void => {
                clearTimeout(timeoutId);
                video.removeEventListener('canplay', onCanPlay);
                video.removeEventListener('error', onError);
                signal.removeEventListener('abort', onAbort);
            };
            const onCanPlay = (): void => {
                cleanup();
                resolve();
            };
            const onError = (): void => {
                cleanup();
                reject(new MediaReadinessError('Error loading media', video.error?.code ?? 2));
            };
            const onAbort = (): void => {
                cleanup();
                reject(readAbortSignalReason(signal));
            };

            const timeoutId = setTimeout(() => {
                cleanup();
                reject(new MediaReadinessError('Timeout waiting for media to be ready', 2));
            }, timeoutMs);
            video.addEventListener('canplay', onCanPlay);
            video.addEventListener('error', onError);
            signal.addEventListener('abort', onAbort, { once: true });

            try {
                video.load();
                if (video.readyState >= 3) onCanPlay();
            } catch (error) {
                cleanup();
                reject(error);
            }
        });
    }

    private _handleLoadStart(): void {
        this._callbacks?.updateStatus('loading');
    }

    private _handleCanPlay(): void {
        const state = this._callbacks?.getState();
        if (state?.status === 'loading') {
            this._callbacks?.updateStatus('paused');
        }
    }

    private _handlePlaying(): void {
        this._callbacks?.updateStatus('playing');
    }

    private _handlePause(): void {
        const state = this._callbacks?.getState();
        if (state?.status !== 'seeking' && state?.status !== 'ended') {
            this._callbacks?.updateStatus('paused');
        }
    }

    private _handleSeeking(): void {
        this._statusBeforeSeek = this._callbacks?.getState().status || null;
        this._callbacks?.updateStatus('seeking');
    }

    private _handleSeeked(): void {
        const previousStatus = this._statusBeforeSeek || 'paused';
        this._statusBeforeSeek = null;

        if (this._videoElement && !this._videoElement.paused) {
            this._callbacks?.updateStatus('playing');
        } else {
            this._callbacks?.updateStatus(previousStatus === 'playing' ? 'paused' : previousStatus);
        }
    }

    private _handleEnded(): void {
        // webOS can deliver queued 'ended' events while a source is being replaced.
        // Check the selected native resource as well as the loaded descriptor so
        // an event from the prior source cannot finish the new stream.
        const videoElement = this._videoElement;
        const state = this._callbacks?.getState() ?? null;
        const descriptor = state?.currentDescriptor;
        const currentSrc = videoElement?.currentSrc;
        if (
            !videoElement ||
            !descriptor?.url.trim() ||
            !videoElement.ended ||
            !currentSrc?.trim()
        ) {
            return;
        }

        let descriptorUrl: string;
        let currentSourceUrl: string;
        try {
            const baseUrl = videoElement.ownerDocument.baseURI;
            descriptorUrl = new URL(descriptor.url, baseUrl).href;
            currentSourceUrl = new URL(currentSrc, baseUrl).href;
        } catch {
            return;
        }
        if (descriptorUrl !== currentSourceUrl) {
            return;
        }

        this._callbacks?.updateStatus('ended');
        this._emitter?.emit('ended', undefined);
    }

    private _handleError(event: Event): void {
        const code = (event.target as HTMLVideoElement | null)?.error?.code;
        if (typeof code === 'number' && Number.isFinite(code)) {
            this._callbacks?.onMediaError(code);
        }
    }

    private _handleTimeUpdate(): void {
        if (!this._videoElement) {
            return;
        }

        const currentTimeMs = Math.round(this._videoElement.currentTime * 1000);
        const durationMs = isFinite(this._videoElement.duration)
            ? Math.round(this._videoElement.duration * 1000)
            : this._callbacks?.getState().durationMs || 0;

        this._callbacks?.setState({ currentTimeMs, durationMs });

        this._emitter?.emit('timeUpdate', { currentTimeMs, durationMs });
    }

    private _handleProgress(): void {
        if (!this._videoElement) {
            return;
        }

        const buffered = this._videoElement.buffered;
        const duration = this._videoElement.duration || 1;
        const bufferedRanges: TimeRange[] = [];

        let bufferedEnd = 0;
        for (let i = 0; i < buffered.length; i++) {
            const start = buffered.start(i);
            const end = buffered.end(i);
            bufferedRanges.push({
                startMs: Math.round(start * 1000),
                endMs: Math.round(end * 1000),
            });
            if (end > bufferedEnd) {
                bufferedEnd = end;
            }
        }

        const bufferPercent = Math.min(100, Math.round((bufferedEnd / duration) * 100));
        this._callbacks?.setState({ bufferPercent });

        this._emitter?.emit('bufferUpdate', { percent: bufferPercent, bufferedRanges });
    }

    private _handleWaiting(): void {
        const state = this._callbacks?.getState();
        if (state?.status === 'playing') {
            this._callbacks?.updateStatus('buffering');
        }
    }

    private _handleLoadedMetadata(): void {
        if (!this._videoElement) {
            return;
        }

        const state = this._callbacks?.getState();
        const descriptor = state?.currentDescriptor;

        const durationMs = isFinite(this._videoElement.duration)
            ? Math.round(this._videoElement.duration * 1000)
            : descriptor?.durationMs || 0;

        this._callbacks?.setState({ durationMs });

        if (descriptor) {
            this._emitter?.emit('mediaLoaded', {
                durationMs,
                tracks: {
                    audio: descriptor.audioTracks,
                    subtitle: descriptor.subtitleTracks,
                },
            });
        }
    }
}
