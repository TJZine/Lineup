import { installMockLocalStorage, mockLocalStorage } from '../../../../__tests__/mocks/localStorage';
import { PLEX_DISCOVERY_CONSTANTS } from '../constants';
import { ServerSelectionStore } from '../ServerSelectionStore';

installMockLocalStorage();

describe('ServerSelectionStore', () => {
    beforeEach(() => {
        mockLocalStorage.clear();
        jest.restoreAllMocks();
    });

    it('reads null selected server when key is missing', () => {
        const store = new ServerSelectionStore();
        expect(store.readSelectedServerIdAndClean()).toBeNull();
    });

    it('writes and reads selected server id', () => {
        const store = new ServerSelectionStore();

        store.writeSelectedServerId('srv-1');

        expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBe('srv-1');
        expect(store.readSelectedServerIdAndClean()).toBe('srv-1');
    });

    it('reads selected server id without mutating persisted whitespace', () => {
        mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY, '  srv-1  ');
        const store = new ServerSelectionStore();

        expect(store.readSelectedServerId()).toBe('srv-1');
        expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBe('  srv-1  ');
    });

    it('reads blank selected server id as null without clearing it', () => {
        mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY, '   ');
        const store = new ServerSelectionStore();

        expect(store.readSelectedServerId()).toBeNull();
        expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBe('   ');
    });

    it('normalizes invalid selected server ids by clearing persisted value', () => {
        mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY, '   ');
        const store = new ServerSelectionStore();

        expect(store.readSelectedServerIdAndClean()).toBeNull();
        expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBeNull();
    });

    it('returns empty map and clears malformed health JSON', () => {
        mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY, '{bad-json');
        const store = new ServerSelectionStore();

        expect(store.readServerHealthMapAndClean()).toEqual({});
        expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY)).toBeNull();
    });

    it('returns empty map and clears blank persisted health values', () => {
        mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY, '   ');
        const store = new ServerSelectionStore();

        expect(store.readServerHealthMapAndClean()).toEqual({});
        expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY)).toBeNull();
    });

    it('normalizes valid persisted health JSON with surrounding whitespace', () => {
        mockLocalStorage.setItem(
            PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY,
            '  {"srv-1":{"status":"ok","type":"local"}}  '
        );
        const store = new ServerSelectionStore();

        expect(store.readServerHealthMapAndClean()).toEqual({
            'srv-1': { status: 'ok', type: 'local' },
        });
        expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY)).toBe(
            JSON.stringify({
                'srv-1': { status: 'ok', type: 'local' },
            })
        );
    });

    it('filters invalid health entries and rewrites normalized map', () => {
        mockLocalStorage.setItem(
            PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY,
            JSON.stringify({
                'srv-valid': { status: 'ok', type: 'local', latencyMs: 12.7, testedAt: 123 },
                'srv-invalid': { status: 'bogus', type: 'local', latencyMs: 10, testedAt: 123 },
            })
        );

        const store = new ServerSelectionStore();
        const healthMap = store.readServerHealthMapAndClean();

        expect(healthMap).toEqual({
            'srv-valid': { status: 'ok', type: 'local', latencyMs: 13, testedAt: 123 },
        });
        expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY)).toBe(
            JSON.stringify({
                'srv-valid': { status: 'ok', type: 'local', latencyMs: 13, testedAt: 123 },
            })
        );
    });

    it('strips unknown fields from persisted health records during normalization', () => {
        mockLocalStorage.setItem(
            PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY,
            JSON.stringify({
                'srv-1': {
                    status: 'ok',
                    type: 'local',
                    latencyMs: 15,
                    testedAt: 123,
                    debug: 'unexpected',
                },
            })
        );

        const store = new ServerSelectionStore();

        expect(store.readServerHealthMapAndClean()).toEqual({
            'srv-1': { status: 'ok', type: 'local', latencyMs: 15, testedAt: 123 },
        });
        expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY)).toBe(
            JSON.stringify({
                'srv-1': { status: 'ok', type: 'local', latencyMs: 15, testedAt: 123 },
            })
        );
    });

    it('migrates legacy auth_invalid health records to access_denied', () => {
        mockLocalStorage.setItem(
            PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY,
            JSON.stringify({
                'srv-1': { status: 'auth_invalid', type: 'remote', latencyMs: 25, testedAt: 123 },
            })
        );

        const store = new ServerSelectionStore();

        expect(store.readServerHealthMapAndClean()).toEqual({
            'srv-1': { status: 'access_denied', type: 'remote', latencyMs: 25, testedAt: 123 },
        });
        expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY)).toBe(
            JSON.stringify({
                'srv-1': { status: 'access_denied', type: 'remote', latencyMs: 25, testedAt: 123 },
            })
        );
    });

    it('rejects reserved server ids during normalization and rewrites persisted health state', () => {
        mockLocalStorage.setItem(
            PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY,
            '{"__proto__":{"status":"ok","type":"local"},"constructor":{"status":"ok","type":"remote"},"srv-1":{"status":"ok","type":"local"}}'
        );

        const store = new ServerSelectionStore();

        expect(store.readServerHealthMapAndClean()).toEqual({
            'srv-1': { status: 'ok', type: 'local' },
        });
        expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY)).toBe(
            JSON.stringify({
                'srv-1': { status: 'ok', type: 'local' },
            })
        );
    });

    it('does not allow __proto__ payloads to mutate the normalized health map prototype', () => {
        mockLocalStorage.setItem(
            PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY,
            '{"__proto__":{"status":"ok","type":"local"}}'
        );

        const store = new ServerSelectionStore();
        const healthMap = store.readServerHealthMapAndClean();

        expect(healthMap).toEqual({});
        expect(Object.getPrototypeOf(healthMap)).toBeNull();
        expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY)).toBeNull();
    });

    it('writes health records and preserves previous type/latency when details are missing', () => {
        const store = new ServerSelectionStore();

        store.writeServerHealthRecord({
            serverId: 'srv-1',
            status: 'ok',
            details: {
                connection: { relay: false, local: true, protocol: 'https' },
                latency: 42,
            },
            testedAt: 500,
        });

        store.writeServerHealthRecord({
            serverId: 'srv-1',
            status: 'unreachable',
            testedAt: 600,
        });

        expect(store.readServerHealthMapAndClean()).toEqual({
            'srv-1': {
                status: 'unreachable',
                type: 'local',
                protocol: 'https',
                latencyMs: 42,
                testedAt: 600,
            },
        });
    });

    it('uses provider keys dynamically across writes and reads', () => {
        let selectedServerKey = 'selected-a';
        let serverHealthKey = 'health-a';
        const store = new ServerSelectionStore(() => ({ selectedServerKey, serverHealthKey }));

        store.writeSelectedServerId('srv-a');
        expect(mockLocalStorage.getItem('selected-a')).toBe('srv-a');

        selectedServerKey = 'selected-b';
        serverHealthKey = 'health-b';

        expect(store.readSelectedServerIdAndClean()).toBeNull();
        store.writeSelectedServerId('srv-b');
        expect(mockLocalStorage.getItem('selected-b')).toBe('srv-b');
    });

    it('reports blocked preference storage while health stays best effort', () => {
        const store = new ServerSelectionStore();

        const getSpy = jest.spyOn(mockLocalStorage, 'getItem').mockImplementation(() => {
            throw new Error('blocked');
        });
        const setSpy = jest.spyOn(mockLocalStorage, 'setItem').mockImplementation(() => {
            throw new Error('blocked');
        });
        const removeSpy = jest.spyOn(mockLocalStorage, 'removeItem').mockImplementation(() => {
            throw new Error('blocked');
        });

        expect(store.readSelectedServerIdAndClean()).toBeUndefined();
        expect(() => store.readServerHealthMapAndClean()).not.toThrow();
        expect(() => store.writeSelectedServerId('srv-1')).toThrow('could not be verified');
        expect(() => store.writeServerHealthRecord({ serverId: 'srv-1', status: 'ok' })).not.toThrow();
        expect(() => store.clearSelectedServerId()).toThrow('could not be verified');
        expect(() => store.clearServerHealthMap()).not.toThrow();

        getSpy.mockRestore();
        setSpy.mockRestore();
        removeSpy.mockRestore();
    });
});
