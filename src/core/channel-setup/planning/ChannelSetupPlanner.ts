import type {
    ChannelSetupConfig,
    ChannelSetupEstimates,
    SetupStrategyKey,
} from '../types';
import { DEFAULT_MIN_ITEMS_PER_CHANNEL, DEFAULT_STRATEGY_PRIORITIES, SETUP_STRATEGY_KEYS } from '../constants';
import { DEFAULT_CHANNEL_SETUP_MAX } from '../../../modules/scheduler/channel-manager/constants';
import type {
    PlexLibrarySection,
    PlexCollection,
    PlexPlaylist,
    PlexTagDirectoryItem,
} from '../../../modules/plex/library';
import type { ChannelConfig } from '../../../modules/scheduler/channel-manager';
import { isValidChannelSeed } from '../../../modules/scheduler/channel-manager/authoring/ChannelSeedPolicy';
import { buildChannelSetupStrategyBucketsCooperatively } from './ChannelSetupStrategyBuilders';
import {
    createChannelSetupFacetFamilyRecord,
    CHANNEL_SETUP_NATIVE_FACET_FAMILIES,
    type ChannelSetupNativeFacetFamily,
} from './ChannelSetupFacetFamilies';
import {
    createEmptyChannelSetupEstimates,
    createChannelIdentityKey,
    toChannelSetupDecadeValue,
    type ChannelSetupFacetMap,
    type ChannelSetupPlannerCountSample,
    type ChannelSetupPlannerDiagnostics,
    type ChannelSetupPlannerFacetCountDiagnostics,
    type ChannelSetupPlannerLibraryCount,
    type PendingChannel,
} from './ChannelSetupPlanningTypes';
import { ChannelSetupPlanningIterationCheckpoint } from './ChannelSetupPlanningCheckpoint';
import {
    buildPeopleBreadthDiagnosticsCooperatively,
    type ChannelSetupPeopleSeriesIndexByLibraryId,
} from './ChannelSetupPeopleSeriesIndex';
interface ChannelSetupPlanInput {
    config: ChannelSetupConfig;
    libraries: PlexLibrarySection[];
    playlists: readonly PlexPlaylist[];
    collectionsByLibraryId: ChannelSetupFacetMap<PlexCollection>;
    genresByLibraryId: ChannelSetupFacetMap<PlexTagDirectoryItem>;
    directorsByLibraryId: ChannelSetupFacetMap<PlexTagDirectoryItem>;
    yearsByLibraryId: ChannelSetupFacetMap<PlexTagDirectoryItem>;
    actorsByLibraryId: ChannelSetupFacetMap<PlexTagDirectoryItem>;
    studiosByLibraryId: ChannelSetupFacetMap<PlexTagDirectoryItem>;
    peopleSeriesIndexByLibraryId?: ChannelSetupPeopleSeriesIndexByLibraryId;
    warnings: readonly string[];
    seedFor: (value: string) => number;
}
interface ChannelSetupPlan {
    pendingChannels: PendingChannel[];
    estimates: ChannelSetupEstimates;
    warnings: string[];
    skipped: number;
    reachedMaxChannels: boolean;
    excludedByLimit: number;
    diagnostics?: ChannelSetupPlannerDiagnostics;
}

type ChannelSetupPlanningLimits = {
    effectiveMaxChannels: number;
    minItems: number;
};

const sortTagValuesByCountThenTitle = <T extends { title: string; count: number }>(values: readonly T[]): T[] => (
    [...values].sort((a, b) => {
        const countDiff = b.count - a.count;
        if (countDiff !== 0) return countDiff;
        return a.title.localeCompare(b.title);
    })
);
const sortTagTitles = (titles: string[]): string[] => [...titles].sort((a, b) => a.localeCompare(b));
const toCountSamples = (values: ReadonlyArray<{ title: string; count: number }>, limit: number = 5): ChannelSetupPlannerCountSample[] =>
    sortTagValuesByCountThenTitle(values).slice(0, limit).map((value) => ({
        title: value.title,
        count: value.count,
    }));
const formatDecadeLabel = (decade: number): string => `${decade}s`;
const sortLibrariesByTitle = (libraries: PlexLibrarySection[]): PlexLibrarySection[] => (
    [...libraries].sort((a, b) => {
        const titleDiff = a.title.localeCompare(b.title);
        if (titleDiff !== 0) return titleDiff;
        return a.id.localeCompare(b.id);
    })
);
const sanitizeBlockSize = (raw: unknown, fallback: number): number => {
    const numeric = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(numeric)) return fallback;
    const value = Math.floor(numeric);
    if (value < 1) return fallback;
    return value;
};
/** Keep legacy source seeds when automatic; scope an explicit lineup seed to each source identity. */
const resolveSeedFor = (config: ChannelSetupConfig, seedFor: (value: string) => number): ((value: string) => number) => {
    const lineupSeed = config.seriesOrdering?.lineupSeed;
    return isValidChannelSeed(lineupSeed)
        ? (value): number => seedFor(`${lineupSeed}:${value}`)
        : seedFor;
};
const isTvOnlySource = (source: ChannelConfig['contentSource']): boolean => {
    switch (source.type) {
        case 'library':
            return source.libraryType === 'show';
        case 'show':
            return true;
        case 'mixed':
            return source.sources.every(isTvOnlySource);
        default:
            return false;
    }
};
const isSeriesDerivedChannel = (
    channel: PendingChannel,
    showLibraryIds: Set<string>
): boolean => {
    if (typeof channel.sourceLibraryId === 'string' && showLibraryIds.has(channel.sourceLibraryId)) {
        return true;
    }
    return isTvOnlySource(channel.contentSource);
};
export async function buildChannelSetupPlanCooperatively(
    input: ChannelSetupPlanInput,
    checkpoint: () => Promise<void>,
    collectDiagnostics: boolean = false
): Promise<ChannelSetupPlan> {
    const {
        config,
        libraries,
        playlists,
        collectionsByLibraryId,
        genresByLibraryId,
        directorsByLibraryId,
        yearsByLibraryId,
        actorsByLibraryId,
        studiosByLibraryId,
        peopleSeriesIndexByLibraryId = new Map(),
        warnings,
        seedFor: rawSeedFor,
    } = input;
    const seedFor = resolveSeedFor(config, rawSeedFor);
    const { effectiveMaxChannels, minItems } = resolvePlanningLimits(config);
    const selectedLibraries = selectConfiguredLibraries(libraries, config);
    const tagsByStateKey = {
        genresByLibraryId, directorsByLibraryId, yearsByLibraryId, actorsByLibraryId, studiosByLibraryId,
    };
    const diagnostics = collectDiagnostics
        ? await createPlannerDiagnostics(
            selectedLibraries, createChannelSetupFacetFamilyRecord((descriptor) => tagsByStateKey[descriptor.stateKey]),
            peopleSeriesIndexByLibraryId, effectiveMaxChannels, minItems,
            new ChannelSetupPlanningIterationCheckpoint(checkpoint)
        )
        : undefined;

    const strategyBuild = await buildChannelSetupStrategyBucketsCooperatively({
        config,
        selectedLibraries,
        playlists,
        collectionsByLibraryId,
        genresByLibraryId,
        directorsByLibraryId,
        yearsByLibraryId,
        actorsByLibraryId,
        studiosByLibraryId,
        peopleSeriesIndexByLibraryId,
        minItems,
        seedFor,
    }, checkpoint);
    if (diagnostics) {
        diagnostics.candidatesBeforeMinItems = strategyBuild.candidatesBeforeMinItems;
        diagnostics.candidatesAfterMinItems = strategyBuild.candidatesAfterMinItems;
    }
    const showLibraryIds = new Set(
        selectedLibraries
            .filter((library) => library.type === 'show')
            .map((library) => library.id)
    );

    await checkpoint();
    const baseOrderedUnadjusted = orderStrategyChannels(
        strategyBuild.strategyBuckets,
        createStrategyPriorityResolver(config)
    );
    if (diagnostics) diagnostics.strategyBucketSizes = estimatePendingChannels(baseOrderedUnadjusted);
    const baseOrdered = normalizeSeriesPlayback(baseOrderedUnadjusted, showLibraryIds, config);
    await checkpoint();
    const withAlternateLineups = expandAlternateLineups(baseOrdered, config, seedFor);
    if (diagnostics) diagnostics.afterAlternateLineups = estimatePendingChannels(withAlternateLineups);
    await checkpoint();
    const withVariants = expandPlaybackVariants(withAlternateLineups, showLibraryIds, config, seedFor);
    await checkpoint();
    const pending = selectBalancedStrategyChannels(
        withVariants,
        effectiveMaxChannels,
        createStrategyPriorityResolver(config)
    );
    const estimates = estimatePendingChannels(pending);
    const excludedByLimit = withVariants.length - pending.length;
    if (diagnostics) {
        diagnostics.afterVariants = estimatePendingChannels(withVariants);
        // Balanced allocation enforces the cap directly. There is no second truncation.
        diagnostics.allocationBudgetByStrategy = { ...estimates };
        diagnostics.selectedBeforeGlobalCapByStrategy = { ...estimates };
        diagnostics.afterMaxChannels = { ...estimates };
        diagnostics.lostToAllocationByStrategy = subtractEstimates(diagnostics.afterVariants, estimates);
        diagnostics.lostToMaxChannels = { ...diagnostics.lostToAllocationByStrategy };
    }
    await checkpoint();

    return {
        pendingChannels: pending,
        estimates,
        warnings: [...warnings],
        skipped: strategyBuild.skipped,
        reachedMaxChannels: excludedByLimit > 0,
        excludedByLimit,
        ...(diagnostics ? { diagnostics } : {}),
    };
}
function resolvePlanningLimits(config: ChannelSetupConfig): ChannelSetupPlanningLimits {
    const requestedMax = Number.isFinite(config.maxChannels) ? config.maxChannels : DEFAULT_CHANNEL_SETUP_MAX;
    const requestedMinItems = Number.isFinite(config.minItemsPerChannel)
        ? config.minItemsPerChannel
        : DEFAULT_MIN_ITEMS_PER_CHANNEL;
    return {
        effectiveMaxChannels: Math.max(1, Math.floor(requestedMax)),
        minItems: Math.max(1, Math.floor(requestedMinItems)),
    };
}
function selectConfiguredLibraries(
    libraries: PlexLibrarySection[],
    config: ChannelSetupConfig
): PlexLibrarySection[] {
    return sortLibrariesByTitle(
        libraries.filter((lib) => config.selectedLibraryIds.includes(lib.id))
    );
}
function createStrategyPriorityResolver(
    config: ChannelSetupConfig
): (strategy: SetupStrategyKey) => number {
    return (strategy: SetupStrategyKey): number => {
        const configured = config.strategyConfig[strategy]?.priority;
        if (Number.isFinite(configured)) {
            return Math.max(1, Math.floor(Number(configured)));
        }
        return DEFAULT_STRATEGY_PRIORITIES[strategy];
    };
}
function orderStrategyChannels(
    strategyBuckets: Record<SetupStrategyKey, PendingChannel[]>,
    getStrategyPriority: (strategy: SetupStrategyKey) => number
): PendingChannel[] {
    const orderedStrategies = (Object.keys(strategyBuckets) as SetupStrategyKey[]).sort((a, b) => {
        const priorityDiff = getStrategyPriority(a) - getStrategyPriority(b);
        if (priorityDiff !== 0) return priorityDiff;
        return a.localeCompare(b);
    });

    return orderedStrategies.flatMap((strategy) => strategyBuckets[strategy]);
}
function normalizeSeriesPlayback(
    channels: PendingChannel[],
    showLibraryIds: Set<string>,
    config: ChannelSetupConfig
): PendingChannel[] {
    const baseSeriesModeRaw = config.seriesOrdering?.basePlaybackMode;
    const baseSeriesMode =
        baseSeriesModeRaw === 'sequential' || baseSeriesModeRaw === 'block' || baseSeriesModeRaw === 'random'
            ? baseSeriesModeRaw
            : 'shuffle';
    const baseSeriesBlockSize = sanitizeBlockSize(config.seriesOrdering?.baseBlockSize, 3);

    return channels.map((channel) => {
        const isSeriesDerived = isSeriesDerivedChannel(channel, showLibraryIds);
        const updated: PendingChannel = {
            ...channel,
        };
        const anchor = config.seriesOrdering?.startTimeAnchor;
        if (typeof anchor === 'number' && Number.isFinite(anchor)) {
            updated.startTimeAnchor = anchor;
            updated.scheduleAnchorMode = 'fixed';
        } else {
            delete updated.scheduleAnchorMode;
        }
        if (baseSeriesMode !== 'shuffle' && isSeriesDerived && channel.playbackMode === 'shuffle') {
            updated.playbackMode = baseSeriesMode;
            if (baseSeriesMode === 'block') {
                updated.blockSize = baseSeriesBlockSize;
            } else {
                delete updated.blockSize;
            }
        }
        if (updated.playbackMode === 'block' && config.seriesOrdering?.includeSpecials === false) {
            updated.includeSpecials = false;
        } else {
            delete updated.includeSpecials;
        }
        return updated;
    });
}
function resolveAlternateLineupCopies(config: ChannelSetupConfig): number {
    if (!config.channelExpansion?.addAlternateLineups) {
        return 0;
    }
    const raw = config.channelExpansion?.alternateLineupCopies;
    const copies = Number.isFinite(raw) ? Math.floor(Number(raw)) : 1;
    return Math.min(3, Math.max(1, copies));
}
function expandAlternateLineups(
    channels: PendingChannel[],
    config: ChannelSetupConfig,
    seedFor: (value: string) => number
): PendingChannel[] {
    const alternateCopies = resolveAlternateLineupCopies(config);
    const withAlternateLineups: PendingChannel[] = [];
    for (const channel of channels) {
        const baseChannel: PendingChannel = {
            ...channel,
            lineupReplicaIndex: channel.lineupReplicaIndex ?? 0,
            isPlaybackModeVariant: false,
        };
        withAlternateLineups.push(baseChannel);

        if (
            alternateCopies <= 0
            || baseChannel.playbackMode === 'sequential'
            || baseChannel.buildStrategy === 'actors'
            || baseChannel.buildStrategy === 'directors'
        ) {
            continue;
        }
        for (let replicaIndex = 1; replicaIndex <= alternateCopies; replicaIndex++) {
            withAlternateLineups.push({
                ...baseChannel,
                name: `${baseChannel.name} (${replicaIndex + 1})`,
                shuffleSeed: seedFor(`${createChannelIdentityKey(baseChannel)}:replica:${replicaIndex}`),
                lineupReplicaIndex: replicaIndex,
                isPlaybackModeVariant: false,
            });
        }
    }
    return withAlternateLineups;
}
function expandPlaybackVariants(
    channels: PendingChannel[],
    showLibraryIds: Set<string>,
    config: ChannelSetupConfig,
    seedFor: (value: string) => number
): PendingChannel[] {
    const variantTypeRaw = config.channelExpansion?.variantType;
    const variantType =
        variantTypeRaw === 'sequential' || variantTypeRaw === 'block'
            ? variantTypeRaw
            : 'none';
    if (variantType === 'none') {
        return [...channels];
    }

    const variantBlockSize = sanitizeBlockSize(config.channelExpansion?.variantBlockSize, 3);
    const variantLabel = variantType === 'sequential' ? 'Sequential' : 'Block';
    const withVariants: PendingChannel[] = [...channels];
    for (const channel of channels) {
        if (
            (channel.lineupReplicaIndex ?? 0) > 0
            || channel.buildStrategy === 'actors'
            || channel.buildStrategy === 'directors'
        ) {
            continue;
        }
        const isSeriesDerived = isSeriesDerivedChannel(channel, showLibraryIds);
        if (!isSeriesDerived) {
            continue;
        }
        const sameMode = channel.playbackMode === variantType;
        const sameBlockSize =
            variantType !== 'block' || channel.blockSize === variantBlockSize;
        if (sameMode && sameBlockSize) {
            // Series-derived base channels may already match the requested variant;
            // skip them so setup does not emit duplicate playback-mode variants.
            continue;
        }
        const variant: PendingChannel = {
            ...channel,
            name: `${channel.name} • ${variantLabel}`,
            playbackMode: variantType,
            // Marks this as a setup-generated playback-mode variant (sequential/block) for identity/diffing.
            isPlaybackModeVariant: true,
            shuffleSeed: seedFor(`${createChannelIdentityKey(channel)}:variant:${variantType}`),
        };
        if (variantType === 'block') {
            variant.blockSize = variantBlockSize;
            if (config.seriesOrdering?.includeSpecials === false) variant.includeSpecials = false;
        } else {
            delete variant.blockSize;
            delete variant.includeSpecials;
        }
        withVariants.push(variant);
    }
    return withVariants;
}
function selectBalancedStrategyChannels(
    channels: PendingChannel[],
    effectiveMaxChannels: number,
    getStrategyPriority: (strategy: SetupStrategyKey) => number
): PendingChannel[] {
    if (channels.length <= effectiveMaxChannels) {
        return [...channels];
    }

    const channelsByStrategy = createEmptyStrategyChannelBuckets();
    for (const channel of channels) {
        const strategyKey = channel.buildStrategy as SetupStrategyKey | undefined;
        if (!strategyKey || !(strategyKey in channelsByStrategy)) {
            continue;
        }
        channelsByStrategy[strategyKey].push(channel);
    }

    const orderedStrategies = SETUP_STRATEGY_KEYS
        .filter((strategy) => channelsByStrategy[strategy].length > 0)
        .sort((a, b) => {
            const priorityDiff = getStrategyPriority(a) - getStrategyPriority(b);
            if (priorityDiff !== 0) return priorityDiff;
            return a.localeCompare(b);
        });
    const selected: PendingChannel[] = [];
    const cursors = new Map<SetupStrategyKey, number>();

    while (selected.length < effectiveMaxChannels) {
        let selectedThisPass = false;
        for (const strategy of orderedStrategies) {
            const cursor = cursors.get(strategy) ?? 0;
            const channel = channelsByStrategy[strategy][cursor];
            if (!channel) {
                continue;
            }
            selected.push(channel);
            cursors.set(strategy, cursor + 1);
            selectedThisPass = true;
            if (selected.length >= effectiveMaxChannels) {
                break;
            }
        }
        if (!selectedThisPass) {
            break;
        }
    }

    return selected;
}
function createEmptyStrategyChannelBuckets(): Record<SetupStrategyKey, PendingChannel[]> {
    return SETUP_STRATEGY_KEYS.reduce<Record<SetupStrategyKey, PendingChannel[]>>((acc, strategy) => {
        acc[strategy] = [];
        return acc;
    }, {} as Record<SetupStrategyKey, PendingChannel[]>);
}
function estimatePendingChannels(pending: PendingChannel[]): ChannelSetupEstimates {
    const estimates = createEmptyChannelSetupEstimates();
    for (const channel of pending) {
        estimates.total += 1;
        const strategyKey = channel.buildStrategy as keyof ChannelSetupEstimates | undefined;
        if (!strategyKey || strategyKey === 'total') {
            continue;
        }
        if (strategyKey in estimates) {
            estimates[strategyKey] += 1;
        }
    }
    return estimates;
}
async function buildFacetCountDiagnostics(
    library: PlexLibrarySection,
    tags: readonly PlexTagDirectoryItem[],
    minItems: number,
    iterationCheckpoint: ChannelSetupPlanningIterationCheckpoint
): Promise<ChannelSetupPlannerFacetCountDiagnostics> {
    const known: Array<{ title: string; count: number }> = [];
    const unknown: string[] = [];
    for (const tag of tags) {
        if (tag.count === null) unknown.push(tag.title);
        else known.push({ title: tag.title, count: tag.count });
        const pause = iterationCheckpoint.afterIteration();
        if (pause) await pause;
    }
    const knownCounts = sortTagValuesByCountThenTitle(known);
    const unknownCountTitles = sortTagTitles(unknown);
    const belowMinItems = knownCounts.filter((tag) => tag.count < minItems);

    return {
        libraryId: library.id,
        libraryName: library.title,
        rawTagCount: tags.length,
        effectiveCandidateCount: tags.length,
        candidatesWithKnownCount: knownCounts.length,
        candidatesWithUnknownCount: unknownCountTitles.length,
        candidatesBelowMinItems: belowMinItems.length,
        minKnownCount: knownCounts.length > 0 ? knownCounts[knownCounts.length - 1]?.count ?? null : null,
        maxKnownCount: knownCounts.length > 0 ? knownCounts[0]?.count ?? null : null,
        sampleKnownCounts: toCountSamples(knownCounts),
        sampleUnknownCountTitles: unknownCountTitles.slice(0, 5),
        sampleBelowMinItems: toCountSamples(belowMinItems),
    };
}
async function buildDecadeFacetCountDiagnostics(
    library: PlexLibrarySection,
    yearTags: readonly PlexTagDirectoryItem[],
    minItems: number,
    iterationCheckpoint: ChannelSetupPlanningIterationCheckpoint
): Promise<ChannelSetupPlannerFacetCountDiagnostics> {
    const decades = new Map<number, { totalCount: number; hasUnknownCount: boolean }>();

    for (const yearTag of yearTags) {
        const decade = toChannelSetupDecadeValue(yearTag.title);
        if (decade !== null) {
            const entry = decades.get(decade) ?? { totalCount: 0, hasUnknownCount: false };
            if (yearTag.count === null) entry.hasUnknownCount = true;
            else entry.totalCount += yearTag.count;
            decades.set(decade, entry);
        }
        const pause = iterationCheckpoint.afterIteration();
        if (pause) await pause;
    }

    const knownCounts = sortTagValuesByCountThenTitle(
        Array.from(decades.entries())
            .filter(([, entry]) => entry.hasUnknownCount === false)
            .map(([decade, entry]) => ({ title: formatDecadeLabel(decade), count: entry.totalCount }))
    );
    const unknownCountTitles = sortTagTitles(
        Array.from(decades.entries())
            .filter(([, entry]) => entry.hasUnknownCount === true)
            .map(([decade]) => formatDecadeLabel(decade))
    );
    const belowMinItems = knownCounts.filter((tag) => tag.count < minItems);

    return {
        libraryId: library.id,
        libraryName: library.title,
        rawTagCount: yearTags.length,
        effectiveCandidateCount: decades.size,
        candidatesWithKnownCount: knownCounts.length,
        candidatesWithUnknownCount: unknownCountTitles.length,
        candidatesBelowMinItems: belowMinItems.length,
        minKnownCount: knownCounts.length > 0 ? knownCounts[knownCounts.length - 1]?.count ?? null : null,
        maxKnownCount: knownCounts.length > 0 ? knownCounts[0]?.count ?? null : null,
        sampleKnownCounts: toCountSamples(knownCounts),
        sampleUnknownCountTitles: unknownCountTitles.slice(0, 5),
        sampleBelowMinItems: toCountSamples(belowMinItems),
    };
}
async function createPlannerDiagnostics(
    selectedLibraries: PlexLibrarySection[],
    tagsByFamily: Record<ChannelSetupNativeFacetFamily, ChannelSetupFacetMap<PlexTagDirectoryItem>>,
    peopleSeriesIndexByLibraryId: ChannelSetupPeopleSeriesIndexByLibraryId,
    effectiveMaxChannels: number,
    minItems: number,
    iterationCheckpoint: ChannelSetupPlanningIterationCheckpoint
): Promise<ChannelSetupPlannerDiagnostics> {
    const fetchedTagsByFamily = createChannelSetupFacetFamilyRecord<ChannelSetupPlannerLibraryCount[]>(() => []);
    const tagCountDiagnosticsByFamily = createChannelSetupFacetFamilyRecord<ChannelSetupPlannerFacetCountDiagnostics[]>(() => []);
    for (const family of CHANNEL_SETUP_NATIVE_FACET_FAMILIES) {
        for (const library of selectedLibraries) {
            const tags = tagsByFamily[family].get(library.id) ?? [];
            fetchedTagsByFamily[family].push({ libraryId: library.id, libraryName: library.title, count: tags.length });
            const diagnostic = family === 'decades'
                ? await buildDecadeFacetCountDiagnostics(library, tags, minItems, iterationCheckpoint)
                : await buildFacetCountDiagnostics(library, tags, minItems, iterationCheckpoint);
            tagCountDiagnosticsByFamily[family].push(diagnostic);
        }
    }
    return {
        effectiveMaxChannels,
        minItems,
        allocationMode: 'priority-balanced-round-robin',
        fetchedTagsByFamily,
        tagCountDiagnosticsByFamily,
        peopleBreadthDiagnostics: await buildPeopleBreadthDiagnosticsCooperatively({
            libraries: selectedLibraries,
            actorsByLibraryId: tagsByFamily.actors,
            directorsByLibraryId: tagsByFamily.directors,
            peopleSeriesIndexByLibraryId,
            minItems,
        }, iterationCheckpoint),
        candidatesBeforeMinItems: createEmptyChannelSetupEstimates(),
        candidatesAfterMinItems: createEmptyChannelSetupEstimates(),
        strategyBucketSizes: createEmptyChannelSetupEstimates(),
        afterAlternateLineups: createEmptyChannelSetupEstimates(),
        afterVariants: createEmptyChannelSetupEstimates(),
        allocationBudgetByStrategy: createEmptyChannelSetupEstimates(),
        selectedBeforeGlobalCapByStrategy: createEmptyChannelSetupEstimates(),
        lostToAllocationByStrategy: createEmptyChannelSetupEstimates(),
        afterMaxChannels: createEmptyChannelSetupEstimates(),
        lostToMaxChannels: createEmptyChannelSetupEstimates(),
    };
}
function subtractEstimates(
    source: ChannelSetupEstimates,
    removed: ChannelSetupEstimates
): ChannelSetupEstimates {
    return {
        total: Math.max(0, source.total - removed.total),
        collections: Math.max(0, source.collections - removed.collections),
        playlists: Math.max(0, source.playlists - removed.playlists),
        genres: Math.max(0, source.genres - removed.genres),
        directors: Math.max(0, source.directors - removed.directors),
        decades: Math.max(0, source.decades - removed.decades),
        recentlyAdded: Math.max(0, source.recentlyAdded - removed.recentlyAdded),
        studios: Math.max(0, source.studios - removed.studios),
        actors: Math.max(0, source.actors - removed.actors),
    };
}
