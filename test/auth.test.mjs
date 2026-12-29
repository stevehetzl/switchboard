import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { finishSignIn, readAuthConfig, signOut, startSignIn, STATE_COOKIE } from '../lib/auth.ts';
import { createSession, readSession, SESSION_SECONDS } from '../lib/session.ts';

const ENV = {
    GITHUB_CLIENT_ID: 'made-up-client-id',
    GITHUB_CLIENT_SECRET: 'made-up-client-secret',
    SESSION_SECRET: 'made-up-session-secret-of-32-characters-or-more',
    OWNER_GITHUB_ID: '1001',
    NODE_ENV: 'production',
};
const config = readAuthConfig(ENV);
const TOKEN = 'made-up-token';
const CODE = 'made-up-code';

// A fake GitHub. It answers the token and the user requests as told, and records what was asked.
function github({
    token = () => Response.json({ access_token: TOKEN, token_type: 'bearer', scope: '' }),
    user = () => Response.json({ id: 1001, login: 'made-up-owner' }),
} = {}) {
    const calls = [];
    const fetchFn = async (url, init) => {
        calls.push({ url, init });
        if (url === 'https://github.com/login/oauth/access_token') return token();
        if (url === 'https://api.github.com/user') return user();
        throw new Error('The fake has no answer for this address');
    };
    return { fetchFn, calls };
}

// The cookies a response sets, by name, with their attributes
function cookies(response) {
    return Object.fromEntries(
        response.headers.getSetCookie().map((cookie) => {
            const [pair, ...attributes] = cookie.split('; ');
            const [name, value] = pair.split('=');
            return [name, { value, attributes }];
        }),
    );
}

// Starts a sign-in, giving the `state` GitHub would be sent and the browser's cookie header
function start() {
    const response = startSignIn(config);
    const state = new URL(response.headers.get('location')).searchParams.get('state');
    return { state, cookie: `${STATE_COOKIE}=${cookies(response)[STATE_COOKIE].value}` };
}

async function callback({ query, cookie, gh = github() }) {
    const logged = [];
    const url = `https://example.com/auth/callback?${new URLSearchParams(query)}`;
    const request = new Request(url, { headers: cookie ? { cookie } : {} });
    const response = await finishSignIn(request, config, gh.fetchFn, (line) => logged.push(line));
    const body = await response.text();
    return { response, body, logged, calls: gh.calls };
}

function assertSecretsNotShown({ response, body, logged }) {
    const shown = JSON.stringify([body, logged, [...response.headers]]);
    for (const secret of [TOKEN, CODE, ENV.GITHUB_CLIENT_SECRET, ENV.SESSION_SECRET]) {
        assert.ok(!shown.includes(secret));
    }
}

test('sign-in needs all four variables, a long enough secret and a numeric id', () => {
    assert.ok(config);
    for (const name of ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'SESSION_SECRET', 'OWNER_GITHUB_ID']) {
        for (const value of [undefined, '', ' ']) assert.equal(readAuthConfig({ ...ENV, [name]: value }), null, name);
    }
    assert.equal(readAuthConfig({ ...ENV, SESSION_SECRET: 'a'.repeat(31) }), null);
    assert.ok(readAuthConfig({ ...ENV, SESSION_SECRET: 'a'.repeat(32) }));
    for (const id of ['made-up-owner', '0', '-1', '1.5']) {
        assert.equal(readAuthConfig({ ...ENV, OWNER_GITHUB_ID: id }), null, id);
    }
});

test('without the settings, every route is a 404', async () => {
    const gh = github();
    const request = new Request('https://example.com/auth/signout', { method: 'POST' });
    const responses = [startSignIn(null), await finishSignIn(request, null, gh.fetchFn), signOut(request, null)];
    for (const response of responses) {
        assert.equal(response.status, 404);
        assert.deepEqual(response.headers.getSetCookie(), []);
    }
    assert.deepEqual(gh.calls, []);
});

test('starting sends the browser to GitHub with a random state, kept in a short-lived cookie', () => {
    const response = startSignIn(config);
    assert.equal(response.status, 303);
    const url = new URL(response.headers.get('location'));
    assert.equal(url.origin + url.pathname, 'https://github.com/login/oauth/authorize');
    // No scope, so only the public profile
    assert.deepEqual([...url.searchParams.keys()], ['client_id', 'state']);
    const { value, attributes } = cookies(response)[STATE_COOKIE];
    assert.equal(value, url.searchParams.get('state'));
    assert.deepEqual(attributes, ['Path=/auth', 'Max-Age=600', 'HttpOnly', 'SameSite=Lax', 'Secure']);
    assert.notEqual(start().state, start().state);
});

test('the owner signs in for 7 days, and the token is not kept', async () => {
    const { state, cookie } = start();
    const result = await callback({ query: { code: CODE, state }, cookie });
    const { response, calls, logged } = result;

    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/');
    const set = cookies(response);
    assert.ok(set[STATE_COOKIE].attributes.includes('Max-Age=0'));
    assert.deepEqual(set.session.attributes, ['Path=/', 'Max-Age=604800', 'HttpOnly', 'SameSite=Lax', 'Secure']);
    assert.deepEqual(readSession(set.session.value, config), { login: 'made-up-owner' });
    assert.ok(!Buffer.from(set.session.value.split('.')[0], 'base64url').toString().includes(TOKEN));
    assert.deepEqual(JSON.parse(calls[0].init.body), {
        client_id: ENV.GITHUB_CLIENT_ID,
        client_secret: ENV.GITHUB_CLIENT_SECRET,
        code: CODE,
    });
    assert.equal(calls[1].init.headers.authorization, `Bearer ${TOKEN}`);
    assert.deepEqual(logged, []);
    assertSecretsNotShown(result);
});

test('outside production the cookies are not Secure', () => {
    const local = readAuthConfig({ ...ENV, NODE_ENV: 'development' });
    assert.ok(!startSignIn(local).headers.get('set-cookie').includes('Secure'));
});

test('another account is refused, whatever its login', async () => {
    const { state, cookie } = start();
    const gh = github({ user: () => Response.json({ id: 2002, login: 'made-up-owner' }) });
    const result = await callback({ query: { code: CODE, state }, cookie, gh });

    assert.equal(result.response.status, 403);
    assert.match(result.body, /only for the site’s owner/);
    assert.equal(cookies(result.response).session, undefined);
    assertSecretsNotShown(result);
});

test('a wrong or missing state is refused before GitHub is called', async () => {
    const { state, cookie } = start();
    const attempts = [
        { query: { code: CODE, state: 'wrong' }, cookie },
        { query: { code: CODE, state: start().state }, cookie },
        { query: { code: CODE }, cookie },
        { query: { code: CODE, state } },
        { query: { code: CODE, state: '' }, cookie: `${STATE_COOKIE}=` },
        // As when the visitor cancels at GitHub
        { query: { error: 'access_denied', state }, cookie },
    ];
    for (const attempt of attempts) {
        const result = await callback(attempt);
        assert.equal(result.response.status, 400);
        assert.equal(cookies(result.response).session, undefined);
        assert.deepEqual(result.calls, []);
        assertSecretsNotShown(result);
    }
});

test('a state works once', async () => {
    const { state, cookie } = start();
    const first = await callback({ query: { code: CODE, state }, cookie });
    assert.equal(first.response.status, 303);

    // The first reply removed the cookie, so the browser no longer sends it
    const cleared = cookies(first.response)[STATE_COOKIE];
    assert.equal(cleared.value, '');
    assert.ok(cleared.attributes.includes('Max-Age=0'));
    const again = await callback({ query: { code: CODE, state }, cookie: `${STATE_COOKIE}=${cleared.value}` });
    assert.equal(again.response.status, 400);
    assert.deepEqual(again.calls, []);
});

test('GitHub failing is a plain page, and only the step and the status are logged', async () => {
    const leak = `made-up-message with ${TOKEN} and ${CODE}`;
    const fails = () => {
        throw new Error(leak);
    };
    const cases = [
        [{ token: fails }, 'token', 'none'],
        [{ token: () => new Response(leak, { status: 500 }) }, 'token', 500],
        [{ token: () => new Response(leak) }, 'token', 200],
        // What GitHub answers for a code that is wrong or was used
        [{ token: () => Response.json({ error: 'bad_verification_code' }) }, 'token', 200],
        [{ user: fails }, 'user', 'none'],
        [{ user: () => new Response(leak, { status: 401 }) }, 'user', 401],
        [{ user: () => Response.json({ message: leak }) }, 'user', 200],
        [{ user: () => Response.json(null) }, 'user', 200],
    ];
    for (const [answers, step, status] of cases) {
        const { state, cookie } = start();
        const result = await callback({ query: { code: CODE, state }, cookie, gh: github(answers) });
        assert.equal(result.response.status, 502);
        assert.equal(cookies(result.response).session, undefined);
        assert.deepEqual(result.logged, [`Sign-in failed at the ${step} step (status ${status})`]);
        assertSecretsNotShown(result);
    }
});

test('a session is read only while it is signed, current and the owner’s', () => {
    const now = Date.UTC(2030, 0, 1);
    const value = createSession('made-up-owner', config, now);
    const read = (session, at = now, key = config) => readSession(session, key, at);
    assert.deepEqual(read(value), { login: 'made-up-owner' });
    assert.deepEqual(read(value, now + SESSION_SECONDS * 1000 - 1), { login: 'made-up-owner' });
    // Expired
    assert.equal(read(value, now + SESSION_SECONDS * 1000), null);

    // Tampered: a later end under the old signature, a changed or cut signature, another key
    const [payload, signature] = value.split('.');
    const later = { ...JSON.parse(Buffer.from(payload, 'base64url')), expires: now * 2 };
    const forged = Buffer.from(JSON.stringify(later)).toString('base64url');
    const flipped = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
    const tampered = [`${forged}.${signature}`, `${payload}.${flipped}`, `${payload}.`, payload, `${value}.x`, ''];
    for (const session of [...tampered, `${payload}.${'é'.repeat(signature.length)}`, undefined]) {
        assert.equal(read(session), null, session);
    }
    assert.equal(read(value, now, { ...config, sessionSecret: 'b'.repeat(32) }), null);
    // Sign-in turned off
    assert.equal(read(value, now, null), null);
    // Signed well, but for an account that is not, or is no longer, the owner's
    assert.equal(read(value, now, { ...config, ownerId: 2002 }), null);
    // Signed well, but not a session
    for (const content of ['null', 'nonsense', '{}', '{"id":1001,"login":"made-up-owner"}']) {
        const body = Buffer.from(content).toString('base64url');
        const signed = createHmac('sha256', config.sessionSecret).update(body).digest('base64url');
        assert.equal(read(`${body}.${signed}`), null, content);
    }
});

test('signing out removes the session, and another site cannot do it', () => {
    const post = (headers) => new Request('https://example.com/auth/signout', { method: 'POST', headers });
    const response = signOut(post({}), config);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get('location'), '/');
    const { value, attributes } = cookies(response).session;
    assert.equal(value, '');
    assert.ok(attributes.includes('Max-Age=0'));

    const foreign = signOut(post({ 'sec-fetch-site': 'cross-site' }), config);
    assert.equal(foreign.status, 403);
    assert.deepEqual(foreign.headers.getSetCookie(), []);
});
