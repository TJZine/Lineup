import type {
    IPlexAuth,
    PlexAuthData,
    PlexAuthToken,
    PlexStoredCredentialsReadResult,
} from '../../../modules/plex/auth';
import type { OperationContextUpstream } from '../../../utils/RetainedOperationContext';
import { captureSelectedServerCredentialIdentity } from '../SelectedServerCredentialIdentity';

function makeToken(token: string, userId: string): PlexAuthToken {
    return {
        token,
        userId,
        username: userId,
        email: '',
        thumb: '',
        expiresAt: null,
        issuedAt: new Date(0),
    };
}

type MockCredentialsPort = jest.Mocked<Pick<IPlexAuth,
    'getActiveUserId' | 'getAccountUserId' | 'getCurrentUser' | 'readStoredCredentialsAndClearCorruption'
>>;

function createHarness(): {
    credentials: PlexAuthData;
    port: MockCredentialsPort;
    getPort: jest.MockedFunction<() => MockCredentialsPort>;
    identity: OperationContextUpstream;
} {
    const credentials: PlexAuthData = {
        accountToken: makeToken('account-token', 'account'),
        activeToken: makeToken('active-token', 'managed-user'),
        activeUserId: 'profile',
    };
    const port: MockCredentialsPort = {
        readStoredCredentialsAndClearCorruption: jest.fn((): PlexStoredCredentialsReadResult =>
            ({ kind: 'available', credentials })),
        getActiveUserId: jest.fn((): string | null => 'profile'),
        getAccountUserId: jest.fn((): string | null => credentials.accountToken.userId),
        getCurrentUser: jest.fn((): PlexAuthToken | null => credentials.activeToken),
    };
    const getPort = jest.fn(() => port);
    const identity = captureSelectedServerCredentialIdentity(getPort);
    if (!identity) throw new Error('Expected credential identity capture.');
    return { credentials, port, getPort, identity };
}

describe('selected server credential identity', () => {
    it('accepts same-user validation metadata refresh', () => {
        const { credentials, port, identity } = createHarness();
        port.readStoredCredentialsAndClearCorruption.mockReturnValue({
            kind: 'available',
            credentials: {
                ...credentials,
                activeToken: { ...credentials.activeToken, username: 'Updated', issuedAt: new Date(999) },
            },
        });

        expect(() => identity.assertCurrent()).not.toThrow();
    });

    it.each(['accountToken', 'activeToken'] as const)('rejects changed %s token or user identity', (type) => {
        const { credentials, port, identity } = createHarness();
        for (const change of [{ token: 'replacement' }, { userId: 'replacement' }]) {
            port.readStoredCredentialsAndClearCorruption.mockReturnValue({
                kind: 'available',
                credentials: { ...credentials, [type]: { ...credentials[type], ...change } },
            });
            expect(() => identity.assertCurrent()).toThrow('no longer current');
        }
    });

    it('rejects the same credentials on a replacement port or in a different profile', () => {
        const { port, getPort, identity } = createHarness();
        getPort.mockReturnValueOnce({ ...port });
        expect(() => identity.assertCurrent()).toThrow('no longer current');

        port.getActiveUserId.mockReturnValue('different-profile');
        expect(() => identity.assertCurrent()).toThrow('no longer current');
    });

    it('requires available credentials to capture authority', () => {
        expect(captureSelectedServerCredentialIdentity(() => null)).toBeNull();
        const { port, getPort } = createHarness();
        port.readStoredCredentialsAndClearCorruption.mockReturnValue({ kind: 'missing' });
        expect(captureSelectedServerCredentialIdentity(getPort)).toBeNull();
    });
});
