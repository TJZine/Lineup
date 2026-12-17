import type { IPlexAuth, PlexAuthData } from '../../modules/plex/auth';
import type { OperationContextUpstream } from '../../utils/RetainedOperationContext';

type CredentialsPort = Pick<IPlexAuth,
    'getActiveUserId' | 'getAccountUserId' | 'getCurrentUser' | 'readStoredCredentialsAndClearCorruption'
>;

export function captureSelectedServerCredentialIdentity(
    getCredentialsPort: () => CredentialsPort | null
): OperationContextUpstream | null {
    const port = getCredentialsPort();
    const stored = port?.readStoredCredentialsAndClearCorruption();
    if (!port || stored?.kind !== 'available') return null;

    const activeUserId = port.getActiveUserId();
    const credentials = stored.credentials;
    if (activeUserId !== null && activeUserId !== credentials.activeUserId) return null;
    const identity = readIdentity(credentials);
    const liveAccountUserId = port.getAccountUserId();
    const liveActiveToken = readTokenIdentity(port.getCurrentUser());
    return {
        assertCurrent(): void {
            if (
                getCredentialsPort() === port
                && port.getActiveUserId() === activeUserId
                && port.getAccountUserId() === liveAccountUserId
                && readTokenIdentity(port.getCurrentUser()) === liveActiveToken
            ) {
                const current = port.readStoredCredentialsAndClearCorruption();
                if (current.kind === 'available' && readIdentity(current.credentials) === identity) return;
            }
            throw new Error('Selected-server credential identity is no longer current.');
        },
    };
}

function readTokenIdentity(token: ReturnType<CredentialsPort['getCurrentUser']>): string | null {
    return token ? JSON.stringify([token.userId, token.token]) : null;
}

function readIdentity(credentials: PlexAuthData): string {
    return JSON.stringify([
        credentials.activeUserId,
        credentials.accountToken.userId,
        credentials.accountToken.token,
        credentials.activeToken.userId,
        credentials.activeToken.token,
    ]);
}
