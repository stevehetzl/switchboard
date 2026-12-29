import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { createModel, sideSettings, ModelError, TIMEOUT_MS } from '../lib/model.ts';

const key = 'sk-or-v1-made-up-key-for-tests';
const messages = [{ role: 'user', content: 'Where is my order?' }];
const ask = { messages, maxTokens: 100 };
const schema = {
    type: 'object',
    properties: {
        kind: { type: 'string', enum: ['order', 'other'] },
        orderId: { type: ['string', 'null'] },
        words: { type: 'array', items: { type: 'string' } },
    },
    required: ['kind', 'orderId'],
    additionalProperties: false,
};

const reply = (content, usage = { prompt_tokens: 10, completion_tokens: 5, cost: 0.002 }) =>
    Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }], usage });
const json = (value, usage) => reply(JSON.stringify(value), usage);
const httpError = (status, message = 'no') => Response.json({ error: { code: status, message } }, { status });

// Each request takes the next step: a Response, or a function that makes one or fails
function fakeFetch(...steps) {
    const requests = [];
    const fetch = async (url, init) => {
        requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
        const step = steps.shift();
        assert.ok(step, 'an unexpected request');
        return typeof step === 'function' ? step(init) : step;
    };
    return { fetch, requests };
}

const hang = ({ signal }) =>
    new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));

function client(side, fetch, more) {
    const env = { OPENROUTER_API_KEY: key };
    return createModel({ ...sideSettings(side, env), fetch, retryDelayMs: 0, ...more });
}

async function failure(promise) {
    const error = await promise.then(
        () => assert.fail('the call should fail'),
        (reason) => reason,
    );
    assert.ok(error instanceof ModelError, inspect(error));
    assert.ok(!inspect(error, { depth: 10 }).includes(key), 'the key is in the error');
    return error;
}

test('the cloud side asks OpenRouter, without thinking or data collection', async () => {
    const { fetch, requests } = fakeFetch(reply('On its way.'));
    const result = await client('cloud', fetch).complete(ask);

    assert.ok(Number.isInteger(result.ms) && result.ms >= 0);
    assert.deepEqual(
        { ...result, ms: 0 },
        {
            answer: 'On its way.',
            side: 'cloud',
            model: 'qwen/qwen3.5-9b',
            ms: 0,
            tokensIn: 10,
            tokensOut: 5,
            costUsd: 0.002,
        },
    );
    assert.equal(requests[0].url, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(requests[0].headers.Authorization, `Bearer ${key}`);
    assert.deepEqual(requests[0].body, {
        model: 'qwen/qwen3.5-9b',
        messages,
        max_tokens: 100,
        reasoning: { effort: 'none' },
        provider: { data_collection: 'deny', require_parameters: true },
    });
});

test('the mini side asks Ollama, without thinking or a key, and costs nothing', async () => {
    const usage = { prompt_tokens: 10, completion_tokens: 5 };
    const { fetch, requests } = fakeFetch(reply('On its way.', usage));
    const result = await client('mini', fetch).complete(ask);

    assert.equal(result.side, 'mini');
    assert.equal(result.model, 'qwen3.5:9b');
    assert.equal(result.costUsd, 0);
    assert.equal(requests[0].url, 'http://localhost:11434/v1/chat/completions');
    assert.equal(requests[0].headers.Authorization, undefined);
    assert.deepEqual(requests[0].body, {
        model: 'qwen3.5:9b',
        messages,
        max_tokens: 100,
        reasoning_effort: 'none',
    });
});

test('the settings can name other models and another Ollama', () => {
    const env = { OPENROUTER_API_KEY: key, CLOUD_MODEL: 'a/b', MINI_MODEL: 'c:d', OLLAMA_URL: 'http://mini:1/v1' };
    assert.equal(sideSettings('cloud', env).model, 'a/b');
    assert.deepEqual(sideSettings('mini', env), { side: 'mini', baseUrl: 'http://mini:1/v1', model: 'c:d' });
    assert.throws(() => sideSettings('cloud', {}), /OPENROUTER_API_KEY/);
});

test('a cost or a token count that is not reported is null', async () => {
    const { fetch } = fakeFetch(reply('Yes.', { prompt_tokens: 10, completion_tokens: 5 }), reply('Yes.', null));
    const cloud = client('cloud', fetch);
    assert.equal((await cloud.complete(ask)).costUsd, null);
    const bare = await cloud.complete(ask);
    assert.deepEqual([bare.tokensIn, bare.tokensOut, bare.costUsd], [null, null, null]);
});

test('a JSON answer is asked for on both sides and checked', async () => {
    for (const side of ['cloud', 'mini']) {
        const value = { kind: 'order', orderId: 'A1001', words: ['late'] };
        const { fetch, requests } = fakeFetch(json(value));
        const result = await client(side, fetch).complete({ ...ask, schema });
        assert.deepEqual(result.answer, value);
        assert.deepEqual(requests[0].body.response_format, {
            type: 'json_schema',
            json_schema: { name: 'answer', strict: true, schema },
        });
    }
});

test('"null" and an empty string become null only where null is allowed', async () => {
    for (const orderId of ['null', '']) {
        const { fetch } = fakeFetch(json({ kind: 'other', orderId, words: ['null', ''] }));
        const { answer } = await client('mini', fetch).complete({ ...ask, schema });
        assert.deepEqual(answer, { kind: 'other', orderId: null, words: ['null', ''] });
    }
});

test('an answer that does not fit is asked for once more, and both are counted', async () => {
    const good = { kind: 'order', orderId: null };
    const { fetch, requests } = fakeFetch(json({ kind: 'refund', orderId: null }), json(good));
    const result = await client('cloud', fetch).complete({ ...ask, schema });
    assert.deepEqual(result.answer, good);
    assert.equal(requests.length, 2);
    assert.deepEqual([result.tokensIn, result.tokensOut, result.costUsd], [20, 10, 0.004]);
});

test('a second answer that does not fit is a clear error', async () => {
    const bad = [
        ['not json', /not JSON/],
        ['[]', /answer has the wrong type/],
        ['{"kind":"order"}', /answer\.orderId is missing/],
        ['{"kind":"null","orderId":null}', /answer\.kind is not one of the allowed values/],
        ['{"kind":"order","orderId":7}', /answer\.orderId has the wrong type/],
        ['{"kind":"order","orderId":null,"words":[1]}', /answer\.words\[0\] has the wrong type/],
        ['{"kind":"order","orderId":null,"__proto__":{}}', /a property the schema doesn't allow/],
    ];
    for (const [content, problem] of bad) {
        const { fetch, requests } = fakeFetch(reply(content), reply(content));
        const error = await failure(client('cloud', fetch).complete({ ...ask, schema }));
        assert.equal(error.kind, 'answer');
        assert.match(error.message, problem);
        assert.equal(requests.length, 2);
    }
});

test('a schema that would only be half checked is refused before any request', async () => {
    const { fetch, requests } = fakeFetch();
    const loose = { type: 'object', properties: { id: { type: 'string', pattern: '^A' } } };
    await assert.rejects(client('cloud', fetch).complete({ ...ask, schema: loose }), /"pattern"/);
    assert.equal(requests.length, 0);
});

test('an empty text answer is an error', async () => {
    const { fetch } = fakeFetch(reply(null));
    assert.equal((await failure(client('mini', fetch).complete(ask))).kind, 'answer');
});

test('a text answer cut off at the token limit is an error', async () => {
    for (const side of ['cloud', 'mini']) {
        const cut = { message: { content: 'You can return it, but only' }, finish_reason: 'length' };
        const { fetch, requests } = fakeFetch(Response.json({ choices: [cut] }));
        const error = await failure(client(side, fetch).complete(ask));
        assert.equal(error.kind, 'answer');
        assert.match(error.message, /incomplete \(cut off at the token limit\)/);
        assert.equal(requests.length, 1);
    }
});

test('a timeout is an error, and is not tried again', async () => {
    const { fetch, requests } = fakeFetch(hang);
    const error = await failure(client('cloud', fetch, { timeoutMs: 5 }).complete(ask));
    assert.equal(error.kind, 'timeout');
    assert.match(error.message, /no answer in 5 ms/);
    assert.equal(requests.length, 1);
});

test('the mini is given longer than the cloud', async (t) => {
    assert.ok(TIMEOUT_MS.mini > TIMEOUT_MS.cloud);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let signal;
    const { fetch } = fakeFetch((init) => {
        signal = init.signal;
        return hang(init);
    });
    const failed = failure(client('mini', fetch).complete(ask));
    t.mock.timers.tick(TIMEOUT_MS.cloud);
    assert.equal(signal.aborted, false);
    t.mock.timers.tick(TIMEOUT_MS.mini - TIMEOUT_MS.cloud);
    assert.equal((await failed).kind, 'timeout');
});

test('a 429, a 5xx, a network error and an error inside a 200 are tried once more', async () => {
    const offline = () => {
        throw new TypeError('fetch failed');
    };
    const inside = Response.json({ error: { code: 502, message: 'provider down' } });
    for (const first of [httpError(429), httpError(503), offline, inside]) {
        const { fetch, requests } = fakeFetch(first, reply('Yes.'));
        assert.equal((await client('cloud', fetch).complete(ask)).answer, 'Yes.');
        assert.equal(requests.length, 2);
    }
});

test('a second 429 is an error', async () => {
    const { fetch, requests } = fakeFetch(httpError(429, 'slow down'), httpError(429, 'slow down'));
    const error = await failure(client('cloud', fetch).complete(ask));
    assert.equal(error.status, 429);
    assert.match(error.message, /error 429: slow down/);
    assert.equal(requests.length, 2);
});

test('another 4xx is not tried again', async () => {
    const { fetch, requests } = fakeFetch(httpError(401, `Bad key ${key}`));
    const error = await failure(client('cloud', fetch).complete(ask));
    assert.equal(error.status, 401);
    assert.match(error.message, /Bad key \[key\]/);
    assert.equal(requests.length, 1);
});

test('no key comes through from a failed fetch', async () => {
    const leaky = () => {
        throw new TypeError(`Bearer ${key} is an invalid header value`, {
            cause: Object.assign(new Error(key), { code: 'ECONNREFUSED' }),
        });
    };
    const { fetch } = fakeFetch(leaky, leaky);
    const error = await failure(client('cloud', fetch).complete(ask));
    assert.equal(error.kind, 'network');
    assert.match(error.message, /ECONNREFUSED/);
});

test('a response that is not a chat completion is an error', async () => {
    for (const response of [new Response('<html>'), new Response('null'), Response.json({ choices: [] })]) {
        const { fetch } = fakeFetch(response);
        assert.equal((await failure(client('mini', fetch).complete(ask))).kind, 'response');
    }
});
