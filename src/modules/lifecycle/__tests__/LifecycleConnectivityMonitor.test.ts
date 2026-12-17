/**
 * @jest-environment jsdom
 */

import { LifecycleConnectivityMonitor } from '../LifecycleConnectivityMonitor';

describe('LifecycleConnectivityMonitor', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('registers and removes online/offline listeners', () => {
        const addEventListenerSpy = jest.spyOn(window, 'addEventListener');
        const removeEventListenerSpy = jest.spyOn(window, 'removeEventListener');
        const onNetworkChange = jest.fn();
        const monitor = new LifecycleConnectivityMonitor(onNetworkChange);

        monitor.setupListeners();
        monitor.setupListeners();

        const onlineHandler = addEventListenerSpy.mock.calls.find((call) => call[0] === 'online')?.[1];
        const offlineHandler = addEventListenerSpy.mock.calls.find((call) => call[0] === 'offline')?.[1];
        expect(addEventListenerSpy.mock.calls.filter((call) => call[0] === 'online')).toHaveLength(1);
        expect(addEventListenerSpy.mock.calls.filter((call) => call[0] === 'offline')).toHaveLength(1);

        window.dispatchEvent(new Event('offline'));
        window.dispatchEvent(new Event('online'));
        expect(onNetworkChange).toHaveBeenNthCalledWith(1, { isAvailable: false });
        expect(onNetworkChange).toHaveBeenNthCalledWith(2, { isAvailable: true });

        monitor.removeListeners();
        expect(removeEventListenerSpy).toHaveBeenCalledWith('online', onlineHandler);
        expect(removeEventListenerSpy).toHaveBeenCalledWith('offline', offlineHandler);
        window.dispatchEvent(new Event('offline'));
        expect(onNetworkChange).toHaveBeenCalledTimes(2);
    });
});
