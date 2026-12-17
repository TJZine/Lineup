import type { AppError } from '../../types/app-errors';
export type { AppError } from '../../types/app-errors';
export { AppErrorCode } from '../../types/app-errors';

/**
 * Application phase states.
 * Forms a state machine with valid transitions.
 */
export type AppPhase =
    | 'initializing'
    | 'authenticating'
    | 'loading_data'
    | 'ready'
    | 'backgrounded'
    | 'resuming'
    | 'error'
    | 'terminating';

export type ConnectionStatus =
    | 'connected'
    | 'connecting'
    | 'disconnected'
    | 'unreachable';

/**
 * Lifecycle-specific error with additional context.
 */
export interface LifecycleAppError extends AppError {
    phase: AppPhase;
    timestamp: number;
    userMessage: string;
    actions: ErrorAction[];
}

/**
 * Event map for lifecycle events.
 * Used with EventEmitter for type-safe event handling.
 */
export interface LifecycleEventMap {
    phaseChange: { from: AppPhase; to: AppPhase };
    visibilityChange: { isVisible: boolean };
    networkChange: { isAvailable: boolean };
    plexConnectionChange: { status: ConnectionStatus };
    error: LifecycleAppError;
    /** Emitted before app terminates */
    beforeTerminate: undefined;
}

/**
 * Runtime state of the lifecycle manager.
 */
export interface AppLifecycleState {
    phase: AppPhase;
    isVisible: boolean;
    isNetworkAvailable: boolean;
    lastActiveTime: number;
    plexConnectionStatus: ConnectionStatus;
    currentError: AppError | null;
}

/**
 * Recovery action presented to user.
 */
export interface ErrorAction {
    label: string;
    action: () => void | Promise<void>;
    isPrimary: boolean;
    requiresNetwork: boolean;
}

export type LifecycleCallback = () => void | Promise<void>;
