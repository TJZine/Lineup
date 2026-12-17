import type { PlexServerSelectionFailureReason } from '../modules/plex/discovery';
import type { EpgScheduleRefreshOutcome } from './epgRefresh';

export type ServerSelectionFailureReason = 'server_not_found' | PlexServerSelectionFailureReason;

export type ServerSelectionResult =
    | { kind: 'selection_failed'; reason: ServerSelectionFailureReason }
    | { kind: 'selected'; epgRefresh: EpgScheduleRefreshOutcome };
