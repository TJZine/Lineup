export { TIMING_CONFIG } from '../../config/timing';
import { STORAGE_QUOTA_EXCEEDED_MESSAGE } from '../../shared/persistenceMessages';

export const ERROR_MESSAGES = {
    AUTH_EXPIRED: 'Please sign in again',
    AUTH_RATE_LIMITED: 'Too many sign-in attempts. Please wait a moment',
    PLEX_PROFILE_AUTH_INVALID: 'This Plex Home profile needs to be selected again',
    PLEX_PROFILE_SERVER_ACCESS_DENIED: 'This Plex profile cannot access the selected server',
    PLEX_CLOUD_UNAVAILABLE: 'Plex cloud is temporarily unavailable',
    NETWORK_UNAVAILABLE: 'No internet connection',
    PLEX_UNREACHABLE: 'Cannot connect to Plex server',
    DATA_CORRUPTION: 'Settings were reset',
    PLAYBACK_FAILED: 'Unable to play content',
    CONTENT_UNAVAILABLE: 'That content is unavailable right now',
    ACCESS_DENIED: 'This profile does not have access to that library',
    OUT_OF_MEMORY: 'App needs to restart',
    STORAGE_QUOTA_EXCEEDED: STORAGE_QUOTA_EXCEEDED_MESSAGE,
    PAGINATION_LIMIT_EXCEEDED: 'Unable to load all items from that library',
    MODULE_INIT_FAILED: 'App failed to start. Please try again',
    UNRECOVERABLE: 'A critical error occurred. Please restart the app',
} as const;

/**
 * Valid phase transitions.
 * Key is current phase, value is array of valid next phases.
 */
export const VALID_PHASE_TRANSITIONS: Record<string, readonly string[]> = {
    initializing: ['authenticating', 'loading_data', 'error'],
    authenticating: ['loading_data', 'error'],
    loading_data: ['ready', 'error'],
    ready: ['loading_data', 'backgrounded', 'terminating', 'error'],
    backgrounded: ['ready', 'resuming', 'terminating'],
    resuming: ['ready', 'error'],
    error: ['authenticating', 'loading_data', 'ready', 'terminating'],
    terminating: [],
} as const;
