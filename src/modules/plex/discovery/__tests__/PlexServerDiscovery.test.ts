/**
 * @fileoverview Unit tests for Plex Server Discovery module.
 * @module modules/plex/discovery/__tests__/PlexServerDiscovery.test
 */

import { PlexServerDiscovery } from '../PlexServerDiscovery';
import {
    PlexDiscoverySelectionSupersededError,
    isPlexDiscoverySelectionSupersededError,
} from '../index';
import { PLEX_DISCOVERY_CONSTANTS } from '../constants';
import type { PlexApiResource } from '../types';
import { PLEX_TOKEN_HEADER } from '../../shared/plexUrl';
import {
    createDeferred,
    expectConsoleError,
    expectConsoleWarn,
    flushPromises,
} from '../../../../__tests__/helpers';
import { mockLocalStorage, installMockLocalStorage } from '../../../../__tests__/mocks/localStorage';
import {
    createMockConnection,
    createMockFetchResponse,
    createMockServer,
    expectDefined,
    mockConfig,
    mockFetchFailure,
    mockFetchJson,
} from './discoveryTestUtils';

// Install mock localStorage
installMockLocalStorage();

describe('PlexServerDiscovery', () => {
    beforeEach(() => {
        mockLocalStorage.clear();
        jest.clearAllMocks();
        jest.useRealTimers();
        (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn();
    });

    describe('discoverServers', () => {
        it('should fetch servers from plex.tv API', async () => {
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://test:32400',
                            protocol: 'https',
                            address: 'test',
                            port: 32400,
                            local: false,
                            relay: false,
                        },
                    ],
                },
            ];
            mockFetchJson(mockServers);
            const discovery = new PlexServerDiscovery(mockConfig);

            const result = await discovery.discoverServers();

            expect(fetch).toHaveBeenCalledWith(
                expect.stringContaining('/resources'),
                expect.objectContaining({
                    method: 'GET',
                    headers: expect.objectContaining({ 'X-Plex-Token': 'mock-token' }),
                })
            );
            expect(result).toHaveLength(1);
            expect(expectDefined(result[0], 'Expected discovered server')).toMatchObject({ id: 'srv1' });
        });

        it('returns defensive copies for discovered and cached server lists', async () => {
            mockFetchJson([
                {
                    clientIdentifier: 'srv1',
                    name: 'Original Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://test:32400',
                            protocol: 'https',
                            address: 'test',
                            port: 32400,
                            local: false,
                            relay: false,
                        },
                    ],
                },
            ]);
            const discovery = new PlexServerDiscovery(mockConfig);

            const discovered = await discovery.discoverServers();
            expect(discovered).toHaveLength(1);
            discovered[0]!.name = 'Mutated Server';
            discovered[0]!.connections[0]!.uri = 'https://mutated:32400';

            const cached = await discovery.discoverServers();
            expect(cached[0]?.name).toBe('Original Server');
            expect(cached[0]?.connections[0]?.uri).toBe('https://test:32400');

            const stored = discovery.getServers();
            stored.pop();
            expect(discovery.getServers()).toHaveLength(1);
        });

        it('should only append token query params for trusted Plex cloud discovery origins', async () => {
            const fetchMock = jest.fn()
                .mockResolvedValueOnce({
                    ok: false,
                    status: 500,
                    headers: { get: () => null },
                    json: async () => [],
                    text: async () => '[]',
                })
                .mockResolvedValueOnce({
                    ok: true,
                    status: 200,
                    headers: { get: () => null },
                    json: async () => [],
                    text: async () => '[]',
                });
            (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;

            const discovery = new PlexServerDiscovery(mockConfig);

            await discovery.discoverServers();

            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(String(fetchMock.mock.calls[0]?.[0])).toContain('https://plex.tv/api/v2/resources');
            expect(String(fetchMock.mock.calls[0]?.[0])).not.toContain('X-Plex-Token=');
            expect(String(fetchMock.mock.calls[1]?.[0])).toContain('https://plex.tv/api/v2/resources');
            expect(String(fetchMock.mock.calls[1]?.[0])).toContain('X-Plex-Token=mock-token');
        });

        it('preserves Plex headers on tokenized discovery variants', async () => {
            const fetchMock = jest.fn()
                .mockResolvedValueOnce({
                    ok: false,
                    status: 500,
                    headers: { get: () => null },
                    json: async () => [],
                    text: async () => '[]',
                })
                .mockResolvedValueOnce({
                    ok: true,
                    status: 200,
                    headers: { get: () => null },
                    json: async () => [],
                    text: async () => '[]',
                });
            (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;

            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();

            expect(fetchMock).toHaveBeenCalledTimes(2);

            for (const [, init] of fetchMock.mock.calls as Array<[string, RequestInit]>) {
                expect(init).toEqual(
                    expect.objectContaining({
                        method: 'GET',
                        headers: expect.objectContaining({
                            Accept: 'application/json',
                            'X-Plex-Token': 'mock-token',
                            'X-Plex-Client-Identifier': 'mock-client-id',
                        }),
                    })
                );
            }
        });

        it('should parse server connections correctly', async () => {
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'http://test:32400',
                            protocol: 'http',
                            address: 'test',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];
            mockFetchJson(mockServers);
            const discovery = new PlexServerDiscovery(mockConfig);

            const result = await discovery.discoverServers();

            const server = expectDefined(result[0], 'Expected parsed server');
            const connection = expectDefined(server.connections[0], 'Expected parsed connection');
            expect(connection.uri).toBe('http://test:32400');
            expect(connection.local).toBe(true);
        });

        it('should handle empty server list', async () => {
            mockFetchJson([]);
            const discovery = new PlexServerDiscovery(mockConfig);

            const result = await discovery.discoverServers();

            expect(result).toEqual([]);
        });

        it('should handle network errors gracefully', async () => {
            expectConsoleError('Plex service error: 500');
            jest.useFakeTimers();
            try {
                mockFetchJson({ error: 'Server Error' }, 500);
                const discovery = new PlexServerDiscovery(mockConfig);
                const promise = discovery.discoverServers();
                const rejection = expect(promise).rejects.toThrow();

                await jest.advanceTimersByTimeAsync(PLEX_DISCOVERY_CONSTANTS.DISCOVERY_RETRY_BACKOFF_MS);

                await rejection;
            } finally {
                jest.useRealTimers();
            }
        });

        it('preserves sanitized network causes when discovery wraps unknown failures', async () => {
            expectConsoleError('Network error X-Plex-Token=REDACTED');
            const cause = new Error('Network error X-Plex-Token=super-secret');
            cause.stack = 'Error: Network error X-Plex-Token=super-secret\n    at discoverServers';
            mockFetchFailure(cause);
            const discovery = new PlexServerDiscovery(mockConfig);

            await expect(discovery.discoverServers()).rejects.toMatchObject({
                code: 'SERVER_UNREACHABLE',
                cause: {
                    name: 'Error',
                    message: 'Network error X-Plex-Token=REDACTED',
                    stack: 'Error: Network error X-Plex-Token=REDACTED\n    at discoverServers',
                },
            });
        });

        it('should filter for server capability only', async () => {
            const mockResources = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Server',
                    provides: 'server',
                    connections: [],
                    sourceTitle: 'user',
                    ownerId: 'owner',
                    owned: true,
                },
                {
                    clientIdentifier: 'player1',
                    name: 'Player',
                    provides: 'player',
                    connections: [],
                    sourceTitle: 'user',
                    ownerId: 'owner',
                    owned: true,
                },
            ];
            mockFetchJson(mockResources);
            const discovery = new PlexServerDiscovery(mockConfig);

            const result = await discovery.discoverServers();

            expect(result).toHaveLength(1);
            expect(expectDefined(result[0], 'Expected server resource')).toMatchObject({ id: 'srv1' });
        });

        it('should share concurrent discovery work while returning defensive result snapshots', async () => {
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [],
                },
            ];
            mockFetchJson(mockServers);
            const discovery = new PlexServerDiscovery(mockConfig);

            // Start two discoveries concurrently
            const promise1 = discovery.discoverServers();
            const promise2 = discovery.discoverServers();

            const result1 = await promise1;
            const result2 = await promise2;

            expect(result1).toEqual(result2);
            expect(result1).not.toBe(result2);
            expect(fetch).toHaveBeenCalledTimes(1);
        });

        it('lets one caller cancel its wait without canceling shared discovery for other callers', async () => {
            const resourcesDeferred = createDeferred<unknown[]>();
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockImplementation(
                (_url: string, options: RequestInit) => {
                    options.signal?.addEventListener('abort', () => {
                        resourcesDeferred.reject(new DOMException('The operation was aborted', 'AbortError'));
                    });
                    return resourcesDeferred.promise.then((body) => createMockFetchResponse(body));
                }
            );
            const discovery = new PlexServerDiscovery(mockConfig);
            const controller = new AbortController();

            const cancelableWait = discovery.discoverServers({ signal: controller.signal });
            const sharedWait = discovery.discoverServers();

            controller.abort(new DOMException('caller canceled', 'AbortError'));
            await expect(cancelableWait).rejects.toMatchObject({ name: 'AbortError' });

            resourcesDeferred.resolve([
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [],
                },
            ]);
            await flushPromises();

            await expect(sharedWait).resolves.toEqual([
                expect.objectContaining({ id: 'srv1', name: 'Test Server' }),
            ]);
            expect(fetch).toHaveBeenCalledTimes(1);
        });

        it('aborts the underlying discovery request when every active waiter cancels', async () => {
            const abortReason = new DOMException('screen hidden', 'AbortError');
            const fetchSignals: AbortSignal[] = [];
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn()
                .mockImplementationOnce((_url: string, options: RequestInit) => {
                    const fetchSignal = expectDefined<AbortSignal>(
                        options.signal ?? null,
                        'Expected discovery fetch signal'
                    );
                    fetchSignals.push(fetchSignal);
                    return new Promise<Response>((_resolve, reject) => {
                        fetchSignal.addEventListener(
                            'abort',
                            () => reject(fetchSignal.reason ?? new DOMException('Aborted', 'AbortError')),
                            { once: true }
                        );
                    });
                })
                .mockResolvedValueOnce(createMockFetchResponse([
                    {
                        clientIdentifier: 'srv1',
                        name: 'Test Server',
                        sourceTitle: 'testuser',
                        ownerId: 'owner1',
                        owned: true,
                        provides: 'server',
                        connections: [],
                    },
                ]));
            const discovery = new PlexServerDiscovery(mockConfig);
            const controller = new AbortController();

            const cancelableWait = discovery.discoverServers({ signal: controller.signal });
            await flushPromises();

            controller.abort(abortReason);
            const rediscoveryWait = discovery.discoverServers();

            await expect(cancelableWait).rejects.toBe(abortReason);
            const observedFetchSignal = expectDefined<AbortSignal>(
                fetchSignals[0],
                'Expected discovery fetch signal'
            );
            expect(observedFetchSignal.aborted).toBe(true);
            expect(observedFetchSignal.reason).toBe(abortReason);

            await expect(rediscoveryWait).resolves.toEqual([
                expect.objectContaining({ id: 'srv1', name: 'Test Server' }),
            ]);
            expect(fetch).toHaveBeenCalledTimes(2);
        });

        it('keeps shared discovery alive when initialize is still waiting after a caller cancels', async () => {
            const resourcesDeferred = createDeferred<unknown[]>();
            const abortReason = new DOMException('screen hidden', 'AbortError');
            let fetchSignal: AbortSignal | null = null;
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockImplementation(
                (_url: string, options: RequestInit) => {
                    fetchSignal = options.signal ?? null;
                    return new Promise((resolve, reject) => {
                        fetchSignal?.addEventListener(
                            'abort',
                            () => reject(fetchSignal?.reason ?? new DOMException('Aborted', 'AbortError')),
                            { once: true }
                        );
                        resourcesDeferred.promise.then(
                            (body) => resolve(createMockFetchResponse(body)),
                            reject
                        );
                    });
                }
            );
            const discovery = new PlexServerDiscovery(mockConfig);
            const controller = new AbortController();

            const cancelableWait = discovery.discoverServers({ signal: controller.signal });
            await flushPromises();
            const initializeWait = discovery.initialize();

            controller.abort(abortReason);

            await expect(cancelableWait).rejects.toBe(abortReason);
            const observedFetchSignal = expectDefined<AbortSignal>(
                fetchSignal,
                'Expected discovery fetch signal'
            );
            expect(observedFetchSignal.aborted).toBe(false);

            resourcesDeferred.resolve([
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [],
                },
            ]);

            await expect(initializeWait).resolves.toEqual({ kind: 'skipped_no_saved_server' });
            expect(fetch).toHaveBeenCalledTimes(1);
        });

        it('lets discover callers join a cache-miss discovery started by initialize', async () => {
            const resourcesDeferred = createDeferred<unknown[]>();
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockImplementation(
                () => resourcesDeferred.promise.then((body) => createMockFetchResponse(body))
            );
            const discovery = new PlexServerDiscovery(mockConfig);

            const initializeWait = discovery.initialize();
            await flushPromises();
            const discoverWait = discovery.discoverServers();

            resourcesDeferred.resolve([
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [],
                },
            ]);

            await expect(initializeWait).resolves.toEqual({ kind: 'skipped_no_saved_server' });
            await expect(discoverWait).resolves.toEqual([
                expect.objectContaining({ id: 'srv1', name: 'Test Server' }),
            ]);
            expect(fetch).toHaveBeenCalledTimes(1);
        });

        it('should ignore stale in-flight discovery results after storage key switch', async () => {
            const firstResources = [
                {
                    clientIdentifier: 'srv-stale',
                    name: 'Stale Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://stale:32400',
                            protocol: 'https',
                            address: 'stale',
                            port: 32400,
                            local: false,
                            relay: false,
                        },
                    ],
                },
            ];
            const secondResources = [
                {
                    clientIdentifier: 'srv-fresh',
                    name: 'Fresh Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://fresh:32400',
                            protocol: 'https',
                            address: 'fresh',
                            port: 32400,
                            local: false,
                            relay: false,
                        },
                    ],
                },
            ];

            const pendingFirstFetch: { resolve?: (value: unknown) => void } = {};
            const firstFetchPromise = new Promise((resolve) => {
                pendingFirstFetch.resolve = resolve;
            });

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn()
                .mockImplementationOnce(() => firstFetchPromise)
                .mockResolvedValueOnce({
                    ok: true,
                    status: 200,
                    headers: { get: () => null },
                    json: async () => secondResources,
                    text: async () => JSON.stringify(secondResources),
                });

            const discovery = new PlexServerDiscovery(mockConfig);

            const staleDiscovery = discovery.discoverServers();
            discovery.setStorageKeys('lineup_selected_server_alt', 'lineup_server_health_alt');
            const freshDiscovery = discovery.discoverServers();

            const freshResult = await freshDiscovery;
            expect(expectDefined(freshResult[0], 'Expected fresh discovery result')).toMatchObject({
                id: 'srv-fresh',
            });

            expectDefined(pendingFirstFetch.resolve, 'Expected first discovery fetch resolver')(
                createMockFetchResponse(firstResources)
            );

            const staleResult = await staleDiscovery;
            expect(expectDefined(staleResult[0], 'Expected stale discovery to preserve fresh cache')).toMatchObject({
                id: 'srv-fresh',
            });
            expect(expectDefined(discovery.getServers()[0], 'Expected cached server after stale completion')).toMatchObject({
                id: 'srv-fresh',
            });
            expect(fetch).toHaveBeenCalledTimes(2);
        });

        it('classifies malformed discovery payloads as PARSE_ERROR without retrying', async () => {
            expectConsoleError('Failed to parse server discovery response');
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                headers: { get: () => 'text/plain' },
                json: async () => {
                    throw new SyntaxError('Unexpected token');
                },
                text: async () => 'not-a-json-or-xml-payload',
            });

            const discovery = new PlexServerDiscovery(mockConfig);
            await expect(discovery.discoverServers()).rejects.toMatchObject({
                code: 'PARSE_ERROR',
            });
            expect(fetch).toHaveBeenCalledTimes(1);
        });

        it('rejects malformed response contracts instead of treating them as empty discovery results', async () => {
            expectConsoleError('Expected Response with text method for server discovery response');
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                json: async () => [],
            });

            const discovery = new PlexServerDiscovery(mockConfig);

            await expect(discovery.discoverServers()).rejects.toMatchObject({
                code: 'PARSE_ERROR',
                message: 'Expected Response with text method for server discovery response',
            });
            expect(fetch).toHaveBeenCalledTimes(1);
        });
    });

    describe('testConnection', () => {
        it('should return latency for working connection', async () => {
            mockFetchJson({ machineIdentifier: 'test' });
            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer();
            const mockConnection = createMockConnection();

            const lat = await discovery.testConnection(mockServer, mockConnection);

            expect(typeof lat).toBe('number');
            expect(lat).toBeGreaterThanOrEqual(0);
        });

        it('should return null for failed connection', async () => {
            mockFetchJson({ error: 'failed' }, 502);
            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer();
            const mockConnection = createMockConnection();

            const lat = await discovery.testConnection(mockServer, mockConnection);

            expect(lat).toBeNull();
        });

        it('should classify 401 as auth_required', async () => {
            mockFetchJson({ error: 'unauthorized' }, 401);
            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer();
            const mockConnection = createMockConnection();

            const result = await discovery.testConnection(mockServer, mockConnection);

            expect(result).toBe('auth_required');
        });

        it('should classify 403 as access_denied', async () => {
            mockFetchJson({ error: 'forbidden' }, 403);
            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer();
            const mockConnection = createMockConnection();

            const result = await discovery.testConnection(mockServer, mockConnection);

            expect(result).toBe('access_denied');
        });

        it('rethrows caller abort reasons during connection tests', async () => {
            const controller = new AbortController();
            const abortReason = new DOMException('caller cancelled probe', 'AbortError');
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockImplementation(
                (_url: string, options: RequestInit) => new Promise((_resolve, reject) => {
                    const signal = options.signal as AbortSignal | undefined;
                    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
                })
            );
            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer();
            const mockConnection = createMockConnection();

            const request = discovery.testConnection(mockServer, mockConnection, { signal: controller.signal });
            controller.abort(abortReason);

            await expect(request).rejects.toBe(abortReason);
        });

        it('does not convert non-abort probe failures into caller cancellation', async () => {
            const controller = new AbortController();
            const abortReason = new DOMException('caller cancelled after network failure', 'AbortError');
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockImplementation(() => {
                controller.abort(abortReason);
                throw new Error('socket closed');
            });
            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer();
            const mockConnection = createMockConnection();

            await expect(discovery.testConnection(
                mockServer,
                mockConnection,
                { signal: controller.signal }
            )).resolves.toBeNull();
        });

        it('does not convert probe timeouts into caller cancellation when the caller aborts later', async () => {
            jest.useFakeTimers();
            try {
                const controller = new AbortController();
                const abortReason = new DOMException('caller cancelled after timeout', 'AbortError');
                (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockImplementation(
                    (_url: string, options: RequestInit) => new Promise((_resolve, reject) => {
                        const signal = options.signal as AbortSignal | undefined;
                        signal?.addEventListener('abort', () => {
                            controller.abort(abortReason);
                            reject(new DOMException('probe timeout', 'AbortError'));
                        }, { once: true });
                    })
                );
                const discovery = new PlexServerDiscovery(mockConfig);
                const mockServer = createMockServer();
                const mockConnection = createMockConnection();

                const request = discovery.testConnection(
                    mockServer,
                    mockConnection,
                    { signal: controller.signal }
                );
                jest.advanceTimersByTime(PLEX_DISCOVERY_CONSTANTS.CONNECTION_TEST_TIMEOUT_MS);
                await flushPromises();

                await expect(request).resolves.toBeNull();
            } finally {
                jest.useRealTimers();
            }
        });

        it('should timeout after the configured timeout', async () => {
            jest.useFakeTimers();
            try {
                // Mock fetch that never resolves until aborted
                (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockImplementation((_url: string, options: RequestInit) => {
                    return new Promise((_resolve, reject) => {
                        if (options.signal) {
                            options.signal.addEventListener('abort', () => {
                                reject(new DOMException('The operation was aborted', 'AbortError'));
                            });
                        }
                    });
                });

                const discovery = new PlexServerDiscovery(mockConfig);
                const mockServer = createMockServer();
                const mockConnection = createMockConnection();

                const promise = discovery.testConnection(mockServer, mockConnection);

                // Advance timers past the configured timeout
                await jest.advanceTimersByTimeAsync(PLEX_DISCOVERY_CONSTANTS.CONNECTION_TEST_TIMEOUT_MS + 100);

                const lat = await promise;

                // AbortController should have aborted the request
                expect(lat).toBeNull();
            } finally {
                jest.useRealTimers();
            }
        });

        it('should call identity endpoint', async () => {
            mockFetchJson({ machineIdentifier: 'test' });
            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer();
            const mockConnection = createMockConnection({ uri: 'https://myserver:32400' });

            await discovery.testConnection(mockServer, mockConnection);

            expect(fetch).toHaveBeenCalledWith(
                'https://myserver:32400/identity',
                expect.any(Object)
            );
        });
    });

    describe('findFastestConnection', () => {
        it('should prefer local over remote connections', async () => {
            const fetchMock = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({ machineIdentifier: 'test' }),
            });
            (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;

            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer({
                connections: [
                    createMockConnection({ uri: 'https://remote:32400', local: false }),
                    createMockConnection({ uri: 'https://local:32400', local: true }),
                ],
            });

            const result = await discovery.findFastestConnection(mockServer);

            expect(expectDefined(result.connection, 'Expected local connection')).toMatchObject({
                uri: 'https://local:32400',
            });
        });

        it('should prefer remote over relay connections', async () => {
            const fetchMock = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({ machineIdentifier: 'test' }),
            });
            (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;

            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer({
                connections: [
                    createMockConnection({ uri: 'https://relay:32400', relay: true, local: false }),
                    createMockConnection({ uri: 'https://remote:32400', relay: false, local: false }),
                ],
            });

            const result = await discovery.findFastestConnection(mockServer);

            expect(expectDefined(result.connection, 'Expected remote connection')).toMatchObject({
                uri: 'https://remote:32400',
            });
        });

        it('should fall back to relay when others fail', async () => {
            const fetchMock = jest.fn().mockImplementation((url: string) => {
                if (url.includes('local')) {
                    return Promise.reject(new Error('Connection failed'));
                }
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    json: async () => ({ machineIdentifier: 'test' }),
                });
            });
            (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;

            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer({
                connections: [
                    createMockConnection({ uri: 'https://local:32400', local: true, relay: false }),
                    createMockConnection({ uri: 'https://relay:32400', local: false, relay: true }),
                ],
            });

            const result = await discovery.findFastestConnection(mockServer);

            expect(expectDefined(result.connection, 'Expected relay connection')).toMatchObject({
                uri: 'https://relay:32400',
            });
        });

        it('should return null when all connections fail', async () => {
            expectConsoleWarn([
                'No working connections found',
                expect.objectContaining({
                    serverId: 'srv1',
                    authRequired: false,
                    httpsCount: 2,
                    httpCount: 0,
                }),
            ]);
            mockFetchFailure(new Error('Connection failed'));
            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer({
                connections: [
                    createMockConnection({ uri: 'https://a:32400' }),
                    createMockConnection({ uri: 'https://b:32400' }),
                ],
            });

            const result = await discovery.findFastestConnection(mockServer);

            expect(result.connection).toBeNull();
        });

        it('tracks access_denied as the most severe auth state when probes mix 401 and 403', async () => {
            expectConsoleWarn([
                'No working connections found',
                expect.objectContaining({
                    serverId: 'srv1',
                    authRequired: true,
                    httpsCount: 2,
                    httpCount: 0,
                }),
            ]);
            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer({
                connections: [
                    createMockConnection({ uri: 'https://one:32400', local: true, relay: false }),
                    createMockConnection({ uri: 'https://two:32400', local: false, relay: false }),
                ],
            });
            jest.spyOn(discovery, 'testConnection')
                .mockResolvedValueOnce('auth_required')
                .mockResolvedValueOnce('access_denied');

            const result = await discovery.findFastestConnection(mockServer);

            expect(result.connection).toBeNull();
            expect(result.authRequired).toBe(true);
            expect(result.authState).toBe('access_denied');
        });

        it('keeps authRequired false when probes only return access_denied', async () => {
            expectConsoleWarn([
                'No working connections found',
                expect.objectContaining({
                    serverId: 'srv1',
                    authRequired: false,
                    httpsCount: 2,
                    httpCount: 0,
                }),
            ]);
            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer({
                connections: [
                    createMockConnection({ uri: 'https://one:32400', local: true, relay: false }),
                    createMockConnection({ uri: 'https://two:32400', local: false, relay: false }),
                ],
            });

            jest.spyOn(discovery, 'testConnection')
                .mockResolvedValueOnce('access_denied')
                .mockResolvedValueOnce('access_denied');

            const result = await discovery.findFastestConnection(mockServer);

            expect(result.connection).toBeNull();
            expect(result.authRequired).toBe(false);
            expect(result.authState).toBe('access_denied');
        });

        it('keeps authRequired false when local HTTP fallback succeeds after an access_denied HTTPS-upgrade probe', async () => {
            expectConsoleWarn([
                'Selected HTTP connection (last resort)',
                expect.objectContaining({
                    local: true,
                    relay: false,
                }),
            ]);
            const discovery = new PlexServerDiscovery(mockConfig);
            const localHttpConnection = createMockConnection({
                uri: 'http://local-http:32400',
                protocol: 'http',
                local: true,
                relay: false,
            });
            const mockServer = createMockServer({
                connections: [localHttpConnection],
            });

            const testConnectionSpy = jest.spyOn(discovery, 'testConnection')
                .mockResolvedValueOnce('access_denied')
                .mockResolvedValueOnce(42);

            const result = await discovery.findFastestConnection(mockServer);

            expect(testConnectionSpy.mock.calls[0]?.[0]).toBe(mockServer);
            expect(testConnectionSpy.mock.calls[0]?.[1]).toEqual(
                expect.objectContaining({
                    uri: 'https://local-http:32400',
                    protocol: 'https',
                    local: true,
                    relay: false,
                })
            );
            expect(testConnectionSpy.mock.calls[1]?.[0]).toBe(mockServer);
            expect(testConnectionSpy.mock.calls[1]?.[1]).toBe(localHttpConnection);
            expect(result.connection).toEqual(
                expect.objectContaining({
                    uri: 'http://local-http:32400',
                    protocol: 'http',
                    local: true,
                    relay: false,
                    latencyMs: 42,
                })
            );
            expect(result.authRequired).toBe(false);
            expect(result.authState).toBe('access_denied');
        });

        it('warns once when no working connections are found', async () => {
            expectConsoleWarn([
                'No working connections found',
                expect.objectContaining({
                    serverId: 'srv1',
                    authRequired: false,
                    httpsCount: 1,
                    httpCount: 1,
                }),
            ]);
            mockFetchFailure(new Error('Connection failed'));
            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer({
                connections: [
                    createMockConnection({ uri: 'https://a:32400', protocol: 'https' }),
                    createMockConnection({ uri: 'http://b:32400', protocol: 'http' }),
                ],
            });

            const result = await discovery.findFastestConnection(mockServer);

            expect(result.connection).toBeNull();
        });

        it('warns when HTTP is selected as last resort', async () => {
            expectConsoleWarn([
                'Selected HTTP connection (last resort)',
                expect.objectContaining({
                    local: true,
                    relay: false,
                }),
            ]);
            const fetchMock = jest.fn().mockImplementation((url: string) => {
                if (url.startsWith('https://')) {
                    return Promise.reject(new Error('HTTPS failed'));
                }
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    json: async () => ({ machineIdentifier: 'test' }),
                });
            });
            (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;

            const discovery = new PlexServerDiscovery(mockConfig);
            const mockServer = createMockServer({
                connections: [
                    createMockConnection({
                        uri: 'http://local-http:32400',
                        protocol: 'http',
                        local: true,
                        relay: false,
                    }),
                ],
            });

            const result = await discovery.findFastestConnection(mockServer);

            expect(expectDefined(result.connection, 'Expected HTTP fallback connection')).toMatchObject({
                protocol: 'http',
            });
        });
    });

    describe('selectServer', () => {
        it('should persist selection to localStorage', async () => {
            // First, mock discoverServers
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://test:32400',
                            protocol: 'https',
                            address: 'test',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];

            const fetchMock = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });
            (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;

            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();

            // Now mock connection test
            fetchMock.mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({ machineIdentifier: 'srv1' }),
            });

            await discovery.selectServer('srv1');

            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBe('srv1');
        });

        it('persists server health record after successful selection', async () => {
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://test:32400',
                            protocol: 'https',
                            address: 'test',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];

            const fetchMock = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => mockServers,
                headers: { get: () => null },
                text: async () => JSON.stringify(mockServers),
            });
            (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;

            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();

            fetchMock.mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({ machineIdentifier: 'srv1' }),
                headers: { get: () => null },
                text: async () => JSON.stringify({ machineIdentifier: 'srv1' }),
            });

            await discovery.selectServer('srv1');

            const rawHealth = mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY);
            expect(rawHealth).toBeTruthy();
            const parsed = rawHealth ? JSON.parse(rawHealth) : {};
            expect(parsed['srv1']).toEqual(
                expect.objectContaining({
                    status: 'ok',
                    type: 'local',
                })
            );
        });

        it('should emit serverChange event', async () => {
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://test:32400',
                            protocol: 'https',
                            address: 'test',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });

            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();

            // Now mock connection test
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({ machineIdentifier: 'srv1' }),
            });

            const handler = jest.fn();
            discovery.on('serverChange', handler);

            await discovery.selectServer('srv1');

            expect(handler).toHaveBeenCalledTimes(1);
            expect(handler).toHaveBeenCalledWith(expect.objectContaining({ id: 'srv1' }));
            expect(handler.mock.calls[0]?.[0]).not.toHaveProperty('accessToken');
        });

        it('should emit connectionChange event', async () => {
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://test:32400',
                            protocol: 'https',
                            address: 'test',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });

            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();

            // Now mock connection test
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({ machineIdentifier: 'srv1' }),
            });

            const handler = jest.fn();
            discovery.on('connectionChange', handler);

            await discovery.selectServer('srv1');

            expect(handler).toHaveBeenCalledTimes(1);
            expect(handler).toHaveBeenCalledWith(expect.any(String));
        });

        it('returns server_not_found for unknown server ID', async () => {
            mockFetchJson([]);
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();

            const result = await discovery.selectServer('unknown');

            expect(result).toEqual({ kind: 'server_not_found' });
        });

        it('preserves the previous successful selection when a later switch attempt fails', async () => {
            expectConsoleWarn('No working connections found');
            const discovery = new PlexServerDiscovery(mockConfig);

            mockFetchJson([
                {
                    clientIdentifier: 'srv1',
                    name: 'Server One',
                    sourceTitle: 'user',
                    ownerId: 'owner',
                    owned: true,
                    provides: 'server',
                    connections: [createMockConnection({ uri: 'https://srv1:32400', address: 'srv1' })],
                },
                {
                    clientIdentifier: 'srv2',
                    name: 'Server Two',
                    sourceTitle: 'user',
                    ownerId: 'owner',
                    owned: true,
                    provides: 'server',
                    connections: [createMockConnection({ uri: 'https://srv2:32400', address: 'srv2' })],
                },
            ]);

            await discovery.discoverServers();

            jest.spyOn(discovery, 'testConnection').mockImplementation(async (server) =>
                server.id === 'srv1' ? 1 : null
            );

            await expect(discovery.selectServer('srv1')).resolves.toMatchObject({ kind: 'selected' });
            await expect(discovery.selectServer('srv2')).resolves.toEqual({
                kind: 'connection_unavailable',
                reason: 'unreachable',
            });

            expect(discovery.getSelectedServer()?.id).toBe('srv1');
            expect(discovery.getServerUri()).toBe('https://srv1:32400');
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBe('srv1');
        });

        it('returns defensive copies for selected server and connection getters', async () => {
            const discovery = new PlexServerDiscovery(mockConfig);
            mockFetchJson([
                {
                    clientIdentifier: 'srv1',
                    name: 'Server One',
                    sourceTitle: 'user',
                    ownerId: 'owner',
                    owned: true,
                    provides: 'server',
                    connections: [
                        createMockConnection({ uri: 'https://srv1:32400', address: 'srv1' }),
                        createMockConnection({
                            uri: 'https://relay:32400',
                            address: 'relay',
                            relay: true,
                        }),
                    ],
                },
            ]);
            await discovery.discoverServers();
            jest.spyOn(discovery, 'testConnection').mockResolvedValue(1);

            await expect(discovery.selectServer('srv1')).resolves.toMatchObject({ kind: 'selected' });

            const selectedServer = expectDefined(discovery.getSelectedServer(), 'Expected selected server');
            const selectedConnection = expectDefined(discovery.getSelectedConnection(), 'Expected selected connection');
            const httpsConnection = expectDefined(discovery.getHttpsConnection(), 'Expected HTTPS connection');
            const relayConnection = expectDefined(discovery.getRelayConnection(), 'Expected relay connection');

            selectedServer.name = 'Mutated Server';
            selectedServer.connections[0]!.uri = 'https://mutated-server:32400';
            selectedConnection.uri = 'https://mutated-selected:32400';
            httpsConnection.uri = 'https://mutated-https:32400';
            relayConnection.uri = 'https://mutated-relay:32400';

            expect(discovery.getSelectedServer()?.name).toBe('Server One');
            expect(discovery.getSelectedServer()?.connections[0]?.uri).toBe('https://srv1:32400');
            expect(discovery.getSelectedConnection()?.uri).toBe('https://srv1:32400');
            expect(discovery.getHttpsConnection()?.uri).toBe('https://srv1:32400');
            expect(discovery.getRelayConnection()?.uri).toBe('https://relay:32400');
        });

        it('restores the previous selected-server snapshot and discovery storage key after a provisional switch', async () => {
            const discovery = new PlexServerDiscovery(mockConfig);

            mockFetchJson([
                {
                    clientIdentifier: 'srv1',
                    name: 'Server One',
                    sourceTitle: 'user',
                    ownerId: 'owner',
                    owned: true,
                    provides: 'server',
                    connections: [createMockConnection({ uri: 'https://srv1:32400', address: 'srv1' })],
                },
                {
                    clientIdentifier: 'srv2',
                    name: 'Server Two',
                    sourceTitle: 'user',
                    ownerId: 'owner',
                    owned: true,
                    provides: 'server',
                    connections: [createMockConnection({ uri: 'https://srv2:32400', address: 'srv2' })],
                },
            ]);

            await discovery.discoverServers();

            jest.spyOn(discovery, 'testConnection').mockResolvedValue(1);

            await discovery.selectServer('srv1');
            const snapshot = discovery.captureSelectedServerSnapshot();

            await discovery.selectServer('srv2');
            expect(discovery.getSelectedServer()?.id).toBe('srv2');
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBe('srv2');

            const firstRestorationReceipt = discovery.restoreSelectedServerSnapshot(snapshot);

            expect(discovery.getSelectedServer()?.id).toBe('srv1');
            expect(discovery.getServerUri()).toBe('https://srv1:32400');
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBe('srv1');

            await discovery.selectServer('srv2');
            const retryRestorationReceipt = discovery.restoreSelectedServerSnapshot(snapshot);

            expect(retryRestorationReceipt).not.toBe(firstRestorationReceipt);
            expect(discovery.getSelectionReceiptSignal(firstRestorationReceipt).aborted).toBe(true);
            expect(discovery.getSelectionReceiptSignal(retryRestorationReceipt).aborted).toBe(false);
            expect(() => discovery.assertSelectionReceiptCurrent(retryRestorationReceipt)).not.toThrow();
            expect(discovery.getSelectedServer()?.id).toBe('srv1');
        });

        it('clears the discovery selected-server storage key when restoring an empty snapshot', async () => {
            const discovery = new PlexServerDiscovery(mockConfig);

            mockFetchJson([
                {
                    clientIdentifier: 'srv1',
                    name: 'Server One',
                    sourceTitle: 'user',
                    ownerId: 'owner',
                    owned: true,
                    provides: 'server',
                    connections: [createMockConnection({ uri: 'https://srv1:32400', address: 'srv1' })],
                },
            ]);

            await discovery.discoverServers();
            const emptySnapshot = discovery.captureSelectedServerSnapshot();

            jest.spyOn(discovery, 'testConnection').mockResolvedValue(1);

            await discovery.selectServer('srv1');
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBe('srv1');

            discovery.restoreSelectedServerSnapshot(emptySnapshot);

            expect(discovery.getSelectedServer()).toBeNull();
            expect(discovery.getSelectedConnection()).toBeNull();
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBeNull();
        });

        it('captures the selected-server storage snapshot without cleaning persisted state', () => {
            const discovery = new PlexServerDiscovery(mockConfig);
            mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY, '  srv1  ');

            const snapshot = discovery.captureSelectedServerSnapshot();

            expect(snapshot.storedServerId).toBe('srv1');
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBe('  srv1  ');
        });
    });

    describe('initialization', () => {
        it('should restore selected server from localStorage', async () => {
            mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY, 'srv1');

            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://test:32400',
                            protocol: 'https',
                            address: 'test',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });

            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.initialize();

            expect(expectDefined(discovery.getSelectedServer(), 'Expected restored selected server')).toMatchObject({
                id: 'srv1',
            });
        });

        it('returns selection_failed and clears stale saved server id when restore target no longer exists', async () => {
            mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY, 'missing-srv');

            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://test:32400',
                            protocol: 'https',
                            address: 'test',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                headers: { get: () => null },
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });

            const discovery = new PlexServerDiscovery(mockConfig);

            await expect(discovery.initialize()).resolves.toEqual({
                kind: 'selection_failed',
                serverId: 'missing-srv',
                reason: 'server_not_found',
            });
            expect(discovery.getSelectedServer()).toBeNull();
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBeNull();
        });

        it('returns selection_failed when a saved server id exists but discovery returns no servers', async () => {
            mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY, 'missing-srv');
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                headers: { get: () => null },
                json: async () => [],
                text: async () => '[]',
            });

            const discovery = new PlexServerDiscovery(mockConfig);

            await expect(discovery.initialize()).resolves.toEqual({
                kind: 'selection_failed',
                serverId: 'missing-srv',
                reason: 'server_not_found',
            });
            expect(discovery.getSelectedServer()).toBeNull();
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBeNull();
        });

        it('returns selection_failed when saved server restore has no usable connection', async () => {
            expectConsoleWarn('No working connections found');
            mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY, 'srv1');

            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://test:32400',
                            protocol: 'https',
                            address: 'test',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                headers: { get: () => null },
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });

            const discovery = new PlexServerDiscovery(mockConfig);
            jest.spyOn(discovery, 'testConnection').mockResolvedValue(null);

            await expect(discovery.initialize()).resolves.toEqual({
                kind: 'selection_failed',
                serverId: 'srv1',
                reason: 'unreachable',
            });
            expect(discovery.getSelectedServer()).toBeNull();
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBe('srv1');
        });

        it('aborts initialize restore before stale selected-state side effects are written', async () => {
            mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY, 'srv1');

            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://test:32400',
                            protocol: 'https',
                            address: 'test',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                headers: { get: () => null },
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });

            const discovery = new PlexServerDiscovery(mockConfig);
            const controller = new AbortController();
            const abortReason = new DOMException('startup cancelled during restore', 'AbortError');
            const serverChanges: Array<unknown> = [];
            const connectionChanges: Array<unknown> = [];
            discovery.on('serverChange', (server) => {
                serverChanges.push(server);
            });
            discovery.on('connectionChange', (uri) => {
                connectionChanges.push(uri);
            });
            jest.spyOn(discovery, 'testConnection').mockImplementation(async () => {
                controller.abort(abortReason);
                return 1;
            });

            await expect(discovery.initialize({ signal: controller.signal })).rejects.toBe(abortReason);

            expect(discovery.getSelectedServer()).toBeNull();
            expect(discovery.getSelectedConnection()).toBeNull();
            expect(serverChanges).toEqual([]);
            expect(connectionChanges).toEqual([]);
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBe('srv1');
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY)).toBeNull();
        });

        it('does not revert to a stale pending server id on subsequent initialize after selecting a new server', async () => {
            mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY, 'srvA');

            const mockServers = [
                {
                    clientIdentifier: 'srvA',
                    name: 'A',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://a:32400',
                            protocol: 'https',
                            address: 'a',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
                {
                    clientIdentifier: 'srvB',
                    name: 'B',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://b:32400',
                            protocol: 'https',
                            address: 'b',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                headers: { get: () => null },
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });

            const discovery = new PlexServerDiscovery(mockConfig);
            const probeSpy = jest.spyOn(discovery, 'testConnection').mockResolvedValue(1);

            const connectionChanges: Array<string | null> = [];
            discovery.on('connectionChange', (uri) => {
                connectionChanges.push(uri);
            });

            await discovery.initialize();
            expect(discovery.getSelectedServer()?.id).toBe('srvA');

            await discovery.selectServer('srvB');
            expect(discovery.getSelectedServer()?.id).toBe('srvB');
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBe('srvB');

            await discovery.initialize();

            expect(discovery.getSelectedServer()?.id).toBe('srvB');
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBe('srvB');
            expect(probeSpy).toHaveBeenCalledTimes(2);
            expect(connectionChanges).toHaveLength(2);
        });

        it('should re-test connection on restore', async () => {
            mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY, 'srv1');

            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://test:32400',
                            protocol: 'https',
                            address: 'test',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];

            const fetchMock = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });
            (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;

            const discovery = new PlexServerDiscovery(mockConfig);
            const testSpy = jest.spyOn(discovery, 'testConnection');

            await discovery.initialize();

            expect(testSpy).toHaveBeenCalled();
        });

        it('re-tests the saved server after discovery cache expiry so the selected connection can change', async () => {
            mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY, 'srv1');

            const initialServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://old-host:32400',
                            protocol: 'https',
                            address: 'old-host',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];
            const refreshedServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://new-host:32400',
                            protocol: 'https',
                            address: 'new-host',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];

            const fetchMock = jest
                .fn()
                .mockResolvedValueOnce({
                    ok: true,
                    status: 200,
                    headers: { get: () => null },
                    json: async () => initialServers,
                    text: async () => JSON.stringify(initialServers),
                })
                .mockResolvedValueOnce({
                    ok: true,
                    status: 200,
                    headers: { get: () => null },
                    json: async () => refreshedServers,
                    text: async () => JSON.stringify(refreshedServers),
                });
            (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;

            const discovery = new PlexServerDiscovery(mockConfig);
            const probeSpy = jest.spyOn(discovery, 'testConnection').mockResolvedValue(1);
            const nowSpy = jest.spyOn(Date, 'now');
            let nowMs = 0;
            nowSpy.mockImplementation(() => nowMs);

            try {
                await discovery.initialize();
                expect(discovery.getServerUri()).toBe('https://old-host:32400');

                nowMs = PLEX_DISCOVERY_CONSTANTS.SERVER_CACHE_DURATION_MS + 1;
                await discovery.initialize();

                expect(discovery.getServerUri()).toBe('https://new-host:32400');
                expect(probeSpy).toHaveBeenCalledTimes(2);
            } finally {
                nowSpy.mockRestore();
            }
        });

        it('persists access_denied when connection probes fail with forbidden state', async () => {
            expectConsoleWarn('No working connections found');
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [createMockConnection()],
                },
            ];

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                headers: { get: () => null },
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });

            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            jest.spyOn(discovery, 'testConnection').mockResolvedValue('access_denied');

            const selected = await discovery.selectServer('srv1');

            expect(selected).toEqual({
                kind: 'connection_unavailable',
                reason: 'access_denied',
            });
            const rawHealth = mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY);
            expect(rawHealth).toBeTruthy();
            const parsed = rawHealth ? JSON.parse(rawHealth) : {};
            expect(parsed['srv1']).toEqual(
                expect.objectContaining({
                    status: 'access_denied',
                })
            );
        });
    });

    describe('state methods', () => {
        it('isConnected returns false when no server selected', () => {
            const discovery = new PlexServerDiscovery(mockConfig);

            expect(discovery.isConnected()).toBe(false);
        });

        it('isConnected returns true when server is selected', async () => {
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://test:32400',
                            protocol: 'https',
                            address: 'test',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });

            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({ machineIdentifier: 'srv1' }),
            });

            await discovery.selectServer('srv1');

            expect(discovery.isConnected()).toBe(true);
        });

        it('getServerUri returns null when no connection', () => {
            const discovery = new PlexServerDiscovery(mockConfig);

            expect(discovery.getServerUri()).toBeNull();
        });

        it('getServerUri returns URI when connected', async () => {
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://test:32400',
                            protocol: 'https',
                            address: 'test',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });

            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({ machineIdentifier: 'srv1' }),
            });

            await discovery.selectServer('srv1');

            expect(discovery.getServerUri()).toBe('https://test:32400');
        });
    });

    describe('mixed content fallback', () => {
        it('getHttpsConnection returns HTTPS connection when available', async () => {
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'http://local:32400',
                            protocol: 'http',
                            address: 'local',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                        {
                            uri: 'https://secure:32400',
                            protocol: 'https',
                            address: 'secure',
                            port: 32400,
                            local: false,
                            relay: false,
                        },
                    ],
                },
            ];

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });

            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({ machineIdentifier: 'srv1' }),
            });

            await discovery.selectServer('srv1');

            const httpsConn = discovery.getHttpsConnection();
            expect(expectDefined(httpsConn, 'Expected HTTPS connection')).toMatchObject({
                protocol: 'https',
            });
        });

        it('getRelayConnection returns relay connection when available', async () => {
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://local:32400',
                            protocol: 'https',
                            address: 'local',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                        {
                            uri: 'https://relay.plex.direct:32400',
                            protocol: 'https',
                            address: 'relay.plex.direct',
                            port: 32400,
                            local: false,
                            relay: true,
                        },
                    ],
                },
            ];

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });

            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({ machineIdentifier: 'srv1' }),
            });

            await discovery.selectServer('srv1');

            const relayConn = discovery.getRelayConnection();
            expect(expectDefined(relayConn, 'Expected relay connection')).toMatchObject({
                relay: true,
            });
        });

        it('getActiveConnectionUri is alias for getServerUri', async () => {
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://test:32400',
                            protocol: 'https',
                            address: 'test',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => mockServers,
                text: async () => JSON.stringify(mockServers),
            });

            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();

            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
                ok: true,
                status: 200,
                json: async () => ({ machineIdentifier: 'srv1' }),
            });

            await discovery.selectServer('srv1');

            expect(discovery.getActiveConnectionUri()).toBe(discovery.getServerUri());
        });
    });

    // ============================================
    // DISC-001: URI Sanitization Tests
    // ============================================

    describe('connection URI sanitization', () => {
        it('should reject file:// URIs', async () => {
            expectConsoleWarn([
                'Skipping invalid Plex connection URI:',
                'file:///etc/passwd',
            ]);
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'file:///etc/passwd',
                            protocol: 'file',
                            address: 'localhost',
                            port: 0,
                            local: true,
                            relay: false,
                        },
                        {
                            uri: 'https://valid:32400',
                            protocol: 'https',
                            address: 'valid',
                            port: 32400,
                            local: true,
                            relay: false,
                        },
                    ],
                },
            ];
            mockFetchJson(mockServers);
            const discovery = new PlexServerDiscovery(mockConfig);

            const result = await discovery.discoverServers();

            // file:// connection should be filtered out
            const server = expectDefined(result[0], 'Expected server to be defined');
            expect(server.connections).toHaveLength(1);
            expect(server.connections[0]?.uri).toBe('https://valid:32400');
        });

        it('should reject URIs with embedded credentials', async () => {
            expectConsoleWarn([
                'Skipping invalid Plex connection URI:',
                'https://server:32400/',
            ]);
                const mockServers = [
                    {
                        clientIdentifier: 'srv1',
                        name: 'Test Server',
                        sourceTitle: 'testuser',
                        ownerId: 'owner1',
                        owned: true,
                        provides: 'server',
                        connections: [
                            {
                                uri: 'https://user:pass@server:32400',
                                protocol: 'https',
                                address: 'server',
                                port: 32400,
                                local: false,
                                relay: false,
                            },
                            {
                                uri: 'https://clean:32400',
                                protocol: 'https',
                                address: 'clean',
                                port: 32400,
                                local: true,
                                relay: false,
                            },
                        ],
                    },
                ];
                mockFetchJson(mockServers);
                const discovery = new PlexServerDiscovery(mockConfig);

                const result = await discovery.discoverServers();

                // Credentialed URI should be filtered out
                const server = expectDefined(result[0], 'Expected server to be defined');
                expect(server.connections).toHaveLength(1);
                expect(server.connections[0]?.uri).toBe('https://clean:32400');
        });

        it('redacts sensitive fragments when logging invalid credentialed connection URIs', async () => {
            expectConsoleWarn([
                'Skipping invalid Plex connection URI:',
                'https://server:32400/#REDACTED_FRAGMENT',
            ]);
                const mockServers = [
                    {
                        clientIdentifier: 'srv1',
                        name: 'Test Server',
                        sourceTitle: 'testuser',
                        ownerId: 'owner1',
                        owned: true,
                        provides: 'server',
                        connections: [
                            {
                                uri: 'https://user:pass@server:32400/#token=secret',
                                protocol: 'https',
                                address: 'server',
                                port: 32400,
                                local: false,
                                relay: false,
                            },
                            {
                                uri: 'https://clean:32400',
                                protocol: 'https',
                                address: 'clean',
                                port: 32400,
                                local: false,
                                relay: false,
                            },
                        ],
                    },
                ];
                mockFetchJson(mockServers);
                const discovery = new PlexServerDiscovery(mockConfig);

                const result = await discovery.discoverServers();

                const server = expectDefined(result[0], 'Expected server to be defined');
                expect(server.connections).toHaveLength(1);
                expect(server.connections[0]?.uri).toBe('https://clean:32400');
        });

        it('should reject non-standard protocol schemes', async () => {
            expectConsoleWarn([
                'Skipping invalid Plex connection URI:',
                'ftp://server/',
            ]);
            expectConsoleWarn([
                'Skipping invalid Plex connection URI:',
                'javascript:alert(1)',
            ]);
                const mockServers = [
                    {
                        clientIdentifier: 'srv1',
                        name: 'Test Server',
                        sourceTitle: 'testuser',
                        ownerId: 'owner1',
                        owned: true,
                        provides: 'server',
                        connections: [
                            {
                                uri: 'ftp://server:21',
                                protocol: 'ftp',
                                address: 'server',
                                port: 21,
                                local: false,
                                relay: false,
                            },
                            {
                                uri: 'javascript:alert(1)',
                                protocol: 'javascript',
                                address: '',
                                port: 0,
                                local: false,
                                relay: false,
                            },
                            {
                                uri: 'http://valid:32400',
                                protocol: 'http',
                                address: 'valid',
                                port: 32400,
                                local: true,
                                relay: false,
                            },
                        ],
                    },
                ];
                mockFetchJson(mockServers);
                const discovery = new PlexServerDiscovery(mockConfig);

                const result = await discovery.discoverServers();

                // Only http:// connection should remain
                const server = expectDefined(result[0], 'Expected server to be defined');
                expect(server.connections).toHaveLength(1);
                expect(server.connections[0]?.protocol).toBe('http');
        });

        it('should reject data: URIs', async () => {
            expectConsoleWarn([
                'Skipping invalid Plex connection URI:',
                'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
            ]);
                const mockServers = [
                    {
                        clientIdentifier: 'srv1',
                        name: 'Test Server',
                        sourceTitle: 'testuser',
                        ownerId: 'owner1',
                        owned: true,
                        provides: 'server',
                        connections: [
                            {
                                uri: 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
                                protocol: 'data',
                                address: '',
                                port: 0,
                                local: false,
                                relay: false,
                            },
                            {
                                uri: 'https://valid:32400',
                                protocol: 'https',
                                address: 'valid',
                                port: 32400,
                                local: true,
                                relay: false,
                            },
                        ],
                    },
                ];
                mockFetchJson(mockServers);
                const discovery = new PlexServerDiscovery(mockConfig);

                const result = await discovery.discoverServers();

                const server = expectDefined(result[0], 'Expected server to be defined');
                expect(server.connections).toHaveLength(1);
                expect(server.connections[0]?.uri).toBe('https://valid:32400');
        });

        it('should normalize URIs to origin (strip paths and query strings)', async () => {
            const mockServers = [
                {
                    clientIdentifier: 'srv1',
                    name: 'Test Server',
                    sourceTitle: 'testuser',
                    ownerId: 'owner1',
                    owned: true,
                    provides: 'server',
                    connections: [
                        {
                            uri: 'https://server:32400/some/path?query=value',
                            protocol: 'https',
                            address: 'server',
                            port: 32400,
                            local: false,
                            relay: false,
                        },
                    ],
                },
            ];
            mockFetchJson(mockServers);
            const discovery = new PlexServerDiscovery(mockConfig);

            const result = await discovery.discoverServers();

            // URI should be normalized to origin only
            const server = expectDefined(result[0], 'Expected server to be defined');
            expect(server.connections[0]?.uri).toBe('https://server:32400');
        });

        it('should handle malformed URIs gracefully', async () => {
            expectConsoleWarn([
                'Skipping invalid Plex connection URI:',
                'not-a-valid-uri',
            ]);
            expectConsoleWarn([
                'Skipping invalid Plex connection URI:',
                '://missing-protocol',
            ]);
                const mockServers = [
                    {
                        clientIdentifier: 'srv1',
                        name: 'Test Server',
                        sourceTitle: 'testuser',
                        ownerId: 'owner1',
                        owned: true,
                        provides: 'server',
                        connections: [
                            {
                                uri: 'not-a-valid-uri',
                                protocol: 'unknown',
                                address: '',
                                port: 0,
                                local: false,
                                relay: false,
                            },
                            {
                                uri: '://missing-protocol',
                                protocol: 'unknown',
                                address: '',
                                port: 0,
                                local: false,
                                relay: false,
                            },
                            {
                                uri: 'https://valid:32400',
                                protocol: 'https',
                                address: 'valid',
                                port: 32400,
                                local: true,
                                relay: false,
                            },
                        ],
                    },
                ];
                mockFetchJson(mockServers);
                const discovery = new PlexServerDiscovery(mockConfig);

                const result = await discovery.discoverServers();

                // Only valid URI should remain
                const server = expectDefined(result[0], 'Expected server to be defined');
                expect(server.connections).toHaveLength(1);
                expect(server.connections[0]?.uri).toBe('https://valid:32400');
        });
    });

    // ============================================
    // DISC-002: Rate Limit Backoff Tests
    // ============================================

    describe('selected-server resource credentials', () => {
        const resourceWithToken = (accessToken: string): PlexApiResource => ({
            clientIdentifier: 'srv1',
            name: 'Server One',
            sourceTitle: 'user',
            ownerId: 'owner',
            owned: false,
            accessToken,
            provides: 'server',
            connections: [{
                uri: 'https://srv1:32400',
                protocol: 'https',
                address: 'srv1',
                port: 32400,
                local: true,
                relay: false,
            }],
        });

        it('preserves PMS identity headers when the selected resource token is empty', async () => {
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn()
                .mockResolvedValueOnce(createMockFetchResponse([resourceWithToken('')]));
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            jest.spyOn(discovery, 'testConnection').mockResolvedValue(1);

            await expect(discovery.selectServer('srv1')).resolves.toMatchObject({
                kind: 'selected',
            });

            expect(discovery.getSelectedServerAccessToken()).toBe('');
            expect(discovery.getSelectedServerAuthHeaders()).toMatchObject({
                Accept: 'application/json',
                'X-Plex-Client-Identifier': 'mock-client-id',
            });
            expect(discovery.getSelectedServerAuthHeaders()).not.toHaveProperty(PLEX_TOKEN_HEADER);
        });

        it('preserves refreshed resource tokens through clones, snapshots, and rollback', async () => {
            const fetchMock = jest.fn()
                .mockResolvedValueOnce(createMockFetchResponse([resourceWithToken('pms-token-old')]))
                .mockResolvedValueOnce(createMockFetchResponse([resourceWithToken('pms-token-new')]));
            (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;
            const discovery = new PlexServerDiscovery(mockConfig);
            const discovered = await discovery.discoverServers();
            expect(discovered[0]).not.toHaveProperty('accessToken');
            jest.spyOn(discovery, 'testConnection').mockResolvedValue(1);
            const serverChanges: unknown[] = [];
            discovery.on('serverChange', (server) => serverChanges.push(server));
            await discovery.selectServer('srv1');
            const snapshot = discovery.captureSelectedServerSnapshot();
            expect(snapshot.server).not.toHaveProperty('accessToken');
            expect(serverChanges[0]).not.toHaveProperty('accessToken');

            await expect(
                discovery.refreshSelectedServerAccessToken('pms-token-old')
            ).resolves.toEqual({ kind: 'updated' });
            expect(discovery.getSelectedServer()).not.toHaveProperty('accessToken');
            expect(discovery.getServers()[0]).not.toHaveProperty('accessToken');
            expect(discovery.getSelectedServerAuthHeaders()).toMatchObject({
                'X-Plex-Token': 'pms-token-new',
                'X-Plex-Client-Identifier': 'mock-client-id',
            });

            discovery.restoreSelectedServerSnapshot(snapshot);
            expect(discovery.getSelectedServerAuthHeaders()['X-Plex-Token']).toBe('pms-token-old');
        });

        it('suppresses a resource-token refresh superseded by a profile storage namespace', async () => {
            const refreshDeferred = createDeferred<unknown[]>();
            const fetchMock = jest.fn()
                .mockResolvedValueOnce(createMockFetchResponse([resourceWithToken('pms-token-old')]))
                .mockImplementationOnce(() => refreshDeferred.promise.then(createMockFetchResponse));
            (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            jest.spyOn(discovery, 'testConnection').mockResolvedValue(1);
            await discovery.selectServer('srv1');

            const refresh = discovery.refreshSelectedServerAccessToken('pms-token-old');
            discovery.setStorageKeys('profile-b-selected', 'profile-b-health');
            refreshDeferred.resolve([resourceWithToken('pms-token-new')]);

            await expect(refresh).rejects.toMatchObject({
                name: 'PlexDiscoverySelectionSupersededError',
            });
            expect(discovery.getSelectedServer()).toBeNull();
            expect(discovery.getServers()).toEqual([]);
            expect(discovery.getSelectedServerAuthHeaders()).toEqual({});
        });

        it('retires the old cloud identity even when clearing its saved preference fails', async () => {
            let cloudToken = 'home-token-a';
            mockFetchJson([resourceWithToken('pms-token-a')]);
            const discovery = new PlexServerDiscovery({
                getCloudAuthHeaders: (): Record<string, string> => ({ 'X-Plex-Token': cloudToken }),
            });
            discovery.setStorageKeys('profile-a-selected', 'profile-a-health');
            await discovery.discoverServers();
            jest.spyOn(discovery, 'testConnection').mockResolvedValue(1);
            const selected = await discovery.selectServer('srv1');
            if (selected.kind !== 'selected') throw new Error('Expected selection');
            const snapshot = discovery.captureSelectedServerSnapshot();
            const receiptSignal = discovery.getSelectionReceiptSignal(selected.receipt);
            cloudToken = '';
            mockLocalStorage.removeItem.mockImplementationOnce(() => { throw new Error('Storage blocked'); });

            expect(() => discovery.clearSelection()).toThrow('Saved Plex server preference could not be verified.');
            expect(mockLocalStorage.removeItem).toHaveBeenCalledWith('profile-a-selected');
            expect(mockLocalStorage.getItem('profile-a-selected')).toBe('srv1');
            expect(discovery.getServers()).toEqual([]);
            expect(discovery.getSelectedServer()).toBeNull();
            expect(discovery.getSelectedConnection()).toBeNull();
            expect(discovery.getSelectedServerAccessToken()).toBeNull();
            expect(discovery.getSelectedServerAuthHeaders()).toEqual({});
            expect(discovery.captureCurrentSelectionReceipt()).toBeNull();
            expect(receiptSignal.aborted).toBe(true);
            expect(() => discovery.assertSelectionReceiptCurrent(selected.receipt)).toThrow(PlexDiscoverySelectionSupersededError);
            expect(() => discovery.restoreSelectedServerSnapshot(snapshot)).toThrow(PlexDiscoverySelectionSupersededError);
        });

        it('invalidates cached resources when the active cloud credential changes in the same namespace', async () => {
            let cloudToken = 'home-token-a';
            const fetchMock = jest.fn()
                .mockResolvedValueOnce(createMockFetchResponse([resourceWithToken('pms-token-a')]))
                .mockResolvedValueOnce(createMockFetchResponse([resourceWithToken('pms-token-b')]));
            (globalThis as unknown as { fetch: jest.Mock }).fetch = fetchMock;
            const discovery = new PlexServerDiscovery({
                getCloudAuthHeaders: (): Record<string, string> => ({
                    'X-Plex-Token': cloudToken,
                    'X-Plex-Client-Identifier': 'mock-client-id',
                }),
            });
            const testConnection = jest.spyOn(discovery, 'testConnection').mockResolvedValue(1);
            await discovery.discoverServers();
            await discovery.selectServer('srv1');

            cloudToken = 'home-token-b';
            await expect(discovery.initialize()).resolves.toMatchObject({
                kind: 'selected',
                serverId: 'srv1',
            });
            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('X-Plex-Token')).toBe('home-token-a');
            expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get('X-Plex-Token')).toBe('home-token-b');
            expect(discovery.getSelectedServer()).not.toHaveProperty('accessToken');
            expect(discovery.getSelectedServerAuthHeaders()['X-Plex-Token']).toBe('pms-token-b');
            expect(testConnection.mock.calls[1]?.[0]).not.toHaveProperty('accessToken');
        });
    });

    describe('selection context supersession', () => {
        const resource = {
            clientIdentifier: 'srv1', name: 'Server One', sourceTitle: 'user', ownerId: 'owner',
            owned: true, accessToken: 'pms-token-one', provides: 'server',
            connections: [{
                uri: 'https://srv1:32400', protocol: 'https', address: 'srv1', port: 32400,
                local: true, relay: false,
            }],
        };
        it('exposes only the fixed sanitized public supersession contract', () => {
            const error = new PlexDiscoverySelectionSupersededError();

            expect(isPlexDiscoverySelectionSupersededError(error)).toBe(true);
            expect(isPlexDiscoverySelectionSupersededError(new Error(error.message))).toBe(false);
            expect(error).toMatchObject({
                name: 'PlexDiscoverySelectionSupersededError',
                message: 'Plex discovery selection was superseded.',
            });
            expect(new Set(Object.getOwnPropertyNames(error))).toEqual(
                new Set(['stack', 'message', 'name'])
            );
            expect(error).not.toHaveProperty('cause');
        });

        it('rejects a reachable selection that completes after storage context changes', async () => {
            mockFetchJson([resource]);
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            const probe = createDeferred<number>();
            jest.spyOn(discovery, 'testConnection').mockReturnValue(probe.promise);
            const serverChange = jest.fn();
            const connectionChange = jest.fn();
            discovery.on('serverChange', serverChange);
            discovery.on('connectionChange', connectionChange);

            const selection = discovery.selectServer('srv1');
            discovery.setStorageKeys('selected-b', 'health-b');
            probe.resolve(1);

            await expect(selection).rejects.toMatchObject({ name: 'PlexDiscoverySelectionSupersededError' });
            expect(discovery.getSelectedServer()).toBeNull();
            expect(mockLocalStorage.getItem('selected-b')).toBeNull();
            expect(mockLocalStorage.getItem('health-b')).toBeNull();
            expect(serverChange).not.toHaveBeenCalled();
            expect(connectionChange).not.toHaveBeenCalled();
        });

        it.each(['unreachable', 'auth_required', 'access_denied'] as const)(
            'rejects a %s completion after storage context changes without writing health',
            async (reason) => {
                mockFetchJson([resource]);
                const discovery = new PlexServerDiscovery(mockConfig);
                await discovery.discoverServers();
                const probe = createDeferred<null | 'auth_required' | 'access_denied'>();
                jest.spyOn(discovery, 'testConnection').mockReturnValue(probe.promise);
                const selection = discovery.selectServer('srv1');
                discovery.setStorageKeys('selected-b', 'health-b');
                probe.resolve(reason === 'unreachable' ? null : reason);

                await expect(selection).rejects.toMatchObject({ name: 'PlexDiscoverySelectionSupersededError' });
                expect(mockLocalStorage.getItem('health-b')).toBeNull();
            }
        );

        it('keeps caller abort precedence when abort and context switch happen together', async () => {
            mockFetchJson([resource]);
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            const probe = createDeferred<number>();
            jest.spyOn(discovery, 'testConnection').mockReturnValue(probe.promise);
            const controller = new AbortController();
            const abortReason = new Error('caller stopped selection');
            const selection = discovery.selectServer('srv1', { signal: controller.signal });
            controller.abort(abortReason);
            discovery.setStorageKeys('selected-b', 'health-b');
            probe.resolve(1);

            await expect(selection).rejects.toBe(abortReason);
        });

        it('does not revive an A1 selection or snapshot after B then A2 reuses the same keys', async () => {
            mockFetchJson([resource]);
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            const testConnection = jest.spyOn(discovery, 'testConnection').mockResolvedValueOnce(1);
            await expect(discovery.selectServer('srv1')).resolves.toMatchObject({ kind: 'selected' });
            const snapshot = discovery.captureSelectedServerSnapshot();
            expect(snapshot.server?.id).toBe('srv1');
            const probe = createDeferred<number>();
            testConnection.mockReturnValue(probe.promise);
            const selection = discovery.selectServer('srv1');
            discovery.setStorageKeys('selected-b', 'health-b');
            discovery.setStorageKeys(
                PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY,
                PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY
            );
            probe.resolve(1);

            await expect(selection).rejects.toMatchObject({ name: 'PlexDiscoverySelectionSupersededError' });
            expect(() => discovery.restoreSelectedServerSnapshot(snapshot)).toThrow(
                expect.objectContaining({ name: 'PlexDiscoverySelectionSupersededError' })
            );
        });

        it('allows only the newer overlapping same-context selection to commit', async () => {
            const secondResource = {
                ...resource,
                clientIdentifier: 'srv2',
                name: 'Server Two',
                connections: [{
                    ...resource.connections[0],
                    uri: 'https://srv2:32400',
                    address: 'srv2',
                }],
            };
            mockFetchJson([resource, secondResource]);
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            const firstProbe = createDeferred<number>();
            const secondProbe = createDeferred<number>();
            jest.spyOn(discovery, 'testConnection').mockImplementation((server) =>
                server.id === 'srv1' ? firstProbe.promise : secondProbe.promise
            );
            const serverChange = jest.fn();
            const connectionChange = jest.fn();
            discovery.on('serverChange', serverChange);
            discovery.on('connectionChange', connectionChange);

            const firstSelection = discovery.selectServer('srv1');
            const secondSelection = discovery.selectServer('srv2');
            secondProbe.resolve(2);
            await expect(secondSelection).resolves.toMatchObject({ kind: 'selected' });
            firstProbe.resolve(1);
            await expect(firstSelection).rejects.toMatchObject({
                name: 'PlexDiscoverySelectionSupersededError',
            });

            expect(discovery.getSelectedServer()?.id).toBe('srv2');
            expect(discovery.getSelectedConnection()?.uri).toBe('https://srv2:32400');
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBe('srv2');
            expect(serverChange).toHaveBeenCalledTimes(1);
            expect(serverChange).toHaveBeenCalledWith(expect.objectContaining({ id: 'srv2' }));
            expect(connectionChange).toHaveBeenCalledTimes(1);
            expect(connectionChange).toHaveBeenCalledWith('https://srv2:32400');
        });

        it('supersedes a pending selection when a newer selection starts already aborted', async () => {
            mockFetchJson([resource]);
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            const firstProbe = createDeferred<number>();
            const testConnection = jest.spyOn(discovery, 'testConnection').mockReturnValue(firstProbe.promise);
            const serverChange = jest.fn();
            const connectionChange = jest.fn();
            discovery.on('serverChange', serverChange);
            discovery.on('connectionChange', connectionChange);

            const firstSelection = discovery.selectServer('srv1');
            const controller = new AbortController();
            const abortReason = new Error('caller aborted before selection');
            controller.abort(abortReason);

            await expect(discovery.selectServer('srv1', { signal: controller.signal })).rejects.toBe(abortReason);
            firstProbe.resolve(1);
            await expect(firstSelection).rejects.toBeInstanceOf(PlexDiscoverySelectionSupersededError);

            expect(testConnection).toHaveBeenCalledTimes(1);
            expect(discovery.getSelectedServer()).toBeNull();
            expect(discovery.getSelectedConnection()).toBeNull();
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBeNull();
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY)).toBeNull();
            expect(serverChange).not.toHaveBeenCalled();
            expect(connectionChange).not.toHaveBeenCalled();
        });

        it('stops the successful selection suffix when serverChange switches context', async () => {
            mockFetchJson([resource]);
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            jest.spyOn(discovery, 'testConnection').mockResolvedValue(1);
            const connectionChange = jest.fn();
            discovery.on('serverChange', () => discovery.setStorageKeys('selected-b', 'health-b'));
            discovery.on('connectionChange', connectionChange);

            await expect(discovery.selectServer('srv1')).rejects.toMatchObject({
                name: 'PlexDiscoverySelectionSupersededError',
            });
            expect(connectionChange).not.toHaveBeenCalled();
            expect(mockLocalStorage.getItem('health-b')).toBeNull();
        });

        it('clearSelection invalidates an in-flight selection and gates listener re-entry', async () => {
            mockFetchJson([resource]);
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            const probe = createDeferred<number>();
            jest.spyOn(discovery, 'testConnection').mockReturnValue(probe.promise);
            const selection = discovery.selectServer('srv1');
            discovery.clearSelection();
            probe.resolve(1);
            await expect(selection).rejects.toMatchObject({ name: 'PlexDiscoverySelectionSupersededError' });

            const connectionChange = jest.fn();
            discovery.on('serverChange', () => discovery.setStorageKeys('selected-b', 'health-b'));
            discovery.on('connectionChange', connectionChange);
            expect(() => discovery.clearSelection()).toThrow(
                expect.objectContaining({ name: 'PlexDiscoverySelectionSupersededError' })
            );
            expect(connectionChange).not.toHaveBeenCalled();
            expect(mockLocalStorage.getItem('selected-b')).toBeNull();
        });

        it('gates snapshot restore after a reentrant serverChange context switch', async () => {
            mockFetchJson([resource]);
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            const snapshot = discovery.captureSelectedServerSnapshot();
            jest.spyOn(discovery, 'testConnection').mockResolvedValue(1);
            await discovery.selectServer('srv1');
            const connectionChange = jest.fn();
            discovery.on('serverChange', () => discovery.setStorageKeys('selected-b', 'health-b'));
            discovery.on('connectionChange', connectionChange);

            expect(() => discovery.restoreSelectedServerSnapshot(snapshot)).toThrow(
                expect.objectContaining({ name: 'PlexDiscoverySelectionSupersededError' })
            );
            expect(connectionChange).not.toHaveBeenCalled();
            expect(mockLocalStorage.getItem('selected-b')).toBeNull();
        });

        it('snapshot restore invalidates an in-flight selection', async () => {
            mockFetchJson([resource]);
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            const snapshot = discovery.captureSelectedServerSnapshot();
            const probe = createDeferred<number>();
            jest.spyOn(discovery, 'testConnection').mockReturnValue(probe.promise);

            const selection = discovery.selectServer('srv1');
            discovery.restoreSelectedServerSnapshot(snapshot);
            probe.resolve(1);

            await expect(selection).rejects.toMatchObject({ name: 'PlexDiscoverySelectionSupersededError' });
            expect(discovery.getSelectedServer()).toBeNull();
            expect(mockLocalStorage.getItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY)).toBeNull();
        });

        it('keeps the selected receipt current across a failed candidate and same-key storage configuration', async () => {
            mockFetchJson([resource]);
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            const testConnection = jest.spyOn(discovery, 'testConnection');
            testConnection.mockResolvedValueOnce(1);

            const selected = await discovery.selectServer('srv1');
            expect(selected.kind).toBe('selected');
            if (selected.kind !== 'selected') throw new Error('Expected selected result.');
            const signal = discovery.getSelectionReceiptSignal(selected.receipt);

            discovery.setStorageKeys(
                PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY,
                PLEX_DISCOVERY_CONSTANTS.SERVER_HEALTH_KEY
            );
            await expect(discovery.selectServer('unknown')).resolves.toEqual({
                kind: 'server_not_found',
            });

            expect(signal.aborted).toBe(false);
            expect(() => discovery.assertSelectionReceiptCurrent(selected.receipt)).not.toThrow();
        });

        it('aborts the prior receipt before publishing a successful replacement selection', async () => {
            mockFetchJson([resource]);
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            jest.spyOn(discovery, 'testConnection').mockResolvedValue(1);
            const first = await discovery.selectServer('srv1');
            if (first.kind !== 'selected') throw new Error('Expected selected result.');
            const firstSignal = discovery.getSelectionReceiptSignal(first.receipt);
            const observedDuringServerChange: boolean[] = [];
            discovery.on('serverChange', () => observedDuringServerChange.push(firstSignal.aborted));

            const second = await discovery.selectServer('srv1');

            expect(second.kind).toBe('selected');
            expect(observedDuringServerChange).toEqual([true]);
            expect(firstSignal.aborted).toBe(true);
            expect(() => discovery.assertSelectionReceiptCurrent(first.receipt)).toThrow(
                expect.objectContaining({ name: 'PlexDiscoverySelectionSupersededError' })
            );
        });

        it('returns a current unselected restoration receipt without fabricating a selected receipt', async () => {
            mockFetchJson([resource]);
            const discovery = new PlexServerDiscovery(mockConfig);
            await discovery.discoverServers();
            const emptySnapshot = discovery.captureSelectedServerSnapshot();
            jest.spyOn(discovery, 'testConnection').mockResolvedValue(1);
            const selected = await discovery.selectServer('srv1');
            if (selected.kind !== 'selected') throw new Error('Expected selected result.');

            const restorationReceipt = discovery.restoreSelectedServerSnapshot(emptySnapshot);

            expect(discovery.captureCurrentSelectionReceipt()).toBeNull();
            expect(discovery.getSelectionReceiptSignal(restorationReceipt).aborted).toBe(false);
            expect(() => discovery.assertSelectionReceiptCurrent(restorationReceipt)).not.toThrow();
            expect(discovery.getSelectionReceiptSignal(selected.receipt).aborted).toBe(true);
        });

        it('rejects initialize when its discovery continuation crosses storage context', async () => {
            const response = createDeferred<ReturnType<typeof createMockFetchResponse>>();
            (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockReturnValue(response.promise);
            const discovery = new PlexServerDiscovery(mockConfig);
            const initialization = discovery.initialize();
            discovery.setStorageKeys('selected-b', 'health-b');
            response.resolve(createMockFetchResponse([resource]));

            await expect(initialization).rejects.toMatchObject({ name: 'PlexDiscoverySelectionSupersededError' });
            expect(mockLocalStorage.getItem('selected-b')).toBeNull();
            expect(mockLocalStorage.getItem('health-b')).toBeNull();
        });

        it('does not clean or overwrite a new saved selection when initialize restore is superseded', async () => {
            mockLocalStorage.setItem(PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY, 'srv1');
            mockFetchJson([resource]);
            const discovery = new PlexServerDiscovery(mockConfig);
            const probe = createDeferred<number>();
            const probeStarted = createDeferred<void>();
            jest.spyOn(discovery, 'testConnection').mockImplementation(() => {
                probeStarted.resolve();
                return probe.promise;
            });
            const serverChange = jest.fn();
            discovery.on('serverChange', serverChange);

            const initialization = discovery.initialize();
            await probeStarted.promise;
            discovery.setStorageKeys('selected-b', 'health-b');
            mockLocalStorage.setItem('selected-b', 'new-saved-server');
            probe.resolve(1);

            await expect(initialization).rejects.toMatchObject({ name: 'PlexDiscoverySelectionSupersededError' });
            expect(mockLocalStorage.getItem('selected-b')).toBe('new-saved-server');
            expect(mockLocalStorage.getItem('health-b')).toBeNull();
            expect(serverChange).not.toHaveBeenCalled();
        });
    });

    describe('rate limit handling', () => {
        it('should retry after 429 with Retry-After header', async () => {
            jest.useFakeTimers();
            try {
                const mockServers = [
                    {
                        clientIdentifier: 'srv1',
                        name: 'Test Server',
                        provides: 'server',
                        connections: [],
                        sourceTitle: 'user',
                        ownerId: 'owner',
                        owned: true,
                    },
                ];

                let callCount = 0;
                (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockImplementation(() => {
                    callCount++;
                    if (callCount === 1) {
                        // First call returns 429 with Retry-After: 3 seconds
                        return Promise.resolve({
                            ok: false,
                            status: 429,
                            headers: { get: (name: string) => name === 'Retry-After' ? '3' : null },
                            json: async () => ({ error: 'rate limited' }),
                        });
                    }
                    // Second call succeeds
                    return Promise.resolve({
                        ok: true,
                        status: 200,
                        headers: { get: () => null },
                        json: async () => mockServers,
                        text: async () => JSON.stringify(mockServers),
                    });
                });

                const discovery = new PlexServerDiscovery(mockConfig);
                const discoverPromise = discovery.discoverServers();

                // Advance past the 3-second delay from Retry-After header
                await jest.advanceTimersByTimeAsync(3000);

                const result = await discoverPromise;

                expect(callCount).toBe(2);
                expect(result).toHaveLength(1);
            } finally {
                jest.useRealTimers();
            }
        });

        it('should use default delay when Retry-After is missing', async () => {
            jest.useFakeTimers();
            try {
                const mockServers = [
                    {
                        clientIdentifier: 'srv1',
                        name: 'Test Server',
                        provides: 'server',
                        connections: [],
                        sourceTitle: 'user',
                        ownerId: 'owner',
                        owned: true,
                    },
                ];

                let callCount = 0;
                (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockImplementation(() => {
                    callCount++;
                    if (callCount === 1) {
                        // First call returns 429 without Retry-After
                        return Promise.resolve({
                            ok: false,
                            status: 429,
                            headers: { get: () => null },
                            json: async () => ({ error: 'rate limited' }),
                        });
                    }
                    return Promise.resolve({
                        ok: true,
                        status: 200,
                        headers: { get: () => null },
                        json: async () => mockServers,
                        text: async () => JSON.stringify(mockServers),
                    });
                });

                const discovery = new PlexServerDiscovery(mockConfig);
                const discoverPromise = discovery.discoverServers();

                // Advance past the 2-second default delay
                await jest.advanceTimersByTimeAsync(PLEX_DISCOVERY_CONSTANTS.RATE_LIMIT_DEFAULT_DELAY_MS);

                const result = await discoverPromise;

                expect(callCount).toBe(2);
                expect(result).toHaveLength(1);
            } finally {
                jest.useRealTimers();
            }
        });

        it('caps excessive Retry-After delays before retrying discovery', async () => {
            jest.useFakeTimers();
            try {
                const mockServers = [
                    {
                        clientIdentifier: 'srv1',
                        name: 'Test Server',
                        provides: 'server',
                        connections: [],
                        sourceTitle: 'user',
                        ownerId: 'owner',
                        owned: true,
                    },
                ];

                let callCount = 0;
                (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockImplementation(() => {
                    callCount++;
                    if (callCount === 1) {
                        return Promise.resolve({
                            ok: false,
                            status: 429,
                            headers: { get: (name: string) => name === 'Retry-After' ? '999999' : null },
                            json: async () => ({ error: 'rate limited' }),
                        });
                    }
                    return Promise.resolve({
                        ok: true,
                        status: 200,
                        headers: { get: () => null },
                        json: async () => mockServers,
                        text: async () => JSON.stringify(mockServers),
                    });
                });

                const discovery = new PlexServerDiscovery(mockConfig);
                const discoverPromise = discovery.discoverServers();

                await jest.advanceTimersByTimeAsync(
                    PLEX_DISCOVERY_CONSTANTS.RATE_LIMIT_MAX_DELAY_MS - 1
                );
                expect(callCount).toBe(1);

                await jest.advanceTimersByTimeAsync(1);

                const result = await discoverPromise;

                expect(callCount).toBe(2);
                expect(result).toHaveLength(1);
            } finally {
                jest.useRealTimers();
            }
        });

        it('should fail after max retries on persistent 429', async () => {
            expectConsoleError('Request failed with status 429');
            jest.useFakeTimers();
            try {
                let callCount = 0;
                (globalThis as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockImplementation(() => {
                    callCount++;
                    return Promise.resolve({
                        ok: false,
                        status: 429,
                        headers: { get: () => null },
                        json: async () => ({ error: 'rate limited' }),
                    });
                });

                const discovery = new PlexServerDiscovery(mockConfig);

                let caughtError: Error | null = null;
                const discoverPromise = discovery.discoverServers().catch((e: Error) => {
                    caughtError = e;
                });

                // Advance past retry delay to allow both attempts
                await jest.advanceTimersByTimeAsync(PLEX_DISCOVERY_CONSTANTS.RATE_LIMIT_DEFAULT_DELAY_MS);
                await discoverPromise;

                // Should throw after max attempts (2 attempts per code)
                expect(expectDefined(caughtError, 'Expected discovery failure')).toMatchObject({
                    message: expect.stringContaining('Request failed with status 429'),
                });
                // Verify it tried twice (maxAttempts = 2)
                expect(callCount).toBe(2);
            } finally {
                jest.useRealTimers();
            }
        });
    });
});
