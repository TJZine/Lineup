import type { LifecycleEventMap } from './types';

export class LifecycleConnectivityMonitor {
    private _onlineHandler: (() => void) | null = null;
    private _offlineHandler: (() => void) | null = null;

    public constructor(
        private readonly _onNetworkChange: (payload: LifecycleEventMap['networkChange']) => void
    ) {}

    public setupListeners(): void {
        if (this._onlineHandler !== null || this._offlineHandler !== null) {
            return;
        }

        this._onlineHandler = (): void => {
            this._onNetworkChange({ isAvailable: true });
        };

        this._offlineHandler = (): void => {
            this._onNetworkChange({ isAvailable: false });
        };

        window.addEventListener('online', this._onlineHandler);
        window.addEventListener('offline', this._offlineHandler);
    }

    public removeListeners(): void {
        if (this._onlineHandler) {
            window.removeEventListener('online', this._onlineHandler);
            this._onlineHandler = null;
        }
        if (this._offlineHandler) {
            window.removeEventListener('offline', this._offlineHandler);
            this._offlineHandler = null;
        }
    }

}
