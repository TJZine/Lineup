/**
 * @fileoverview Unit tests for VideoPlayer.
 * @module modules/player/__tests__/VideoPlayer.test
 * @jest-environment jsdom
 */

import { AppErrorCode } from '../../../../types/app-errors';
import { expectConsoleError, expectConsoleWarn, flushPromises } from '../../../../__tests__/helpers';
import { VideoPlayer } from '../../core/VideoPlayer';
import { SubtitleManager } from '../../subtitles/SubtitleManager';
import { AudioTrackManager } from '../../tracks/AudioTrackManager';
import type { AudioTrack, VideoPlayerConfig, StreamDescriptor } from '../../core/types';
import type { PlatformPlaybackService, PlatformSubtitleService } from '../../../../platform';
import { APP_SHELL_CONTAINER_IDS } from '../../../ui/common/appShellContainerIds';
import { DeveloperSettingsStore } from '../../../settings/DeveloperSettingsStore';
import { installMockTextTracks } from '../subtitles/text-track-test-helpers';
import type { PlaybackOptionsItem } from '../../../ui/playback-options/types';
import { PlaybackOptionsCoordinator } from '../../../ui/playback-options/PlaybackOptionsCoordinator';
import { SubtitleTrackRecoveryController } from '../../../../core/orchestrator/controllers/SubtitleTrackRecoveryController';
import type { PlaybackRecoveryManager } from '../../recovery/PlaybackRecoveryManager';

// ============================================
// Test Helpers
// ============================================

function createMockConfig(overrides: Partial<VideoPlayerConfig> = {}): VideoPlayerConfig {
    return {
        containerId: APP_SHELL_CONTAINER_IDS.VIDEO,
        defaultVolume: 1.0,
        bufferAheadMs: 30000,
        seekIncrementSec: 10,
        hideControlsAfterMs: 5000,
        retryAttempts: 3,
        retryDelayMs: 1000,
        ...overrides,
    };
}

function createMockDescriptor(
    overrides: Partial<StreamDescriptor> = {}
): StreamDescriptor {
    return {
        url: 'http://example.com/stream.m3u8',
        protocol: 'hls',
        mimeType: 'application/x-mpegURL',
        startPositionMs: 0,
        mediaMetadata: {
            title: 'Test Video',
            durationMs: 7200000,
        },
        subtitleTracks: [],
        audioTracks: [],
        durationMs: 7200000,
        isLive: false,
        ...overrides,
    };
}

function setNativeMediaFacts(video: HTMLVideoElement, currentSrc: string): void {
    Object.defineProperty(video, 'ended', { configurable: true, value: true });
    Object.defineProperty(video, 'currentSrc', { configurable: true, value: currentSrc });
}

const developerSettingsStore = new DeveloperSettingsStore();

function enableSubtitleDebugLogging(): void {
    developerSettingsStore.writeSubtitleDebugLoggingEnabled(true);
}

function clearSubtitleDebugLogging(): void {
    developerSettingsStore.clearSubtitleDebugLoggingEnabled();
}

const expectPlaybackError = (
    code: AppErrorCode,
    message: string | RegExp = /./
): Record<string, unknown> => ({
    code,
    message: expect.stringMatching(message),
    recoverable: false,
    retryCount: 0,
});

type FakeSubtitleManager = {
    initialize: () => void;
    loadTracks: (_tracks: unknown, ctx?: StreamDescriptor['subtitleContext']) => string[];
    unloadTracks: () => void;
    getTracks: () => unknown[];
    getActiveTrackId: () => string | null;
    setActiveTrack: (trackId: string | null) => void;
    destroy: () => void;
};

function createFakeSubtitleManager(
    tracks: unknown[],
    opts: { clearActiveOnDeactivate: boolean }
): FakeSubtitleManager {
    let activeTrackId: string | null = null;
    let context: StreamDescriptor['subtitleContext'] | undefined;

    return {
        initialize: (): void => undefined,
        loadTracks: (_tracks: unknown, ctx?: StreamDescriptor['subtitleContext']): string[] => {
            context = ctx;
            return [];
        },
        unloadTracks: (): void => {
            activeTrackId = null;
            context = undefined;
        },
        getTracks: (): unknown[] => tracks,
        getActiveTrackId: (): string | null => activeTrackId,
        setActiveTrack: (trackId: string | null): void => {
            activeTrackId = trackId;
            if (trackId === 'embedded-srt') {
                if (opts.clearActiveOnDeactivate) {
                    // Simulate a synchronous failure that deactivates the subtitle immediately.
                    activeTrackId = null;
                }
                context?.onDeactivate?.({ trackId, reason: 'embedded_text_requires_burn_in' });
            }
        },
        destroy: (): void => undefined,
    };
}

describe('VideoPlayer', () => {
    let container: HTMLDivElement;
    let originalCreateElement: typeof document.createElement;

    // Create mock video element using the ORIGINAL createElement
    function createMockVideoElement(): HTMLVideoElement {
        const video = originalCreateElement.call(document, 'video') as HTMLVideoElement;

        // Mock methods
        video.play = jest.fn().mockResolvedValue(undefined);
        video.pause = jest.fn();
        video.load = jest.fn();

        // Mock properties
        Object.defineProperty(video, 'readyState', {
            get: (): number => 4, // HAVE_ENOUGH_DATA
            configurable: true,
        });

        Object.defineProperty(video, 'duration', {
            get: (): number => 7200,
            configurable: true,
        });

        Object.defineProperty(video, 'currentTime', {
            get: (): number => 0,
            set: jest.fn(),
            configurable: true,
        });

        Object.defineProperty(video, 'buffered', {
            get: (): TimeRanges =>
                ({
                    length: 1,
                    start: (_index: number): number => 0,
                    end: (_index: number): number => 60,
                }) as TimeRanges,
            configurable: true,
        });

        return video;
    }

    beforeEach(() => {
        // Store original FIRST before any mocking
        originalCreateElement = document.createElement.bind(document);

        // Create container for video using original
        container = originalCreateElement.call(document, 'div') as HTMLDivElement;
        container.id = APP_SHELL_CONTAINER_IDS.VIDEO;
        document.body.appendChild(container);

        // Mock document.createElement to return mock video
        jest.spyOn(document, 'createElement').mockImplementation((tagName: string) => {
            if (tagName === 'video') {
                return createMockVideoElement();
            }
            return originalCreateElement.call(document, tagName);
        });

        // Mock setInterval/clearInterval
        jest.useFakeTimers();
    });

    afterEach(() => {
        clearSubtitleDebugLogging();
        // Cleanup
        if (container && container.parentNode) {
            container.remove();
        }
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    // ========================================
    // initialize
    // ========================================

    describe('initialize', () => {
        it('should create video element in container', async () => {
            const player = new VideoPlayer();
            const config = createMockConfig();

            await player.initialize(config);

            const videoElement = container.querySelector('video');
            expect(videoElement).not.toBeNull();
            expect(videoElement?.id).toBe('lineup-video-player');

            player.destroy();
        });

        it('should set default volume', async () => {
            const player = new VideoPlayer();
            const config = createMockConfig({ defaultVolume: 0.8 });

            await player.initialize(config);

            const state = player.getState();
            expect(state.volume).toBe(0.8);

            player.destroy();
        });

        it('starts with video element hidden until a stream is loaded', async () => {
            const player = new VideoPlayer();
            const config = createMockConfig();

            await player.initialize(config);

            const videoElement = container.querySelector('video');
            expect(videoElement?.style.display).toBe('none');

            player.destroy();
        });

        it('rejects with INITIALIZATION_FAILED if container not found', async () => {
            const player = new VideoPlayer();
            const config = createMockConfig({ containerId: 'nonexistent' });

            await expect(player.initialize(config)).rejects.toMatchObject(
                expectPlaybackError(AppErrorCode.INITIALIZATION_FAILED, /Video container not found/)
            );
        });

        it('leaves the player uninitialized and retryable after missing-container failure', async () => {
            const player = new VideoPlayer();

            await expect(player.initialize(createMockConfig({ containerId: 'nonexistent' }))).rejects.toMatchObject(
                expectPlaybackError(AppErrorCode.INITIALIZATION_FAILED, /Video container not found/)
            );
            await expect(player.loadStream(createMockDescriptor())).rejects.toMatchObject(
                expectPlaybackError(AppErrorCode.INITIALIZATION_FAILED, /not initialized/)
            );

            await player.initialize(createMockConfig());

            expect(container.querySelector('video')).not.toBeNull();

            player.destroy();
        });
    });

    // ========================================
    // loadStream
    // ========================================

    describe('loadStream', () => {
        let player: VideoPlayer;

        beforeEach(async () => {
            player = new VideoPlayer();
            await player.initialize(createMockConfig());
        });

        afterEach(() => {
            player.destroy();
        });

        it('rejects with INITIALIZATION_FAILED when the player is not initialized', async () => {
            const uninitializedPlayer = new VideoPlayer();

            await expect(uninitializedPlayer.loadStream(createMockDescriptor())).rejects.toMatchObject(
                expectPlaybackError(AppErrorCode.INITIALIZATION_FAILED, /not initialized/)
            );
        });

        it('rejects media readiness failures with PLAYBACK_FAILED', async () => {
            const videoElement = container.querySelector('video') as HTMLVideoElement;
            Object.defineProperty(videoElement, 'readyState', {
                get: (): number => 0,
                configurable: true,
            });

            const loadPromise = player.loadStream(createMockDescriptor());
            jest.advanceTimersByTime(30001);

            await expect(loadPromise).rejects.toMatchObject({
                ...expectPlaybackError(AppErrorCode.PLAYBACK_FAILED, /Media readiness failed/),
                context: {
                    cause: 'Timeout waiting for media to be ready',
                },
            });
        });

        it('should set video.src for HLS streams', async () => {
            const descriptor = createMockDescriptor({
                protocol: 'hls',
                url: 'http://test.m3u8',
            });

            // Wait for canplay (mocked to resolve immediately due to readyState)
            await player.loadStream(descriptor);

            const videoElement = container.querySelector('video');
            expect(videoElement?.src).toContain('test.m3u8');
        });

        it('shows video element when loading a stream', async () => {
            const descriptor = createMockDescriptor();
            const videoElement = container.querySelector('video') as HTMLVideoElement;
            expect(videoElement.style.display).toBe('none');

            await player.loadStream(descriptor);

            expect(videoElement.style.display).toBe('block');
        });

        it('should set video.src for direct play', async () => {
            const descriptor = createMockDescriptor({
                protocol: 'direct',
                mimeType: 'video/mp4',
                url: 'http://test.mp4',
            });

            await player.loadStream(descriptor);

            const videoElement = container.querySelector('video');
            expect(videoElement?.src).toContain('test.mp4');
            expect(container.querySelector('source')).toBeNull();
        });

        it('should update status to loading', async () => {
            const descriptor = createMockDescriptor();
            const stateChangeHandler = jest.fn();

            player.on('stateChange', stateChangeHandler);

            // Start loading
            const loadPromise = player.loadStream(descriptor);

            // Check that loading status was emitted
            expect(stateChangeHandler).toHaveBeenCalledWith(
                expect.objectContaining({ status: 'loading' })
            );

            await loadPromise;
        });

        it('should seek to startPositionMs', async () => {
            const videoElement = container.querySelector('video')!;
            let currentTimeSet = 0;

            Object.defineProperty(videoElement, 'currentTime', {
                get: (): number => currentTimeSet,
                set: (val: number) => {
                    currentTimeSet = val;
                },
                configurable: true,
            });

            const descriptor = createMockDescriptor({ startPositionMs: 60000 });
            await player.loadStream(descriptor);

            // Should have set currentTime to 60 seconds
            expect(currentTimeSet).toBe(60);
        });

        it('should load subtitle tracks', async () => {
            const descriptor = createMockDescriptor({
                subtitleTracks: [
                    {
                        id: 'en',
                        label: 'English (SRT)',
                        languageCode: 'en',
                        language: 'English',
                        codec: 'srt',
                        format: 'srt',
                        key: '/library/streams/1',
                        isTextCandidate: true,
                        fetchableViaKey: true,
                    },
                ],
                subtitleContext: {
                    serverUri: 'http://example.com',
                    authHeaders: { 'X-Plex-Token': 'token' },
                },
            });

            await player.loadStream(descriptor);

            // Verify subtitle tracks are available
            const subtitles = player.getAvailableSubtitles();
            expect(subtitles).toHaveLength(1);
            expect(subtitles[0]?.id).toBe('en');
        });

        it('should use injected playback service for source assignment', async () => {
            const playbackService: PlatformPlaybackService = {
                applyStreamSource: jest.fn((videoElement, stream) => {
                    videoElement.src = stream.url;
                }),
            };
            const injectedPlayer = new VideoPlayer({ playbackService });
            await injectedPlayer.initialize(createMockConfig());
            const descriptor = createMockDescriptor({
                protocol: 'direct',
                url: 'http://custom-source.mp4',
            });

            await injectedPlayer.loadStream(descriptor);

            expect(playbackService.applyStreamSource).toHaveBeenCalledWith(
                expect.any(HTMLVideoElement),
                { protocol: 'direct', url: 'http://custom-source.mp4' }
            );
            injectedPlayer.destroy();
        });

        it('should use injected subtitle service during subtitle fallback flow', async () => {
            const subtitleService: PlatformSubtitleService = {
                deriveLanHttpSubtitleUrl: jest.fn(() => new URL('http://10.0.0.20:32400/subtitles')),
            };
            const globalWithFetch = globalThis as typeof globalThis & {
                fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
            };
            const originalFetch = globalWithFetch.fetch;
            const fetchMock = jest.fn().mockResolvedValue({
                ok: false,
                status: 404,
                headers: { get: (): string => 'text/plain' },
                text: async (): Promise<string> => 'Not found',
            } as unknown as Response);
            globalWithFetch.fetch = fetchMock;
            const injectedPlayer = new VideoPlayer({ subtitleService });
            try {
                await injectedPlayer.initialize(createMockConfig());
                const descriptor = createMockDescriptor({
                    subtitleTracks: [
                        {
                            id: 'en',
                            label: 'English (SRT)',
                            languageCode: 'en',
                            language: 'English',
                            codec: 'srt',
                            format: 'srt',
                            key: '/library/streams/1',
                            isTextCandidate: true,
                            fetchableViaKey: true,
                        },
                    ],
                    preferredSubtitleTrackId: 'en',
                    subtitleContext: {
                        serverUri: 'https://10-0-0-20.plex.direct:32400',
                        authHeaders: { 'X-Plex-Token': 'token' },
                    },
                });

                await injectedPlayer.loadStream(descriptor);
                await Promise.resolve();

                expect(subtitleService.deriveLanHttpSubtitleUrl).toHaveBeenCalled();
            } finally {
                globalWithFetch.fetch = originalFetch;
                injectedPlayer.destroy();
            }
        });

        it('does not apply stale seek offsets when overlapping loads resolve on a newer stream', async () => {
            const videoElement = container.querySelector('video') as HTMLVideoElement;
            let readyStateValue = 0;
            const seekCalls: number[] = [];

            Object.defineProperty(videoElement, 'readyState', {
                get: (): number => readyStateValue,
                configurable: true,
            });
            Object.defineProperty(videoElement, 'currentTime', {
                get: (): number => seekCalls.at(-1) ?? 0,
                set: (value: number): void => {
                    seekCalls.push(value);
                },
                configurable: true,
            });

            const staleDescriptor = createMockDescriptor({
                url: 'http://example.com/stale.m3u8',
                startPositionMs: 60000,
            });
            const newerDescriptor = createMockDescriptor({
                url: 'http://example.com/newer.m3u8',
                startPositionMs: 10000,
            });

            const staleLoad = player.loadStream(staleDescriptor);
            const newerLoad = player.loadStream(newerDescriptor);

            readyStateValue = 4;
            videoElement.dispatchEvent(new Event('canplay'));

            await Promise.all([staleLoad, newerLoad]);

            expect(player.getCurrentDescriptor()).toBe(newerDescriptor);
            expect(videoElement.src).toContain('newer.m3u8');
            expect(seekCalls).toEqual([10]);
        });

        it('logs the native text-track debug snapshot without token-bearing fields', async () => {
            enableSubtitleDebugLogging();
            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
            const videoElement = container.querySelector('video') as HTMLVideoElement;
            installMockTextTracks(videoElement, [
                {
                    id: 'en',
                    kind: 'subtitles',
                    label: 'English',
                    language: 'en',
                    mode: 'hidden',
                    cuesLength: 2,
                    activeCuesLength: null,
                },
            ]);

            try {
                await player.loadStream(createMockDescriptor({
                    url: 'http://example.com/stream.m3u8?X-Plex-Token=secret-token',
                }));

                const payload = warnSpy.mock.calls.find(
                    (call) => call[1] === 'VideoPlayer' && call[2] === 'loadStream_subtitles_loaded'
                )?.[3];

                expect(JSON.parse(String(payload))).toEqual({
                    burnInTracks: [],
                    nativeTextTracks: [
                        {
                            id: 'en',
                            kind: 'subtitles',
                            label: 'English',
                            language: 'en',
                            mode: 'hidden',
                            cuesLength: 2,
                            activeCuesLength: null,
                        },
                    ],
                });
                expect(String(payload)).not.toContain('secret-token');
                expect(String(payload)).not.toContain('X-Plex-Token');
                expect(String(payload)).not.toContain('http://example.com');
            } finally {
                warnSpy.mockRestore();
            }
        });
    });

    // ========================================
    // setSubtitleTrack
    // ========================================

    describe('setSubtitleTrack', () => {
        it('rejects activation failures with PLAYBACK_FAILED', async () => {
            const player = new VideoPlayer();
            await player.initialize(createMockConfig());
            const setActiveTrackSpy = jest
                .spyOn(SubtitleManager.prototype, 'setActiveTrack')
                .mockImplementation(() => {
                    throw new Error('subtitle activation exploded');
                });

            await expect(player.setSubtitleTrack('broken-subtitle')).rejects.toMatchObject({
                ...expectPlaybackError(AppErrorCode.PLAYBACK_FAILED, /Subtitle track activation failed/),
                context: {
                    cause: 'subtitle activation exploded',
                },
            });
            expect(setActiveTrackSpy).toHaveBeenCalledWith('broken-subtitle');

            player.destroy();
        });

        it('does not persist selection when a subtitle deactivates immediately', async () => {
            const player = new VideoPlayer();
            await player.initialize(createMockConfig());

            const trackChanges: Array<string | null> = [];
            player.on('trackChange', (payload): void => {
                if (payload.type === 'subtitle') {
                    trackChanges.push(payload.trackId);
                }
            });

            const selectedTrack = {
                id: 'embedded-srt',
                label: 'English (SRT)',
                languageCode: 'en',
                language: 'English',
                codec: 'srt',
                format: 'srt',
                isTextCandidate: true,
                fetchableViaKey: false,
            };

            const fakeSubtitleManager = createFakeSubtitleManager([selectedTrack], { clearActiveOnDeactivate: true });

            jest.spyOn(SubtitleManager.prototype, 'loadTracks').mockImplementation(fakeSubtitleManager.loadTracks);
            jest.spyOn(SubtitleManager.prototype, 'getTracks').mockImplementation(
                () => fakeSubtitleManager.getTracks() as ReturnType<SubtitleManager['getTracks']>
            );
            jest.spyOn(SubtitleManager.prototype, 'getActiveTrackId').mockImplementation(
                fakeSubtitleManager.getActiveTrackId
            );
            jest.spyOn(SubtitleManager.prototype, 'setActiveTrack').mockImplementation(
                fakeSubtitleManager.setActiveTrack
            );

            const descriptor = createMockDescriptor({
                subtitleTracks: [selectedTrack] as unknown as StreamDescriptor['subtitleTracks'],
                subtitleContext: {
                    serverUri: 'http://example.com',
                    authHeaders: { 'X-Plex-Token': 'token' },
                    onDeactivate: () => true,
                },
            });
            await player.loadStream(descriptor);

            trackChanges.length = 0;
            await player.setSubtitleTrack('embedded-srt');

            expect(player.getState().activeSubtitleId).toBeNull();
            expect(trackChanges).toEqual([null]);

            player.destroy();
        });

        it('reconciles deferred deactivation when subtitle manager still reports the track active', async () => {
            const player = new VideoPlayer();
            await player.initialize(createMockConfig());

            const trackChanges: Array<string | null> = [];
            player.on('trackChange', (payload): void => {
                if (payload.type === 'subtitle') {
                    trackChanges.push(payload.trackId);
                }
            });

            const selectedTrack = {
                id: 'embedded-srt',
                label: 'English (SRT)',
                languageCode: 'en',
                language: 'English',
                codec: 'srt',
                format: 'srt',
                isTextCandidate: true,
                fetchableViaKey: false,
            };

            const fakeSubtitleManager = createFakeSubtitleManager([selectedTrack], { clearActiveOnDeactivate: false });

            jest.spyOn(SubtitleManager.prototype, 'loadTracks').mockImplementation(fakeSubtitleManager.loadTracks);
            jest.spyOn(SubtitleManager.prototype, 'getTracks').mockImplementation(
                () => fakeSubtitleManager.getTracks() as ReturnType<SubtitleManager['getTracks']>
            );
            jest.spyOn(SubtitleManager.prototype, 'getActiveTrackId').mockImplementation(
                fakeSubtitleManager.getActiveTrackId
            );
            jest.spyOn(SubtitleManager.prototype, 'setActiveTrack').mockImplementation(
                fakeSubtitleManager.setActiveTrack
            );

            const descriptor = createMockDescriptor({
                subtitleTracks: [selectedTrack] as unknown as StreamDescriptor['subtitleTracks'],
                subtitleContext: {
                    serverUri: 'http://example.com',
                    authHeaders: { 'X-Plex-Token': 'token' },
                    onDeactivate: () => true,
                },
            });
            await player.loadStream(descriptor);

            trackChanges.length = 0;
            await player.setSubtitleTrack('embedded-srt');

            expect(player.getState().activeSubtitleId).toBeNull();
            expect(trackChanges).toEqual([null]);

            player.destroy();
        });
    });

    describe('setAudioTrack', () => {
        it('rejects with INITIALIZATION_FAILED when the player is not initialized', async () => {
            const player = new VideoPlayer();

            await expect(player.setAudioTrack('track-1')).rejects.toMatchObject({
                code: AppErrorCode.INITIALIZATION_FAILED,
                message: expect.stringContaining('not initialized'),
            });
        });

        it('rejects with TRACK_NOT_FOUND for an unknown audio track id', async () => {
            const player = new VideoPlayer();
            await player.initialize(createMockConfig());

            await expect(player.setAudioTrack('missing-track')).rejects.toMatchObject({
                code: AppErrorCode.TRACK_NOT_FOUND,
                message: expect.stringContaining('missing-track'),
            });

            player.destroy();
        });

        describe('audio selection through Playback Options', () => {
            const primary: AudioTrack = {
                id: 'a', title: 'English', languageCode: 'en', language: 'English',
                codec: 'aac', channels: 2, index: 0, default: true,
            };
            const alternate: AudioTrack = {
                ...primary, id: 'b', title: 'French', languageCode: 'fr', language: 'French',
                index: 1, default: false,
            };
            let player: VideoPlayer;
            let video: HTMLVideoElement;
            let coordinator: PlaybackOptionsCoordinator;
            let notifyToast: jest.Mock;
            let trackChange: jest.Mock;

            beforeEach(async () => {
                player = new VideoPlayer();
                await player.initialize(createMockConfig());
                video = container.querySelector('video')!;
                notifyToast = jest.fn();
                trackChange = jest.fn();
                player.on('trackChange', trackChange);
                coordinator = new PlaybackOptionsCoordinator({
                    getVideoPlayer: (): VideoPlayer => player,
                    getMediaDescriptor: (): StreamDescriptor | null => player.getCurrentDescriptor(),
                    notifyToast,
                });
            });

            afterEach(() => {
                coordinator.dispose();
                player.destroy();
            });

            const audioOption = (id: string): PlaybackOptionsItem =>
                coordinator.getViewModel().audio.options.find((row) => row.id === `playback-audio-${id}`)!;

            it.each([
                ['absent', undefined],
                ['empty', []],
                ['unmatched', [{ id: 'native-primary', enabled: true }]],
            ] as const)('keeps A checked and reports failure for HLS with an %s native list', async (_kind, nativeTracks) => {
                Object.defineProperty(video, 'audioTracks', { value: nativeTracks });
                await player.loadStream(createMockDescriptor({ audioTracks: [primary, alternate] }));

                audioOption('b').onSelect();
                expect(audioOption('b').state).toBe('Applying…');
                await flushPromises();

                expect(player.getState().activeAudioId).toBe('a');
                expect(audioOption('a').selected).toBe(true);
                expect(audioOption('b')).toMatchObject({ selected: false, state: 'Failed' });
                if (nativeTracks?.length) expect(nativeTracks[0].enabled).toBe(true);
                expect(trackChange).not.toHaveBeenCalled();
                expect(notifyToast).toHaveBeenCalledWith({
                    message: 'Failed to apply audio track change', type: 'warning',
                });
            });

            it('publishes success after a native HLS audio switch', async () => {
                const nativeTracks = [{ id: 'a', enabled: true }, { id: 'b', enabled: false }];
                Object.defineProperty(video, 'audioTracks', { value: nativeTracks });
                await player.loadStream(createMockDescriptor({ audioTracks: [primary, alternate] }));

                audioOption('b').onSelect();
                await flushPromises();

                expect(nativeTracks.map((track) => track.enabled)).toEqual([false, true]);
                expect(player.getState().activeAudioId).toBe('b');
                expect(audioOption('b')).toMatchObject({ selected: true });
                expect(audioOption('b').state).toBeUndefined();
                expect(trackChange).toHaveBeenCalledWith({ type: 'audio', trackId: 'b' });
                expect(notifyToast).not.toHaveBeenCalled();
            });

            it('still requests existing direct audio recovery without native tracks', async () => {
                const reload = jest.fn().mockResolvedValue({ outcome: 'reloaded' });
                const recovery = new SubtitleTrackRecoveryController({
                    getVideoPlayer: (): VideoPlayer => player,
                    getPlaybackRecovery: (): PlaybackRecoveryManager => ({
                        attemptAudioTrackReloadForCurrentProgram: reload,
                    } as unknown as PlaybackRecoveryManager),
                    readSubtitleMode: (): 'full' => 'full',
                    setSubtitleTrack: (trackId): Promise<void> => player.setSubtitleTrack(trackId),
                    nowPlayingWarn: jest.fn(),
                    getCurrentStreamDecision: (): null => null,
                    getCurrentStreamDescriptor: (): StreamDescriptor | null => player.getCurrentDescriptor(),
                    appendIssueDiagnostic: jest.fn(),
                });
                player.on('trackChange', (event) => recovery.handleTrackChange(event));
                await player.loadStream(createMockDescriptor({ protocol: 'direct', audioTracks: [primary, alternate] }));

                audioOption('b').onSelect();
                await flushPromises();

                expect(reload).toHaveBeenCalledWith('b', 'audio_track_change');
                expect(notifyToast).not.toHaveBeenCalled();
            });

            it('restores the published native choice when a newer request supersedes a pending result', async () => {
                const nativeTracks = [{ id: 'a', enabled: true }, { id: 'b', enabled: false }];
                Object.defineProperty(video, 'audioTracks', { value: nativeTracks });
                await player.loadStream(createMockDescriptor({ audioTracks: [primary, alternate] }));

                const pendingSwitch = expect(player.setAudioTrack('b')).rejects.toMatchObject({ name: 'AbortError' });
                await Promise.resolve();
                expect(nativeTracks.map((track) => track.enabled)).toEqual([false, true]);
                expect(player.getState().activeAudioId).toBe('a');

                await expect(player.setAudioTrack('unknown')).rejects.toMatchObject({ code: AppErrorCode.TRACK_NOT_FOUND });
                await pendingSwitch;
                expect(nativeTracks.map((track) => track.enabled)).toEqual([true, false]);
                expect(player.getState().activeAudioId).toBe('a');
                expect(trackChange).not.toHaveBeenCalled();
            });

            it('cancels a pending native switch when the descriptor is replaced', async () => {
                let canEnable = false;
                let requested = false;
                const nativeTracks = [
                    { id: 'a', enabled: true },
                    {
                        id: 'b',
                        get enabled(): boolean { return canEnable && requested; },
                        set enabled(enabled: boolean) { requested = enabled; },
                    },
                ];
                Object.defineProperty(video, 'audioTracks', { value: nativeTracks });
                await player.loadStream(createMockDescriptor({ audioTracks: [primary, alternate] }));

                audioOption('b').onSelect();
                expect(requested).toBe(true);
                expect(audioOption('b').state).toBe('Applying…');
                const replacement = createMockDescriptor({
                    url: 'https://example.com/replacement.m3u8',
                    audioTracks: [primary, alternate],
                });
                await player.loadStream(replacement);
                canEnable = true;
                await jest.advanceTimersByTimeAsync(6000);

                expect(player.getCurrentDescriptor()).toBe(replacement);
                expect(player.getState().activeAudioId).toBe('a');
                expect(audioOption('a').selected).toBe(true);
                expect(audioOption('b').state).toBeUndefined();
                expect(trackChange).not.toHaveBeenCalled();
                expect(notifyToast).not.toHaveBeenCalled();
                expect(jest.getTimerCount()).toBe(1); // Player keep-alive only
            });
        });

        it.each([
            AppErrorCode.CODEC_UNSUPPORTED,
            AppErrorCode.TRACK_SWITCH_TIMEOUT,
            AppErrorCode.TRACK_SWITCH_FAILED,
        ])('preserves delegated %s playback errors', async (code) => {
            const player = new VideoPlayer();
            await player.initialize(createMockConfig());

            const switchTrackSpy = jest.spyOn(AudioTrackManager.prototype, 'switchTrack').mockRejectedValue({
                code,
                message: `audio failure: ${code}`,
                recoverable: false,
                retryCount: 1,
            });

            await expect(player.setAudioTrack('track-1')).rejects.toMatchObject({
                code,
                message: expect.stringContaining(String(code)),
            });
            expect(switchTrackSpy).toHaveBeenCalledWith('track-1', undefined, expect.any(AbortSignal));

            player.destroy();
        });
    });

    // ========================================
    // playback control
    // ========================================

    describe('playback control', () => {
        let player: VideoPlayer;

        beforeEach(async () => {
            player = new VideoPlayer();
            await player.initialize(createMockConfig());
            await player.loadStream(createMockDescriptor());
        });

        afterEach(() => {
            player.destroy();
        });

        it('should call video.play() on play()', async () => {
            const videoElement = container.querySelector('video');
            await player.play();

            expect(videoElement?.play).toHaveBeenCalled();
        });

        it('rejects native play failures without emitting player error events', async () => {
            const videoElement = container.querySelector('video') as HTMLVideoElement;
            const playFailure = new Error('native play rejected');
            expectConsoleError([
                'video_player_play_failed',
                expect.objectContaining({ message: 'native play rejected' }),
            ]);
            (videoElement.play as jest.Mock).mockRejectedValueOnce(playFailure);
            const errorHandler = jest.fn();
            player.on('error', errorHandler);

            await expect(player.play()).rejects.toBe(playFailure);

            expect(errorHandler).not.toHaveBeenCalled();
        });

        it('rejects play precondition failures with INITIALIZATION_FAILED', async () => {
            const uninitializedPlayer = new VideoPlayer();

            await expect(uninitializedPlayer.play()).rejects.toMatchObject(
                expectPlaybackError(AppErrorCode.INITIALIZATION_FAILED, /not initialized/)
            );
        });

        it('should call video.pause() on pause()', () => {
            const videoElement = container.querySelector('video');
            player.pause();

            expect(videoElement?.pause).toHaveBeenCalled();
        });

        it('hides video element on unloadStream', () => {
            const videoElement = container.querySelector('video') as HTMLVideoElement;
            expect(videoElement.style.display).toBe('block');

            player.unloadStream();

            expect(videoElement.style.display).toBe('none');
        });

        it('should stop and unload on stop()', () => {
            player.stop();

            const state = player.getState();
            expect(state.status).toBe('idle');
        });
    });

    // ========================================
    // volume control
    // ========================================

    describe('volume control', () => {
        let player: VideoPlayer;

        beforeEach(async () => {
            player = new VideoPlayer();
            await player.initialize(createMockConfig());
        });

        afterEach(() => {
            player.destroy();
        });

        it('should clamp volume to [0, 1]', () => {
            player.setVolume(1.5);
            expect(player.getVolume()).toBe(1);

            player.setVolume(-0.5);
            expect(player.getVolume()).toBe(0);
        });

        it('should toggle mute state', () => {
            expect(player.getState().isMuted).toBe(false);

            player.toggleMute();
            expect(player.getState().isMuted).toBe(true);

            player.toggleMute();
            expect(player.getState().isMuted).toBe(false);
        });
    });

    // ========================================
    // seeking
    // ========================================

    describe('seeking', () => {
        let player: VideoPlayer;
        let videoElement: HTMLVideoElement;
        let currentTimeValue = 0;

        beforeEach(async () => {
            player = new VideoPlayer();
            await player.initialize(createMockConfig());
            await player.loadStream(createMockDescriptor());

            videoElement = container.querySelector('video')!;

            // Mock currentTime setter to track value
            Object.defineProperty(videoElement, 'currentTime', {
                get: () => currentTimeValue,
                set: (val: number) => {
                    currentTimeValue = val;
                    void Promise.resolve().then(() => {
                        videoElement.dispatchEvent(new Event('seeked'));
                    });
                },
                configurable: true,
            });
        });

        afterEach(() => {
            player.destroy();
            currentTimeValue = 0;
        });

        it('should seek to absolute position', async () => {
            const seekPromise = player.seekTo(120000);

            await flushPromises();
            await seekPromise;

            expect(currentTimeValue).toBe(120);
        });

        it('should clamp seek to valid range', async () => {
            const seekPromise = player.seekTo(-5000);

            await flushPromises();
            await seekPromise;

            expect(currentTimeValue).toBe(0);
        });

        it('should seek forward with positive delta', async () => {
            // Set current time to 60s
            currentTimeValue = 60;

            const seekPromise = player.seekRelative(10000);

            await flushPromises();
            await seekPromise;

            // 60s + 10s = 70s
            expect(currentTimeValue).toBe(70);
        });

        it('should seek backward with negative delta', async () => {
            // Set current time to 60s
            currentTimeValue = 60;

            const seekPromise = player.seekRelative(-10000);

            await flushPromises();
            await seekPromise;

            // 60s - 10s = 50s
            expect(currentTimeValue).toBe(50);
        });

        it('rejects when seeked is not observed before timeout', async () => {
            Object.defineProperty(videoElement, 'currentTime', {
                get: () => currentTimeValue,
                set: (val: number) => {
                    currentTimeValue = val;
                },
                configurable: true,
            });

            const seekPromise = player.seekTo(120000);
            jest.advanceTimersByTime(5001);

            await expect(seekPromise).rejects.toMatchObject(
                expectPlaybackError(AppErrorCode.PLAYBACK_FAILED, /Seek operation timed out/)
            );
        });

        it('rejects seek precondition failures with INITIALIZATION_FAILED', async () => {
            const uninitializedPlayer = new VideoPlayer();

            await expect(uninitializedPlayer.seekTo(120000)).rejects.toMatchObject(
                expectPlaybackError(AppErrorCode.INITIALIZATION_FAILED, /not initialized/)
            );
        });
    });

    // ========================================
    // keep-alive
    // ========================================

    describe('keep-alive', () => {
        let player: VideoPlayer;

        beforeEach(async () => {
            player = new VideoPlayer();
            await player.initialize(createMockConfig());
        });

        afterEach(() => {
            player.destroy();
        });

        it('should touch DOM every 30 seconds while playing', async () => {
            const dispatchSpy = jest.spyOn(document, 'dispatchEvent');

            await player.loadStream(createMockDescriptor());
            await player.play();

            // Simulate playing state
            const videoElement = container.querySelector('video');
            videoElement?.dispatchEvent(new Event('playing'));

            // Advance 30 seconds
            jest.advanceTimersByTime(30000);

            expect(dispatchSpy).toHaveBeenCalledWith(
                expect.objectContaining({ type: 'lineup:keepalive' })
            );

            dispatchSpy.mockRestore();
        });

        it('should not dispatch keep-alive when paused', () => {
            const dispatchSpy = jest.spyOn(document, 'dispatchEvent');

            // Player is idle/paused
            expect(player.isPlaying()).toBe(false);

            // Advance 30 seconds
            jest.advanceTimersByTime(30000);

            const keepAliveEvents = dispatchSpy.mock.calls.filter(
                (call) => (call[0] as Event).type === 'lineup:keepalive'
            );
            expect(keepAliveEvents.length).toBe(0);

            dispatchSpy.mockRestore();
        });

        it('should stop keep-alive dispatches after destroy', async () => {
            const dispatchSpy = jest.spyOn(document, 'dispatchEvent');

            await player.loadStream(createMockDescriptor());
            await player.play();
            container.querySelector('video')?.dispatchEvent(new Event('playing'));

            jest.advanceTimersByTime(30000);
            expect(dispatchSpy).toHaveBeenCalledWith(
                expect.objectContaining({ type: 'lineup:keepalive' })
            );

            dispatchSpy.mockClear();
            player.destroy();
            jest.advanceTimersByTime(60000);

            const keepAliveEventsAfterDestroy = dispatchSpy.mock.calls.filter(
                ([event]) => event instanceof Event && event.type === 'lineup:keepalive'
            );
            expect(keepAliveEventsAfterDestroy).toHaveLength(0);
            dispatchSpy.mockRestore();
        });
    });

    // ========================================
    // error handling
    // ========================================

    describe('error handling', () => {
        let player: VideoPlayer;
        let videoElement: HTMLVideoElement;

        beforeEach(async () => {
            player = new VideoPlayer();
            await player.initialize(createMockConfig({ retryAttempts: 3, retryDelayMs: 1000 }));
            await player.loadStream(createMockDescriptor());
            videoElement = container.querySelector('video')!;
        });

        afterEach(() => {
            player.destroy();
        });

        it('should emit error on PLAYBACK_DECODE_ERROR (non-recoverable)', () => {
            const errorHandler = jest.fn();
            player.on('error', errorHandler);

            // Simulate decode error
            Object.defineProperty(videoElement, 'error', {
                get: () => ({ code: 3, message: 'Decode error' }),
                configurable: true,
            });
            videoElement.dispatchEvent(new Event('error'));

            expect(errorHandler).toHaveBeenCalledWith(
                expect.objectContaining({
                    code: AppErrorCode.PLAYBACK_DECODE_ERROR,
                    recoverable: false,
                })
            );
        });

    });

    // ========================================
    // events
    // ========================================

    describe('events', () => {
        let player: VideoPlayer;

        beforeEach(async () => {
            player = new VideoPlayer();
            await player.initialize(createMockConfig());
        });

        afterEach(() => {
            player.destroy();
        });

        it('should emit stateChange on status changes', async () => {
            const handler = jest.fn();
            const disposable = player.on('stateChange', handler);

            await player.loadStream(createMockDescriptor());

            expect(handler).toHaveBeenCalledWith(
                expect.objectContaining({ status: 'loading' })
            );

            disposable.dispose();
            player.pause();
            expect(handler).toHaveBeenCalledTimes(1);
        });

        it('should emit timeUpdate during playback', async () => {
            const handler = jest.fn();
            player.on('timeUpdate', handler);

            await player.loadStream(createMockDescriptor());

            const videoElement = container.querySelector('video')!;
            videoElement.dispatchEvent(new Event('timeupdate'));

            expect(handler).toHaveBeenCalledWith(
                expect.objectContaining({
                    currentTimeMs: expect.any(Number),
                    durationMs: expect.any(Number),
                })
            );
        });

        it('should emit ended when playback ends', async () => {
            const handler = jest.fn();
            player.on('ended', handler);

            const descriptor = createMockDescriptor();
            await player.loadStream(descriptor);

            const videoElement = container.querySelector('video')!;
            setNativeMediaFacts(videoElement, descriptor.url);
            videoElement.dispatchEvent(new Event('ended'));

            expect(handler).toHaveBeenCalledTimes(1);
        });

        it('should ignore ended events during unload/reload teardown', async () => {
            const handler = jest.fn();
            player.on('ended', handler);

            await player.loadStream(createMockDescriptor());

            const videoElement = container.querySelector('video')!;
            player.unloadStream();
            setNativeMediaFacts(videoElement, 'http://example.com/stream.m3u8');
            videoElement.dispatchEvent(new Event('ended'));

            expect(handler).not.toHaveBeenCalled();
        });

        it('should ignore the prior resource ended event and accept the new resource after replacement', async () => {
            const handler = jest.fn();
            player.on('ended', handler);
            const previousDescriptor = createMockDescriptor({
                url: 'http://example.com/previous.m3u8',
            });
            const nextDescriptor = createMockDescriptor({
                url: 'http://example.com/next.m3u8',
            });

            await player.loadStream(previousDescriptor);
            const videoElement = container.querySelector('video')!;
            await player.loadStream(nextDescriptor);

            setNativeMediaFacts(videoElement, previousDescriptor.url);
            videoElement.dispatchEvent(new Event('ended'));
            expect(handler).not.toHaveBeenCalled();

            setNativeMediaFacts(videoElement, nextDescriptor.url);
            videoElement.dispatchEvent(new Event('ended'));
            expect(handler).toHaveBeenCalledTimes(1);
        });
    });

    // ========================================
    // Media Session
    // ========================================

    describe('Media Session', () => {
        let player: VideoPlayer;
        let originalMediaSession: PropertyDescriptor | undefined;
        let originalMediaMetadata: unknown;

        beforeEach(async () => {
            // Store original navigator.mediaSession descriptor
            originalMediaSession = Object.getOwnPropertyDescriptor(navigator, 'mediaSession');
            // Store original MediaMetadata
            originalMediaMetadata = (globalThis as { MediaMetadata?: unknown }).MediaMetadata;

            player = new VideoPlayer();
            await player.initialize(createMockConfig());
        });

        afterEach(() => {
            player.destroy();

            // Restore navigator.mediaSession
            if (originalMediaSession) {
                Object.defineProperty(navigator, 'mediaSession', originalMediaSession);
            } else {
                // If it didn't exist originally, try to delete it
                try {
                    delete (navigator as { mediaSession?: unknown }).mediaSession;
                } catch {
                    // Some environments don't allow deletion
                }
            }

            // Restore MediaMetadata
            if (originalMediaMetadata !== undefined) {
                Object.defineProperty(globalThis, 'MediaMetadata', {
                    value: originalMediaMetadata,
                    configurable: true,
                    writable: true,
                });
            } else {
                try {
                    delete (globalThis as { MediaMetadata?: unknown }).MediaMetadata;
                } catch {
                    // Ignore
                }
            }
        });

        it('should not throw when Media Session is absent', () => {
            // Ensure mediaSession is absent
            try {
                delete (navigator as { mediaSession?: unknown }).mediaSession;
            } catch {
                // If can't delete, define as undefined
                Object.defineProperty(navigator, 'mediaSession', {
                    value: undefined,
                    configurable: true,
                    writable: true,
                });
            }

            // Should not throw
            expect(() => player.requestMediaSession()).not.toThrow();
            expect(() => player.releaseMediaSession()).not.toThrow();
        });

        describe('when Media Session is present', () => {
            interface MockMediaSession {
                metadata: unknown;
                playbackState: string;
                setActionHandler: jest.Mock;
                setPositionState: jest.Mock;
                handlers: Map<string, ((details: unknown) => void) | null>;
            }

            interface MockMediaMetadataInit {
                title?: string;
                artist?: string;
                album?: string;
                artwork?: Array<{ src: string; sizes: string; type: string }>;
            }

            class MockMediaMetadata {
                public title: string;
                public artist: string;
                public album: string;
                public artwork: Array<{ src: string; sizes: string; type: string }>;

                constructor(init: MockMediaMetadataInit) {
                    this.title = init.title || '';
                    this.artist = init.artist || '';
                    this.album = init.album || '';
                    this.artwork = init.artwork || [];
                }
            }

            let mockMediaSession: MockMediaSession;

            beforeEach(() => {
                // Create mock media session
                mockMediaSession = {
                    metadata: null,
                    playbackState: 'none',
                    handlers: new Map(),
                    setActionHandler: jest.fn((action: string, handler: ((details: unknown) => void) | null) => {
                        mockMediaSession.handlers.set(action, handler);
                    }),
                    setPositionState: jest.fn(),
                };

                // Install mock on navigator
                Object.defineProperty(navigator, 'mediaSession', {
                    value: mockMediaSession,
                    configurable: true,
                    writable: true,
                });

                // Install mock MediaMetadata constructor
                Object.defineProperty(globalThis, 'MediaMetadata', {
                    value: MockMediaMetadata,
                    configurable: true,
                    writable: true,
                });
            });

            it('should install all 6 action handlers and set metadata', async () => {
                const descriptor = createMockDescriptor({
                    mediaMetadata: {
                        title: 'Test Title',
                        subtitle: 'Test Artist',
                        durationMs: 120000,
                        thumb: 'http://example.com/thumb.jpg',
                        year: 2024,
                    },
                });
                await player.loadStream(descriptor);

                player.requestMediaSession();

                // Verify all 6 action handlers were installed
                const expectedActions = ['play', 'pause', 'stop', 'seekto', 'seekbackward', 'seekforward'];
                for (const action of expectedActions) {
                    expect(mockMediaSession.setActionHandler).toHaveBeenCalledWith(action, expect.any(Function));
                    expect(mockMediaSession.handlers.get(action)).not.toBeNull();
                }

                // Verify metadata was set
                expect(mockMediaSession.metadata).not.toBeNull();
                const metadata = mockMediaSession.metadata as MockMediaMetadata;
                expect(metadata.title).toBe('Test Title');
                expect(metadata.artist).toBe('Test Artist');
                expect(metadata.album).toBe('2024');
                expect(metadata.artwork).toHaveLength(1);
                expect(metadata.artwork[0]).toEqual({
                    src: 'http://example.com/thumb.jpg',
                    sizes: '512x512',
                    type: 'image/jpeg',
                });
            });

            it('should invoke player methods when handlers are called', async () => {
                await player.loadStream(createMockDescriptor());
                player.requestMediaSession();

                const videoElement = container.querySelector('video')!;
                let currentTimeValue = 30;

                // Track currentTime changes
                Object.defineProperty(videoElement, 'currentTime', {
                    get: () => currentTimeValue,
                    set: (val: number) => {
                        currentTimeValue = val;
                        void Promise.resolve().then(() => {
                            videoElement.dispatchEvent(new Event('seeked'));
                        });
                    },
                    configurable: true,
                });

                // Test play handler
                const playHandler = mockMediaSession.handlers.get('play');
                if (playHandler) {
                    playHandler({});
                }
                expect(videoElement.play).toHaveBeenCalled();

                // Test pause handler
                const pauseHandler = mockMediaSession.handlers.get('pause');
                if (pauseHandler) {
                    pauseHandler({});
                }
                expect(videoElement.pause).toHaveBeenCalled();

                // Test stop handler
                const stopHandler = mockMediaSession.handlers.get('stop');
                if (stopHandler) {
                    stopHandler({});
                }
                // Stop calls pause internally via unloadStream
                expect(videoElement.pause).toHaveBeenCalled();

                // Test seekto handler
                const seektoHandler = mockMediaSession.handlers.get('seekto');
                if (seektoHandler) {
                    seektoHandler({ seekTime: 12 });
                }
                await flushPromises();
                // currentTime should be set (12 seconds = 12000ms / 1000)
                expect(currentTimeValue).toBe(12);

                // Test seekforward handler
                currentTimeValue = 50;
                const seekforwardHandler = mockMediaSession.handlers.get('seekforward');
                if (seekforwardHandler) {
                    seekforwardHandler({ seekOffset: 5 });
                }
                await flushPromises();
                expect(currentTimeValue).toBe(55); // 50 + 5

                // Test seekbackward handler
                currentTimeValue = 50;
                const seekbackwardHandler = mockMediaSession.handlers.get('seekbackward');
                if (seekbackwardHandler) {
                    seekbackwardHandler({ seekOffset: 5 });
                }
                await flushPromises();
                expect(currentTimeValue).toBe(45); // 50 - 5
            });

            it('falls back to the default positive seek increment when media session details and config are invalid', async () => {
                player.destroy();
                player = new VideoPlayer();
                await player.initialize(createMockConfig({ seekIncrementSec: -15 }));
                await player.loadStream(createMockDescriptor());
                player.requestMediaSession();

                const videoElement = container.querySelector('video')!;
                let currentTimeValue = 50;

                Object.defineProperty(videoElement, 'currentTime', {
                    get: () => currentTimeValue,
                    set: (val: number) => {
                        currentTimeValue = val;
                        void Promise.resolve().then(() => {
                            videoElement.dispatchEvent(new Event('seeked'));
                        });
                    },
                    configurable: true,
                });

                const seekforwardHandler = mockMediaSession.handlers.get('seekforward');
                if (!seekforwardHandler) {
                    throw new Error('seekforward handler not installed');
                }

                seekforwardHandler({ seekOffset: 0 });
                await flushPromises();

                expect(currentTimeValue).toBe(60);
            });

            it('ignores invalid media session seek offsets and falls back to the configured positive increment', async () => {
                player.destroy();
                player = new VideoPlayer();
                await player.initialize(createMockConfig({ seekIncrementSec: 15 }));
                await player.loadStream(createMockDescriptor());
                player.requestMediaSession();

                const videoElement = container.querySelector('video')!;
                let currentTimeValue = 50;

                Object.defineProperty(videoElement, 'currentTime', {
                    get: () => currentTimeValue,
                    set: (val: number) => {
                        currentTimeValue = val;
                        void Promise.resolve().then(() => {
                            videoElement.dispatchEvent(new Event('seeked'));
                        });
                    },
                    configurable: true,
                });

                const seekbackwardHandler = mockMediaSession.handlers.get('seekbackward');
                if (!seekbackwardHandler) {
                    throw new Error('seekbackward handler not installed');
                }

                seekbackwardHandler({ seekOffset: Number.NEGATIVE_INFINITY });
                await flushPromises();

                expect(currentTimeValue).toBe(35);
            });

            it('logs a warning when Media Session seek handlers reject', async () => {
                expectConsoleWarn([
                    'video_player_media_session_action_failed',
                    expect.objectContaining({ action: 'seekto' }),
                ]);
                await player.loadStream(createMockDescriptor());
                player.requestMediaSession();

                jest.spyOn(player, 'seekTo').mockRejectedValueOnce(new Error('seek failed'));

                const seektoHandler = mockMediaSession.handlers.get('seekto');
                if (!seektoHandler) {
                    throw new Error('seekto handler not installed');
                }

                seektoHandler({ seekTime: 12 });
                await Promise.resolve();
            });

            it('logs a warning when the Media Session play handler rejects', async () => {
                expectConsoleError([
                    'video_player_play_failed',
                    expect.objectContaining({ message: 'play failed' }),
                ]);
                expectConsoleWarn([
                    'video_player_media_session_action_failed',
                    expect.objectContaining({ action: 'play' }),
                ]);
                await player.loadStream(createMockDescriptor());

                const videoElement = container.querySelector('video')!;
                (videoElement.play as jest.Mock).mockRejectedValueOnce(new Error('play failed'));

                player.requestMediaSession();

                const playHandler = mockMediaSession.handlers.get('play');
                if (!playHandler) {
                    throw new Error('play handler not installed');
                }

                playHandler({});
                await Promise.resolve();
                await Promise.resolve();
            });

            it('should clear handlers and metadata on releaseMediaSession', async () => {
                await player.loadStream(createMockDescriptor({
                    mediaMetadata: { title: 'Test', durationMs: 1000 },
                }));
                player.requestMediaSession();

                // Verify handlers are set
                expect(mockMediaSession.handlers.size).toBeGreaterThan(0);
                expect(mockMediaSession.metadata).not.toBeNull();

                // Clear mock to track release calls specifically
                mockMediaSession.setActionHandler.mockClear();

                player.releaseMediaSession();

                // Verify all handlers were cleared (set to null)
                const expectedActions = ['play', 'pause', 'stop', 'seekto', 'seekbackward', 'seekforward'];
                for (const action of expectedActions) {
                    expect(mockMediaSession.setActionHandler).toHaveBeenCalledWith(action, null);
                }

                // Verify metadata and playback state were cleared
                expect(mockMediaSession.metadata).toBeNull();
                expect(mockMediaSession.playbackState).toBe('none');
            });

            it('should be idempotent - multiple request/release calls are safe', async () => {
                await player.loadStream(createMockDescriptor());

                // Multiple requests should not add duplicate handlers
                player.requestMediaSession();
                const firstCallCount = mockMediaSession.setActionHandler.mock.calls.length;

                player.requestMediaSession();
                expect(mockMediaSession.setActionHandler.mock.calls.length).toBe(firstCallCount);

                // Multiple releases should be safe
                player.releaseMediaSession();
                mockMediaSession.setActionHandler.mockClear();

                player.releaseMediaSession();
                expect(mockMediaSession.setActionHandler).not.toHaveBeenCalled();
            });

            it('should not throw when setActionHandler throws for some actions', async () => {
                // Make setActionHandler throw for 'seekto' action
                mockMediaSession.setActionHandler.mockImplementation((action: string, handler: unknown) => {
                    if (action === 'seekto') {
                        throw new Error('seekto not supported');
                    }
                    mockMediaSession.handlers.set(action, handler as ((details: unknown) => void) | null);
                });

                await player.loadStream(createMockDescriptor());

                // Should not throw
                expect(() => player.requestMediaSession()).not.toThrow();

                // Other handlers should still be installed
                expect(mockMediaSession.handlers.get('play')).not.toBeNull();
                expect(mockMediaSession.handlers.get('pause')).not.toBeNull();
                expect(mockMediaSession.handlers.get('stop')).not.toBeNull();
                expect(mockMediaSession.handlers.get('seekbackward')).not.toBeNull();
                expect(mockMediaSession.handlers.get('seekforward')).not.toBeNull();

                // seekto should NOT be in handlers (since it threw)
                expect(mockMediaSession.handlers.has('seekto')).toBe(false);
            });
        });
    });
});
