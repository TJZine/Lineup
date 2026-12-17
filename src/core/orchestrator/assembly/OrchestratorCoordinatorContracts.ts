import type {
    INavigationManager,
    NavigationAsyncFailureReporter,
} from '../../../modules/navigation';
import type {
    AppError,
    IAppLifecycle,
} from '../../../modules/lifecycle';
import type { IPlexAuth } from '../../../modules/plex/auth';
import type { IPlexServerDiscovery } from '../../../modules/plex/discovery';
import type {
    IPlexLibrary,
} from '../../../modules/plex/library';
import type {
    IPlexStreamResolver,
    StreamDecision,
} from '../../../modules/plex/stream';
import type {
    IChannelManager,
    ChannelConfig,
    ResolvedChannelContent,
} from '../../../modules/scheduler/channel-manager';
import type {
    IChannelScheduler,
    ScheduleConfig,
    ScheduledProgramIdentity,
} from '../../../modules/scheduler/scheduler';
import type {
    IVideoPlayer,
    StreamDescriptor,
} from '../../../modules/player';
import type { IEPGComponent } from '../../../modules/ui/epg/interfaces';
import type { IEPGDebugRuntime } from '../../../modules/ui/epg/debug/EPGDebugRuntime';
import type {
    IPlayerOsdOverlay,
} from '../../../modules/ui/player-osd';
import type {
    IMiniGuideOverlay,
} from '../../../modules/ui/mini-guide';
import type {
    IChannelTransitionOverlay,
} from '../../../modules/ui/channel-transition';
import type { SleepTimerManager } from '../../../modules/ui/sleep-timer';
import type { ChannelSwitchOutcome } from '../../../types/channelSwitch';
import type { GuideSelectionSnapshot } from '../../channel-tuning';
import type { ModuleStatus, OrchestratorConfig } from '../contracts/OrchestratorTypes';
import type { DebugOverridesStore } from '../../../modules/debug/DebugOverridesStore';
import type { NowPlayingDebugManager } from '../../../modules/debug/NowPlayingDebugManager';
import type { AppendIssueDiagnostic } from '../../../modules/debug/IssueDiagnosticsStore';
import type { EpgPreferencesStore } from '../../../modules/settings/EpgPreferencesStore';
import type { NowPlayingDisplayStore } from '../../../modules/settings/NowPlayingDisplayStore';
import type { ProfileSessionStore } from '../../../modules/settings/ProfileSessionStore';
import type { SubtitlePreferencesStore } from '../../../modules/settings/SubtitlePreferencesStore';
import type { DeveloperSettingsStore } from '../../../modules/settings/DeveloperSettingsStore';
import type { ToastInput } from '../../../shared/toast';
import type { OrchestratorPlaybackStateAccessors } from '../runtime/OrchestratorPlaybackStateAccessors';
import type {
    ChannelBadgeOverlayInitPort,
    ChannelNumberOverlayRuntimePort,
} from '../contracts/OverlayPorts';
import type { ChannelSetupCoordinator } from '../../channel-setup/ChannelSetupCoordinator';
import type { ChannelSetupWorkflowPortOwners } from '../../channel-setup/workflow/createChannelSetupWorkflowPort';
import type { EPGCoordinator } from '../../../modules/ui/epg/coordinator/EPGCoordinator';
import type { PlayerOsdCoordinator } from '../../../modules/ui/player-osd';
import type { MiniGuideCoordinator } from '../../../modules/ui/mini-guide';
import type { ChannelTransitionCoordinator } from '../../../modules/ui/channel-transition';
import type { PlaybackOptionsCoordinator } from '../../../modules/ui/playback-options';
import type { PlaybackRecoveryManager } from '../../../modules/player';
import type { ChannelTuningCoordinator } from '../../channel-tuning';
import type { NavigationCoordinator } from '../../../modules/navigation/coordinator/NavigationCoordinator';
export interface OrchestratorModuleStatusReader {
    getRuntimeStatus(id: string): ModuleStatus['status'] | undefined;
}

export interface OrchestratorCoordinatorAssemblyInput {
    epgDebugRuntime: IEPGDebugRuntime | null;
    config: OrchestratorConfig | null;
    moduleStatus: OrchestratorModuleStatusReader;
    init: {
        ensureEpgInitialized: () => Promise<void>;
    };
    modules: {
        navigation: INavigationManager;
        plexAuth: IPlexAuth;
        plexDiscovery: IPlexServerDiscovery;
        plexLibrary: IPlexLibrary;
        plexStreamResolver: IPlexStreamResolver;
        channelManager: IChannelManager;
        scheduler: IChannelScheduler;
        videoPlayer: IVideoPlayer;
        lifecycle: IAppLifecycle;
        epg: IEPGComponent;
    };
    overlays: {
        playerOsd: IPlayerOsdOverlay;
        channelNumberOverlay: ChannelNumberOverlayRuntimePort;
        miniGuide: IMiniGuideOverlay;
        channelTransitionOverlay: IChannelTransitionOverlay;
        sleepTimer: SleepTimerManager;
    };
    stores: {
        developerSettingsStore: DeveloperSettingsStore;
        debugOverridesStore: DebugOverridesStore;
        subtitlePreferencesStore: SubtitlePreferencesStore;
        epgPreferencesStore: EpgPreferencesStore;
        nowPlayingDisplayStore: NowPlayingDisplayStore;
        profileSessionStore: ProfileSessionStore;
    };
    diagnostics: {
        appendIssueDiagnostic: AppendIssueDiagnostic;
        reportRecoverableAsyncFailure: NavigationAsyncFailureReporter;
    };
    playback: {
        state: OrchestratorPlaybackStateAccessors;
        getPlaybackInfoSnapshot: () => import('../../../utils/playbackSummary').PlaybackInfoSnapshotLike | null;
        refreshPlaybackInfoSnapshot: () => Promise<import('../../../utils/playbackSummary').PlaybackInfoSnapshotLike>;
        stopPlayback: () => void;
        setPlaybackIntent: (intent: 'playing' | 'paused' | 'stopped') => boolean;
        setPlaybackRouteBlocking: (blocked: boolean) => void;
        capturePlaybackAdmission: () => number | null;
        isPlaybackAdmissionCurrent: (generation: number) => boolean;
        canActivateRetainedSession: () => boolean;
        getWatchingChannelId: () => string | null;
        captureRecoveryAdmission: () => number | null;
        isRecoveryAdmissionCurrent: (generation: number) => boolean;
        canPlayForRecovery: (generation: number) => boolean;
        acceptCommittedSession: (descriptor: StreamDescriptor) => void;
        stopActiveTranscodeSession: () => void;
        getMimeType: (decision: StreamDecision) => string;
        buildPlexResourceUrl: (pathOrUrl: string) => string | null;
    };
    schedule: {
        lastChannelChangeSource: () => 'remote' | 'number' | 'guide' | null;
        setLastChannelChangeSource: (source: 'remote' | 'number' | 'guide' | null) => void;
        setActiveScheduleDayKey: (dayKey: number) => void;
        getActiveUserId: () => string | null;
        getSelectedServerId: () => string | null;
        getLocalMidnightMs: (timeMs: number) => number;
        getLocalDayKey: (timeMs: number) => number;
        buildDailyScheduleConfig: (
            channel: ChannelConfig,
            items: ResolvedChannelContent['items'],
            referenceTimeMs: number
        ) => ScheduleConfig;
    };
    actions: {
        switchToChannel: (
            channelId: string,
            options?: { guideSelectionSnapshot?: GuideSelectionSnapshot;
                fromGuideSelection?: boolean;
                selectedProgram?: ScheduledProgramIdentity;
                signal?: AbortSignal }
        ) => Promise<void>;
        switchToChannelWithOutcome: (
            channelId: string,
            options?: { guideSelectionSnapshot?: GuideSelectionSnapshot;
                fromGuideSelection?: boolean;
                selectedProgram?: ScheduledProgramIdentity;
                signal?: AbortSignal }
        ) => Promise<ChannelSwitchOutcome>;
        switchToNextChannel: () => void;
        switchToPreviousChannel: () => void;
        switchToChannelByNumberWithOutcome: (n: number) => Promise<ChannelSwitchOutcome>;
        toggleEPG: () => void;
        onOverlayVisibilityChange: (visible: boolean) => void;
        onChannelTransitionActivityChange: (active: boolean) => void;
    };
    errors: {
        handleGlobalError: (error: AppError, context: string) => void;
    };
    nowPlaying: {
        handler: () => ((toast: ToastInput) => void) | null;
    };
}

export type OrchestratorCoordinatorAssemblyInputDraft = Omit<
    OrchestratorCoordinatorAssemblyInput,
    'modules' | 'overlays'
> & {
    modules: {
        [K in keyof OrchestratorCoordinatorAssemblyInput['modules']]:
        OrchestratorCoordinatorAssemblyInput['modules'][K] | null;
    };
    overlays: {
        [K in keyof OrchestratorCoordinatorAssemblyInput['overlays']]:
        OrchestratorCoordinatorAssemblyInput['overlays'][K] | null;
    };
    requiredSurfaces: {
        channelBadgeOverlay: ChannelBadgeOverlayInitPort | null;
    };
};

export interface OrchestratorCoordinators {
    epgCoordinator: EPGCoordinator;
    channelSetup: ChannelSetupCoordinator;
    channelSetupPortOwners: ChannelSetupWorkflowPortOwners;
    nowPlayingDebugManager: NowPlayingDebugManager;
    playerOsdCoordinator: PlayerOsdCoordinator;
    miniGuideCoordinator: MiniGuideCoordinator;
    channelTransitionCoordinator: ChannelTransitionCoordinator;
    playbackOptionsCoordinator: PlaybackOptionsCoordinator;
    playbackRecovery: PlaybackRecoveryManager;
    channelTuning: ChannelTuningCoordinator;
    navigationCoordinator: NavigationCoordinator;
}
