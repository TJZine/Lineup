import type { PlaybackError } from '../core/types';
import { MAX_RETRY_ATTEMPTS, RETRY_BASE_DELAY_MS } from '../core/constants';
import { mapMediaErrorCodeToPlaybackError } from '../core/ErrorHandler';

export class RetryManager {
    private _retryCount = 0;
    private _retryTimer: ReturnType<typeof setTimeout> | null = null;
    private _configRetryDelayMs = RETRY_BASE_DELAY_MS;
    private _configRetryAttempts = MAX_RETRY_ATTEMPTS;

    public initialize(configRetryAttempts?: number, configRetryDelayMs?: number): void {
        this._configRetryAttempts = Math.min(configRetryAttempts ?? MAX_RETRY_ATTEMPTS, MAX_RETRY_ATTEMPTS);
        this._configRetryDelayMs = configRetryDelayMs ?? RETRY_BASE_DELAY_MS;
    }

    public schedule(mediaErrorCode: number, retry: () => void): PlaybackError {
        const error = mapMediaErrorCodeToPlaybackError(
            mediaErrorCode,
            this._retryCount,
            this._configRetryAttempts,
            this._configRetryDelayMs
        );

        if (error.recoverable) {
            this._retryTimer = setTimeout(() => {
                this._retryTimer = null;
                this._retryCount++;
                retry();
            }, error.retryAfterMs);
        }
        return error;
    }

    public reset(): void {
        this.clear();
        this._retryCount = 0;
    }

    public clear(): void {
        if (this._retryTimer !== null) {
            clearTimeout(this._retryTimer);
            this._retryTimer = null;
        }
    }
}
