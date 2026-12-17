import type { PlexAuthData, PlexAuthToken } from './interfaces';

export function reconstructActiveValidCredentials(
    stored: PlexAuthData,
    validatedActiveToken: PlexAuthToken
): PlexAuthData {
    const isManagedProfileToken = stored.activeToken.token !== stored.accountToken.token;
    const activeUserId = isManagedProfileToken
        ? stored.activeUserId
        : validatedActiveToken.userId;
    return {
        accountToken: stored.accountToken.token === validatedActiveToken.token
            ? validatedActiveToken
            : stored.accountToken,
        activeToken: validatedActiveToken,
        activeUserId,
    };
}

export function reconstructAccountFallbackCredentials(
    validatedAccountToken: PlexAuthToken
): PlexAuthData {
    return {
        accountToken: validatedAccountToken,
        activeToken: validatedAccountToken,
        activeUserId: validatedAccountToken.userId,
    };
}
