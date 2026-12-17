import { CHANNEL_INPUT_CONFIG } from '../../../modules/navigation';
import {
    NavigationCoordinator,
    type NavigationCoordinatorHandlers,
} from '../../../modules/navigation/coordinator/NavigationCoordinator';
import { createNavigationCoordinatorRuntimeServices } from '../../../modules/navigation/coordinator/NavigationCoordinatorRuntimeServices';
import type {
    NavigationChannelSwitchOutcome,
    NavigationChannelSwitchingPort,
    NavigationMiniGuideIntent,
    NavigationMiniGuidePort,
    NavigationPlayerOsdIntent,
    NavigationPlaybackPort,
} from '../../../modules/navigation/contracts/NavigationFeaturePorts';
import { NavigationChannelNumberHandler } from '../../../modules/navigation/handlers/NavigationChannelNumberHandler';
import { NavigationKeyModeRouter } from '../../../modules/navigation/handlers/NavigationKeyModeRouter';
import { NavigationModalEffectsHandler } from '../../../modules/navigation/handlers/NavigationModalEffectsHandler';
import { NavigationRepeatHandler } from '../../../modules/navigation/handlers/NavigationRepeatHandler';
import {
    NavigationScreenEffectsHandler,
    type NavigationUiGuardsPort,
} from '../../../modules/navigation/handlers/NavigationScreenEffectsHandler';
import type { ChannelConfig, IChannelManager, ResolvedChannelContent } from '../../../modules/scheduler/channel-manager';
import type { IChannelScheduler, ScheduleConfig } from '../../../modules/scheduler/scheduler';
import type { IMiniGuideOverlay } from '../../../modules/ui/mini-guide';
import { MiniGuideCoordinator } from '../../../modules/ui/mini-guide';
import type { ChannelSetupCoordinator } from '../../channel-setup/ChannelSetupCoordinator';
import type { EPGCoordinator } from '../../../modules/ui/epg/coordinator/EPGCoordinator';
import type { PlayerOsdCoordinator } from '../../../modules/ui/player-osd';
import type { ChannelTransitionCoordinator } from '../../../modules/ui/channel-transition';
import { secondsToMilliseconds } from '../../../config/timing';
import type { ToastInput } from '../../../shared/toast';
import { normalizeSeekIncrementSeconds } from '../../../modules/player';
import type { OrchestratorCoordinatorAssemblyInput } from './OrchestratorCoordinatorContracts';

type NavigationCoordinatorBuilderDeps = {
    epgCoordinator: EPGCoordinator;
    channelSetup: ChannelSetupCoordinator;
    playerOsdCoordinator: PlayerOsdCoordinator;
    miniGuideCoordinator: MiniGuideCoordinator;
    channelTransitionCoordinator: ChannelTransitionCoordinator;
};

function getNavigationSeekIncrementMs(config: OrchestratorCoordinatorAssemblyInput['config']): number {
    return secondsToMilliseconds(normalizeSeekIncrementSeconds(config?.playerConfig?.seekIncrementSec));
}

function getNavigationChannelOverlayHideDelay(config: OrchestratorCoordinatorAssemblyInput['config']): number {
    const configuredDelay = config?.channelNumberOverlayConfig?.completeHideDelayMs;
    return typeof configuredDelay === 'number' && Number.isFinite(configuredDelay) && configuredDelay >= 0
        ? Math.floor(configuredDelay)
        : 650;
}

function handleNavigationChannelInputUpdate(
    channelNumberOverlay: OrchestratorCoordinatorAssemblyInput['overlays']['channelNumberOverlay'],
    config: OrchestratorCoordinatorAssemblyInput['config'],
    payload: { digits: string; isComplete: boolean }
): void {
    if (payload.digits) {
        channelNumberOverlay.showDigits(payload.digits, CHANNEL_INPUT_CONFIG.MAX_DIGITS);
    }
    if (payload.isComplete) {
        channelNumberOverlay.scheduleHide(getNavigationChannelOverlayHideDelay(config));
    }
}

function notifyNavigationToast(
    nowPlaying: OrchestratorCoordinatorAssemblyInput['nowPlaying'],
    toast: ToastInput
): void {
    const handler = nowPlaying.handler();
    if (!handler) {
        return;
    }
    handler(toast);
}

export function buildMiniGuideCoordinator(
    input: OrchestratorCoordinatorAssemblyInput
): MiniGuideCoordinator {
    const {
        overlays: { miniGuide },
        modules: { channelManager, scheduler },
        playback: { getWatchingChannelId },
        schedule: { buildDailyScheduleConfig },
        actions: { switchToChannel, toggleEPG },
        nowPlaying,
    } = input;
    return new MiniGuideCoordinator({
        getOverlay: (): IMiniGuideOverlay | null => miniGuide,
        getChannelManager: (): IChannelManager | null => channelManager,
        getScheduler: (): IChannelScheduler | null => scheduler,
        getWatchingChannelId,
        buildDailyScheduleConfig: (
            channel: ChannelConfig,
            items: ResolvedChannelContent['items'],
            referenceTimeMs: number
        ): ScheduleConfig => buildDailyScheduleConfig(channel, items, referenceTimeMs),
        switchToChannel: (channelId: string): Promise<void> => switchToChannel(channelId),
        openFullGuide: toggleEPG,
        notifyToast: (toast: ToastInput): void => notifyNavigationToast(nowPlaying, toast),
    });
}

function buildNavigationPlaybackConfig(
    input: OrchestratorCoordinatorAssemblyInput,
    playerOsdCoordinator: PlayerOsdCoordinator
): NavigationPlaybackPort {
    const {
        modules: { videoPlayer, plexAuth },
        playback: { setPlaybackIntent, setPlaybackRouteBlocking },
        overlays: { playerOsd },
        config,
    } = input;
    const runPlayerCommand = (
        command: (player: NonNullable<typeof videoPlayer>) => Promise<void>
    ): Promise<void> | null => {
        const player = videoPlayer;
        if (!player) {
            return null;
        }
        try {
            return command(player);
        } catch (error) {
            return Promise.reject(error);
        }
    };

    return {
        isAuthenticatedForServerSelection: (): boolean => plexAuth?.isAuthenticated() ?? false,
        playFromRemote: (): Promise<void> | null => {
            if (!setPlaybackIntent('playing')) {
                return Promise.reject(new Error('Select a channel in Guide to start playback.'));
            }
            return Promise.resolve();
        },
        pauseFromRemote: (): boolean => {
            setPlaybackIntent('paused');
            return true;
        },
        seekFromRemote: (deltaMs: number): Promise<void> | null =>
            runPlayerCommand((player) => player.seekRelative(deltaMs)),
        pauseForScreenChange: (): boolean => {
            setPlaybackRouteBlocking(true);
            return true;
        },
        resumeForScreenChange: (): Promise<void> | null => {
            setPlaybackRouteBlocking(false);
            return null;
        },
        stopPlayback: (): void => {
            setPlaybackIntent('stopped');
        },
        getSeekIncrementMs: (): number => getNavigationSeekIncrementMs(config),
        isPlayerOsdVisible: (): boolean => playerOsd?.isVisible() ?? false,
        isPlayerTransportContext: (): boolean => {
            const presentation = playerOsdCoordinator.getPresentationState();
            return presentation === 'hidden' || presentation === 'compact' || presentation === 'expanded';
        },
        requestPlayerOsdIntent: (intent: NavigationPlayerOsdIntent): boolean => {
            if (intent.type === 'poke') {
                playerOsdCoordinator.poke(intent.reason);
                return true;
            }
            if (intent.type === 'reveal') {
                playerOsdCoordinator.revealCompact();
                return true;
            }
            if (intent.type === 'down') return playerOsdCoordinator.handleDown();
            if (intent.type === 'toggleExpanded') {
                playerOsdCoordinator.toggleExpanded();
                return true;
            }
            if (intent.type === 'back') return playerOsdCoordinator.handleBack();
            playerOsdCoordinator.hide();
            return true;
        },
    };
}

function buildNavigationMiniGuideConfig(
    input: OrchestratorCoordinatorAssemblyInput,
    miniGuideCoordinator: MiniGuideCoordinator
): NavigationMiniGuidePort {
    const {
        overlays: { miniGuide },
        schedule: { setLastChannelChangeSource },
    } = input;
    return {
        isVisible: (): boolean => miniGuide?.isVisible() ?? false,
        requestMiniGuideIntent: (intent: NavigationMiniGuideIntent): boolean => {
            if (intent.type === 'show') {
                miniGuideCoordinator.show();
                return true;
            }
            if (intent.type === 'hide') {
                miniGuideCoordinator.hide();
                return true;
            }
            if (intent.type === 'navigate') {
                return miniGuideCoordinator.handleNavigation(intent.direction);
            }
            if (intent.type === 'page') {
                return miniGuideCoordinator.handlePage(intent.direction);
            }
            if (intent.type === 'select') {
                setLastChannelChangeSource('remote');
                miniGuideCoordinator.handleSelect();
                return true;
            }
            return false;
        },
    };
}

function buildNavigationChannelSwitchingConfig(
    input: OrchestratorCoordinatorAssemblyInput,
    epgCoordinator: EPGCoordinator
): NavigationChannelSwitchingPort {
    const {
        config,
        overlays: { channelNumberOverlay },
        schedule: { setLastChannelChangeSource },
        actions: {
            switchToNextChannel,
            switchToPreviousChannel,
            switchToChannelByNumberWithOutcome,
            toggleEPG,
        },
    } = input;
    return {
        setLastChannelChangeSourceRemote: (): void => {
            setLastChannelChangeSource('remote');
        },
        setLastChannelChangeSourceNumber: (): void => {
            setLastChannelChangeSource('number');
        },
        switchToNextChannel: (): void => switchToNextChannel(),
        switchToPreviousChannel: (): void => switchToPreviousChannel(),
        switchToChannelByNumber: (n: number): Promise<NavigationChannelSwitchOutcome> =>
            switchToChannelByNumberWithOutcome(n),
        focusEpgOnCurrentChannel: (): void => {
            epgCoordinator.focusEpgOnCurrentChannel();
        },
        toggleEpg: (): void => toggleEPG(),
        onChannelInputUpdate: (payload: { digits: string; isComplete: boolean }): void => {
            handleNavigationChannelInputUpdate(channelNumberOverlay, config, payload);
        },
    };
}

function buildNavigationUiGuardsConfig(
    { channelSetup, channelTransitionCoordinator }: NavigationCoordinatorBuilderDeps
): NavigationUiGuardsPort {
    return {
        shouldRunChannelSetup: (): boolean => channelSetup.shouldRunChannelSetup(),
        hideChannelTransition: (): void => {
            channelTransitionCoordinator.hide();
        },
    };
}

export function buildNavigationCoordinator(
    input: OrchestratorCoordinatorAssemblyInput,
    deps: NavigationCoordinatorBuilderDeps
): NavigationCoordinator {
    const {
        modules: { navigation, epg },
        diagnostics: { reportRecoverableAsyncFailure, appendIssueDiagnostic },
        stores: { developerSettingsStore, profileSessionStore },
        nowPlaying,
    } = input;
    const playback = buildNavigationPlaybackConfig(input, deps.playerOsdCoordinator);
    const miniGuide = buildNavigationMiniGuideConfig(input, deps.miniGuideCoordinator);
    const channelSwitching = buildNavigationChannelSwitchingConfig(input, deps.epgCoordinator);
    const uiGuards = buildNavigationUiGuardsConfig(deps);
    const { epgCoordinator, miniGuideCoordinator } = deps;
    const closeEpg = (): void => epgCoordinator.closeEPG();
    const events = {
        navigation,
        miniGuide,
        channelSwitching,
        reportRecoverableAsyncFailure,
        reportToast: (toast: ToastInput): void => {
            notifyNavigationToast(nowPlaying, toast);
        },
        readDebugLoggingEnabled: (): boolean =>
            developerSettingsStore.readDebugLoggingEnabledAndClean(false),
        logDebug: (event: string, payload: Record<string, unknown>): void => {
            appendIssueDiagnostic('navigation', event, payload);
        },
    };
    const runtime = createNavigationCoordinatorRuntimeServices(events);
    const repeats = new NavigationRepeatHandler({
        navigation,
        epg,
        miniGuide,
    });
    const handlers: NavigationCoordinatorHandlers = {
        repeats,
        keyModeRouter: new NavigationKeyModeRouter(
            {
                navigation,
                epg,
                closeEpg,
                playback,
                miniGuide,
                channelSwitching,
            },
            repeats,
            runtime.fireAndReport,
            runtime.observeNonBlockingPromise,
            runtime.logInputNotHandled
        ),
        screenEffects: new NavigationScreenEffectsHandler(
            {
                navigation,
                epg,
                closeEpg,
                playback,
                miniGuide,
                channelSwitching,
                uiGuards,
                readKeepPlayingInSettings: (): boolean =>
                    profileSessionStore.readKeepPlayingInSettingsAndClean(false),
            },
            repeats,
            runtime.fireAndReport
        ),
        modalEffects: new NavigationModalEffectsHandler(
            {
                miniGuide,
            },
            repeats
        ),
        channelNumber: new NavigationChannelNumberHandler({
            epg,
            channelSwitching,
        }),
    };

    return new NavigationCoordinator({
        events,
        handlers,
        guideMiniGuide: {
            hideForGuideToggle: (): void => {
                miniGuideCoordinator.hide();
            },
            isGuideVisible: (): boolean => epg.isVisible(),
        },
        runtime,
    });
}
