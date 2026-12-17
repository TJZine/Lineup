import {
    AppLazyScreenPortFactory,
    createChannelSetupRuntimePort,
    createChannelSetupScreenWorkflowPort,
} from '../deferred-screens/AppLazyScreenPortFactory';
import type { ChannelSetupWorkflowPort } from '../../channel-setup/workflow/ChannelSetupWorkflowPort';
import type { ChannelSetupScreenWorkflowPort } from '../../channel-setup/workflow/ChannelSetupScreenWorkflowPort';
import type { ChannelSetupCompletionResult } from '../../channel-setup/types';
import type {
    EpgDegradedScheduleRefreshResult,
    EpgReadyScheduleRefreshResult,
} from '../../../shared/epgRefresh';
import type { AppShellServerSelectionResult } from '../runtime/AppShellRuntimeContracts';

const READY_EPG_REFRESH: EpgReadyScheduleRefreshResult = {
    readiness: 'ready',
    attemptedChannelCount: 1,
    immediateReadyChannelCount: 1,
    backgroundQueuedChannelCount: 0,
    failedChannelCount: 0,
    staleCacheChannelCount: 0,
    firstVisibleScheduleReady: true,
};

type MockRuntimeOrchestrator = {
    requestAuthPin: jest.Mock;
    pollForPin: jest.Mock;
    cancelPin: jest.Mock;
    getHomeUsers: jest.Mock;
    switchHomeUser: jest.Mock;
    useMainAccountProfile: jest.Mock;
    signOutPlex: jest.Mock;
    discoverServers: jest.Mock;
    selectServer: jest.Mock<
        Promise<AppShellServerSelectionResult>,
        [serverId: string, options?: { signal?: AbortSignal | null }]
    >;
    clearSelectedServer: jest.Mock<Promise<void>, []>;
    getSelectedServerScreenState: jest.Mock;
    getChannelSetupWorkflowPort: jest.Mock;
    getSelectedServerId: jest.Mock;
    openServerSelect: jest.Mock;
    requestChannelSetupRerun: jest.Mock;
    setSubtitleTrack: jest.Mock;
    onGuideSettingChange: jest.Mock;
    getActiveUsername: jest.Mock;
    getTheme: jest.Mock;
    setTheme: jest.Mock;
    getThemePersistenceResult: jest.Mock;
    retryThemePersistence: jest.Mock;
    updateSettingsPlaybackPolicy: jest.Mock;
    setOverlayTransparency: jest.Mock;
    setAccessibilityPreference: jest.Mock;
    switchProfileFromSettings: jest.Mock;
    switchServerFromSettings: jest.Mock;
    signOutFromSettings: jest.Mock;
    getNavigation: jest.Mock;
};

const createScreenWorkflowPort = (): jest.Mocked<ChannelSetupScreenWorkflowPort> => ({
    invalidateFacetSnapshot: jest.fn(),
    invalidateSessionData: jest.fn(),
    getLibrariesForSetup: jest.fn((_signal?: AbortSignal | null) => Promise.resolve([])),
    getChannelSetupRecord: jest.fn((_serverId: string) => null),
    getSetupContextForSelectedServer: jest.fn(() => 'unknown'),
    getSetupPreview: jest.fn((_config, _options) => Promise.resolve({
        estimates: {
            total: 0,
            collections: 0,
            playlists: 0,
            genres: 0,
            directors: 0,
            decades: 0,
            recentlyAdded: 0,
            studios: 0,
            actors: 0,
        },
        warnings: [],
        reachedMaxChannels: false,
        excludedByLimit: 0,
    })),
    getSetupReview: jest.fn((_config, _options) => Promise.resolve({
        preview: {
            estimates: {
                total: 0,
                collections: 0,
                playlists: 0,
                genres: 0,
                directors: 0,
                decades: 0,
                recentlyAdded: 0,
                studios: 0,
                actors: 0,
            },
            warnings: [],
            reachedMaxChannels: false,
            excludedByLimit: 0,
        },
        diff: {
            summary: { created: 0, removed: 0, unchanged: 0 },
            samples: { created: [], removed: [], unchanged: [] },
        },
    })),
    scanSetupInventory: jest.fn().mockResolvedValue({ scopeKey: '', generation: 0, libraries: [], acceptedReadyLibraryIds: [] }),
    retrySetupInventory: jest.fn(),
    applySetupReview: jest.fn((_reviewId, _config, _consent, _options) => Promise.resolve({ kind: 'no-change', summary: {
        created: 0,
        skipped: 0,
        reachedMaxChannels: false,
        errorCount: 0,
        canceled: false,
        lastTask: 'done',
    } })),
    cancelPreparedReview: jest.fn(),
    markSetupComplete: jest.fn((_serverId, _setupConfig, _expectedScopeKey) => ({
        ok: true,
        record: { serverId: _serverId },
    } as ChannelSetupCompletionResult)),
});

const createChannelSetupWorkflowPortFixture = (): jest.Mocked<ChannelSetupWorkflowPort> => ({
    ...createScreenWorkflowPort(),
    getSetupPlanDiagnostics: jest.fn().mockResolvedValue({
        status: 'ready',
        diagnostics: null,
        warnings: [],
        reachedMaxChannels: false,
    }),
});

const makeSelectedServerResult = (): Extract<
    AppShellServerSelectionResult,
    { kind: 'selected' }
> => ({
    kind: 'selected',
    epgRefresh: { kind: 'succeeded', result: READY_EPG_REFRESH },
});

const makeOrchestrator = (): MockRuntimeOrchestrator => ({
    requestAuthPin: jest.fn().mockResolvedValue({ id: 1 }),
    pollForPin: jest.fn().mockResolvedValue({ id: 1, authToken: 'token' }),
    cancelPin: jest.fn().mockResolvedValue(undefined),
    getHomeUsers: jest.fn().mockResolvedValue([]),
    switchHomeUser: jest.fn().mockResolvedValue(undefined),
    useMainAccountProfile: jest.fn().mockResolvedValue(undefined),
    signOutPlex: jest.fn().mockResolvedValue(undefined),
    discoverServers: jest.fn().mockResolvedValue([]),
    selectServer: jest.fn().mockResolvedValue(makeSelectedServerResult()),
    clearSelectedServer: jest.fn().mockResolvedValue(undefined),
    getSelectedServerScreenState: jest.fn().mockReturnValue({
        selectedServerId: 'server-1',
        serverHealth: {
            'server-1': {
                status: 'ok',
                type: 'local',
            },
        },
    }),
    getChannelSetupWorkflowPort: jest.fn().mockReturnValue(createChannelSetupWorkflowPortFixture()),
    getSelectedServerId: jest.fn().mockReturnValue('server-1'),
    openServerSelect: jest.fn(),
    requestChannelSetupRerun: jest.fn(() => ({ ok: true as const, serverId: 'server-1' })),
    setSubtitleTrack: jest.fn().mockResolvedValue(undefined),
    onGuideSettingChange: jest.fn(),
    getActiveUsername: jest.fn().mockReturnValue('UnitTestUser'),
    getTheme: jest.fn().mockReturnValue('ember-steel'),
    setTheme: jest.fn().mockReturnValue({ ok: true, effectiveValue: 'swiss', migration: null }),
    getThemePersistenceResult: jest.fn().mockReturnValue({ ok: true, effectiveValue: 'ember-steel', migration: null }),
    retryThemePersistence: jest.fn().mockReturnValue({ ok: true, effectiveValue: 'ember-steel', migration: null }),
    updateSettingsPlaybackPolicy: jest.fn(),
    setOverlayTransparency: jest.fn(),
    setAccessibilityPreference: jest.fn(),
    switchProfileFromSettings: jest.fn(),
    switchServerFromSettings: jest.fn(),
    signOutFromSettings: jest.fn().mockResolvedValue(undefined),
    getNavigation: jest.fn().mockReturnValue({ replaceScreen: jest.fn() }),
});

const createFactory = (runtime: MockRuntimeOrchestrator | null): AppLazyScreenPortFactory =>
    new AppLazyScreenPortFactory({
        openCustomChannelStudio: jest.fn(),
        openChannelsFromSettings: jest.fn(),
        goBackFromChannelSetupLibraries: jest.fn(),
        getNavigationRuntime: (): MockRuntimeOrchestrator | null => runtime,
        getAuthRuntime: (): MockRuntimeOrchestrator | null => runtime,
        getProfileRuntime: (): MockRuntimeOrchestrator | null => runtime,
        getServerSelectionRuntime: (): MockRuntimeOrchestrator | null => runtime,
        getChannelSetupRuntime: () => createChannelSetupRuntimePort(runtime),
        getSettingsRuntime: (): MockRuntimeOrchestrator | null => runtime,
    });

describe('AppLazyScreenPortFactory', () => {
    it('returns null for all screen port creators without an orchestrator', (): void => {
        const factory = createFactory(null);

        expect(factory.createAuthScreenPorts()).toBeNull();
        expect(factory.createProfileSelectScreenPorts()).toBeNull();
        expect(factory.createServerSelectScreenPorts()).toBeNull();
        expect(factory.createChannelSetupScreenInput()).toBeNull();
        expect(factory.createSettingsRuntimePorts()).toBeNull();
        expect(factory.getNavigation()).toBeNull();
    });

    it('creates auth/profile/server ports that stay scoped to each screen contract and delegate to the orchestrator', async (): Promise<void> => {
        const orchestrator = makeOrchestrator();
        const navigation = { replaceScreen: jest.fn() };
        orchestrator.getNavigation.mockReturnValue(navigation);
        const factory = createFactory(orchestrator);

        const authPorts = factory.createAuthScreenPorts();
        const profilePorts = factory.createProfileSelectScreenPorts();
        const serverPorts = factory.createServerSelectScreenPorts();

        expect(authPorts).not.toBeNull();
        expect(profilePorts).not.toBeNull();
        expect(serverPorts).not.toBeNull();

        expect(typeof authPorts?.requestAuthPin).toBe('function');
        expect(typeof authPorts?.pollForPin).toBe('function');
        expect(typeof authPorts?.cancelPin).toBe('function');
        expect(typeof authPorts?.getNavigation).toBe('function');
        expect(typeof profilePorts?.getHomeUsers).toBe('function');
        expect(typeof profilePorts?.switchHomeUser).toBe('function');
        expect(typeof profilePorts?.useMainAccountProfile).toBe('function');
        expect(typeof profilePorts?.signOutPlex).toBe('function');
        expect(typeof profilePorts?.getNavigation).toBe('function');
        expect(typeof serverPorts?.discoverServers).toBe('function');
        expect(typeof serverPorts?.selectServer).toBe('function');
        expect(typeof serverPorts?.clearSelectedServer).toBe('function');
        expect(typeof serverPorts?.getSelectedServerScreenState).toBe('function');
        expect(typeof serverPorts?.requestChannelSetupRerun).toBe('function');
        expect(typeof serverPorts?.getNavigation).toBe('function');

        const authRequestController = new AbortController();
        await authPorts?.requestAuthPin({ signal: authRequestController.signal });
        const authPollController = new AbortController();
        await authPorts?.pollForPin(123, { signal: authPollController.signal });
        await authPorts?.cancelPin(123);
        expect(authPorts?.getNavigation()).toBe(navigation);

        const profileController = new AbortController();
        await profilePorts?.getHomeUsers({ signal: profileController.signal });
        await profilePorts?.switchHomeUser('user-1', {
            pin: '4321',
            signal: profileController.signal,
        });
        await profilePorts?.useMainAccountProfile();
        await profilePorts?.signOutPlex();
        expect(profilePorts?.getNavigation()).toBe(navigation);

        const discoveryController = new AbortController();
        await serverPorts?.discoverServers({
            forceRefresh: true,
            signal: discoveryController.signal,
        });
        await expect(serverPorts?.selectServer('server-1')).resolves.toEqual(makeSelectedServerResult());
        await serverPorts?.clearSelectedServer();
        expect(serverPorts?.getSelectedServerScreenState()).toEqual({
            selectedServerId: 'server-1',
            serverHealth: {
                'server-1': {
                    status: 'ok',
                    type: 'local',
                },
            },
        });
        serverPorts?.requestChannelSetupRerun();
        expect(serverPorts?.getNavigation()).toBe(navigation);

        expect(orchestrator.requestAuthPin).toHaveBeenCalledWith({ signal: authRequestController.signal });
        expect(orchestrator.pollForPin).toHaveBeenCalledWith(123, { signal: authPollController.signal });
        expect(orchestrator.cancelPin).toHaveBeenCalledWith(123);
        expect(orchestrator.getHomeUsers).toHaveBeenCalledWith({ signal: profileController.signal });
        expect(orchestrator.switchHomeUser).toHaveBeenCalledWith('user-1', {
            pin: '4321',
            signal: profileController.signal,
        });
        expect(orchestrator.useMainAccountProfile).toHaveBeenCalledTimes(1);
        expect(orchestrator.signOutPlex).toHaveBeenCalledTimes(1);
        expect(orchestrator.discoverServers).toHaveBeenCalledWith({
            forceRefresh: true,
            signal: discoveryController.signal,
        });
        expect(orchestrator.selectServer.mock.calls[0]?.[0]).toBe('server-1');
        expect(orchestrator.clearSelectedServer).toHaveBeenCalledTimes(1);
        expect(orchestrator.getSelectedServerScreenState).toHaveBeenCalledTimes(1);
        expect(orchestrator.requestChannelSetupRerun).toHaveBeenCalledTimes(1);
        expect(orchestrator.getNavigation).toHaveBeenCalledTimes(3);

        expect('selectServer' in (authPorts ?? {})).toBe(false);
        expect('requestAuthPin' in (profilePorts ?? {})).toBe(false);
        expect('switchHomeUser' in (serverPorts ?? {})).toBe(false);
    });

    it('adapts server-select selection failures without exposing orchestrator result details', async (): Promise<void> => {
        const orchestrator = makeOrchestrator();
        orchestrator.selectServer.mockResolvedValueOnce({
            kind: 'selection_failed',
            reason: 'auth_required',
        });
        const factory = createFactory(orchestrator);

        const serverPorts = factory.createServerSelectScreenPorts();

        await expect(serverPorts?.selectServer('server-1')).resolves.toEqual({
            kind: 'selection_failed',
            reason: 'auth_required',
        });
        expect(orchestrator.selectServer.mock.calls[0]?.[0]).toBe('server-1');
    });

    it('preserves structured degraded EPG refresh detail across the server-select port boundary', async (): Promise<void> => {
        const orchestrator = makeOrchestrator();
        const refreshResult: EpgDegradedScheduleRefreshResult = {
            ...READY_EPG_REFRESH,
            readiness: 'partial',
            immediateReadyChannelCount: 0,
            failedChannelCount: 1,
        };
        orchestrator.selectServer.mockResolvedValueOnce({
            ...makeSelectedServerResult(),
            epgRefresh: { kind: 'degraded', result: refreshResult },
        });
        const serverPorts = createFactory(orchestrator).createServerSelectScreenPorts();

        const result = await serverPorts?.selectServer('server-1');

        expect(result).toMatchObject({
            kind: 'selected',
            epgRefresh: { kind: 'degraded', result: refreshResult },
        });
        expect(result?.kind === 'selected' && result.epgRefresh.kind === 'degraded'
            ? result.epgRefresh.result
            : null).toBe(refreshResult);
    });

    it('forwards server-select cancellation options to the orchestrator runtime', async (): Promise<void> => {
        const orchestrator = makeOrchestrator();
        const factory = createFactory(orchestrator);
        const serverPorts = factory.createServerSelectScreenPorts();
        const options = { signal: new AbortController().signal };

        await expect(serverPorts?.selectServer('server-1', options)).resolves.toEqual(makeSelectedServerResult());

        expect(orchestrator.selectServer).toHaveBeenCalledWith('server-1', options);
    });

    it('rejects unhandled server-select result kinds instead of treating them as selected', async (): Promise<void> => {
        const orchestrator = makeOrchestrator();
        orchestrator.selectServer.mockResolvedValueOnce({
            kind: 'selection_deferred',
        } as never);
        const factory = createFactory(orchestrator);

        const serverPorts = factory.createServerSelectScreenPorts();

        await expect(serverPorts?.selectServer('server-1')).rejects.toThrow(
            'Unhandled server selection result kind: selection_deferred'
        );
        expect(orchestrator.selectServer.mock.calls[0]?.[0]).toBe('server-1');
    });

    it('projects the full channel setup workflow port into the screen-only workflow contract', async (): Promise<void> => {
        const fullWorkflowPort = createChannelSetupWorkflowPortFixture();
        const signal = new AbortController().signal;
        const config = { serverId: 'server-1' } as Parameters<ChannelSetupScreenWorkflowPort['getSetupPreview']>[0];
        const buildOptions = {
            signal,
            onProgress: jest.fn(),
        };

        const screenWorkflowPort = createChannelSetupScreenWorkflowPort(fullWorkflowPort);

        expect(screenWorkflowPort).not.toBe(fullWorkflowPort);
        expect('getSetupPlanDiagnostics' in screenWorkflowPort).toBe(false);

        screenWorkflowPort.invalidateFacetSnapshot();
        screenWorkflowPort.invalidateSessionData();
        await screenWorkflowPort.getLibrariesForSetup(signal);
        screenWorkflowPort.getChannelSetupRecord('server-1');
        screenWorkflowPort.getSetupContextForSelectedServer();
        await screenWorkflowPort.getSetupPreview(config, { signal });
        await screenWorkflowPort.getSetupReview(config, { signal });
        await screenWorkflowPort.scanSetupInventory(config, { signal });
        screenWorkflowPort.retrySetupInventory('lib-1');
        await screenWorkflowPort.applySetupReview('review-1', config,
            { removalConfirmedForReviewId: 'review-1', wholeLineupReplacementConfirmedForReviewId: null }, buildOptions);
        screenWorkflowPort.cancelPreparedReview();
        screenWorkflowPort.markSetupComplete('server-1', config, 'scope-key');

        expect(fullWorkflowPort.invalidateFacetSnapshot).toHaveBeenCalledTimes(1);
        expect(fullWorkflowPort.invalidateSessionData).toHaveBeenCalledTimes(1);
        expect(fullWorkflowPort.getLibrariesForSetup).toHaveBeenCalledWith(signal);
        expect(fullWorkflowPort.getChannelSetupRecord).toHaveBeenCalledWith('server-1');
        expect(fullWorkflowPort.getSetupContextForSelectedServer).toHaveBeenCalledTimes(1);
        expect(fullWorkflowPort.getSetupPreview).toHaveBeenCalledWith(config, { signal });
        expect(fullWorkflowPort.getSetupReview).toHaveBeenCalledWith(config, { signal });
        expect(fullWorkflowPort.scanSetupInventory).toHaveBeenCalledWith(config, { signal });
        expect(fullWorkflowPort.retrySetupInventory).toHaveBeenCalledWith('lib-1');
        expect(fullWorkflowPort.applySetupReview).toHaveBeenCalledWith('review-1', config,
            { removalConfirmedForReviewId: 'review-1', wholeLineupReplacementConfirmedForReviewId: null }, buildOptions);
        expect(fullWorkflowPort.cancelPreparedReview).toHaveBeenCalledTimes(1);
        expect(fullWorkflowPort.markSetupComplete).toHaveBeenCalledWith('server-1', config, 'scope-key');
        expect(fullWorkflowPort.getSetupPlanDiagnostics).not.toHaveBeenCalled();
    });

    it('creates a channel-setup runtime port from the app-shell source runtime', async (): Promise<void> => {
        const orchestrator = makeOrchestrator();
        const workflowPort = createChannelSetupWorkflowPortFixture();
        orchestrator.getChannelSetupWorkflowPort.mockReturnValue(workflowPort);

        const runtimePort = createChannelSetupRuntimePort(orchestrator);
        const screenWorkflowPort = runtimePort?.getChannelSetupScreenWorkflowPort();

        expect(runtimePort).not.toBeNull();
        expect(screenWorkflowPort).not.toBe(workflowPort);
        expect('getSetupPlanDiagnostics' in (screenWorkflowPort ?? {})).toBe(false);
        screenWorkflowPort?.invalidateFacetSnapshot();
        screenWorkflowPort?.invalidateSessionData();
        expect(workflowPort.invalidateFacetSnapshot).toHaveBeenCalledTimes(1);
        expect(workflowPort.invalidateSessionData).toHaveBeenCalledTimes(1);
        expect(runtimePort?.getSelectedServerId()).toBe('server-1');
        runtimePort?.openServerSelect();

        expect(orchestrator.getChannelSetupWorkflowPort).toHaveBeenCalledTimes(1);
        expect(orchestrator.openServerSelect).toHaveBeenCalledTimes(1);
    });

    it('returns null channel-setup runtime port without a source runtime', (): void => {
        expect(createChannelSetupRuntimePort(null)).toBeNull();
    });

    it('creates channel-setup input that delegates workflow and screen ports through orchestrator', async (): Promise<void> => {
        const orchestrator = makeOrchestrator();
        const workflowPort = createChannelSetupWorkflowPortFixture();
        orchestrator.getChannelSetupWorkflowPort.mockReturnValue(workflowPort);

        const factory = createFactory(orchestrator);

        const channelSetupInput = factory.createChannelSetupScreenInput();

        expect(channelSetupInput).not.toBeNull();
        expect(channelSetupInput?.workflowPort).not.toBe(workflowPort);
        expect('getSetupPlanDiagnostics' in (channelSetupInput?.workflowPort ?? {})).toBe(false);
        const selectedServerStorageGetter = 'getSelectedServer' + 'StorageKey';
        const serverHealthStorageGetter = 'getServerHealth' + 'StorageKey';
        expect(selectedServerStorageGetter in (channelSetupInput?.screenPorts ?? {})).toBe(false);
        expect(serverHealthStorageGetter in (channelSetupInput?.screenPorts ?? {})).toBe(false);
        channelSetupInput?.workflowPort.invalidateFacetSnapshot();
        channelSetupInput?.workflowPort.invalidateSessionData();

        expect(channelSetupInput?.screenPorts.getSelectedServerId()).toBe('server-1');
        channelSetupInput?.screenPorts.openServerSelect();

        expect(orchestrator.openServerSelect).toHaveBeenCalledTimes(1);
        expect(orchestrator.getChannelSetupWorkflowPort).toHaveBeenCalledTimes(1);
        expect(workflowPort.invalidateFacetSnapshot).toHaveBeenCalledTimes(1);
        expect(workflowPort.invalidateSessionData).toHaveBeenCalledTimes(1);
    });

    it('looks up channel-setup navigation from the current orchestrator at call time', (): void => {
        const firstNavigation = { replaceScreen: jest.fn() };
        const secondNavigation = { replaceScreen: jest.fn() };
        const firstOrchestrator = makeOrchestrator();
        const secondOrchestrator = makeOrchestrator();
        firstOrchestrator.getNavigation.mockReturnValue(firstNavigation);
        secondOrchestrator.getNavigation.mockReturnValue(secondNavigation);

        let currentOrchestrator: MockRuntimeOrchestrator = firstOrchestrator;
        const factory = new AppLazyScreenPortFactory({
            openCustomChannelStudio: jest.fn(),
            openChannelsFromSettings: jest.fn(),
            goBackFromChannelSetupLibraries: jest.fn(),
            getNavigationRuntime: (): MockRuntimeOrchestrator => currentOrchestrator,
            getAuthRuntime: (): MockRuntimeOrchestrator => currentOrchestrator,
            getProfileRuntime: (): MockRuntimeOrchestrator => currentOrchestrator,
            getServerSelectionRuntime: (): MockRuntimeOrchestrator => currentOrchestrator,
            getChannelSetupRuntime: (): ReturnType<typeof createChannelSetupRuntimePort> =>
                createChannelSetupRuntimePort(currentOrchestrator),
            getSettingsRuntime: (): MockRuntimeOrchestrator => currentOrchestrator,
        });

        const channelSetupInput = factory.createChannelSetupScreenInput();
        expect(channelSetupInput?.screenPorts.getNavigation()).toBe(firstNavigation);

        currentOrchestrator = secondOrchestrator;

        expect(channelSetupInput?.screenPorts.getNavigation()).toBe(secondNavigation);
    });

    it('creates settings runtime ports for subtitle reset and guide-setting updates', async (): Promise<void> => {
        const orchestrator = makeOrchestrator();
        const factory = createFactory(orchestrator);

        const settingsRuntimePorts = factory.createSettingsRuntimePorts();
        expect(settingsRuntimePorts).not.toBeNull();
        expect(settingsRuntimePorts?.getActiveUsername()).toBe('UnitTestUser');
        expect(settingsRuntimePorts?.getTheme()).toBe('ember-steel');

        await settingsRuntimePorts?.clearSubtitleTrack();
        settingsRuntimePorts?.onGuideSettingChange({ key: 'libraryTabs', enabled: true });
        expect(settingsRuntimePorts?.setTheme('swiss')).toEqual({ ok: true, effectiveValue: 'swiss', migration: null });
        settingsRuntimePorts?.updateSettingsPlaybackPolicy(true);
        settingsRuntimePorts?.setOverlayTransparency('reduced');
        settingsRuntimePorts?.setAccessibilityPreference('largeFocus', true);

        expect(orchestrator.setSubtitleTrack).toHaveBeenCalledWith(null);
        expect(orchestrator.onGuideSettingChange).toHaveBeenCalledWith({ key: 'libraryTabs', enabled: true });
        expect(orchestrator.setTheme).toHaveBeenCalledWith('swiss');
        expect(orchestrator.updateSettingsPlaybackPolicy).toHaveBeenCalledWith(true);
        expect(orchestrator.setOverlayTransparency).toHaveBeenCalledWith('reduced');
        expect(orchestrator.setAccessibilityPreference).toHaveBeenCalledWith('largeFocus', true);
    });
});
