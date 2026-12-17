import type { PlexAuthData, PlexAuthToken } from '../interfaces';
import {
    reconstructAccountFallbackCredentials,
    reconstructActiveValidCredentials,
} from '../plexStoredCredentialsValidation';

const token = (value: string, userId: string): PlexAuthToken => ({
    token: value,
    userId,
    username: userId,
    email: `${userId}@example.com`,
    thumb: '',
    expiresAt: null,
    issuedAt: new Date('2026-01-01T00:00:00Z'),
});

const stored: PlexAuthData = {
    accountToken: token('account-old', 'account'),
    activeToken: token('active-old', 'active'),
    activeUserId: 'active',
};

describe('stored credential reconstruction', () => {
    it('replaces only the validated active token and preserves metadata', () => {
        const validated = token('active-old', 'active');
        const result = reconstructActiveValidCredentials(stored, validated);
        expect(result.activeToken).toBe(validated);
        expect(result.accountToken).toBe(stored.accountToken);
    });

    it('preserves the selected Home user scope for a distinct managed-profile token', () => {
        const validated = token('active-old', 'validated-active');
        const result = reconstructActiveValidCredentials(stored, validated);

        expect(result.activeUserId).toBe('active');
    });

    it('uses the validated identity when the active token is the account token', () => {
        const accountScopedStored: PlexAuthData = {
            ...stored,
            accountToken: token('shared-token', 'stale-account'),
            activeToken: token('shared-token', 'stale-account'),
            activeUserId: 'stale-account',
        };
        const validated = token('shared-token', 'validated-account');

        const result = reconstructActiveValidCredentials(accountScopedStored, validated);

        expect(result.activeUserId).toBe('validated-account');
    });

    it('promotes the validated account token', () => {
        const validated = token('account-old', 'account');
        const result = reconstructAccountFallbackCredentials(validated);
        expect(result.accountToken).toBe(validated);
        expect(result.activeToken).toBe(validated);
        expect(result.activeUserId).toBe('account');
    });
});
