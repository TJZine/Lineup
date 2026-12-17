import type { INavigationManager } from '../../../modules/navigation';
import type { IPlexStreamResolver, StreamDecision } from '../../../modules/plex/stream';
import type { ScheduledProgram } from '../../../modules/scheduler/scheduler';
import { NowPlayingDebugManager, type PlayerOsdDebugPort } from '../../../modules/debug/NowPlayingDebugManager';
import type { OrchestratorCoordinatorAssemblyInput } from './OrchestratorCoordinatorContracts';

export function buildNowPlayingDebugManager(
    input: OrchestratorCoordinatorAssemblyInput,
    getPlayerOsd: () => PlayerOsdDebugPort | null
): NowPlayingDebugManager {
    const {
        modules: { navigation, plexStreamResolver, scheduler },
        playback: { state: playbackState },
        stores: { debugOverridesStore },
    } = input;
    return new NowPlayingDebugManager({
        getNavigation: (): INavigationManager | null => navigation,
        getStreamResolver: (): IPlexStreamResolver | null => plexStreamResolver,
        getPlayerOsd,
        getCurrentProgram: (): ScheduledProgram | null =>
            scheduler.getCurrentProgram() ?? playbackState.getCurrentProgramForPlayback(),
        getCurrentStreamDecision: (): StreamDecision | null => playbackState.getCurrentStreamDecision(),
        debugOverridesStore,
    });
}
