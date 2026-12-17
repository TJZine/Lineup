import type { PlexAuthValidationGuard, PlexStoredCredentialsValidationResult } from '../../modules/plex/auth';
import type {
    PlexDiscoverySelectedServerSnapshot,
    PlexDiscoverySelectionReceipt,
    PlexDiscoverySignalOptions,
    PlexServerSelectionOptions,
    PlexServerSelectionResult,
} from '../../modules/plex/discovery';
import { RetainedOperationContext, type OperationContextUpstream } from '../../utils/RetainedOperationContext';
import type { SelectedServerInitializationResult } from '../initialization/InitializationSelectedServerTransaction';
import type { InitializationSelectedServerLineage } from '../initialization/InitializationStartupHandoff';
import { throwIfSelectionAborted } from './ServerSelectionAbort';
import { readAbortSignalReason } from '../../utils/abortSignalReason';
import {
    SelectedServerQuarantineRecoveryState,
    type SelectedServerQuarantineCommandState,
    type SelectedServerQuarantinePhase,
    type SelectedServerQuarantineRecovery,
    type SelectedServerQuarantineRecoveryPresentation,
} from './SelectedServerQuarantineRecoveryState';
import {
    createSelectedServerRecoveryDiagnostic,
    retainSelectedServerPreparationFailures,
    withSelectedServerPreparationFailures,
    type SelectedServerRecoveryDiagnostic,
} from './SelectedServerRecoveryDiagnostics';
import { classifyPlexDiscoverySelectionSnapshot } from '../../modules/plex/discovery/PlexDiscoverySelectionSnapshot';
import type { ServerSelectionResult } from '../../shared/serverSelection';
import { createSelectedServerTransactionOperation } from './SelectedServerTransactionOperation';

type CurrentOperation = OperationContextUpstream & { signal: AbortSignal };
export interface ServerSelectionCoordinatorDeps {
    captureDiscoverySelectionSnapshot(): PlexDiscoverySelectedServerSnapshot;
    restoreDiscoverySelectionSnapshot(
        snapshot: PlexDiscoverySelectedServerSnapshot,
        assertCurrent: () => void
    ): PlexDiscoverySelectionReceipt;
    getSelectionReceiptSignal(receipt: PlexDiscoverySelectionReceipt): AbortSignal;
    assertSelectionReceiptCurrent(receipt: PlexDiscoverySelectionReceipt): void;
    validateServerSelection(signal: AbortSignal): Promise<PlexStoredCredentialsValidationResult | null>;
    captureCredentialIdentity(): OperationContextUpstream | null;
    clearDiscoverySelection(
        snapshot: PlexDiscoverySelectedServerSnapshot,
        assertCurrent: () => void
    ): PlexDiscoverySelectionReceipt;
    selectServer(serverId: string, options?: PlexServerSelectionOptions): Promise<PlexServerSelectionResult>;
    suspendAndDrainForScopeTransition(): Promise<void>;
    resumeAfterScopeTransition(): void;
    beginSelectedServerLineage(): InitializationSelectedServerLineage;
    releaseSelectedServerLineage(lineage: InitializationSelectedServerLineage): void;
    getSupersedingStartupHandoff(lineage: InitializationSelectedServerLineage): Promise<void> | null;
    runSelectedServerInitialization(options: {
        authGuard: PlexAuthValidationGuard;
        operation: CurrentOperation;
        commitOperation: CurrentOperation;
    }): Promise<SelectedServerInitializationResult>;
    restoreUnselectedRuntime(operation: CurrentOperation): Promise<void>;
    publishUnselectedRuntimePresentation(): void;
    prepareQuarantineRuntime(): Promise<void>;
    releaseQuarantineRuntimeGate(): void;
    exitQuarantine(): Promise<void>;
}
export class ServerSelectionCoordinator {
    private _selectionTail: Promise<void> = Promise.resolve();
    private readonly _quarantine: SelectedServerQuarantineRecoveryState;
    constructor(private readonly _deps: ServerSelectionCoordinatorDeps) {
        this._quarantine = new SelectedServerQuarantineRecoveryState(_deps.exitQuarantine);
    }

    selectServer(
        serverId: string,
        options?: PlexDiscoverySignalOptions
    ): Promise<ServerSelectionResult> {
        return this._enqueue(async () => {
            this._quarantine.assertSelectionAllowed();
            return this._selectServerTransaction(serverId, options);
        });
    }

    clearSelectedServer(): Promise<void> {
        return this._enqueue(async () => {
            this._quarantine.assertSelectionAllowed();
            const identity = this._deps.captureCredentialIdentity();
            if (!identity) throw new Error('Plex credentials are unavailable.');
            const snapshot = this._captureReadableSnapshot();
            const startupLineage = this._deps.beginSelectedServerLineage();
            const assertCurrent = (): void => {
                startupLineage.assertCurrent();
                identity.assertCurrent();
                startupLineage.assertCurrent();
            };
            let operation: RetainedOperationContext | null = null;
            try {
                assertCurrent();
                await this._deps.suspendAndDrainForScopeTransition();
                assertCurrent();
                const receipt = this._deps.clearDiscoverySelection(snapshot, assertCurrent);
                operation = this._createOperation(receipt, [startupLineage, identity]);
                await this._deps.restoreUnselectedRuntime(operation);
                operation.assertCurrent();
                this._deps.resumeAfterScopeTransition();
                operation.assertCurrent();
            } catch (error: unknown) {
                try {
                    startupLineage.assertCurrent();
                } catch {
                    await this._handleSupersessionOrQuarantine(startupLineage, snapshot, identity, error, 'clear');
                }
                await this._rollbackOrQuarantine(snapshot, identity, error, 'clear');
                throw error;
            } finally {
                operation?.release();
                this._deps.releaseSelectedServerLineage(startupLineage);
            }
            this._deps.publishUnselectedRuntimePresentation();
        });
    }

    getQuarantineState(): SelectedServerQuarantineCommandState {
        return this._quarantine.getState();
    }

    async retryQuarantineRecovery(): Promise<SelectedServerQuarantineRecoveryPresentation> {
        const presentation = await this._quarantine.retry();
        this._deps.releaseQuarantineRuntimeGate();
        return presentation;
    }

    exitQuarantine(): Promise<void> {
        return this._quarantine.exit();
    }

    private _enqueue<T>(command: () => Promise<T>): Promise<T> {
        const result = this._selectionTail.then(command);
        this._selectionTail = result.then(() => undefined, () => undefined);
        return result;
    }

    private async _selectServerTransaction(
        serverId: string,
        options?: PlexDiscoverySignalOptions
    ): Promise<ServerSelectionResult> {
        throwIfSelectionAborted(options?.signal);
        const startupLineage = this._deps.beginSelectedServerLineage();
        const preDiscoveryOperation = this._createPreDiscoveryOperation(
            startupLineage,
            options?.signal
        );
        try {
            return await this._runSelectedServerTransaction(
                serverId,
                startupLineage,
                preDiscoveryOperation
            );
        } finally {
            preDiscoveryOperation.release();
            this._deps.releaseSelectedServerLineage(startupLineage);
        }
    }

    private async _runSelectedServerTransaction(
        serverId: string,
        startupLineage: InitializationSelectedServerLineage,
        preDiscoveryOperation: RetainedOperationContext
    ): Promise<ServerSelectionResult> {
        const identity = this._deps.captureCredentialIdentity();
        if (!identity) return { kind: 'selection_failed', reason: 'auth_required' };
        const discoverySnapshot = this._captureReadableSnapshot();
        let authGuard: PlexAuthValidationGuard | undefined;
        const assertCurrent = (): void => {
            preDiscoveryOperation.assertCurrent();
            authGuard?.assertCurrent();
            identity.assertCurrent();
            preDiscoveryOperation.assertCurrent();
        };
        let result: PlexServerSelectionResult | null = null;
        let operation: RetainedOperationContext | null = null;
        let commitOperation: RetainedOperationContext | null = null;
        let rollbackAttempted = false;
        let preparationRejectedBeforeDrain = false;
        assertCurrent();
        try {
            result = await this._deps.selectServer(serverId, {
                signal: preDiscoveryOperation.signal,
                assertCurrent,
                beforeCommit: async (): Promise<void> => {
                    try {
                        assertCurrent();
                        const validation = await this._deps.validateServerSelection(preDiscoveryOperation.signal);
                        if (validation?.kind !== 'account_fallback_valid') preDiscoveryOperation.assertCurrent();
                        if (validation?.kind !== 'active_valid') throw new SelectionAuthenticationRequired();
                        authGuard = validation.guard;
                        assertCurrent();
                    } catch (error: unknown) {
                        preparationRejectedBeforeDrain = true;
                        throw error;
                    }
                    await this._deps.suspendAndDrainForScopeTransition();
                    assertCurrent();
                },
            });
            if (result.kind === 'server_not_found' || result.kind === 'connection_unavailable') {
                assertCurrent();
                return {
                    kind: 'selection_failed',
                    reason: result.kind === 'server_not_found' ? 'server_not_found' : result.reason,
                };
            }

            operation = this._createOperation(result.receipt, [preDiscoveryOperation, identity]);
            commitOperation = this._createOperation(result.receipt, [startupLineage, identity]);
            commitOperation.assertCurrent();
            if (!authGuard) throw new Error('Server selection committed without credential validation.');
            const initialized = await this._deps.runSelectedServerInitialization({
                authGuard,
                operation,
                commitOperation,
            });
            if (initialized.kind === 'completed') {
                commitOperation.assertCurrent();
                this._deps.resumeAfterScopeTransition();
                commitOperation.assertCurrent();
                return {
                    kind: 'selected',
                    epgRefresh: initialized.payload.epgRefresh,
                };
            }
            startupLineage.assertCurrent();
            rollbackAttempted = true;
            const selectionFailure = initialized.kind === 'failed'
                ? initialized.error
                : new Error(`Selected-server initialization stopped: ${initialized.reason}`);
            await this._rollbackOrQuarantine(discoverySnapshot, identity, selectionFailure);
            if (initialized.kind === 'failed') throw initialized.error;
            preDiscoveryOperation.assertCurrent();
            if (initialized.reason === 'auth_required') {
                return { kind: 'selection_failed', reason: 'auth_required' };
            }
            if (initialized.reason === 'server_unavailable') {
                return { kind: 'selection_failed', reason: 'unreachable' };
            }
            throw createSelectionSupersededError();
        } catch (error: unknown) {
            if (
                preparationRejectedBeforeDrain
                || result?.kind === 'server_not_found'
                || result?.kind === 'connection_unavailable'
            ) {
                const handoff = this._deps.getSupersedingStartupHandoff(startupLineage);
                if (handoff) await handoff;
                if (error instanceof SelectionAuthenticationRequired) {
                    return { kind: 'selection_failed', reason: 'auth_required' };
                }
            } else if (!rollbackAttempted) {
                try {
                    startupLineage.assertCurrent();
                } catch {
                    await this._handleSupersessionOrQuarantine(
                        startupLineage,
                        discoverySnapshot,
                        identity,
                        error
                    );
                }
                if (result?.kind === 'selected') {
                    try {
                        this._deps.assertSelectionReceiptCurrent(result.receipt);
                    } catch {
                        await this._handleSupersessionOrQuarantine(
                            startupLineage,
                            discoverySnapshot,
                            identity,
                            error
                        );
                    }
                }
                await this._rollbackOrQuarantine(discoverySnapshot, identity, error);
            }
            throw error;
        } finally {
            commitOperation?.release();
            operation?.release();
        }
    }

    private _captureReadableSnapshot(): PlexDiscoverySelectedServerSnapshot {
        const snapshot = this._deps.captureDiscoverySelectionSnapshot();
        if (snapshot.storedServerId === undefined) {
            throw new Error('Saved Plex server preference is unavailable.');
        }
        return snapshot;
    }

    private _createPreDiscoveryOperation(
        startupLineage: InitializationSelectedServerLineage,
        callerSignal?: AbortSignal | null
    ): RetainedOperationContext {
        return new RetainedOperationContext([
            startupLineage,
            ...(callerSignal ? [{
                signal: callerSignal,
                assertCurrent: (): void => {
                    if (callerSignal.aborted) throw readAbortSignalReason(callerSignal);
                },
            }] : []),
        ]);
    }

    private async _handleSupersessionOrQuarantine(
        startupLineage: InitializationSelectedServerLineage,
        discoverySnapshot: PlexDiscoverySelectedServerSnapshot,
        identity: OperationContextUpstream,
        originalError: unknown,
        operationStep: 'selection' | 'clear' = 'selection'
    ): Promise<never> {
        const handoff = this._deps.getSupersedingStartupHandoff(startupLineage);
        if (handoff) {
            await handoff;
            throw originalError;
        }
        const recoveryFailure = new Error('Selected-server scope was superseded without a startup handoff.');
        await this._enterQuarantine(this._createRollbackRecovery(
            discoverySnapshot,
            identity,
            originalError,
            recoveryFailure,
            'discovery_restore',
            operationStep
        ));
        throw originalError;
    }

    private _createOperation(
        receipt: PlexDiscoverySelectionReceipt,
        upstreams: readonly OperationContextUpstream[]
    ): RetainedOperationContext {
        return createSelectedServerTransactionOperation({
            receipt,
            getSelectionReceiptSignal: this._deps.getSelectionReceiptSignal,
            assertSelectionReceiptCurrent: this._deps.assertSelectionReceiptCurrent,
            upstreams,
        });
    }

    private async _rollbackOrQuarantine(
        snapshot: PlexDiscoverySelectedServerSnapshot,
        identity: OperationContextUpstream,
        operationFailure: unknown,
        operationStep: 'selection' | 'clear' = 'selection'
    ): Promise<void> {
        try {
            const presentation = await this._restorePreviousScope(snapshot, identity);
            this._publishRecoveryPresentation(presentation);
        } catch (error: unknown) {
            const phase = getRecoveryFailurePhase(error);
            await this._enterQuarantine(this._createRollbackRecovery(
                snapshot,
                identity,
                operationFailure,
                error,
                phase,
                operationStep
            ));
            throw error;
        }
    }

    private _createRollbackRecovery(
        snapshot: PlexDiscoverySelectedServerSnapshot,
        identity: OperationContextUpstream,
        operationFailure: unknown,
        recoveryFailure: unknown,
        phase: SelectedServerQuarantinePhase,
        operationStep: 'selection' | 'clear' = 'selection'
    ): SelectedServerQuarantineRecovery {
        const diagnostic = createSelectedServerRecoveryDiagnostic(
            operationStep,
            operationFailure,
            phase,
            recoveryFailure
        );
        return {
            phase,
            diagnostic,
            retry: async (priorDiagnostic): Promise<SelectedServerQuarantineRecoveryPresentation> => {
                try {
                    return await this._restorePreviousScope(snapshot, identity);
                } catch (error: unknown) {
                    const retryPhase = getRecoveryFailurePhase(error);
                    const nextRecovery = this._createRollbackRecovery(
                        snapshot,
                        identity,
                        operationFailure,
                        error,
                        retryPhase,
                        operationStep
                    );
                    this._quarantine.enter(this._retainPreparationHistory(
                        nextRecovery,
                        priorDiagnostic
                    ));
                    throw error;
                }
            },
        };
    }

    private async _enterQuarantine(recovery: SelectedServerQuarantineRecovery): Promise<void> {
        this._quarantine.enter(recovery);
        try {
            await this._deps.prepareQuarantineRuntime();
        } catch (error: unknown) {
            this._quarantine.enter(this._createPreparationRecovery(recovery, error));
            throw new SelectedServerRecoveryError('preparation', error);
        }
    }

    private _retainPreparationHistory(
        recovery: SelectedServerQuarantineRecovery,
        priorDiagnostic?: SelectedServerRecoveryDiagnostic
    ): SelectedServerQuarantineRecovery {
        const diagnostic = retainSelectedServerPreparationFailures(
            recovery.diagnostic,
            priorDiagnostic
        );
        if (diagnostic === recovery.diagnostic) return recovery;
        return {
            ...recovery,
            diagnostic,
            retry: () => recovery.retry(diagnostic),
        };
    }

    private _createPreparationRecovery(
        recovery: SelectedServerQuarantineRecovery,
        preparationFailure: unknown
    ): SelectedServerQuarantineRecovery {
        const diagnostic = withSelectedServerPreparationFailures(
            recovery.diagnostic,
            preparationFailure
        );
        return {
            phase: 'preparation',
            diagnostic,
            retry: async (): Promise<SelectedServerQuarantineRecoveryPresentation> => {
                try {
                    await this._deps.prepareQuarantineRuntime();
                } catch (error: unknown) {
                    this._quarantine.enter(this._createPreparationRecovery(recovery, error));
                    throw new SelectedServerRecoveryError('preparation', error);
                }
                return recovery.retry(diagnostic);
            },
        };
    }

    private async _restorePreviousScope(
        snapshot: PlexDiscoverySelectedServerSnapshot,
        identity: OperationContextUpstream
    ): Promise<SelectedServerQuarantineRecoveryPresentation> {
        let phase: SelectedServerQuarantinePhase = 'discovery_restore';
        const startupLineage = this._deps.beginSelectedServerLineage();
        const assertCurrent = (): void => {
            startupLineage.assertCurrent();
            identity.assertCurrent();
            startupLineage.assertCurrent();
        };
        try {
            assertCurrent();
            const scope = classifyPlexDiscoverySelectionSnapshot(snapshot);
            const receipt = this._deps.restoreDiscoverySelectionSnapshot(snapshot, assertCurrent);
            const operation = this._createOperation(receipt, [startupLineage, identity]);
            try {
                operation.assertCurrent();
                if (scope.kind === 'selected') {
                    phase = 'selected_runtime_restore';
                    await this._deps.suspendAndDrainForScopeTransition();
                    operation.assertCurrent();
                    const validation = await this._deps.validateServerSelection(operation.signal);
                    if (validation?.kind === 'account_fallback_valid') {
                        // The old scoped ID was restored before validation moved to
                        // the account. Its receipt can no longer authorize playback.
                        startupLineage.assertCurrent();
                        validation.guard.assertCurrent();
                        this._deps.resumeAfterScopeTransition();
                        return 'none';
                    }
                    operation.assertCurrent();
                    if (validation?.kind !== 'active_valid') throw new SelectionAuthenticationRequired();
                    const result = await this._deps.runSelectedServerInitialization({
                        authGuard: validation.guard,
                        operation,
                        commitOperation: operation,
                    });
                    operation.assertCurrent();
                    if (result.kind !== 'completed') {
                        throw result.kind === 'failed' ? result.error : new Error(`Recovery stopped: ${result.reason}`);
                    }
                } else {
                    phase = 'unselected_runtime_restore';
                    await this._deps.restoreUnselectedRuntime(operation);
                }
                operation.assertCurrent();
                this._deps.resumeAfterScopeTransition();
                operation.assertCurrent();
                return scope.kind === 'selected' ? 'none' : 'server-select';
            } finally {
                operation.release();
            }
        } catch (error: unknown) {
            const handoff = this._deps.getSupersedingStartupHandoff(startupLineage);
            if (handoff) {
                await handoff;
                return 'none';
            }
            throw new SelectedServerRecoveryError(phase, error);
        } finally {
            this._deps.releaseSelectedServerLineage(startupLineage);
        }
    }

    private _publishRecoveryPresentation(
        presentation: SelectedServerQuarantineRecoveryPresentation
    ): void {
        if (presentation === 'server-select') {
            this._deps.publishUnselectedRuntimePresentation();
        }
    }


}

class SelectionAuthenticationRequired extends Error {
    constructor() { super('Plex authentication is required.'); }
}

class SelectedServerRecoveryError extends Error {
    constructor(readonly phase: SelectedServerQuarantinePhase, readonly cause: unknown) {
        super(`Selected-server recovery failed during ${phase}.`);
        this.name = 'SelectedServerRecoveryError';
    }
}

function getRecoveryFailurePhase(error: unknown): SelectedServerQuarantinePhase {
    return error instanceof SelectedServerRecoveryError ? error.phase : 'proof';
}

function createSelectionSupersededError(): Error {
    if (typeof DOMException !== 'undefined') {
        return new DOMException('Selected-server transaction was superseded.', 'AbortError');
    }
    const error = new Error('Selected-server transaction was superseded.');
    error.name = 'AbortError';
    return error;
}
