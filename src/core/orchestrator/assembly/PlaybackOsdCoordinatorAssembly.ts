import type { AppError } from '../../../modules/lifecycle';
import type { IVideoPlayer, StreamDescriptor } from '../../../modules/player';
import { PlaybackRecoveryManager } from '../../../modules/player';
import type { IPlexServerDiscovery } from '../../../modules/plex/discovery';
import type { IPlexStreamResolver, StreamDecision } from '../../../modules/plex/stream';
import type { ChannelConfig, IChannelManager, ResolvedChannelContent } from '../../../modules/scheduler/channel-manager';
import {
    buildScheduledProgramIdentityFromState,
    type IChannelScheduler,
    type ScheduledProgram,
    type ScheduleConfig,
} from '../../../modules/scheduler/scheduler';
import type { IChannelTransitionOverlay } from '../../../modules/ui/channel-transition';
import { ChannelTransitionCoordinator } from '../../../modules/ui/channel-transition';
import { PlaybackOptionsCoordinator, type PlaybackOptionsSectionId } from '../../../modules/ui/playback-options';
import type { PlaybackOptionsSection } from '../../../modules/ui/playback-options/types';
import type { IPlayerOsdOverlay } from '../../../modules/ui/player-osd';
import { PlayerOsdCoordinator } from '../../../modules/ui/player-osd';
import type { ToastInput } from '../../../shared/toast';
import { ChannelTuningCoordinator } from '../../channel-tuning';
import type { OrchestratorCoordinatorAssemblyInput } from './OrchestratorCoordinatorContracts';

function notifyPlaybackToast(
    nowPlaying: OrchestratorCoordinatorAssemblyInput['nowPlaying'],
    toast: ToastInput
): void {
    const handler = nowPlaying.handler();
    if (!handler) {
        return;
    }
    handler(toast);
}

function resetChannelTuningPlaybackGuards(playbackRecovery: PlaybackRecoveryManager): void {
    playbackRecovery.resetPlaybackFailureGuard();
    playbackRecovery.resetDirectFallbackAndBurnInAttempts();
}

function armChannelTransitionForSwitch(
    channelTransitionCoordinator: ChannelTransitionCoordinator,
    prefix: string
): void {
    channelTransitionCoordinator.armForChannelSwitch(prefix);
}

export function buildPlayerOsdCoordinator(
    input: OrchestratorCoordinatorAssemblyInput,
    getTrackDrawer: (section: PlaybackOptionsSectionId) => PlaybackOptionsSection,
    getDebugText: () => string | null
): PlayerOsdCoordinator {
    const {
        overlays: { playerOsd, miniGuide, sleepTimer },
        modules: { scheduler, plexLibrary, channelManager, videoPlayer, navigation },
        playback: { state: playbackState, getPlaybackInfoSnapshot, setPlaybackIntent, buildPlexResourceUrl },
        schedule: { getActiveUserId, getSelectedServerId },
        stores: { nowPlayingDisplayStore },
        actions: { toggleEPG, switchToChannel, onOverlayVisibilityChange },
    } = input;
    return new PlayerOsdCoordinator({
        getOverlay: (): IPlayerOsdOverlay | null => playerOsd,
        getCurrentProgram: (): ScheduledProgram | null => {
            try {
                return scheduler.getCurrentProgram() ?? playbackState.getCurrentProgramForPlayback();
            } catch {
                return playbackState.getCurrentProgramForPlayback();
            }
        },
        getNextProgram: (): ScheduledProgram | null => scheduler.getNextProgram() ?? null,
        getScopeIdentity: () => ({
            userId: getActiveUserId(),
            serverId: getSelectedServerId(),
        }),
        getCurrentStreamDescriptor: () => playbackState.getCurrentStreamDescriptor(),
        getPlaybackInfoSnapshot,
        getDebugText,
        fetchProgramDetails: (ratingKey, signal) =>
            plexLibrary.getItem(ratingKey, { signal }),
        getCurrentChannel: (): ChannelConfig | null =>
            channelManager.getCurrentChannel() ?? null,
        getVideoPlayer: (): IVideoPlayer | null => videoPlayer,
        getAutoHideMs: (): number =>
            nowPlayingDisplayStore.readCompactControlsTimeoutSecondsAndClean() * 1000,
        getNavigation: (): import('../../../modules/navigation').INavigationManager | null => navigation,
        isMiniGuideVisible: (): boolean => miniGuide.isVisible(),
        onGuide: (): void => toggleEPG(),
        onRetry: (): Promise<void> => {
            const channel = channelManager.getCurrentChannel();
            if (!channel) return Promise.reject(new Error('No channel selected for playback retry'));
            return switchToChannel(channel.id);
        },
        onTransport: (): void => {
            const status = videoPlayer.getState().status;
            setPlaybackIntent(status === 'playing' ? 'paused' : 'playing');
        },
        buildPlexResourceUrl: (pathOrUrl: string): string | null =>
            buildPlexResourceUrl(pathOrUrl),
        cycleSleepTimerPreset: (): number => sleepTimer.cyclePreset(),
        getSleepTimerRemainingMs: (): number => sleepTimer.getRemainingMs(),
        getSleepTimerSelectedMinutes: (): number => sleepTimer.getSelectedPresetMinutes(),
        setSleepTimerMinutes: (minutes: number): void => sleepTimer.start(minutes),
        nowPlayingDisplayStore,
        getTrackDrawer,
        onVisibilityChange: (visible: boolean): void => {
            onOverlayVisibilityChange(visible);
        },
    });
}

export function buildChannelTransitionCoordinator(
    input: OrchestratorCoordinatorAssemblyInput
): ChannelTransitionCoordinator {
    const {
        overlays: { channelTransitionOverlay },
        modules: { navigation, videoPlayer },
        actions: { onChannelTransitionActivityChange },
    } = input;
    return new ChannelTransitionCoordinator({
        getOverlay: (): IChannelTransitionOverlay | null => channelTransitionOverlay,
        getNavigation: (): import('../../../modules/navigation').INavigationManager | null => navigation,
        getVideoPlayer: (): IVideoPlayer | null => videoPlayer,
        onActivityChange: (active: boolean): void => {
            onChannelTransitionActivityChange(active);
        },
    });
}

export function buildPlaybackRecovery(
    input: OrchestratorCoordinatorAssemblyInput
): PlaybackRecoveryManager {
    const {
        playback: {
            captureRecoveryAdmission,
            isRecoveryAdmissionCurrent,
            canPlayForRecovery,
            acceptCommittedSession,
            state: playbackState,
            buildPlexResourceUrl,
            getMimeType,
        },
        modules: { videoPlayer, plexStreamResolver, scheduler, plexDiscovery, plexAuth },
        stores: { subtitlePreferencesStore },
        nowPlaying,
        diagnostics: { appendIssueDiagnostic },
        errors,
    } = input;
    return new PlaybackRecoveryManager({
        captureRecoveryAdmission,
        isRecoveryAdmissionCurrent,
        canPlayForRecovery,
        acceptCommittedSession,
        getVideoPlayer: (): IVideoPlayer | null => videoPlayer,
        getStreamResolver: (): IPlexStreamResolver | null => plexStreamResolver,
        getScheduler: (): IChannelScheduler | null => scheduler,
        getCurrentProgramForPlayback: (): ScheduledProgram | null =>
            playbackState.getCurrentProgramForPlayback(),
        getCurrentProgramIdentityForPlayback: () =>
            buildScheduledProgramIdentityFromState(scheduler.getState()),
        getCurrentStreamDescriptor: (): StreamDescriptor | null =>
            playbackState.getCurrentStreamDescriptor(),
        getCurrentStreamDecision: (): StreamDecision | null =>
            playbackState.getCurrentStreamDecision(),
        setCurrentStreamDecision: (decision: StreamDecision | null): void => {
            playbackState.setCurrentStreamDecision(decision);
        },
        setCurrentStreamDescriptor: (descriptor: StreamDescriptor | null): void => {
            playbackState.setCurrentStreamDescriptor(descriptor);
        },
        buildPlexResourceUrl: (pathOrUrl: string): string | null =>
            buildPlexResourceUrl(pathOrUrl),
        getMimeType: (decision: StreamDecision): string => getMimeType(decision),
        getAuthHeaders: (): Record<string, string> =>
            (plexDiscovery as IPlexServerDiscovery).getSelectedServerAuthHeaders(),
        getServerUri: (): string | null => (plexDiscovery as IPlexServerDiscovery).getServerUri() ?? null,
        getPreferredSubtitleLanguage: (): string | null =>
            subtitlePreferencesStore.readSubtitleLanguageAndClean(),
        getPlexPreferredSubtitleLanguage: (): string | null =>
            plexAuth.getCurrentUser()?.preferredSubtitleLanguage ?? null,
        notifySubtitleUnavailable: (): void => {
            nowPlaying.handler()?.({ message: 'Subtitles unavailable for this item', type: 'warning' });
        },
        notifyToast: (toast: ToastInput): void => notifyPlaybackToast(nowPlaying, toast),
        subtitlePreferencesStore,
        appendIssueDiagnostic,
        handleGlobalError: (error: AppError, context: string): void =>
            errors.handleGlobalError(error, context),
    });
}

export function buildPlaybackOptionsCoordinator(
    input: OrchestratorCoordinatorAssemblyInput,
    playbackRecovery: PlaybackRecoveryManager,
    onSelectionChange?: () => void
): PlaybackOptionsCoordinator {
    const {
        modules: { videoPlayer, scheduler, channelManager },
        stores: { subtitlePreferencesStore },
        nowPlaying,
        playback: { state: playbackState },
        schedule: { getActiveUserId, getSelectedServerId },
    } = input;
    return new PlaybackOptionsCoordinator({
        getVideoPlayer: (): IVideoPlayer | null => videoPlayer,
        requestBurnInSubtitle: (trackId: string, reason: string) =>
            playbackRecovery.attemptBurnInSubtitleForCurrentProgram(trackId, reason),
        notifyToast: (toast: ToastInput): void => notifyPlaybackToast(nowPlaying, toast),
        subtitlePreferencesStore,
        getMediaIdentity: (): string => {
            const program = scheduler.getCurrentProgram();
            const stream = playbackState.getCurrentStreamDescriptor();
            return [
                getActiveUserId() ?? '',
                getSelectedServerId() ?? '',
                channelManager.getCurrentChannel()?.id ?? '',
                program?.item.ratingKey ?? '',
                program?.scheduledStartTime ?? '',
                stream?.url ?? '',
                stream?.subtitleContext?.sessionId ?? '',
            ].join('\u0000');
        },
        getConfirmedBurnedInTrackId: () =>
            playbackState.getCurrentStreamDescriptor()?.subtitleContext?.confirmedBurnedInSubtitleTrackId ?? null,
        getMediaDescriptor: () => playbackState.getCurrentStreamDescriptor(),
        ...(onSelectionChange ? { onSelectionChange } : {}),
    });
}

export function buildChannelTuningCoordinator(
    input: OrchestratorCoordinatorAssemblyInput,
    playbackRecovery: PlaybackRecoveryManager,
    channelTransitionCoordinator: ChannelTransitionCoordinator
): ChannelTuningCoordinator {
    const {
        modules: { channelManager, scheduler, videoPlayer },
        schedule: { buildDailyScheduleConfig, getLocalDayKey, setActiveScheduleDayKey },
        playback: {
            state: playbackState,
            stopActiveTranscodeSession,
            capturePlaybackAdmission,
            isPlaybackAdmissionCurrent,
            canActivateRetainedSession,
        },
        diagnostics: { appendIssueDiagnostic },
        errors,
    } = input;
    return new ChannelTuningCoordinator({
        getChannelManager: (): IChannelManager | null => channelManager,
        getScheduler: (): IChannelScheduler | null => scheduler,
        getVideoPlayer: (): IVideoPlayer | null => videoPlayer,
        buildDailyScheduleConfig: (
            channel: ChannelConfig,
            items: ResolvedChannelContent['items'],
            referenceTimeMs: number
        ): ScheduleConfig => buildDailyScheduleConfig(channel, items, referenceTimeMs),
        getLocalDayKey: (timeMs: number): number => getLocalDayKey(timeMs),
        setActiveScheduleDayKey: (dayKey: number): void => {
            setActiveScheduleDayKey(dayKey);
        },
        setPendingNowPlayingChannelId: (channelId: string | null): void => {
            playbackState.setPendingNowPlayingChannelId(channelId);
        },
        getPendingNowPlayingChannelId: (): string | null =>
            playbackState.getPendingNowPlayingChannelId(),
        resetPlaybackGuardsForNewChannel: (): void => {
            resetChannelTuningPlaybackGuards(playbackRecovery);
        },
        stopActiveTranscodeSession: (): void => {
            stopActiveTranscodeSession();
        },
        capturePlaybackAdmission,
        isPlaybackAdmissionCurrent,
        canActivateRetainedSession,
        armChannelTransitionForSwitch: (prefix: string): void => {
            armChannelTransitionForSwitch(channelTransitionCoordinator, prefix);
        },
        appendIssueDiagnostic,
        handleGlobalError: (error: AppError, context: string): void =>
            errors.handleGlobalError(error, context),
    });
}
