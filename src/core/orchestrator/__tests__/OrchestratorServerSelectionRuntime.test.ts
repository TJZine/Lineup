import {
    InitializationCoordinator, STARTUP_PHASE, type InitializationCallbacks, type InitializationDependencies,
} from '../../initialization/InitializationCoordinator';
import type { OrchestratorConfig } from '../contracts/OrchestratorTypes';
import { InitializationStartupHandoff } from '../../initialization/InitializationStartupHandoff';
import { PlexAuth, PLEX_AUTH_CONSTANTS, type IPlexAuth, type PlexAuthData, type PlexAuthToken } from '../../../modules/plex/auth';
import { PlexServerDiscovery, type IPlexServerDiscovery, type PlexServerSelectionOptions } from '../../../modules/plex/discovery';
import { PLEX_DISCOVERY_CONSTANTS } from '../../../modules/plex/discovery/constants';
import { createMockFetchResponse, mockFetchJson, mockConfig } from '../../../modules/plex/discovery/__tests__/discoveryTestUtils';
import { mockLocalStorage, installMockLocalStorage } from '../../../__tests__/mocks/localStorage';
import { expectConsoleWarn } from '../../../__tests__/helpers';
import { PlexDiscoverySelectionContext } from '../../../modules/plex/discovery/PlexDiscoverySelectionContext';
import type { EPGCoordinator, IEPGComponent } from '../../../modules/ui/epg';
import {
    OrchestratorServerSelectionRuntime,
    type OrchestratorServerSelectionRuntimeDeps,
} from '../runtime/OrchestratorServerSelectionRuntime';

const READY_EPG_REFRESH = {
    readiness: 'ready' as const,
    attemptedChannelCount: 2,
    immediateReadyChannelCount: 2,
    backgroundQueuedChannelCount: 0,
    failedChannelCount: 0,
    staleCacheChannelCount: 0,
    firstVisibleScheduleReady: true,
};

const createToken = (userId: string): PlexAuthToken => ({
    token: `${userId}-token`,
    userId,
    username: userId,
    email: `${userId}@example.test`,
    thumb: '',
    expiresAt: null,
    issuedAt: new Date(0),
});

function createPlexAuth(): jest.Mocked<IPlexAuth> {
    let credentials: PlexAuthData = {
        accountToken: createToken('account-user'),
        activeToken: createToken('user-1'),
        activeUserId: 'user-1',
    };
    const guard = { signal: new AbortController().signal, assertCurrent: jest.fn() };
    return {
        getActiveUserId: jest.fn(() => 'user-1'),
        getAccountUserId: jest.fn(() => 'account-user'),
        getCurrentUser: jest.fn(() => credentials.activeToken),
        readStoredCredentialsAndClearCorruption: jest.fn(() => ({ kind: 'available', credentials })),
        storeCredentials: jest.fn((next) => { credentials = next; }),
        validateStoredCredentials: jest.fn().mockResolvedValue({ kind: 'active_valid', guard }),
    } as unknown as jest.Mocked<IPlexAuth>;
}

function createDiscovery(
    context = new PlexDiscoverySelectionContext()
): jest.Mocked<IPlexServerDiscovery> {
    let selectedId: string | null = 'old-server';
    let selectedUri = 'https://old.example';
    const discovery = {
        selectServer: jest.fn(async (serverId: string, options?: PlexServerSelectionOptions) => {
            await options?.beforeCommit?.();
            context.advance();
            selectedId = serverId;
            selectedUri = 'https://candidate.example';
            return { kind: 'selected' as const, receipt: context.issueReceipt(context.capture(), 'selected') };
        }),
        getServerUri: jest.fn(() => selectedUri),
        isConnected: jest.fn(() => selectedId !== null),
        getSelectedConnection: jest.fn(() => selectedId ? { uri: selectedUri } : null),
        clearSelection: jest.fn(() => {
            selectedId = null;
            return context.issueReceipt(context.advance(), 'unselected');
        }),
        captureSelectedServerSnapshot: jest.fn(() => ({
            server: selectedId ? { id: selectedId } : null,
            connection: selectedId ? { uri: selectedUri } : null,
            storedServerId: selectedId,
        })),
        restoreSelectedServerSnapshot: jest.fn((snapshot) => {
            context.advance();
            selectedId = snapshot.server?.id ?? null;
            selectedUri = snapshot.connection?.uri ?? '';
            return context.issueReceipt(context.capture(), snapshot.server ? 'selected' : 'unselected');
        }),
        getSelectionReceiptSignal: jest.fn((receipt) => context.getReceiptSignal(receipt)),
        assertSelectionReceiptCurrent: jest.fn((receipt) => context.assertReceiptCurrent(receipt)),
        getSelectedServer: jest.fn(() => selectedId ? { id: selectedId } : null),
    } as unknown as jest.Mocked<IPlexServerDiscovery>;
    return discovery;
}

interface RuntimeHarness {
    deps: jest.Mocked<OrchestratorServerSelectionRuntimeDeps>;
    plexAuth: jest.Mocked<IPlexAuth>;
    discovery: jest.Mocked<IPlexServerDiscovery>;
    epg: IEPGComponent;
    epgCoordinator: jest.Mocked<EPGCoordinator>;
    initialization: jest.Mocked<InitializationCoordinator>;
    selectionContext: PlexDiscoverySelectionContext;
    epgOutcome: { kind: 'succeeded'; result: typeof READY_EPG_REFRESH };
}

function createHarness(): RuntimeHarness {
    const plexAuth = createPlexAuth();
    const selectionContext = new PlexDiscoverySelectionContext();
    const discovery = createDiscovery(selectionContext);
    const epg = { clearSchedules: jest.fn() } as unknown as IEPGComponent;
    const epgCoordinator = {
        clearSelectedChannelScheduleSnapshot: jest.fn(),
        clearScheduleCaches: jest.fn(),
        primeEpgChannels: jest.fn(),
        refreshEpgSchedules: jest.fn().mockResolvedValue(READY_EPG_REFRESH),
    } as unknown as jest.Mocked<EPGCoordinator>;
    const epgOutcome = { kind: 'succeeded' as const, result: READY_EPG_REFRESH };
    const startupHandoff = new InitializationStartupHandoff();
    const initialization = {
        validateServerSelection: jest.fn().mockResolvedValue({
            kind: 'active_valid', guard: { signal: new AbortController().signal, assertCurrent: jest.fn() },
        }),
        beginSelectedServerLineage: jest.fn(() => startupHandoff.beginSelectedServerLineage()),
        getSupersedingStartupHandoff: jest.fn((lineage) =>
            startupHandoff.getSupersedingStartupHandoff(lineage)),
        releaseSelectedServerLineage: jest.fn((lineage) =>
            startupHandoff.releaseSelectedServerLineage(lineage)),
        runSelectedServerTransaction: jest.fn(async (request) => {
            const raw = await request.beforeCommit({
                signal: request.signal,
                assertCurrent: request.assertCurrent,
            });
            expect(raw).toBe(READY_EPG_REFRESH);
            return { kind: 'completed' as const, payload: { epgRefresh: epgOutcome } };
        }),
    } as unknown as jest.Mocked<InitializationCoordinator>;
    const deps: jest.Mocked<OrchestratorServerSelectionRuntimeDeps> = {
        assertNotShutdown: jest.fn(),
        getPlexAuth: jest.fn(() => plexAuth),
        getPlexDiscovery: jest.fn(() => discovery),
        getInitializationCoordinator: jest.fn(() => initialization),
        getEpg: jest.fn(() => epg),
        getEpgCoordinator: jest.fn(() => epgCoordinator),
        suspendAndDrainForScopeTransition: jest.fn().mockResolvedValue(undefined),
        resumeAfterScopeTransition: jest.fn(),
        clearIdentityScopedRuntime: jest.fn(),
        prepareQuarantineRuntime: jest.fn().mockResolvedValue(undefined),
        releaseQuarantineRuntimeGate: jest.fn(),
        configureChannelManagerStorage: jest.fn().mockResolvedValue(undefined),
        publishPendingServerModules: jest.fn(),
        setReady: jest.fn(),
        publishLoadingLifecycle: jest.fn().mockResolvedValue(undefined),
        openServerSelect: jest.fn(),
        exitApplication: jest.fn().mockResolvedValue(undefined),
        throwModuleInitPreconditionError: jest.fn((
            message: string,
            _context: Record<string, unknown>
        ) => { throw new Error(message); }),
    };
    return {
        deps,
        plexAuth,
        discovery,
        epg,
        epgCoordinator,
        initialization,
        selectionContext,
        epgOutcome,
    };
}

describe('OrchestratorServerSelectionRuntime', () => {
    it('reports a selected id only with an active selected connection', () => {
        const harness = createHarness();
        const runtime = new OrchestratorServerSelectionRuntime(harness.deps);
        expect(runtime.getSelectedServerId()).toBe('old-server');
        harness.discovery.getSelectedConnection.mockReturnValue(null);
        expect(runtime.getSelectedServerId()).toBeNull();
    });

    it('wires strict selection, initialization-owned EPG mapping, without startup tuning', async () => {
        const harness = createHarness();
        const runtime = new OrchestratorServerSelectionRuntime(harness.deps);

        const result = await runtime.selectServer('candidate');

        expect(result).toEqual({
            kind: 'selected',
            epgRefresh: harness.epgOutcome,
        });
        expect(harness.epgCoordinator.clearSelectedChannelScheduleSnapshot).toHaveBeenCalledTimes(1);
        expect(harness.epgCoordinator.clearScheduleCaches).toHaveBeenCalledTimes(1);
        expect(harness.epg.clearSchedules).toHaveBeenCalledTimes(1);
        expect(harness.epgCoordinator.primeEpgChannels).toHaveBeenCalledTimes(1);
        expect(harness.epgCoordinator.refreshEpgSchedules).toHaveBeenCalledWith(expect.objectContaining({
            reason: 'server-swap',
            operationContext: expect.any(Object),
        }));
    });

    it('clears through discovery without writing credentials', async () => {
        const harness = createHarness();
        const runtime = new OrchestratorServerSelectionRuntime(harness.deps);

        await runtime.clearSelectedServer();

        expect(harness.plexAuth.storeCredentials).not.toHaveBeenCalled();
        expect(harness.discovery.clearSelection).toHaveBeenCalledTimes(1);
        expect(harness.deps.suspendAndDrainForScopeTransition.mock.invocationCallOrder[0])
            .toBeLessThan(harness.discovery.clearSelection.mock.invocationCallOrder[0]!);
        expect(harness.deps.clearIdentityScopedRuntime).toHaveBeenCalledTimes(1);
        expect(harness.deps.configureChannelManagerStorage).toHaveBeenCalledTimes(1);
        expect(harness.deps.publishPendingServerModules).toHaveBeenCalledTimes(1);
        expect(harness.deps.setReady).toHaveBeenCalledWith(false);
        expect(harness.deps.publishLoadingLifecycle).toHaveBeenCalledTimes(1);
        expect(harness.deps.openServerSelect).toHaveBeenCalledTimes(1);
        expect(harness.deps.resumeAfterScopeTransition).toHaveBeenCalledTimes(1);
    });

    it('restores the exact prior selected scope when discovery clear mutates before throwing', async () => {
        const harness = createHarness();
        const runtime = new OrchestratorServerSelectionRuntime(harness.deps);
        const clearSelection = harness.discovery.clearSelection.getMockImplementation();
        const clearFailure = new Error('discovery clear superseded');
        harness.discovery.clearSelection.mockImplementationOnce(() => {
            clearSelection?.();
            throw clearFailure;
        });

        await expect(runtime.clearSelectedServer()).rejects.toBe(clearFailure);

        expect(runtime.getSelectedServerId()).toBe('old-server');
        expect(harness.plexAuth.storeCredentials).not.toHaveBeenCalled();
        expect(harness.discovery.restoreSelectedServerSnapshot).toHaveBeenCalledTimes(1);
        expect(harness.initialization.runSelectedServerTransaction).toHaveBeenCalledTimes(1);
        expect(harness.deps.resumeAfterScopeTransition).toHaveBeenCalledTimes(1);
        expect(harness.deps.openServerSelect).not.toHaveBeenCalled();
        expect(runtime.getQuarantineState()).toEqual({ kind: 'clear' });
    });

    it('retains clear diagnostics when partial discovery clear rollback and Retry both fail', async () => {
        const harness = createHarness();
        const runtime = new OrchestratorServerSelectionRuntime(harness.deps);
        const clearSelection = harness.discovery.clearSelection.getMockImplementation();
        harness.discovery.clearSelection.mockImplementationOnce(() => {
            clearSelection?.();
            throw new Error('discovery clear superseded');
        });
        harness.discovery.restoreSelectedServerSnapshot
            .mockImplementationOnce(() => {
                throw new Error('initial discovery rollback failed');
            })
            .mockImplementationOnce(() => {
                throw new Error('retry discovery rollback failed');
            });

        await expect(runtime.clearSelectedServer()).rejects.toThrow('discovery_restore');
        expect(runtime.getSelectedServerId()).toBeNull();

        await expect(runtime.retryQuarantineRecovery()).rejects.toThrow('discovery_restore');

        expect(runtime.getQuarantineState()).toMatchObject({
            kind: 'quarantined',
            phase: 'discovery_restore',
            diagnostic: {
                operationFailure: {
                    step: 'clear',
                    error: { message: 'discovery clear superseded' },
                },
                recoveryFailure: {
                    step: 'discovery_restore',
                    error: { message: 'retry discovery rollback failed' },
                },
            },
        });
        expect(harness.deps.releaseQuarantineRuntimeGate).not.toHaveBeenCalled();
        expect(harness.deps.openServerSelect).not.toHaveBeenCalled();
    });

    it('completes clear then selects another server through the public runtime seam', async () => {
        const harness = createHarness();
        const runtime = new OrchestratorServerSelectionRuntime(harness.deps);

        await runtime.clearSelectedServer();
        const result = await runtime.selectServer('candidate');

        expect(result).toEqual({
            kind: 'selected',
            epgRefresh: harness.epgOutcome,
        });
        expect(harness.discovery.clearSelection).toHaveBeenCalledTimes(1);
        expect(harness.discovery.selectServer).toHaveBeenCalledWith(
            'candidate',
            expect.objectContaining({ signal: expect.any(AbortSignal) })
        );
        expect(harness.deps.publishLoadingLifecycle).toHaveBeenCalledTimes(1);
        expect(harness.deps.resumeAfterScopeTransition).toHaveBeenCalledTimes(2);
        expect(runtime.getQuarantineState()).toEqual({ kind: 'clear' });
    });

    it('restores the coherent unselected runtime after post-clear selection failure', async () => {
        const harness = createHarness();
        const runtime = new OrchestratorServerSelectionRuntime(harness.deps);
        const selectionError = new Error('candidate initialization failed');

        await runtime.clearSelectedServer();
        harness.initialization.runSelectedServerTransaction.mockResolvedValueOnce({
            kind: 'failed',
            error: selectionError,
        });

        await expect(runtime.selectServer('candidate')).rejects.toBe(selectionError);

        expect(runtime.getSelectedServerId()).toBeNull();
        expect(runtime.getQuarantineState()).toEqual({ kind: 'clear' });
        expect(harness.deps.clearIdentityScopedRuntime).toHaveBeenCalledTimes(2);
        expect(harness.deps.publishPendingServerModules).toHaveBeenCalledTimes(2);
        expect(harness.deps.setReady).toHaveBeenLastCalledWith(false);
        expect(harness.deps.publishLoadingLifecycle).toHaveBeenCalledTimes(2);
        expect(harness.deps.openServerSelect).toHaveBeenCalledTimes(2);
    });

    it('commits unselected rollback before server-select publication can supersede discovery', async () => {
        const harness = createHarness();
        const runtime = new OrchestratorServerSelectionRuntime(harness.deps);

        await runtime.clearSelectedServer();
        harness.initialization.runSelectedServerTransaction.mockResolvedValueOnce({
            kind: 'stopped',
            reason: 'server_unavailable',
        });
        harness.deps.openServerSelect.mockImplementationOnce(() => {
            expect(harness.deps.resumeAfterScopeTransition).toHaveBeenCalledTimes(2);
            harness.selectionContext.advance();
        });

        await expect(runtime.selectServer('candidate')).resolves.toEqual({
            kind: 'selection_failed',
            reason: 'unreachable',
        });

        expect(runtime.getQuarantineState()).toEqual({ kind: 'clear' });
        expect(harness.deps.prepareQuarantineRuntime).not.toHaveBeenCalled();
        expect(harness.discovery.restoreSelectedServerSnapshot).toHaveBeenCalledTimes(1);
    });
});

describe('Orchestrator selection with real Plex discovery', () => {
    const selectedKey = PLEX_DISCOVERY_CONSTANTS.SELECTED_SERVER_KEY;
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        installMockLocalStorage();
        mockLocalStorage.clear();
        mockFetchJson(
            ['old-server', 'candidate'].map((id) => ({
                clientIdentifier: id,
                name: id,
                provides: 'server',
                accessToken: `${id}-resource-token`,
                connections: [{ uri: `https://${id}.example`, local: true }],
            }))
        );
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        jest.restoreAllMocks();
    });

    async function startWithSavedServer(online: boolean, failedProbeCount = online ? 0 : 1): Promise<{
        harness: RuntimeHarness;
        discovery: PlexServerDiscovery;
        runtime: OrchestratorServerSelectionRuntime;
        probe: jest.SpiedFunction<PlexServerDiscovery['testConnection']>;
    }> {
        if (failedProbeCount > 0) {
            expectConsoleWarn('No working connections found', { times: failedProbeCount });
        }
        const harness = createHarness();
        const discovery = new PlexServerDiscovery(mockConfig);
        const probe = jest.spyOn(discovery, 'testConnection')
            .mockImplementation(async (server) => server.id === 'old-server' && online ? 10 : null);
        mockLocalStorage.setItem(selectedKey, 'old-server');
        harness.deps.getPlexDiscovery.mockReturnValue(discovery);
        const runtime = new OrchestratorServerSelectionRuntime(harness.deps);
        await expect(discovery.initialize()).resolves.toMatchObject({
            kind: online ? 'selected' : 'selection_failed',
            serverId: 'old-server',
        });
        return { harness, discovery, runtime, probe };
    }

    const scopedKey = `${selectedKey}:user-1`;

    function createStartup(auth: IPlexAuth, discovery: PlexServerDiscovery, harness: RuntimeHarness): {
        startup: InitializationCoordinator;
        navigation: { goTo: jest.Mock; replaceScreen: jest.Mock };
        transfer: jest.Mock;
        loadChannels: jest.Mock;
        runtime: OrchestratorServerSelectionRuntime;
    } {
        const navigation = {
            initialize: jest.fn(), getCurrentScreen: jest.fn(() => 'server-select'),
            goTo: jest.fn(), replaceScreen: jest.fn(),
        };
        const loadChannels = jest.fn().mockResolvedValue({ kind: 'readable', channelCount: 2 });
        const dependencies = {
            modules: {
                plexAuth: auth, plexDiscovery: discovery, plexLibrary: {}, plexStreamResolver: {},
                navigation, channelManager: { loadChannels, getLastLoadOutcome: () => ({ kind: 'readable', channelCount: 2 }) },
            },
            overlays: {}, readiness: {},
            stores: { profileSessionStore: { readShowProfilePickerOnStartupAndClean: () => false } },
        } as unknown as InitializationDependencies;
        const transfer = jest.fn();
        const callbacks: InitializationCallbacks = {
            status: { updateModuleStatus: jest.fn(), getModuleStatus: () => 'ready' },
            errors: { handleGlobalError: jest.fn() },
            diagnostics: { reportRecoverableAsyncFailure: jest.fn() },
            state: {
                setReady: harness.deps.setReady, setupEventWiring: jest.fn(() => true),
                disposeEventWiring: jest.fn(), transferSelectedServerTuningToStartup: transfer,
            },
            routing: { shouldRunAudioSetup: () => false, openServerSelect: harness.deps.openServerSelect },
            serverStorage: {
                configureDiscoveryStorage: () => discovery.setStorageKeys(
                    `${selectedKey}:${auth.getActiveUserId()}`, `health:${auth.getActiveUserId()}`
                ),
                configureChannelManagerStorage: harness.deps.configureChannelManagerStorage,
                getSelectedServerId: () => discovery.getSelectedServer()?.id ?? null,
            },
            resources: { buildPlexResourceUrl: jest.fn() },
            picture: { hasUsableRetainedSession: () => false },
            epgWarmup: { warmCurrentViewportForStartup: jest.fn() },
        };
        const startup = new InitializationCoordinator({} as OrchestratorConfig, dependencies, callbacks);
        harness.deps.getInitializationCoordinator.mockReturnValue(startup);
        harness.deps.getPlexAuth.mockReturnValue(auth);
        harness.deps.getPlexDiscovery.mockReturnValue(discovery);
        return { startup, navigation, transfer, loadChannels, runtime: new OrchestratorServerSelectionRuntime(harness.deps) };
    }

    it.each(['ready', 'failed'])('owns reconnect after offline startup when B initialization is %s', async (outcome) => {
        expectConsoleWarn('No working connections found', { times: 2 });
        const harness = createHarness();
        const discovery = new PlexServerDiscovery(mockConfig);
        jest.spyOn(discovery, 'testConnection').mockImplementation(async server => server.id === 'candidate' ? 10 : null);
        mockLocalStorage.setItem(scopedKey, 'old-server');
        const { startup, runtime, navigation, transfer, loadChannels } = createStartup(harness.plexAuth, discovery, harness);
        await startup.runStartup(STARTUP_PHASE.FULL_STARTUP);
        expect(navigation.goTo).toHaveBeenCalledWith('server-select');
        await expect(runtime.selectServer('old-server')).resolves.toEqual({
            kind: 'selection_failed', reason: 'unreachable',
        });
        expect(runtime.getQuarantineState()).toEqual({ kind: 'clear' });
        expect(harness.deps.suspendAndDrainForScopeTransition).not.toHaveBeenCalled();
        expect(harness.deps.resumeAfterScopeTransition).not.toHaveBeenCalled();
        expect(mockLocalStorage.getItem(scopedKey)).toBe('old-server');
        expect(discovery.getSelectedServer()).toBeNull();

        if (outcome === 'failed') {
            const failure = new Error('Lineup unavailable');
            loadChannels.mockRejectedValueOnce(failure);
            await expect(runtime.selectServer('candidate')).rejects.toBe(failure);
            expect(runtime.getSelectedServerId()).toBeNull();
            expect(mockLocalStorage.getItem(scopedKey)).toBe('old-server');
            expect(harness.deps.openServerSelect).toHaveBeenCalledTimes(1);
        } else {
            await expect(runtime.selectServer('candidate')).resolves.toMatchObject({ kind: 'selected' });
            expect(runtime.getSelectedServerId()).toBe('candidate');
            expect(mockLocalStorage.getItem(scopedKey)).toBe('candidate');
            expect(navigation.replaceScreen).toHaveBeenCalledWith('guide');
            expect(harness.epgCoordinator.refreshEpgSchedules).toHaveBeenCalledTimes(1);
        }
        expect(transfer).not.toHaveBeenCalled();
        expect(runtime.getQuarantineState()).toEqual({ kind: 'clear' });
        startup.clearServerResume();
    });

    it.each(['select', 'failed clear'])('recovers an expired managed profile during %s', async (command) => {
        const auth = new PlexAuth({
            clientIdentifier: 'selection-test', product: 'Lineup', version: '1',
            platform: 'webOS', platformVersion: '6', device: 'TV', deviceName: 'TV',
        });
        auth.storeCredentials({
            accountToken: createToken('account-user'), activeToken: createToken('user-1'), activeUserId: 'user-1',
        });
        const discovery = new PlexServerDiscovery({ getCloudAuthHeaders: (): Record<string, string> => auth.getAuthHeaders() });
        discovery.setStorageKeys(scopedKey, 'health:user-1');
        jest.spyOn(discovery, 'testConnection').mockResolvedValue(10);
        mockLocalStorage.setItem(scopedKey, 'old-server');
        await discovery.initialize();
        const harness = createHarness();
        const { runtime, navigation, startup } = createStartup(auth, discovery, harness);
        const accountKey = `${selectedKey}:account-user`;
        mockLocalStorage.setItem(accountKey, 'account-server');
        const fetch = mockFetchJson({ id: 'account-user', username: 'owner', email: 'owner@example.test' });
        fetch.mockResolvedValueOnce(createMockFetchResponse({}, 401));
        if (command === 'failed clear') {
            mockLocalStorage.removeItem.mockImplementationOnce(() => { throw new Error('Blocked remove'); });
            await expect(runtime.clearSelectedServer()).rejects.toThrow('could not be verified');
            expect(harness.deps.resumeAfterScopeTransition).toHaveBeenCalledTimes(1);
        } else {
            await expect(runtime.selectServer('candidate')).resolves.toEqual({
                kind: 'selection_failed', reason: 'auth_required',
            });
        }
        expect(auth.getActiveUserId()).toBe('account-user');
        expect(mockLocalStorage.getItem(scopedKey)).toBe('old-server');
        expect(mockLocalStorage.getItem(accountKey)).toBe('account-server');
        expect(navigation.goTo).toHaveBeenCalledWith('profile-select');
        expect(runtime.getSelectedServerId()).toBeNull();
        expect(harness.deps.clearIdentityScopedRuntime).toHaveBeenCalledTimes(1);
        expect(runtime.getQuarantineState()).toEqual({ kind: 'clear' });
        startup.clearProfileResume();
    });

    it.each([
        { legacyServer: undefined, savedId: 'old-server' },
        { legacyServer: 'old-server', savedId: 'old-server' },
        { legacyServer: 'candidate', savedId: 'old-server' },
        { legacyServer: 'old-server', savedId: null },
    ])('uses the scoped preference with legacy auth map $legacyServer and saved id $savedId', async ({
        legacyServer,
        savedId,
    }) => {
        const auth = new PlexAuth({
            clientIdentifier: 'selection-test',
            product: 'Lineup',
            version: '1',
            platform: 'webOS',
            platformVersion: '6',
            device: 'TV',
            deviceName: 'TV',
        });
        const authKey = PLEX_AUTH_CONSTANTS.STORAGE_KEY;
        const envelope = JSON.stringify({
            version: PLEX_AUTH_CONSTANTS.STORAGE_VERSION,
            data: {
                activeUserId: 'user-1',
                activeToken: createToken('user-1'),
                accountToken: createToken('account-user'),
                ...(legacyServer ? {
                    selectedServerByUserId: {
                        'user-1': { serverId: legacyServer, serverUri: 'https://unused.example' },
                    },
                } : {}),
            },
        });
        mockLocalStorage.setItem(authKey, envelope);
        if (savedId) mockLocalStorage.setItem(scopedKey, savedId);
        mockLocalStorage.setItem(`${selectedKey}:user-2`, 'other-server');
        const restartDiscovery = async (): Promise<PlexServerDiscovery> => {
            const discovery = new PlexServerDiscovery(mockConfig);
            discovery.setStorageKeys(scopedKey, 'health:user-1');
            jest.spyOn(discovery, 'testConnection').mockResolvedValue(10);
            await discovery.initialize();
            return discovery;
        };
        const discovery = await restartDiscovery();
        const harness = createHarness();
        harness.deps.getPlexAuth.mockReturnValue(auth);
        harness.deps.getPlexDiscovery.mockReturnValue(discovery);
        const runtime = new OrchestratorServerSelectionRuntime(harness.deps);
        expect(runtime.getSelectedServerId()).toBe(savedId);

        await expect(runtime.selectServer('candidate')).resolves.toMatchObject({ kind: 'selected' });
        expect((await restartDiscovery()).getSelectedServer()?.id).toBe('candidate');
        await runtime.clearSelectedServer();
        expect((await restartDiscovery()).getSelectedServer()).toBeNull();
        expect(mockLocalStorage.getItem(scopedKey)).toBeNull();
        expect(mockLocalStorage.getItem(`${selectedKey}:user-2`)).toBe('other-server');
        expect(mockLocalStorage.getItem(authKey)).toBe(envelope);

        const stored = auth.readStoredCredentialsAndClearCorruption();
        if (stored.kind !== 'available') throw new Error('Expected usable version-2 auth.');
        auth.storeCredentials(stored.credentials);
        expect(JSON.parse(mockLocalStorage.getItem(authKey) ?? '{}')).toMatchObject({
            version: PLEX_AUTH_CONSTANTS.STORAGE_VERSION,
        });
        expect(JSON.parse(mockLocalStorage.getItem(authKey) ?? '{}').data)
            .not.toHaveProperty('selectedServerByUserId');
    });

    it('keeps live A and its receipt when the B probe is negative', async () => {
        const { harness, discovery, runtime } = await startWithSavedServer(true, 1);
        const receipt = discovery.captureCurrentSelectionReceipt();
        if (!receipt) throw new Error('Expected a live receipt after restoring A.');

        await expect(runtime.selectServer('candidate')).resolves.toEqual({
            kind: 'selection_failed',
            reason: 'unreachable',
        });
        discovery.assertSelectionReceiptCurrent(receipt);
        expect(runtime.getSelectedServerId()).toBe('old-server');
        expect(mockLocalStorage.getItem(selectedKey)).toBe('old-server');
        expect(harness.initialization.runSelectedServerTransaction).not.toHaveBeenCalled();
    });

    it('restores the saved-only preference and disconnected runtime after B mutates', async () => {
        const { harness, discovery, runtime, probe } = await startWithSavedServer(false);
        probe.mockResolvedValue(10);
        const failure = new Error('selected startup failed');
        harness.initialization.runSelectedServerTransaction.mockImplementationOnce(async () => {
            expect(discovery.getSelectedServer()?.id).toBe('candidate');
            expect(mockLocalStorage.getItem(selectedKey)).toBe('candidate');
            return { kind: 'failed', error: failure };
        });

        await expect(runtime.selectServer('candidate')).rejects.toBe(failure);
        expect(mockLocalStorage.getItem(selectedKey)).toBe('old-server');
        expect(discovery.getSelectedServer()).toBeNull();
        expect(discovery.getSelectedConnection()).toBeNull();
        expect(runtime.getSelectedServerId()).toBeNull();
        expect(runtime.getQuarantineState()).toEqual({ kind: 'clear' });
        expect(harness.initialization.runSelectedServerTransaction).toHaveBeenCalledTimes(1);
        expect(harness.deps.setReady).toHaveBeenLastCalledWith(false);
        expect(harness.deps.openServerSelect).toHaveBeenCalledTimes(1);
    });

    it('rejects a negative probe after the active profile changes without rolling back', async () => {
        const { harness, runtime, probe } = await startWithSavedServer(false, 2);
        probe.mockImplementationOnce(async () => {
            harness.plexAuth.getActiveUserId.mockReturnValue('user-2');
            return null;
        });

        await expect(runtime.selectServer('old-server')).rejects.toThrow('no longer current');
        expect(mockLocalStorage.getItem(selectedKey)).toBe('old-server');
        expect(harness.plexAuth.storeCredentials).not.toHaveBeenCalled();
        expect(harness.deps.resumeAfterScopeTransition).not.toHaveBeenCalled();
        expect(runtime.getQuarantineState()).toEqual({ kind: 'clear' });
    });

    it('does not write the candidate when the active token changes during a positive probe', async () => {
        const { harness, runtime, probe } = await startWithSavedServer(false);
        const read = harness.plexAuth.readStoredCredentialsAndClearCorruption();
        if (read.kind !== 'available') throw new Error('Expected credentials');
        probe.mockImplementationOnce(async () => {
            harness.plexAuth.readStoredCredentialsAndClearCorruption.mockReturnValue({
                kind: 'available',
                credentials: {
                    ...read.credentials,
                    activeToken: { ...read.credentials.activeToken, token: 'replacement' },
                },
            });
            return 10;
        });

        await expect(runtime.selectServer('candidate')).rejects.toThrow('no longer current');
        expect(mockLocalStorage.getItem(selectedKey)).toBe('old-server');
        expect(harness.deps.suspendAndDrainForScopeTransition).not.toHaveBeenCalled();
        expect(runtime.getQuarantineState()).toEqual({ kind: 'clear' });
    });

    it('accepts a same-user metadata refresh during preparation', async () => {
        const { harness, runtime, probe } = await startWithSavedServer(false);
        const read = harness.plexAuth.readStoredCredentialsAndClearCorruption();
        if (read.kind !== 'available') throw new Error('Expected credentials');
        probe.mockResolvedValue(10);
        harness.deps.suspendAndDrainForScopeTransition.mockImplementationOnce(async () => {
            harness.plexAuth.readStoredCredentialsAndClearCorruption.mockReturnValue({
                kind: 'available',
                credentials: {
                    ...read.credentials,
                    activeToken: { ...read.credentials.activeToken, username: 'Updated' },
                },
            });
        });

        await expect(runtime.selectServer('candidate')).resolves.toMatchObject({ kind: 'selected' });
        expect(mockLocalStorage.getItem(selectedKey)).toBe('candidate');
    });

    it('reports unavailable credentials before probing', async () => {
        const { harness, runtime, probe } = await startWithSavedServer(false);
        probe.mockClear();
        harness.plexAuth.readStoredCredentialsAndClearCorruption.mockReturnValue({ kind: 'missing' });

        await expect(runtime.selectServer('candidate')).resolves.toEqual({
            kind: 'selection_failed',
            reason: 'auth_required',
        });
        expect(probe).not.toHaveBeenCalled();
        expect(mockLocalStorage.getItem(selectedKey)).toBe('old-server');
    });

    it('does not probe or overwrite a prior preference when its initial read is blocked', async () => {
        const { harness, runtime, probe } = await startWithSavedServer(false);
        mockLocalStorage.getItem.mockImplementationOnce(() => { throw new Error('Storage unavailable'); });
        probe.mockClear().mockResolvedValue(10);

        await expect(runtime.selectServer('candidate')).rejects.toThrow('preference is unavailable');
        expect(probe).not.toHaveBeenCalled();
        expect(mockLocalStorage.getItem(selectedKey)).toBe('old-server');
        expect(harness.deps.resumeAfterScopeTransition).not.toHaveBeenCalled();
    });

    it('requires durable restore readback and can retry a saved-only rollback', async () => {
        const { harness, discovery, runtime, probe } = await startWithSavedServer(false);
        probe.mockResolvedValue(10);
        harness.initialization.runSelectedServerTransaction.mockImplementationOnce(async () => {
            mockLocalStorage.setItem.mockImplementationOnce(() => undefined);
            return { kind: 'failed', error: new Error('selected startup failed') };
        });

        await expect(runtime.selectServer('candidate')).rejects.toThrow('discovery_restore');
        expect(runtime.getQuarantineState()).toMatchObject({ kind: 'quarantined' });
        expect(mockLocalStorage.getItem(selectedKey)).toBe('candidate');
        expect(harness.deps.resumeAfterScopeTransition).not.toHaveBeenCalled();

        await expect(runtime.retryQuarantineRecovery()).resolves.toBe('server-select');
        expect(runtime.getQuarantineState()).toEqual({ kind: 'clear' });
        expect(mockLocalStorage.getItem(selectedKey)).toBe('old-server');
        expect(discovery.getSelectedServer()).toBeNull();
    });

    it('rolls back a candidate write that storage silently drops before issuing a receipt', async () => {
        const { harness, discovery, runtime, probe } = await startWithSavedServer(false);
        probe.mockResolvedValue(10);
        mockLocalStorage.setItem.mockImplementationOnce(() => undefined);
        const serverChanges = jest.fn();
        discovery.on('serverChange', serverChanges);

        await expect(runtime.selectServer('candidate')).rejects.toThrow('could not be verified');
        expect(serverChanges).not.toHaveBeenCalled();
        expect(harness.initialization.runSelectedServerTransaction).not.toHaveBeenCalled();
        expect(runtime.getQuarantineState()).toEqual({ kind: 'clear' });
        expect(discovery.captureCurrentSelectionReceipt()).toBeNull();
        expect(mockLocalStorage.getItem(selectedKey)).toBe('old-server');
    });

    it('restores live A if removing the scoped preference fails during clear', async () => {
        const { harness, discovery, runtime } = await startWithSavedServer(true);
        mockLocalStorage.removeItem.mockImplementationOnce(() => { throw new Error('Blocked remove'); });
        const serverChanges = jest.fn();
        discovery.on('serverChange', serverChanges);

        await expect(runtime.clearSelectedServer()).rejects.toThrow('could not be verified');
        expect(serverChanges).not.toHaveBeenCalled();
        expect(harness.deps.openServerSelect).not.toHaveBeenCalled();
        expect(runtime.getSelectedServerId()).toBe('old-server');
        expect(mockLocalStorage.getItem(selectedKey)).toBe('old-server');
    });

    it('does not clear a replacement storage namespace after draining', async () => {
        const { harness, discovery, runtime } = await startWithSavedServer(true);
        mockLocalStorage.setItem('replacement-selection', 'candidate');
        harness.deps.suspendAndDrainForScopeTransition.mockImplementationOnce(async () => {
            discovery.setStorageKeys('replacement-selection', 'replacement-health');
        });

        await expect(runtime.clearSelectedServer()).rejects.toThrow('discovery_restore');
        expect(mockLocalStorage.getItem('replacement-selection')).toBe('candidate');
        expect(mockLocalStorage.getItem(selectedKey)).toBe('old-server');
        expect(harness.deps.openServerSelect).not.toHaveBeenCalled();
    });
});
