// Sign-in with GitHub's OAuth web flow, for the site's owner alone. No scope is asked for, so GitHub
// gives only the public profile. Each function answers one route, and without a `config` it is a 404.
// No `redirect_uri` is sent: GitHub returns to the callback URL registered for the OAuth app.
import { randomBytes } from 'node:crypto';
import { createSession, sameText, SESSION_COOKIE, SESSION_SECONDS } from './session.ts';
import type { SessionKey } from './session.ts';

export const STATE_COOKIE = 'oauth_state';
const STATE_SECONDS = 10 * 60;
// The state cookie is only sent to the sign-in routes
const STATE_PATH = '/auth';
const MIN_SECRET_CHARACTERS = 32;
const GITHUB_TIMEOUT_MS = 10_000;

export interface AuthConfig extends SessionKey {
    clientId: string;
    clientSecret: string;
    // Whether cookies are only sent over HTTPS
    secure: boolean;
}

// The sign-in's settings, or null when one is missing or unusable, which turns sign-in off
export function readAuthConfig(env: Record<string, string | undefined>): AuthConfig | null {
    const [clientId, clientSecret, sessionSecret, owner] = [
        'GITHUB_CLIENT_ID',
        'GITHUB_CLIENT_SECRET',
        'SESSION_SECRET',
        'OWNER_GITHUB_ID',
    ].map((name) => env[name]?.trim());
    const ownerId = Number(owner);
    if (!clientId || !clientSecret || !sessionSecret || sessionSecret.length < MIN_SECRET_CHARACTERS) return null;
    if (!Number.isSafeInteger(ownerId) || ownerId <= 0) return null;
    return { clientId, clientSecret, sessionSecret, ownerId, secure: env.NODE_ENV === 'production' };
}

// GET /auth/github: sends the browser to GitHub, with a random `state` that a cookie remembers
export function startSignIn(config: AuthConfig | null): Response {
    if (!config) return notFound();
    const state = randomBytes(32).toString('base64url');
    const url = new URL('https://github.com/login/oauth/authorize');
    url.search = new URLSearchParams({ client_id: config.clientId, state }).toString();
    return redirect(url.href, [
        setCookie(STATE_COOKIE, state, { path: STATE_PATH, maxAge: STATE_SECONDS, secure: config.secure }),
    ]);
}

// GET /auth/callback: where GitHub sends the browser back. A `state` works once, as every reply
// removes its cookie. GitHub's token is used to read the user and then dropped. A failure is logged
// as the step and GitHub's status, and nothing else.
export async function finishSignIn(
    request: Request,
    config: AuthConfig | null,
    fetchFn: typeof fetch = fetch,
    log: (message: string) => void = console.error,
): Promise<Response> {
    if (!config) return notFound();
    const clearState = setCookie(STATE_COOKIE, '', { path: STATE_PATH, maxAge: 0, secure: config.secure });
    const params = new URL(request.url).searchParams;
    const expected = readCookie(request.headers.get('cookie'), STATE_COOKIE);
    const state = params.get('state');
    const code = params.get('code');
    if (!expected || !state || !sameText(state, expected) || !code) {
        return page(400, 'Sign-in didn’t finish. Please start it again.', clearState);
    }

    let step: 'token' | 'user' = 'token';
    let status: number | undefined;
    try {
        const call = async (url: string, init: RequestInit) => {
            status = undefined;
            const response = await fetchFn(url, { ...init, signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS) });
            status = response.status;
            if (!response.ok) throw new Error('GitHub refused');
            return ((await response.json()) ?? {}) as Record<string, unknown>;
        };
        const { access_token: token } = await call('https://github.com/login/oauth/access_token', {
            method: 'POST',
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: JSON.stringify({ client_id: config.clientId, client_secret: config.clientSecret, code }),
        });
        // A code that is wrong or was used before is answered with 200 and no token
        if (typeof token !== 'string' || !token) throw new Error('GitHub gave no token');
        step = 'user';
        const { id, login } = await call('https://api.github.com/user', {
            headers: {
                accept: 'application/vnd.github+json',
                authorization: `Bearer ${token}`,
                // GitHub refuses a request without one
                'user-agent': 'switchboard',
            },
        });
        if (typeof id !== 'number' || typeof login !== 'string') throw new Error('GitHub gave no user');
        if (id !== config.ownerId) return page(403, 'Sign-in is only for the site’s owner.', clearState);
        const session = createSession(login, config);
        return redirect('/', [
            clearState,
            setCookie(SESSION_COOKIE, session, { path: '/', maxAge: SESSION_SECONDS, secure: config.secure }),
        ]);
    } catch {
        log(`Sign-in failed at the ${step} step (status ${status ?? 'none'})`);
        return page(502, 'GitHub sign-in failed. Please try again later.', clearState);
    }
}

// POST /auth/signout: removes the session cookie. Another site's form is refused.
export function signOut(request: Request, config: AuthConfig | null): Response {
    if (!config) return notFound();
    if (request.headers.get('sec-fetch-site') === 'cross-site') return new Response(null, { status: 403 });
    return redirect('/', [setCookie(SESSION_COOKIE, '', { path: '/', maxAge: 0, secure: config.secure })]);
}

function readCookie(header: string | null, name: string): string | undefined {
    for (const part of header?.split(';') ?? []) {
        const [key, ...value] = part.split('=');
        if (key.trim() === name) return value.join('=').trim();
    }
    return undefined;
}

// A Set-Cookie header's value. A `maxAge` of 0 removes the cookie.
function setCookie(
    name: string,
    value: string,
    { path, maxAge, secure }: { path: string; maxAge: number; secure: boolean },
): string {
    const cookie = `${name}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax`;
    return secure ? `${cookie}; Secure` : cookie;
}

function notFound(): Response {
    return new Response('Not found', { status: 404 });
}

// A 303, so that the browser follows with a GET, also after a POST
function redirect(location: string, cookies: string[]): Response {
    const headers = new Headers({ location, 'cache-control': 'no-store' });
    for (const cookie of cookies) headers.append('set-cookie', cookie);
    return new Response(null, { status: 303, headers });
}

// A plain page. `message` is put in as HTML, so it must never hold anything from a request.
function page(status: number, message: string, cookie: string): Response {
    const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Sign-in</title>
<body style="font-family: system-ui, sans-serif; margin: 4rem auto; max-width: 40rem; padding: 0 1rem">
<p>${message}</p>
<p><a href="/">Back to the site</a></p>
`;
    return new Response(html, {
        status,
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'set-cookie': cookie },
    });
}
