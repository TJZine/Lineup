/**
 * @jest-environment jsdom
 */

import type { EventEmitter } from '../../../../utils/EventEmitter';
import type { PlayerEventMap, StreamDescriptor, VideoPlayerInternalState } from '../../core/types';
import { VideoPlayerEvents } from '../../core/VideoPlayerEvents';

const createState = (): VideoPlayerInternalState => ({
    status: 'idle',
    currentTimeMs: 0,
    durationMs: 0,
    bufferPercent: 0,
    volume: 1,
    isMuted: false,
    playbackRate: 1,
    activeSubtitleId: null,
    activeAudioId: null,
    errorInfo: null,
    currentDescriptor: null,
});

const attachedEvents: VideoPlayerEvents[] = [];

const createRetryDescriptor = (): StreamDescriptor => ({
    url: 'https://example/stream.m3u8',
    protocol: 'hls' as const,
    mimeType: 'application/x-mpegURL',
    startPositionMs: 0,
    mediaMetadata: {
        title: 'Example',
        durationMs: 60_000,
    },
    subtitleTracks: [],
    audioTracks: [],
    durationMs: 60_000,
    isLive: false,
});

const setNativeMediaFacts = (
    video: HTMLVideoElement,
    facts: { ended: boolean; currentSrc: string }
): void => {
    Object.defineProperty(video, 'ended', { configurable: true, value: facts.ended });
    Object.defineProperty(video, 'currentSrc', { configurable: true, value: facts.currentSrc });
};

const createFixture = (): {
    events: VideoPlayerEvents;
    video: HTMLVideoElement;
    emitter: EventEmitter<PlayerEventMap>;
    callbacks: {
        updateStatus: jest.Mock;
        getState: jest.Mock;
        setState: jest.Mock;
        onMediaError: jest.Mock;
    };
    state: VideoPlayerInternalState;
} => {
    const events = new VideoPlayerEvents();
    attachedEvents.push(events);
    const video = document.createElement('video');
    const emitter = { emit: jest.fn() } as unknown as EventEmitter<PlayerEventMap>;
    const state = createState();
    const callbacks = {
        updateStatus: jest.fn((status: VideoPlayerInternalState['status']) => {
            state.status = status;
        }),
        getState: jest.fn(() => state),
        onMediaError: jest.fn(),
        setState: jest.fn((update: Partial<VideoPlayerInternalState>) => {
            Object.assign(state, update);
        }),
    };
    video.load = jest.fn();
    events.attach(video, emitter, callbacks);
    return { events, video, emitter, callbacks, state };
};

describe('VideoPlayerEvents', () => {
    afterEach(() => {
        for (const events of attachedEvents) {
            events.detach();
        }
        attachedEvents.length = 0;
        jest.useRealTimers();
        document.body.innerHTML = '';
    });

    it('allows detach before attach without throwing', () => {
        const events = new VideoPlayerEvents();
        expect(() => events.detach()).not.toThrow();
    });

    it('attaches and detaches DOM listeners', () => {
        const video = document.createElement('video');
        const addEventListenerSpy = jest.spyOn(video, 'addEventListener');
        const removeEventListenerSpy = jest.spyOn(video, 'removeEventListener');

        const events = new VideoPlayerEvents();
        const emitter = { emit: jest.fn() } as unknown as EventEmitter<PlayerEventMap>;
        const state = createState();
        const callbacks = {
            updateStatus: jest.fn(),
            getState: jest.fn(() => state),
            setState: jest.fn(),
            onMediaError: jest.fn(),
        };

        events.attach(video, emitter, callbacks);
        expect(addEventListenerSpy).toHaveBeenCalledWith('canplay', expect.any(Function));

        events.detach();
        expect(removeEventListenerSpy).toHaveBeenCalledWith('canplay', expect.any(Function));
    });

    it('loadAndWaitForCanPlay resolves immediately when readyState is sufficient', async () => {
        const { events, video } = createFixture();
        Object.defineProperty(video, 'readyState', { configurable: true, value: 4 });

        await expect(events.loadAndWaitForCanPlay(new AbortController().signal)).resolves.toBeUndefined();
    });

    it('loadAndWaitForCanPlay resolves on canplay', async () => {
        jest.useFakeTimers();

        const { events, video } = createFixture();
        Object.defineProperty(video, 'readyState', { configurable: true, value: 1 });

        const resolvePromise = events.loadAndWaitForCanPlay(new AbortController().signal, 500);
        video.dispatchEvent(new Event('canplay'));
        await expect(resolvePromise).resolves.toBeUndefined();
    });

    it('loadAndWaitForCanPlay rejects on timeout', async () => {
        jest.useFakeTimers();

        const { events, video } = createFixture();
        Object.defineProperty(video, 'readyState', { configurable: true, value: 1 });

        const timeoutPromise = events.loadAndWaitForCanPlay(new AbortController().signal, 10);
        jest.advanceTimersByTime(11);
        await expect(timeoutPromise).rejects.toThrow('Timeout waiting for media to be ready');
    });

    it('loadAndWaitForCanPlay rejects when not attached and on media error', async () => {
        const detachedEvents = new VideoPlayerEvents();
        await expect(detachedEvents.loadAndWaitForCanPlay(new AbortController().signal)).rejects.toThrow('Video element not available');

        const { events, video } = createFixture();
        Object.defineProperty(video, 'readyState', { configurable: true, value: 0 });
        const waitPromise = events.loadAndWaitForCanPlay(new AbortController().signal, 1000);
        video.dispatchEvent(new Event('error'));
        await expect(waitPromise).rejects.toThrow('Error loading media');
    });

    it('updates status to loading on loadstart', () => {
        const { video, callbacks } = createFixture();
        video.dispatchEvent(new Event('loadstart'));
        expect(callbacks.updateStatus).toHaveBeenCalledWith('loading');
    });

    it('updates status to paused on canplay when loading', () => {
        const { video, callbacks, state } = createFixture();
        state.status = 'loading';
        video.dispatchEvent(new Event('canplay'));
        expect(callbacks.updateStatus).toHaveBeenCalledWith('paused');
    });

    it('updates status to paused on pause when playing', () => {
        const { video, callbacks, state } = createFixture();
        state.status = 'playing';
        video.dispatchEvent(new Event('pause'));
        expect(callbacks.updateStatus).toHaveBeenCalledWith('paused');
    });

    it('ignores pause while seeking', () => {
        const { video, callbacks, state } = createFixture();
        state.status = 'seeking';
        video.dispatchEvent(new Event('pause'));
        expect(callbacks.updateStatus).not.toHaveBeenCalled();
    });

    it('restores playing status after seek when video is not paused', () => {
        const { video, callbacks, state } = createFixture();
        state.status = 'playing';
        video.dispatchEvent(new Event('seeking'));
        Object.defineProperty(video, 'paused', { configurable: true, value: false });
        video.dispatchEvent(new Event('seeked'));
        expect(callbacks.updateStatus).toHaveBeenNthCalledWith(1, 'seeking');
        expect(callbacks.updateStatus).toHaveBeenNthCalledWith(2, 'playing');
    });

    it('restores paused status after seek when video is paused', () => {
        const { video, callbacks, state } = createFixture();
        state.status = 'playing';
        video.dispatchEvent(new Event('seeking'));
        Object.defineProperty(video, 'paused', { configurable: true, value: true });
        video.dispatchEvent(new Event('seeked'));
        expect(callbacks.updateStatus).toHaveBeenNthCalledWith(1, 'seeking');
        expect(callbacks.updateStatus).toHaveBeenNthCalledWith(2, 'paused');
    });

    it('restores previous non-playing status after seek when paused', () => {
        const { video, callbacks, state } = createFixture();
        state.status = 'buffering';
        video.dispatchEvent(new Event('seeking'));
        video.dispatchEvent(new Event('seeked'));
        expect(callbacks.updateStatus).toHaveBeenNthCalledWith(1, 'seeking');
        expect(callbacks.updateStatus).toHaveBeenNthCalledWith(2, 'buffering');
    });

    it('updates status to buffering on waiting when playing', () => {
        const { video, callbacks, state } = createFixture();
        state.status = 'playing';
        video.dispatchEvent(new Event('waiting'));
        expect(callbacks.updateStatus).toHaveBeenCalledWith('buffering');
    });

    it('ignores waiting when paused', () => {
        const { video, callbacks, state } = createFixture();
        state.status = 'paused';
        video.dispatchEvent(new Event('waiting'));
        expect(callbacks.updateStatus).not.toHaveBeenCalled();
    });

    it('emits ended for the loaded descriptor and its selected native resource', () => {
        const { video, emitter, callbacks, state } = createFixture();
        const descriptor = createRetryDescriptor();

        setNativeMediaFacts(video, { ended: true, currentSrc: descriptor.url });
        video.dispatchEvent(new Event('ended'));
        expect(callbacks.updateStatus).not.toHaveBeenCalledWith('ended');
        expect(emitter.emit).not.toHaveBeenCalledWith('ended', undefined);

        state.currentDescriptor = descriptor;

        video.dispatchEvent(new Event('ended'));

        expect(callbacks.updateStatus).toHaveBeenCalledWith('ended');
        expect(emitter.emit).toHaveBeenCalledWith('ended', undefined);
    });

    it('ignores ended when the native media element has not ended', () => {
        const { video, emitter, callbacks, state } = createFixture();
        const descriptor = createRetryDescriptor();
        state.currentDescriptor = descriptor;
        setNativeMediaFacts(video, { ended: false, currentSrc: descriptor.url });

        video.dispatchEvent(new Event('ended'));

        expect(callbacks.updateStatus).not.toHaveBeenCalledWith('ended');
        expect(emitter.emit).not.toHaveBeenCalledWith('ended', undefined);
    });

    it('ignores an ended event while currentSrc still identifies the previous descriptor', () => {
        const { video, emitter, callbacks, state } = createFixture();
        const previousDescriptor = createRetryDescriptor();
        state.currentDescriptor = {
            ...previousDescriptor,
            url: 'https://example/next-stream.m3u8',
        };
        // The src attribute already names the new request, but the browser has
        // not selected it yet and still reports the prior resource as currentSrc.
        video.src = state.currentDescriptor.url;
        setNativeMediaFacts(video, { ended: true, currentSrc: previousDescriptor.url });

        video.dispatchEvent(new Event('ended'));

        expect(callbacks.updateStatus).not.toHaveBeenCalledWith('ended');
        expect(emitter.emit).not.toHaveBeenCalledWith('ended', undefined);
    });

    it('ignores ended when currentSrc is empty even if src names the loaded descriptor', () => {
        const { video, emitter, callbacks, state } = createFixture();
        const descriptor = createRetryDescriptor();
        state.currentDescriptor = descriptor;
        video.src = descriptor.url;
        setNativeMediaFacts(video, { ended: true, currentSrc: '' });

        video.dispatchEvent(new Event('ended'));

        expect(callbacks.updateStatus).not.toHaveBeenCalledWith('ended');
        expect(emitter.emit).not.toHaveBeenCalledWith('ended', undefined);
    });

    it('compares relative descriptor URLs using the video document base URI', () => {
        const { video, emitter, callbacks, state } = createFixture();
        state.currentDescriptor = {
            ...createRetryDescriptor(),
            url: '/media/stream.m3u8',
        };
        setNativeMediaFacts(video, {
            ended: true,
            currentSrc: new URL('/media/stream.m3u8', video.ownerDocument.baseURI).href,
        });

        video.dispatchEvent(new Event('ended'));

        expect(callbacks.updateStatus).toHaveBeenCalledWith('ended');
        expect(emitter.emit).toHaveBeenCalledWith('ended', undefined);
    });

    it('forwards a native media error code when available', () => {
        const { video, callbacks } = createFixture();
        video.dispatchEvent(new Event('error'));
        expect(callbacks.onMediaError).not.toHaveBeenCalled();

        Object.defineProperty(video, 'error', { configurable: true, value: { code: 3 } });
        video.dispatchEvent(new Event('error'));
        expect(callbacks.onMediaError).toHaveBeenCalledWith(3);
    });

    it('removes readiness listeners and its timeout on abort', async () => {
        jest.useFakeTimers();
        const { events, video } = createFixture();
        const removeListener = jest.spyOn(video, 'removeEventListener');
        const controller = new AbortController();
        const readiness = events.loadAndWaitForCanPlay(controller.signal);
        controller.abort();

        await expect(readiness).rejects.toMatchObject({ name: 'AbortError' });
        expect(removeListener).toHaveBeenCalledWith('canplay', expect.any(Function));
        expect(removeListener).toHaveBeenCalledWith('error', expect.any(Function));
        expect(jest.getTimerCount()).toBe(0);
    });

    it('emits time, buffer, and mediaLoaded updates', () => {
        const { video, emitter, callbacks, state } = createFixture();

        state.currentDescriptor = {
            url: 'https://example/stream.m3u8',
            protocol: 'hls',
            mimeType: 'application/x-mpegURL',
            startPositionMs: 0,
            mediaMetadata: {
                title: 'Example',
                durationMs: 90_000,
            },
            subtitleTracks: [
                {
                    id: 'sub-1',
                    label: 'English',
                    languageCode: 'en',
                    language: 'English',
                    codec: 'srt',
                    format: 'srt',
                    isTextCandidate: true,
                    fetchableViaKey: true,
                },
            ],
            audioTracks: [
                {
                    id: 'aud-1',
                    title: 'English',
                    languageCode: 'en',
                    language: 'English',
                    codec: 'aac',
                    channels: 2,
                    index: 0,
                },
            ],
            durationMs: 90_000,
            isLive: false,
        };

        Object.defineProperty(video, 'currentTime', { configurable: true, value: 12.345 });
        Object.defineProperty(video, 'duration', { configurable: true, value: 120 });
        Object.defineProperty(video, 'buffered', {
            configurable: true,
            value: {
                length: 1,
                start: (i: number) => [0][i],
                end: (i: number) => [50][i],
            },
        });

        video.dispatchEvent(new Event('timeupdate'));
        video.dispatchEvent(new Event('progress'));
        video.dispatchEvent(new Event('loadedmetadata'));

        expect(callbacks.setState).toHaveBeenCalledWith({ currentTimeMs: 12345, durationMs: 120000 });
        expect(emitter.emit).toHaveBeenCalledWith('timeUpdate', {
            currentTimeMs: 12345,
            durationMs: 120000,
        });
        expect(emitter.emit).toHaveBeenCalledWith('bufferUpdate', {
            percent: 42,
            bufferedRanges: [{ startMs: 0, endMs: 50000 }],
        });
        expect(emitter.emit).toHaveBeenCalledWith('mediaLoaded', {
            durationMs: 120000,
            tracks: {
                audio: state.currentDescriptor.audioTracks,
                subtitle: state.currentDescriptor.subtitleTracks,
            },
        });
    });

    it('updates metadata duration without emitting mediaLoaded when descriptor is absent', () => {
        const { video, emitter, callbacks } = createFixture();
        Object.defineProperty(video, 'duration', { configurable: true, value: Number.NaN });

        video.dispatchEvent(new Event('loadedmetadata'));

        expect(callbacks.setState).toHaveBeenCalledWith({ durationMs: 0 });
        expect(emitter.emit).not.toHaveBeenCalledWith('mediaLoaded', expect.anything());
    });
});
