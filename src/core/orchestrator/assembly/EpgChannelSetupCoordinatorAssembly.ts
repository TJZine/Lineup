import type { ChannelConfig, IChannelManager, ResolvedChannelContent } from '../../../modules/scheduler/channel-manager';
import type { IChannelScheduler, ScheduleConfig } from '../../../modules/scheduler/scheduler';
import type { IEPGComponent } from '../../../modules/ui/epg/interfaces';
import { EPGCoordinator } from '../../../modules/ui/epg/coordinator/EPGCoordinator';
import type { EpgScheduleRefreshOptions } from '../../../modules/ui/epg/coordinator/EPGCoordinatorContracts';
import { withEpgVisibleRangeChangeBinding } from '../../../modules/ui/epg/component/EPGConfigBindings';
import type { EPGConfig, EPGUiStatus, EpgVisibleRange } from '../../../modules/ui/epg/types';
import type { ChannelSwitchOutcome } from '../../../types/channelSwitch';
import { ChannelSetupBuildScratchStore } from '../../channel-setup/build/ChannelSetupBuildScratchStore';
import { ChannelSetupCoordinator } from '../../channel-setup/ChannelSetupCoordinator';
import { ChannelSetupRecordStore } from '../../channel-setup/persistence/ChannelSetupRecordStore';
import type { ChannelSetupWorkflowPortOwners } from '../../channel-setup/workflow/createChannelSetupWorkflowPort';
import { createLazyChannelSetupWorkflowPortOwners } from '../../channel-setup/workflow/LazyChannelSetupWorkflowPortOwners';
import type { GuideSelectionSnapshot } from '../../channel-tuning';
import {
    safeLocalStorageGet,
    safeLocalStorageRemoveWithResult,
    safeLocalStorageSetWithResult,
} from '../../../utils/storage';
import type { OrchestratorCoordinatorAssemblyInput } from './OrchestratorCoordinatorContracts';

export function buildEpgCoordinator(input: OrchestratorCoordinatorAssemblyInput): EPGCoordinator {
    const {
        modules: { epg, channelManager, scheduler, navigation },
        moduleStatus,
        init,
        config,
        schedule: {
            getLocalMidnightMs,
            buildDailyScheduleConfig,
            lastChannelChangeSource,
            setLastChannelChangeSource,
        },
        epgDebugRuntime,
        nowPlaying,
        actions: { switchToChannelWithOutcome, onOverlayVisibilityChange },
        stores: { epgPreferencesStore },
        diagnostics: { appendIssueDiagnostic },
    } = input;
    return new EPGCoordinator({
        getEpg: (): IEPGComponent | null => epg,
        getChannelManager: (): IChannelManager | null => channelManager,
        getScheduler: (): IChannelScheduler | null => scheduler,
        getEpgUiStatus: (): EPGUiStatus => moduleStatus.getRuntimeStatus('epg-ui'),
        canOpenEpg: (): boolean => {
            const currentScreen = navigation.getCurrentScreen();
            return (
                (currentScreen === 'player' || currentScreen === 'guide') &&
                !navigation.isModalOpen()
            );
        },
        ensureEpgInitialized: (): Promise<void> => init.ensureEpgInitialized(),
        getEpgConfig: (): EPGConfig | null => config?.epgConfig ?? null,
        getLocalMidnightMs: (timeMs: number): number => getLocalMidnightMs(timeMs),
        debugRuntime: epgDebugRuntime,
        buildDailyScheduleConfig: (
            channel: ChannelConfig,
            items: ResolvedChannelContent['items'],
            referenceTimeMs: number
        ): ScheduleConfig => buildDailyScheduleConfig(channel, items, referenceTimeMs),
        getPreserveFocusOnOpen: (): boolean => lastChannelChangeSource() === 'guide',
        setLastChannelChangeSourceToGuide: (): void => {
            setLastChannelChangeSource('guide');
        },
        switchToChannel: (
            channelId: string,
            options?: { guideSelectionSnapshot?: GuideSelectionSnapshot }
        ): Promise<ChannelSwitchOutcome> =>
            switchToChannelWithOutcome(channelId, options),
        onVisibilityChange: (visible: boolean): void => {
            onOverlayVisibilityChange(visible);
        },
        navigateFromGuide: (route): void => {
            if (navigation.getCurrentScreen() === 'guide' && !navigation.isModalOpen()) {
                if (route === 'server-select') {
                    navigation.goTo('server-select', { allowAutoConnect: false });
                } else {
                    navigation.goTo(route);
                }
            }
        },
        reportEpgInitWarning: (): void => {
            nowPlaying.handler()?.({
                message: 'Guide unavailable right now. Try again.',
                type: 'warning',
            });
        },
        epgPreferencesStore,
        appendIssueDiagnostic,
    });
}

export function bindEpgVisibleRangeChange(
    config: OrchestratorCoordinatorAssemblyInput['config'],
    epgCoordinator: EPGCoordinator
): void {
    if (!config?.epgConfig) {
        return;
    }
    config.epgConfig =
        withEpgVisibleRangeChangeBinding(
            config.epgConfig,
            (range: EpgVisibleRange): void => {
                epgCoordinator.handleVisibleRangeChange(range);
            }
        ) ?? config.epgConfig;
}

export interface ChannelSetupOwners {
    coordinator: ChannelSetupCoordinator;
    portOwners: ChannelSetupWorkflowPortOwners;
}

export function buildChannelSetupOwners(
    input: OrchestratorCoordinatorAssemblyInput,
    epgCoordinator: EPGCoordinator
): ChannelSetupOwners {
    const {
        schedule: { getActiveUserId, getSelectedServerId: readSelectedServerId },
        diagnostics: { appendIssueDiagnostic },
        modules: { channelManager, navigation, plexLibrary },
        init,
    } = input;
    const recordStore = new ChannelSetupRecordStore({
        storageGet: safeLocalStorageGet,
        storageSet: safeLocalStorageSetWithResult,
        storageRemove: safeLocalStorageRemoveWithResult,
        getActiveUserId,
        appendDiagnostic: (event): void => {
            appendIssueDiagnostic(
                'channel-setup-record',
                'channel-setup.record.persistence',
                event
            );
        },
    });
    const buildScratchStore = new ChannelSetupBuildScratchStore();
    const getSelectedServerId = (): string | null => readSelectedServerId();
    const getExistingChannelCount = (): number => channelManager.getAllChannels().length;
    const coordinator = new ChannelSetupCoordinator({
        recordStore,
        scratchStore: buildScratchStore,
        navigation,
        getSelectedServerId,
        getExistingChannelCount,
    });
    return {
        coordinator,
        portOwners: createLazyChannelSetupWorkflowPortOwners({
            plexLibrary,
            channelManager,
            scratchStore: buildScratchStore,
            recordStore,
            ensureEpgInitialized: (): Promise<void> => init.ensureEpgInitialized(),
            clearSelectedChannelScheduleSnapshot: (): void => {
                epgCoordinator.clearSelectedChannelScheduleSnapshot();
            },
            primeEpgChannels: (): void => {
                epgCoordinator.primeEpgChannels();
            },
            refreshEpgSchedules: (options?: EpgScheduleRefreshOptions) =>
                epgCoordinator.refreshEpgSchedules(options),
            clearRerunRequest: (): void => {
                coordinator.clearRerunRequest();
            },
            getActiveUserId,
            getSelectedServerId,
            getExistingChannelCount,
        }),
    };
}
