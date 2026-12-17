import type { IAppLifecycle } from './interfaces';
import type {
    AppPhase,
    AppError,
    AppLifecycleState,
    LifecycleEventMap,
    LifecycleCallback,
    LifecycleAppError,
} from './types';
import { AppErrorCode } from '../../types/app-errors';
import { LifecycleErrorMessageCatalog } from './LifecycleErrorMessageCatalog';
import { LifecycleConnectivityMonitor } from './LifecycleConnectivityMonitor';
import { EventEmitter } from '../../utils/EventEmitter';
import type { IDisposable } from '../../utils/interfaces';
import {
    TIMING_CONFIG,
    VALID_PHASE_TRANSITIONS,
} from './constants';
import type { PlatformLifecycleService } from '../../platform';
import { createWebOsPlatformServices } from '../../platform';

export class AppLifecycle implements IAppLifecycle {
    private readonly _emitter: EventEmitter<LifecycleEventMap>;
    private readonly _errorMessages: LifecycleErrorMessageCatalog;
    private readonly _connectivityMonitor: LifecycleConnectivityMonitor;

    private _phase: AppPhase = 'initializing';
    private _isVisible: boolean = true;
    private _isNetworkAvailable: boolean = true;
    private _lastActiveTime: number = Date.now();
    private _lastError: AppError | null = null;

    private readonly _pauseCallbacks: LifecycleCallback[] = [];
    private readonly _resumeCallbacks: LifecycleCallback[] = [];
    private readonly _terminateCallbacks: LifecycleCallback[] = [];

    private _visibilityHandler: (() => void) | null = null;
    private _webOSRelaunchDisposer: (() => void) | null = null;
    private readonly _lifecycleService: PlatformLifecycleService;
    private _pendingTransition: Promise<void> = Promise.resolve();

    private _initialized: boolean = false;
    private _shutdownStarted: boolean = false;

    constructor(
        errorMessages?: LifecycleErrorMessageCatalog,
        lifecycleService?: PlatformLifecycleService
    ) {
        this._emitter = new EventEmitter<LifecycleEventMap>();
        this._errorMessages = errorMessages ?? new LifecycleErrorMessageCatalog();
        this._lifecycleService = lifecycleService ?? createWebOsPlatformServices().lifecycle;
        this._connectivityMonitor = new LifecycleConnectivityMonitor(({ isAvailable }): void => {
            this._isNetworkAvailable = isAvailable;
            this._emitter.emit('networkChange', { isAvailable });
        });
    }

    public async initialize(): Promise<void> {
        if (this._initialized) {
            return;
        }
        this._initialized = true;

        this._setupVisibilityListeners();
        this._connectivityMonitor.setupListeners();

        this._isNetworkAvailable = navigator.onLine;
        await this._transitionPhase('authenticating');
    }

    public async shutdown(): Promise<void> {
        if (this._shutdownStarted) {
            return;
        }
        this._shutdownStarted = true;

        await this._pendingTransition;
        await this._transitionPhase('terminating');

        this._emitter.emit('beforeTerminate', undefined);

        await this._executeCallbacksWithTimeout(
            this._terminateCallbacks,
            TIMING_CONFIG.CALLBACK_TIMEOUT_MS
        );

        this._removeVisibilityListeners();
        this._connectivityMonitor.removeListeners();

        this._emitter.removeAllListeners();
    }

    public onPause(callback: LifecycleCallback): IDisposable {
        return this._registerLifecycleCallback(this._pauseCallbacks, callback);
    }

    public onResume(callback: LifecycleCallback): IDisposable {
        return this._registerLifecycleCallback(this._resumeCallbacks, callback);
    }

    public onTerminate(callback: LifecycleCallback): IDisposable {
        return this._registerLifecycleCallback(this._terminateCallbacks, callback);
    }

    public isNetworkAvailable(): boolean {
        return this._isNetworkAvailable;
    }

    public getPhase(): AppPhase {
        return this._phase;
    }

    public getState(): AppLifecycleState {
        return {
            phase: this._phase,
            isVisible: this._isVisible,
            isNetworkAvailable: this._isNetworkAvailable,
            lastActiveTime: this._lastActiveTime,
            plexConnectionStatus: 'disconnected', // Updated by external module
            currentError: this._lastError,
        };
    }

    public setPhase(phase: AppPhase): void {
        void this._trackPendingTransition(() => this._setPhaseAndTrack(phase));
    }

    public async setPhaseAndWait(phase: AppPhase): Promise<boolean> {
        return this._trackPendingTransition(() => this._setPhaseAndTrack(phase));
    }

    public waitForPendingTransition(): Promise<void> {
        return this._pendingTransition;
    }

    private _setPhaseAndTrack(phase: AppPhase): Promise<boolean> {
        if (this._phase === phase) {
            return Promise.resolve(true);
        }
        const validTransitions = VALID_PHASE_TRANSITIONS[this._phase];
        if (validTransitions && !validTransitions.includes(phase)) {
            console.warn(
                `[AppLifecycle] Invalid phase transition: ${this._phase} -> ${phase}`
            );
            return Promise.resolve(false);
        }
        return this._transitionPhase(phase);
    }

    private _trackPendingTransition<T>(run: () => Promise<T>): Promise<T> {
        const transition = this._pendingTransition.then(run, run);
        this._pendingTransition = transition.then(
            () => undefined,
            () => undefined
        );
        return transition;
    }

    private async _transitionPhase(phase: AppPhase): Promise<boolean> {
        if (this._phase === phase) {
            return true;
        }

        const validTransitions = VALID_PHASE_TRANSITIONS[this._phase];
        if (validTransitions && !validTransitions.includes(phase)) {
            return false;
        }

        const from = this._phase;
        this._phase = phase;

        this._emitter.emit('phaseChange', { from, to: phase });
        return true;
    }

    public reportError(error: AppError): void {
        this._lastError = error;

        const lifecycleError: LifecycleAppError = {
            ...error,
            phase: this._phase,
            timestamp: Date.now(),
            userMessage: this.getErrorUserMessage(error.code),
            actions: [],
        };

        if (this._phase !== 'error' && this._phase !== 'terminating') {
            void this._trackPendingTransition(() => this._transitionPhase('error'));
        }

        this._emitter.emit('error', lifecycleError);
    }

    public getLastError(): AppError | null {
        return this._lastError;
    }

    public getErrorUserMessage(code: AppErrorCode): string {
        return this._errorMessages.getUserMessage(code);
    }

    public on<K extends keyof LifecycleEventMap>(
        event: K,
        handler: (payload: LifecycleEventMap[K]) => void
    ): IDisposable {
        return this._emitter.on(event, handler);
    }

    private _setupVisibilityListeners(): void {
        this._visibilityHandler = (): void => {
            if (this._shutdownStarted) return;
            const hidden = document.hidden;
            void this._trackPendingTransition(() => hidden ? this._handlePause() : this._handleResume());
        };
        document.addEventListener('visibilitychange', this._visibilityHandler);

        const relaunchHandler = (_event: Event): void => {
            if (document.hidden || this._shutdownStarted) return;
            void this._trackPendingTransition(() => this._handleResume());
        };
        this._webOSRelaunchDisposer = this._lifecycleService.bindRelaunch(relaunchHandler);
    }

    private _removeVisibilityListeners(): void {
        if (this._visibilityHandler) {
            document.removeEventListener('visibilitychange', this._visibilityHandler);
            this._visibilityHandler = null;
        }
        if (this._webOSRelaunchDisposer) {
            this._webOSRelaunchDisposer();
            this._webOSRelaunchDisposer = null;
        }
    }

    private async _handlePause(): Promise<void> {
        if (!this._isVisible) {
            return;
        }

        this._isVisible = false;
        this._emitter.emit('visibilityChange', { isVisible: false });

        await this._executeCallbacksWithTimeout(
            this._pauseCallbacks,
            TIMING_CONFIG.CALLBACK_TIMEOUT_MS
        );

        if (this._phase === 'ready' && !this._isVisible) {
            await this._transitionPhase('backgrounded');
        }
    }

    private async _handleResume(): Promise<void> {
        if (this._isVisible) {
            return;
        }

        this._isVisible = true;
        this._lastActiveTime = Date.now();
        this._emitter.emit('visibilityChange', { isVisible: true });

        if (this._phase === 'backgrounded') {
            await this._transitionPhase('resuming');
        }

        await this._executeCallbacksWithTimeout(
            this._resumeCallbacks,
            TIMING_CONFIG.CALLBACK_TIMEOUT_MS
        );

        if (this._phase === 'resuming') {
            await this._transitionPhase('ready');
            if (!this._isVisible) {
                await this._transitionPhase('backgrounded');
            }
        }
    }

    private async _executeCallbacksWithTimeout(
        callbacks: LifecycleCallback[],
        timeoutMs: number
    ): Promise<void> {
        const toRun = callbacks.slice();
        const promises = toRun.map((callback) => {
            return new Promise<void>((resolve) => {
                const timeoutId = setTimeout(() => {
                    resolve();
                }, timeoutMs);

                try {
                    const result = callback();
                    if (result && typeof result.then === 'function') {
                        result.then(() => {
                            clearTimeout(timeoutId);
                            resolve();
                        }).catch(() => {
                            clearTimeout(timeoutId);
                            resolve();
                        });
                    } else {
                        clearTimeout(timeoutId);
                        resolve();
                    }
                } catch {
                    clearTimeout(timeoutId);
                    resolve();
                }
            });
        });

        await Promise.all(promises);
    }

    private _registerLifecycleCallback(
        callbacks: LifecycleCallback[],
        callback: LifecycleCallback
    ): IDisposable {
        let disposed = false;
        const wrapped: LifecycleCallback = () => (disposed ? undefined : callback());
        callbacks.push(wrapped);
        return {
            dispose: (): void => {
                if (disposed) return;
                disposed = true;
                const idx = callbacks.indexOf(wrapped);
                if (idx >= 0) {
                    callbacks.splice(idx, 1);
                }
            },
        };
    }

}
