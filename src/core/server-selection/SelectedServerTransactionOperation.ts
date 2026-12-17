import type { PlexDiscoverySelectionReceipt } from '../../modules/plex/discovery';
import { RetainedOperationContext } from '../../utils/RetainedOperationContext';
import type { OperationContextUpstream } from '../../utils/RetainedOperationContext';

export function createSelectedServerTransactionOperation(options: {
    receipt: PlexDiscoverySelectionReceipt;
    getSelectionReceiptSignal(receipt: PlexDiscoverySelectionReceipt): AbortSignal;
    assertSelectionReceiptCurrent(receipt: PlexDiscoverySelectionReceipt): void;
    upstreams: readonly OperationContextUpstream[];
}): RetainedOperationContext {
    return new RetainedOperationContext([
        ...options.upstreams,
        {
            signal: options.getSelectionReceiptSignal(options.receipt),
            assertCurrent: (): void => options.assertSelectionReceiptCurrent(options.receipt),
        },
    ]);
}
