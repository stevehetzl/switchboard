// Who sent a ticket: a random visitor id in a signed cookie, and the keyed hash that stands for a
// visitor's address. There are no accounts.
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export const VISITOR_COOKIE = 'visitor';
const YEAR_SECONDS = 365 * 24 * 60 * 60;

export const cookieOptions = (production: boolean) => ({
    httpOnly: true,
    secure: production,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: YEAR_SECONDS,
});

// What a hash is for is part of what is hashed, so that one can't be passed off as the other
const mac = (use: 'visitor' | 'address', value: string, secret: string) =>
    createHmac('sha256', secret).update(`${use}:${value}`).digest('base64url');

export function newVisitor(secret: string): { id: string; cookie: string } {
    const id = randomUUID();
    return { id, cookie: `${id}.${mac('visitor', id, secret)}` };
}

// The visitor id of a cookie that this site signed
export function readVisitor(cookie: string | undefined, secret: string): string | undefined {
    const [id, signature, ...rest] = cookie?.split('.') ?? [];
    if (!id || !signature || rest.length > 0) return undefined;
    const given = Buffer.from(signature);
    const expected = Buffer.from(mac('visitor', id, secret));
    return given.length === expected.length && timingSafeEqual(given, expected) ? id : undefined;
}

export const addressKey = (address: string, secret: string) => mac('address', address, secret);

// Whether a request that changes something was sent by a page of this site. A browser names the page's
// origin on every POST, and another site can't set either header.
export function sameOrigin(headers: Headers): boolean {
    const origin = headers.get('origin');
    const host = headers.get('x-forwarded-host') ?? headers.get('host');
    if (!origin || !host) return false;
    try {
        return new URL(origin).host === host;
    } catch {
        return false;
    }
}

// Vercel sets these itself, over anything the visitor sent
export function addressOf(headers: Headers): string {
    const forwarded = headers.get('x-forwarded-for')?.split(',')[0].trim();
    return headers.get('x-real-ip')?.trim() || forwarded || 'unknown';
}
