// The owner's session is a signed cookie, so nothing about it is stored. It holds the GitHub id and
// login and when it ends, as `<base64url of the JSON>.<HMAC-SHA256 of that>`.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'session';
export const SESSION_SECONDS = 7 * 24 * 60 * 60;

// What checking a session needs: the signing key, and the GitHub id of the only account let in
export interface SessionKey {
    sessionSecret: string;
    ownerId: number;
}

const sign = (payload: string, secret: string) => createHmac('sha256', secret).update(payload).digest('base64url');

// Whether two strings are the same, in a time that doesn't tell where they differ
export function sameText(a: string, b: string): boolean {
    const [left, right] = [Buffer.from(a), Buffer.from(b)];
    return left.length === right.length && timingSafeEqual(left, right);
}

// The value of the session cookie for the owner, ending SESSION_SECONDS from `now`
export function createSession(login: string, key: SessionKey, now = Date.now()): string {
    const session = { id: key.ownerId, login, expires: now + SESSION_SECONDS * 1000 };
    const payload = Buffer.from(JSON.stringify(session)).toString('base64url');
    return `${payload}.${sign(payload, key.sessionSecret)}`;
}

// The signed-in owner, or null unless the cookie's value is signed with the key, has not ended and is
// for the owner's id. Without a key, because sign-in isn't set up, nobody is signed in.
export function readSession(
    value: string | undefined,
    key: SessionKey | null | undefined,
    now = Date.now(),
): { login: string } | null {
    const [payload, signature, ...rest] = value?.split('.') ?? [];
    if (!key || !payload || !signature || rest.length > 0) return null;
    if (!sameText(signature, sign(payload, key.sessionSecret))) return null;
    try {
        const { id, login, expires } = JSON.parse(Buffer.from(payload, 'base64url').toString()) ?? {};
        if (id !== key.ownerId || typeof login !== 'string' || typeof expires !== 'number') return null;
        return now < expires ? { login } : null;
    } catch {
        return null;
    }
}
