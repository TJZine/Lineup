/** @jest-environment jsdom */

import { createDeferred } from '../../../../__tests__/helpers';
import {
    PlaybackRuntimeController,
    type PlaybackRuntimeControllerDeps,
} from '../../../../core/orchestrator/priority-one/PlaybackRuntimeController';
import { AppErrorCode } from '../../../../types/app-errors';
import { VideoPlayer } from '../../core/VideoPlayer';
import { DEFAULT_CONFIG } from '../../core/constants';
import type { AudioTrack, StreamDescriptor } from '../../core/types';
import { installMockTextTracks } from '../subtitles/text-track-test-helpers';

const stream: StreamDescriptor = {
    url: 'https://example.com/stream',
    protocol: 'hls',
    mimeType: 'application/x-mpegURL',
    startPositionMs: 0,
    mediaMetadata: { title: 'Program', durationMs: 60_000 },
    subtitleTracks: [],
    audioTracks: [],
    durationMs: 60_000,
    isLive: false,
};

describe('VideoPlayer native retry', () => {
    let player: VideoPlayer;
    let video: HTMLVideoElement;
    let runtime: PlaybackRuntimeController;
    let load: jest.SpyInstance;
    let play: jest.SpyInstance;
    let pause: jest.SpyInstance;
    let onError: jest.Mock;
    let readyState: number;
    let position: number;
    let nativeError: number | null;
    let applySource: jest.Mock;

    const failure = (code = 2): void => {
        nativeError = code;
        video.dispatchEvent(new Event('error'));
    };

    const ready = (): void => {
        readyState = 4;
        video.dispatchEvent(new Event('canplay'));
    };

    beforeEach(async () => {
        jest.useFakeTimers();
        document.body.innerHTML = '<div id="player-container"></div>';
        readyState = 4;
        nativeError = null;
        position = 0;
        load = jest.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {
            position = 0;
            nativeError = null;
        });
        play = jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
        pause = jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
        applySource = jest.fn((element: HTMLVideoElement, source: StreamDescriptor) => {
            element.src = source.url;
            installMockTextTracks(element, []);
        });
        player = new VideoPlayer({
            playbackService: { applyStreamSource: applySource },
            captureRetryPermission: (): (() => boolean) | null => runtime.captureNativeRetryPermission(),
        });
        await player.initialize({ ...DEFAULT_CONFIG, containerId: 'player-container', retryDelayMs: 10 });
        video = document.querySelector('video')!;
        Object.defineProperties(video, {
            readyState: { get: () => readyState },
            currentTime: { get: () => position, set: (value: number) => { position = value; } },
            error: { get: () => nativeError === null ? null : { code: nativeError } },
        });
        runtime = new PlaybackRuntimeController({
            playback: { pausePlayer: () => player.pause() },
            schedulerRuntime: { pauseSchedulerSync: jest.fn() },
            reconcileSleepExpiration: () => false,
            cancelChannelReplacement: jest.fn(),
            stopPlayback: () => player.stop(),
            getPlayerStatus: () => player.getState().status,
        } as unknown as PlaybackRuntimeControllerDeps);
        runtime.beginIntentionalTune();
        await player.loadStream(stream);
        position = 31;
        load.mockClear();
        play.mockClear();
        onError = jest.fn();
        player.on('error', onError);
    });

    afterEach(() => {
        player.destroy();
        jest.restoreAllMocks();
        jest.useRealTimers();
        document.body.replaceChildren();
    });

    it.each(['direct', 'hls'] as const)('reattaches the selected sidecar and restores native audio and time for %s', async (protocol) => {
        const audio: AudioTrack = {
            id: 'a', title: 'English', language: 'English', languageCode: 'en',
            codec: 'aac', channels: 2, index: 0,
        };
        const nativeAudio = [{ id: 'a', enabled: true }, { id: 'b', enabled: false }];
        Object.defineProperty(video, 'audioTracks', { value: nativeAudio });
        const descriptor: StreamDescriptor = {
            ...stream,
            protocol,
            audioTracks: [audio, { ...audio, id: 'b', index: 1 }],
            subtitleTracks: [{
                id: 'sidecar', languageCode: 'en', language: 'English', label: 'English',
                codec: 'vtt', format: 'vtt', key: '/sidecar.vtt', fetchableViaKey: true, isTextCandidate: true,
            }],
            subtitleContext: { serverUri: 'https://example.com', authHeaders: {} },
        };

        const proveLoaded = (element: HTMLTrackElement): TextTrack => {
            installMockTextTracks(video, [{
                id: 'sidecar', kind: 'subtitles', label: 'English', language: 'en', mode: 'hidden', cuesLength: 1,
            }]);
            const track = video.textTracks[0]!;
            Object.defineProperty(element, 'track', { value: track });
            element.dispatchEvent(new Event('load'));
            return track;
        };

        await player.loadStream(descriptor);
        await player.setAudioTrack('b');
        await player.setSubtitleTrack('sidecar');
        const original = video.querySelector('track')!;
        expect(proveLoaded(original).mode).toBe('showing');
        position = 31;

        failure();
        readyState = 0;
        await jest.advanceTimersByTimeAsync(10);
        expect(applySource).toHaveBeenLastCalledWith(video, { protocol, url: descriptor.url });
        const replacement = video.querySelector('track')!;
        expect(replacement).not.toBe(original);
        expect(original.isConnected).toBe(false);
        expect(video.querySelectorAll('track')).toHaveLength(1);
        expect(play).not.toHaveBeenCalled();

        nativeAudio[0]!.enabled = true;
        nativeAudio[1]!.enabled = false;
        expect(proveLoaded(replacement).mode).toBe('showing');
        ready();
        await jest.advanceTimersByTimeAsync(0);
        expect(position).toBe(31);
        expect(player.getState()).toMatchObject({ activeSubtitleId: 'sidecar', activeAudioId: 'b' });
        expect(nativeAudio.map((track) => track.enabled)).toEqual([false, true]);
        expect(play).toHaveBeenCalledTimes(1);
    });

    it('counts overlapping readiness and native errors once and exhausts the exponential budget', async () => {
        failure();
        failure();
        readyState = 0;

        for (const [index, delay] of [10, 20, 40].entries()) {
            await jest.advanceTimersByTimeAsync(delay - 1);
            expect(load).toHaveBeenCalledTimes(index);
            await jest.advanceTimersByTimeAsync(1);
            expect(load).toHaveBeenCalledTimes(index + 1);
            failure();
            failure();
            await jest.advanceTimersByTimeAsync(0);
        }
        expect(onError).toHaveBeenCalledTimes(1);
        expect(onError).toHaveBeenCalledWith(expect.objectContaining({
            code: AppErrorCode.NETWORK_TIMEOUT, recoverable: false, retryCount: 3,
        }));
        expect(play).not.toHaveBeenCalled();
    });

    it('exhausts the retry budget when the native element never reports readiness or an error', async () => {
        failure();
        readyState = 0;
        await jest.advanceTimersByTimeAsync(30_070);
        expect(load).toHaveBeenCalledTimes(3);
        expect(onError).toHaveBeenCalledTimes(1);
        expect(onError).toHaveBeenCalledWith(expect.objectContaining({ retryCount: 3, recoverable: false }));
    });

    describe.each(['delay', 'readiness'] as const)('interruption during retry %s', (stage) => {
        beforeEach(async () => {
            failure();
            readyState = 0;
            if (stage === 'readiness') await jest.advanceTimersByTimeAsync(10);
        });

        it.each([
            ['pause', (): void => player.pause()],
            ['route hold', (): void => runtime.setRouteBlocking(true)],
            ['suspend', (): Promise<void> => runtime.handleLifecyclePause()],
            ['Stop', (): boolean => runtime.setIntent('stopped')],
            ['unload', (): void => player.unloadStream()],
            ['destroy', (): void => player.destroy()],
        ] as const)('ignores late readiness after %s', async (_name, interrupt) => {
            await interrupt();
            const afterInterrupt = position;
            const loadsAfterInterrupt = load.mock.calls.length;
            ready();
            await jest.advanceTimersByTimeAsync(30_070);
            expect(position).toBe(afterInterrupt);
            expect(load).toHaveBeenCalledTimes(loadsAfterInterrupt);
            expect(play).not.toHaveBeenCalled();
            expect(onError).not.toHaveBeenCalled();
        });

        it('does not let an interrupted retry change the replacement position', async () => {
            const replacement = { ...stream, startPositionMs: 7000 };
            const loaded = player.loadStream(replacement);
            ready();
            await loaded;
            await jest.advanceTimersByTimeAsync(30_070);
            expect(player.getCurrentDescriptor()).toBe(replacement);
            expect(position).toBe(7);
            expect(play).not.toHaveBeenCalled();
            expect(onError).not.toHaveBeenCalled();
        });
    });

    it('restores the interrupted position on explicit resume', async () => {
        failure();
        readyState = 0;
        await jest.advanceTimersByTimeAsync(10);
        player.pause();
        const resumed = player.play();
        ready();
        await resumed;
        expect(position).toBe(31);
        expect(play).toHaveBeenCalledTimes(1);
    });

    it.each(['error', 'timeout'])('keeps the remaining budget if explicit resume fails by %s', async (cause) => {
        failure();
        readyState = 0;
        await jest.advanceTimersByTimeAsync(10);
        player.pause();
        const resumed = player.play();
        await jest.advanceTimersByTimeAsync(0);
        expect(load).toHaveBeenCalledTimes(2);
        if (cause === 'error') failure();
        else await jest.advanceTimersByTimeAsync(10_000);
        await resumed;
        expect(player.getState().status).toBe('buffering');
        await jest.advanceTimersByTimeAsync(20_060);
        expect(load).toHaveBeenCalledTimes(4);
        expect(onError).toHaveBeenCalledTimes(1);
        expect(onError).toHaveBeenCalledWith(expect.objectContaining({ retryCount: 3, recoverable: false }));
        expect(play).not.toHaveBeenCalled();
    });

    it('does not play or seek an interrupted channel when a new tune supersedes explicit resume', async () => {
        failure();
        player.pause();
        readyState = 0;
        const resumed = player.play();
        await jest.advanceTimersByTimeAsync(0);
        runtime.beginIntentionalTune('another-channel');
        ready();
        await resumed;
        expect(position).toBe(0);
        expect(play).not.toHaveBeenCalled();
        expect(onError).not.toHaveBeenCalled();
    });

    it('rechecks admission when a tune supersedes a retry waiting for readiness', async () => {
        failure();
        readyState = 0;
        await jest.advanceTimersByTimeAsync(10);
        runtime.beginIntentionalTune('another-channel');
        ready();
        await jest.advanceTimersByTimeAsync(0);
        expect(position).toBe(0);
        expect(play).not.toHaveBeenCalled();
        expect(onError).not.toHaveBeenCalled();
    });

    it('reasserts pause if a held retry completes native Play', async () => {
        const pendingPlay = createDeferred<void>();
        play.mockReturnValueOnce(pendingPlay.promise);
        failure();
        await jest.advanceTimersByTimeAsync(10);
        expect(play).toHaveBeenCalledTimes(1);

        runtime.setRouteBlocking(true);
        pause.mockClear();
        pendingPlay.resolve();
        await jest.advanceTimersByTimeAsync(0);
        expect(pause).toHaveBeenCalledTimes(1);
    });

    it('does not seek or pause a replacement when an older retry settles', async () => {
        const pendingPlay = createDeferred<void>();
        play.mockReturnValueOnce(pendingPlay.promise);
        failure();
        await jest.advanceTimersByTimeAsync(10);
        expect(play).toHaveBeenCalledTimes(1);

        const replacement = { ...stream, url: 'https://example.com/replacement', startPositionMs: 7000 };
        await player.loadStream(replacement);
        pause.mockClear();
        pendingPlay.resolve();
        await jest.advanceTimersByTimeAsync(0);
        expect(player.getCurrentDescriptor()).toBe(replacement);
        expect(position).toBe(7);
        expect(pause).not.toHaveBeenCalled();
    });
});
