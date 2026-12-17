/**
 * @jest-environment jsdom
 * @fileoverview Unit tests for AppLifecycle.
 * @module modules/lifecycle/__tests__/AppLifecycle.test
 */

import { ChannelManager } from '../../scheduler/channel-manager';
import {
    createMockContentSource,
    createMockLibrary,
    seedDefaultLibrary,
} from '../../scheduler/channel-manager/__tests__/channel-manager-test-helpers';
import { AudioSettingsStore } from '../../settings/AudioSettingsStore';
import { AppLifecycle } from '../AppLifecycle';
import { LifecycleErrorMessageCatalog } from '../LifecycleErrorMessageCatalog';
import { AppErrorCode } from '../../../types/app-errors';
import type { IAppLifecycle } from '../interfaces';
import type { PlatformLifecycleService } from '../../../platform';
import { createDeferred, expectConsoleWarn } from '../../../__tests__/helpers';

describe('AppLifecycle', () => {
    let lifecycle: AppLifecycle;
    let mockErrorMessages: jest.Mocked<LifecycleErrorMessageCatalog>;
    let addEventListenerSpy: jest.SpyInstance;
    let removeEventListenerSpy: jest.SpyInstance;

    beforeEach(() => {
        jest.useFakeTimers();
        mockErrorMessages = {
            getUserMessage: jest.fn().mockReturnValue('Error'),
        } as jest.Mocked<LifecycleErrorMessageCatalog>;

        // Spy on document event listeners
        addEventListenerSpy = jest.spyOn(document, 'addEventListener');
        removeEventListenerSpy = jest.spyOn(document, 'removeEventListener');

        // Mock navigator.onLine
        Object.defineProperty(navigator, 'onLine', {
            value: true,
            writable: true,
            configurable: true,
        });

        // Mock document.hidden
        Object.defineProperty(document, 'hidden', {
            value: false,
            writable: true,
            configurable: true,
        });

        lifecycle = new AppLifecycle(mockErrorMessages);
    });

    afterEach(() => {
        jest.clearAllMocks();
        jest.useRealTimers();
    });

    describe('initialization', () => {
        it('transitions to authenticating on initialization', async () => {
            await lifecycle.initialize();
            expect(lifecycle.getPhase()).toBe('authenticating');
        });

        it('should register visibility listeners', async () => {
            await lifecycle.initialize();

            expect(addEventListenerSpy).toHaveBeenCalledWith(
                'visibilitychange',
                expect.any(Function)
            );
        });

        it('should register webOSRelaunch listener', async () => {
            await lifecycle.initialize();

            expect(addEventListenerSpy).toHaveBeenCalledWith(
                'webOSRelaunch',
                expect.any(Function)
            );
        });
    });

    describe('shutdown', () => {
        it('should remove visibility listeners', async () => {
            await lifecycle.initialize();
            await lifecycle.shutdown();

            expect(removeEventListenerSpy).toHaveBeenCalledWith(
                'visibilitychange',
                expect.any(Function)
            );
        });

        it('should set phase to terminating', async () => {
            await lifecycle.initialize();
            // Follow valid transition path: authenticating -> loading_data -> ready
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');
            await lifecycle.shutdown();

            expect(lifecycle.getPhase()).toBe('terminating');
        });

        it('should emit beforeTerminate event', async () => {
            await lifecycle.initialize();
            // Follow valid transition path: authenticating -> loading_data -> ready
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');

            const handler = jest.fn();
            lifecycle.on('beforeTerminate', handler);

            await lifecycle.shutdown();

            expect(handler).toHaveBeenCalled();
        });

        it('should allow removing terminate callbacks via disposable subscription', async () => {
            await lifecycle.initialize();
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');

            const terminateCallback = jest.fn();
            const subscription = lifecycle.onTerminate(terminateCallback) as unknown as { dispose?: () => void };
            expect(typeof subscription?.dispose).toBe('function');
            subscription.dispose?.();

            await lifecycle.shutdown();

            expect(terminateCallback).not.toHaveBeenCalled();
        });

        it('does not break callback iteration when a callback disposes another callback during shutdown', async () => {
            await lifecycle.initialize();
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');

            let secondSubscription: { dispose?: () => void } | null = null;
            const firstCallback = jest.fn(() => {
                secondSubscription?.dispose?.();
            });
            lifecycle.onTerminate(firstCallback);

            const secondCallback = jest.fn();
            secondSubscription = lifecycle.onTerminate(secondCallback) as unknown as { dispose?: () => void };

            await lifecycle.shutdown();

            expect(firstCallback).toHaveBeenCalled();
            expect(secondCallback).not.toHaveBeenCalled();
        });

        it('keeps relaunch add/remove symmetry and removes the exact same handler', async () => {
            const lifecycleService: PlatformLifecycleService = {
                bindRelaunch: jest.fn((handler: (event: Event) => void) => {
                    document.addEventListener('webOSRelaunch', handler);
                    return () => {
                        document.removeEventListener('webOSRelaunch', handler);
                    };
                }),
            };
            const lifecycleWithService = new AppLifecycle(
                mockErrorMessages,
                lifecycleService
            );

            await lifecycleWithService.initialize();
            await lifecycleWithService.shutdown();

            const added = addEventListenerSpy.mock.calls.find(
                (call) => call[0] === 'webOSRelaunch'
            )?.[1];
            const removed = removeEventListenerSpy.mock.calls.find(
                (call) => call[0] === 'webOSRelaunch'
            )?.[1];

            expect(lifecycleService.bindRelaunch).toHaveBeenCalledTimes(1);
            expect(added).toBeDefined();
            expect(removed).toBe(added);
        });

        it('ignores relaunch while still hidden and coalesces duplicate foreground signals', async () => {
            const relaunch: { current: ((event: Event) => void) | null } = { current: null };
            const service: PlatformLifecycleService = {
                bindRelaunch: jest.fn((handler) => { relaunch.current = handler; return jest.fn(); }),
            };
            const instance = new AppLifecycle(mockErrorMessages, service);
            const pause = jest.fn();
            const resume = jest.fn();
            instance.onPause(pause);
            instance.onResume(resume);
            await instance.initialize();
            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            await instance.waitForPendingTransition();
            relaunch.current?.(new Event('webOSRelaunch'));
            await instance.waitForPendingTransition();
            expect(resume).not.toHaveBeenCalled();
            Object.defineProperty(document, 'hidden', { value: false, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            relaunch.current?.(new Event('webOSRelaunch'));
            await instance.waitForPendingTransition();
            expect(pause).toHaveBeenCalledTimes(1);
            expect(resume).toHaveBeenCalledTimes(1);
            await instance.shutdown();
        });
    });

    describe('public surface', () => {
        it('exposes the narrowed lifecycle public seam', () => {
            const lifecyclePublicSurface: Pick<
                IAppLifecycle,
                'getPhase' | 'setPhase' | 'setPhaseAndWait' | 'waitForPendingTransition' | 'on'
            > = lifecycle;

            expect(typeof lifecyclePublicSurface.getPhase).toBe('function');
            expect(typeof lifecyclePublicSurface.setPhase).toBe('function');
            expect(typeof lifecyclePublicSurface.setPhaseAndWait).toBe('function');
            expect(typeof lifecyclePublicSurface.waitForPendingTransition).toBe('function');
            expect(typeof lifecyclePublicSurface.on).toBe('function');
        });

        it('exposes getErrorUserMessage and does not expose its message catalog', () => {
            const lifecycleWithErrorMessage = lifecycle as unknown as {
                getErrorUserMessage?: (code: AppErrorCode) => string;
                getErrorMessageCatalog?: unknown;
            };

            expect(typeof lifecycleWithErrorMessage.getErrorUserMessage).toBe('function');
            expect('getErrorMessageCatalog' in lifecycleWithErrorMessage).toBe(false);
        });
    });

    describe('visibility', () => {
        it('removes duplicate pause subscriptions independently via the public pause lifecycle', async () => {
            await lifecycle.initialize();
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');

            const pauseCallback = jest.fn();
            const first = lifecycle.onPause(pauseCallback) as unknown as { dispose?: () => void };
            const second = lifecycle.onPause(pauseCallback) as unknown as { dispose?: () => void };

            second.dispose?.();

            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            await lifecycle.waitForPendingTransition();

            expect(pauseCallback).toHaveBeenCalledTimes(1);

            first.dispose?.();

            Object.defineProperty(document, 'hidden', { value: false, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            await lifecycle.waitForPendingTransition();

            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            await lifecycle.waitForPendingTransition();

            expect(pauseCallback).toHaveBeenCalledTimes(1);
        });

        it('should call pause callbacks when hidden', async () => {
            await lifecycle.initialize();
            // Follow valid transition path: authenticating -> loading_data -> ready
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');

            const pauseCallback = jest.fn();
            lifecycle.onPause(pauseCallback);

            // Simulate visibility change to hidden
            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));

            await lifecycle.waitForPendingTransition();

            expect(pauseCallback).toHaveBeenCalled();
        });

        it('should allow removing pause callbacks via disposable subscription', async () => {
            await lifecycle.initialize();
            // Follow valid transition path: authenticating -> loading_data -> ready
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');

            const pauseCallback = jest.fn();
            const subscription = lifecycle.onPause(pauseCallback) as unknown as { dispose?: () => void };
            expect(typeof subscription?.dispose).toBe('function');
            subscription.dispose?.();

            // Simulate visibility change to hidden
            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));

            await lifecycle.waitForPendingTransition();

            expect(pauseCallback).not.toHaveBeenCalled();
        });

        it('should call resume callbacks when visible', async () => {
            await lifecycle.initialize();
            // Follow valid transition path: authenticating -> loading_data -> ready
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');

            const resumeCallback = jest.fn();
            lifecycle.onResume(resumeCallback);

            // First hide
            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            await lifecycle.waitForPendingTransition();

            // Then show
            Object.defineProperty(document, 'hidden', { value: false, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            await lifecycle.waitForPendingTransition();

            expect(resumeCallback).toHaveBeenCalled();
        });

        it('should allow removing resume callbacks via disposable subscription', async () => {
            await lifecycle.initialize();
            // Follow valid transition path: authenticating -> loading_data -> ready
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');

            const resumeCallback = jest.fn();
            const subscription = lifecycle.onResume(resumeCallback) as unknown as { dispose?: () => void };
            expect(typeof subscription?.dispose).toBe('function');
            subscription.dispose?.();

            // First hide
            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            await lifecycle.waitForPendingTransition();

            // Then show
            Object.defineProperty(document, 'hidden', { value: false, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            await lifecycle.waitForPendingTransition();

            expect(resumeCallback).not.toHaveBeenCalled();
        });

        it('should emit visibilityChange event', async () => {
            await lifecycle.initialize();
            // Follow valid transition path: authenticating -> loading_data -> ready
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');

            const handler = jest.fn();
            lifecycle.on('visibilityChange', handler);

            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            await lifecycle.waitForPendingTransition();

            expect(handler).toHaveBeenCalledWith({ isVisible: false });
        });

        it('should set phase to backgrounded when ready and hidden', async () => {
            await lifecycle.initialize();
            // Follow valid transition path: authenticating -> loading_data -> ready
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');

            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            await lifecycle.waitForPendingTransition();

            expect(lifecycle.getPhase()).toBe('backgrounded');
        });

        it('waits for an earlier visibility transition even when a later transition settles first', async () => {
            await lifecycle.initialize();
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');
            const pauseDeferred = createDeferred<void>();
            lifecycle.onPause(() => pauseDeferred.promise);
            let waitSettled = false;

            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));

            Object.defineProperty(document, 'hidden', { value: false, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));

            const wait = lifecycle.waitForPendingTransition().then(() => {
                waitSettled = true;
            });

            await Promise.resolve();
            expect(waitSettled).toBe(false);

            pauseDeferred.resolve();
            await wait;
            expect(waitSettled).toBe(true);
            expect(lifecycle.getPhase()).toBe('ready');
            expect(lifecycle.getState().isVisible).toBe(true);
        });

        it('does not leave the app backgrounded when visibility resumes before a slow pause settles', async () => {
            await lifecycle.initialize();
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');
            const pauseDeferred = createDeferred<void>();
            lifecycle.onPause(() => pauseDeferred.promise);

            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));

            Object.defineProperty(document, 'hidden', { value: false, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));

            pauseDeferred.resolve();
            await lifecycle.waitForPendingTransition();

            expect(lifecycle.getState().isVisible).toBe(true);
            expect(lifecycle.getPhase()).toBe('ready');
        });

        it('serializes pause and resume callbacks', async () => {
            await lifecycle.initialize();
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');
            const pauseWork = createDeferred<void>();
            const calls: string[] = [];
            let lifecycleHold = false;
            lifecycle.onPause(async (): Promise<void> => {
                calls.push('pause-start');
                await pauseWork.promise;
                lifecycleHold = true;
                calls.push('pause-complete');
            });
            lifecycle.onResume((): void => {
                calls.push('resume');
                lifecycleHold = false;
            });

            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            Object.defineProperty(document, 'hidden', { value: false, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            await Promise.resolve();
            await Promise.resolve();
            expect(calls).toEqual(['pause-start']);
            expect(lifecycleHold).toBe(false);

            pauseWork.resolve();
            await lifecycle.waitForPendingTransition();
            expect(calls).toEqual(['pause-start', 'pause-complete', 'resume']);
            expect(lifecycleHold).toBe(false);
            expect(lifecycle.getPhase()).toBe('ready');
        });

        it('reconciles repeated visibility changes while a resume callback is pending', async () => {
            await lifecycle.initialize();
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');
            const resumeWork = createDeferred<void>();
            const calls: string[] = [];
            let lifecycleHold = false;
            lifecycle.onPause((): void => { lifecycleHold = true; calls.push('pause'); });
            lifecycle.onResume(async (): Promise<void> => {
                calls.push('resume-start');
                if (calls.filter((call) => call === 'resume-start').length === 1) {
                    await resumeWork.promise;
                }
                lifecycleHold = false;
                calls.push('resume-complete');
            });

            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            await lifecycle.waitForPendingTransition();
            expect(lifecycleHold).toBe(true);

            Object.defineProperty(document, 'hidden', { value: false, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            await Promise.resolve();
            await Promise.resolve();
            Object.defineProperty(document, 'hidden', { value: true, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            Object.defineProperty(document, 'hidden', { value: false, configurable: true });
            document.dispatchEvent(new Event('visibilitychange'));
            expect(lifecycleHold).toBe(true);

            resumeWork.resolve();
            await lifecycle.waitForPendingTransition();
            expect(calls).toEqual([
                'pause', 'resume-start', 'resume-complete',
                'pause', 'resume-start', 'resume-complete',
            ]);
            expect(lifecycleHold).toBe(false);
            expect(lifecycle.getState().isVisible).toBe(true);
            expect(lifecycle.getPhase()).toBe('ready');
        });
    });

    describe('error handling', () => {
        it('should store reported error', async () => {
            await lifecycle.initialize();

            const error = {
                code: AppErrorCode.NETWORK_UNAVAILABLE,
                message: 'No network',
                recoverable: true,
            };

            lifecycle.reportError(error);

            expect(lifecycle.getLastError()).toEqual(error);
        });

        it('should set phase to error on reportError', async () => {
            await lifecycle.initialize();
            // Follow valid transition path: authenticating -> loading_data -> ready
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');

            lifecycle.reportError({
                code: AppErrorCode.AUTH_EXPIRED,
                message: 'Session expired',
                recoverable: true,
            });
            await lifecycle.waitForPendingTransition();

            expect(lifecycle.getPhase()).toBe('error');
        });

        it('should emit error event with lifecycle context', async () => {
            await lifecycle.initialize();

            const handler = jest.fn();
            lifecycle.on('error', handler);

            lifecycle.reportError({
                code: AppErrorCode.NETWORK_TIMEOUT,
                message: 'Timeout',
                recoverable: true,
            });

            expect(handler).toHaveBeenCalledWith(
                expect.objectContaining({
                    code: AppErrorCode.NETWORK_TIMEOUT,
                    phase: expect.any(String),
                    timestamp: expect.any(Number),
                })
            );
        });
    });

    it('restores saved channels and settings from their own stores after restart', async () => {
        localStorage.clear();
        const library = createMockLibrary();
        seedDefaultLibrary(library);
        const channels = new ChannelManager({ plexLibrary: library });
        const settings = new AudioSettingsStore();
        let restarted: ChannelManager | null = null;
        try {
            await lifecycle.initialize();
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');
            const channel = await channels.createChannel({
                name: 'Saved Channel',
                contentSource: createMockContentSource(),
            });
            channels.setCurrentChannel(channel.id);
            await channels.flushSaves();
            expect(settings.writeDtsPassthroughEnabled(true)).toEqual({ ok: true });
            await lifecycle.shutdown();

            const nextLifecycle = new AppLifecycle(mockErrorMessages);
            await nextLifecycle.initialize();
            restarted = new ChannelManager({ plexLibrary: library });
            await restarted.loadChannels();
            expect(restarted.getCurrentChannel()).toEqual(expect.objectContaining({
                id: channel.id,
                name: 'Saved Channel',
            }));
            expect(new AudioSettingsStore().readDtsPassthroughEnabledAndClean()).toBe(true);
            await nextLifecycle.shutdown();
        } finally {
            channels.dispose();
            restarted?.dispose();
            localStorage.clear();
        }
    });

    it('does not poll or touch legacy lifecycle storage during its lifetime', async () => {
        const legacyState = '{"version":99,"userPreferences":{"volume":12}}';
        localStorage.setItem('lineup_app_state', legacyState);
        const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new DOMException('Quota exceeded', 'QuotaExceededError');
        });
        const originalFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
        const fetchSpy = jest.fn(() => {
            throw new Error('Unexpected external probe');
        });
        Object.defineProperty(globalThis, 'fetch', { value: fetchSpy, configurable: true });
        try {
            await lifecycle.initialize();
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');
            expect(jest.getTimerCount()).toBe(0);
            jest.advanceTimersByTime(120_000);
            window.dispatchEvent(new Event('offline'));
            window.dispatchEvent(new Event('online'));
            await lifecycle.shutdown();
            expect(jest.getTimerCount()).toBe(0);
            expect(setItem).not.toHaveBeenCalled();
            expect(fetchSpy).not.toHaveBeenCalled();
            expect(localStorage.getItem('lineup_app_state')).toBe(legacyState);
        } finally {
            setItem.mockRestore();
            if (originalFetch) Object.defineProperty(globalThis, 'fetch', originalFetch);
            else Reflect.deleteProperty(globalThis, 'fetch');
            localStorage.removeItem('lineup_app_state');
        }
    });

    describe('network monitoring', () => {
        it('should detect online status', async () => {
            Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
            await lifecycle.initialize();

            expect(lifecycle.isNetworkAvailable()).toBe(true);
        });

        it('should detect offline status', async () => {
            Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
            await lifecycle.initialize();

            expect(lifecycle.isNetworkAvailable()).toBe(false);
        });

        it('should emit networkChange on connectivity change', async () => {
            await lifecycle.initialize();

            const handler = jest.fn();
            lifecycle.on('networkChange', handler);

            window.dispatchEvent(new Event('offline'));

            expect(handler).toHaveBeenCalledWith({ isAvailable: false });
        });
    });

    describe('phase management', () => {
        it('should emit phaseChange event on phase transition', async () => {
            await lifecycle.initialize();
            // Follow valid transition path: authenticating -> loading_data
            const handler = jest.fn();
            lifecycle.on('phaseChange', handler);

            await lifecycle.setPhaseAndWait('loading_data');

            expect(handler).toHaveBeenCalledWith(
                expect.objectContaining({
                    from: 'authenticating',
                    to: 'loading_data',
                })
            );
        });

        it('should not emit if phase unchanged', async () => {
            await lifecycle.initialize();
            // Follow valid transition path: authenticating -> loading_data
            await lifecycle.setPhaseAndWait('loading_data');

            const handler = jest.fn();
            lifecycle.on('phaseChange', handler);

            await expect(lifecycle.setPhaseAndWait('loading_data')).resolves.toBe(true);

            expect(handler).not.toHaveBeenCalled();
        });

        it('allows a ready runtime to re-enter loading for explicit server selection', async () => {
            await lifecycle.initialize();
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');

            await expect(lifecycle.setPhaseAndWait('loading_data')).resolves.toBe(true);

            expect(lifecycle.getPhase()).toBe('loading_data');
        });

        it('allows selected-server recovery to leave error and re-enter loading', async () => {
            await lifecycle.initialize();
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');
            lifecycle.reportError({
                code: AppErrorCode.INITIALIZATION_FAILED,
                message: 'selection failed',
                recoverable: true,
            });
            await lifecycle.waitForPendingTransition();
            expect(lifecycle.getPhase()).toBe('error');

            await expect(lifecycle.setPhaseAndWait('loading_data')).resolves.toBe(true);

            expect(lifecycle.getPhase()).toBe('loading_data');
        });

        it('should return correct state object', async () => {
            await lifecycle.initialize();
            // Follow valid transition path: authenticating -> loading_data -> ready
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');

            const state = lifecycle.getState();

            expect(state.phase).toBe('ready');
            expect(typeof state.isVisible).toBe('boolean');
            expect(typeof state.isNetworkAvailable).toBe('boolean');
            expect(typeof state.lastActiveTime).toBe('number');
        });

        // ========================================
        // LIFE-003: Invalid Phase Transitions
        // ========================================

        it('should reject invalid phase transition from authenticating to ready', async () => {
            await lifecycle.initialize();
            // Should be in 'authenticating' phase
            expect(lifecycle.getPhase()).toBe('authenticating');

            expectConsoleWarn('Invalid phase transition');

            // Try to jump directly to 'ready' (invalid: should go through loading_data)
            await lifecycle.setPhaseAndWait('ready');

            // Phase should NOT have changed
            expect(lifecycle.getPhase()).toBe('authenticating');
        });

        it('should reject invalid phase transition from ready to authenticating', async () => {
            await lifecycle.initialize();
            // Progress through valid transitions to reach 'ready'
            await lifecycle.setPhaseAndWait('loading_data');
            await lifecycle.setPhaseAndWait('ready');

            expect(lifecycle.getPhase()).toBe('ready');

            expectConsoleWarn('Invalid phase transition');

            // Try to go back to 'authenticating' (invalid transition)
            await lifecycle.setPhaseAndWait('authenticating');

            // Phase should NOT have changed
            expect(lifecycle.getPhase()).toBe('ready');
        });

        it('should reject transition from loading_data to authenticating', async () => {
            await lifecycle.initialize();
            await lifecycle.setPhaseAndWait('loading_data');

            expect(lifecycle.getPhase()).toBe('loading_data');

            expectConsoleWarn('Invalid phase transition');

            // Try invalid backward transition
            await lifecycle.setPhaseAndWait('authenticating');

            expect(lifecycle.getPhase()).toBe('loading_data');
        });
    });
});
