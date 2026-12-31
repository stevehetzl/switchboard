import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BELL_TABLE, BellError, createBell, miniOver, openBell } from '../lib/bell.ts';

const KEY = 'made-up-key';
const NOW = new Date('2030-03-15T12:00:00Z');

// InvokeDB with the one table, in memory
function fakeInvokeDb() {
    const rows = [];
    const calls = [];
    const db = { rows, calls, status: 200 };
    db.fetch = async (url, { method, headers, body }) => {
        const { pathname, searchParams } = new URL(url);
        const action = pathname.split('/').at(-1);
        calls.push(`${method} ${action}`);
        assert.equal(headers.Authorization, `Bearer ${KEY}`);
        assert.equal(searchParams.get('table'), BELL_TABLE);
        if (db.status !== 200) return new Response(`no, ${KEY}`, { status: db.status });
        const sent = JSON.parse(body);
        if (action === 'query') return Response.json({ data: rows, next_cursor: null });
        if (action === 'create') for (const row of sent) rows.push({ _id: `r${rows.length + 1}`, ...row });
        if (action === 'update') for (const { _id, ...row } of sent) Object.assign(rows.find((r) => r._id === _id), row);
        return Response.json({});
    };
    return db;
}

function setup() {
    const db = fakeInvokeDb();
    const bell = createBell({ apiKey: KEY, fetch: db.fetch, clock: () => NOW });
    return { db, bell };
}

test('each ring is new, and rings and check-ins keep to one row each', async () => {
    const { db, bell } = setup();
    assert.deepEqual(await bell.read(), { ring: null, checkIn: null });
    await bell.ring();
    const first = (await bell.read()).ring;
    await bell.ring();
    const second = (await bell.read()).ring;
    assert.ok(first && second && first !== second);
    await bell.checkIn({ ready: true, busy: false, models: ['a:9b'] });
    await bell.checkIn({ ready: true, busy: true, models: ['a:9b'] });
    assert.deepEqual(await bell.read(), { ring: second, checkIn: { at: NOW, ready: true, busy: true, models: ['a:9b'] } });
    assert.equal(db.rows.length, 2);
    // Once a row is known, a write is one call
    db.calls.length = 0;
    await bell.checkIn({ ready: true, busy: false, models: ['a:9b'] });
    assert.deepEqual(db.calls, ['PUT update']);
});

test('a check-in that is not one counts against the mini, or is none', async () => {
    const { db, bell } = setup();
    db.rows.push({ _id: 'r1', name: 'check_in', value: 'not json', at: NOW.toISOString() });
    assert.deepEqual((await bell.read()).checkIn, { at: NOW, ready: false, busy: true, models: [] });
    db.rows[0].at = 'never';
    assert.equal((await bell.read()).checkIn, null);
});

test('an error says what failed, and never the key', async () => {
    const { db, bell } = setup();
    db.status = 429;
    await assert.rejects(bell.read(), (error) => {
        assert.ok(error instanceof BellError);
        assert.equal(error.message, 'InvokeDB did not read the bell (HTTP 429)');
        return true;
    });
    const down = createBell({ apiKey: KEY, clock: () => NOW, fetch: async () => { throw new Error(`bad ${KEY}`); } });
    await assert.rejects(down.ring(), { message: 'InvokeDB did not read the bell (no usable answer)' });
});

test('without a key there is no bell', () => {
    assert.equal(openBell({}), undefined);
    assert.equal(openBell({ INVOKEDB_API_KEY: ' ' }), undefined);
});

test('the web side keeps a check-in for a while, and goes on without InvokeDB', async () => {
    const { db, bell } = setup();
    const said = [];
    let ms = 0;
    const mini = miniOver(bell, (what) => said.push(what), () => ms);
    await bell.checkIn({ ready: true, busy: false, models: ['a:9b'] });
    db.calls.length = 0;
    await Promise.all([mini.checkIn(), mini.checkIn()]);
    assert.deepEqual(await mini.checkIn(), { at: NOW, ready: true, busy: false, models: ['a:9b'] });
    assert.deepEqual(db.calls, ['POST query']);

    db.status = 503;
    ms = 10_000;
    assert.equal(await mini.checkIn(), null);
    await mini.ring();
    assert.equal(said.length, 2);
});
