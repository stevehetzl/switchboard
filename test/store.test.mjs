import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leasedCheckpointer } from '../lib/checkpointer.ts';
import { HOLDING_REPLY } from '../lib/graph/index.ts';
import { createStore, LeaseLost, MAX_CLAIMS } from '../lib/store.ts';
import { fakeStoreDatabase } from './fake-store-database.mjs';

const call = (tokensIn, costUsd = 0.001) => ({ side: 'cloud', model: 'm', tokensIn, tokensOut: 5, costUsd });
const step = (name, made = null) => ({ name, result: 'ok', at: '2030-01-01T00:00:00.000Z', ms: 1, call: made });
const review = { facts: [], language: 'en' };
const result = { steps: [step('rules')], outcome: 'replied', reply: 'Hello', proposal: null, review };

async function setup(sides = ['cloud']) {
    const db = fakeStoreDatabase();
    const store = createStore(db);
    const ticket = await store.createTicket({ text: 'Where is my order?', visitorId: 'visitor' });
    const runs = [];
    for (const side of sides) runs.push(await store.createRun(ticket.id, { side, model: 'm' }));
    return { db, store, ticket, runs };
}

const claim = (store, holder, more = { side: 'cloud' }) => store.claim({ holder, leaseSeconds: 60, ...more });

test('claiming is one statement that skips a run another worker is taking', async () => {
    const { db, store, runs } = await setup(['cloud', 'mini', 'cloud']);
    const before = db.log.length;
    const claimed = await claim(store, 'a');
    assert.equal(db.log.length, before + 1);
    assert.match(db.log.at(-1), /^update runs set status = 'running'.*for update skip locked \)/);
    assert.equal(claimed.run.id, runs[0].id);
    assert.equal(claimed.run.status, 'running');
    assert.equal(claimed.run.leaseHolder, 'a');
    assert.equal(claimed.text, 'Where is my order?');
    assert.deepEqual(Object.keys(claimed.lease), ['runId', 'token']);
    assert.ok(!('token' in claimed.run) && !('text' in claimed.run));

    assert.equal((await claim(store, 'b')).run.id, runs[2].id);
    assert.equal(await claim(store, 'c'), undefined);
    assert.equal((await claim(store, 'd', { side: 'mini' })).run.id, runs[1].id);
});

test('a run can be claimed by its id, and not while another holds it', async () => {
    const { store, runs } = await setup(['cloud', 'cloud']);
    assert.equal((await claim(store, 'a', { runId: runs[1].id })).run.id, runs[1].id);
    assert.equal(await claim(store, 'b', { runId: runs[1].id }), undefined);
});

test('a renewed lease outlasts its first end', async () => {
    const { db, store } = await setup();
    const { lease } = await claim(store, 'a');
    db.pass(50);
    assert.equal(await store.renew(lease, 60), true);
    db.pass(50);
    assert.equal(await claim(store, 'b'), undefined);
    assert.equal(await store.saveSteps(lease, [step('rules')]), true);
});

test('a lease that ended is lost, even before anyone else claims the run', async () => {
    const { db, store, runs } = await setup();
    const { lease } = await claim(store, 'a');
    db.pass(60);
    assert.equal(await store.renew(lease, 60), false);
    assert.equal(await store.saveSteps(lease, [step('rules')]), false);
    assert.equal(await store.finish(lease, result), false);
    assert.equal((await store.findRun(runs[0].id)).status, 'running');
});

test('a late write from a worker that lost the lease changes nothing', async () => {
    const { db, store, ticket, runs } = await setup();
    const first = await claim(store, 'a');
    db.pass(61);
    // The same holder's name, so only the claim tells the two apart
    const second = await claim(store, 'a');
    assert.equal(second.run.id, runs[0].id);
    assert.notEqual(second.lease.token, first.lease.token);
    assert.equal(await store.saveSteps(second.lease, [step('rules'), step('sort')]), true);

    assert.equal(await store.renew(first.lease, 60), false);
    assert.equal(await store.saveSteps(first.lease, []), false);
    assert.equal(await store.finish(first.lease, { ...result, reply: 'Too late' }), false);
    const run = await store.findRun(runs[0].id);
    assert.equal(run.status, 'running');
    assert.equal(run.reply, null);
    assert.equal(run.steps.length, 2);
    assert.equal(db.tickets.get(ticket.id).status, 'open');

    assert.equal(await store.finish(second.lease, result), true);
    // And not after the run is done
    assert.equal(await store.finish(first.lease, { ...result, reply: 'Too late' }), false);
    assert.equal(await store.saveSteps(second.lease, []), false);
    assert.equal((await store.findRun(runs[0].id)).reply, 'Hello');
});

test('a ticket is closed when the last of its runs is finished', async () => {
    const { db, store, ticket } = await setup(['cloud', 'mini']);
    const cloud = await claim(store, 'a');
    const mini = await claim(store, 'b', { side: 'mini' });
    await store.finish(cloud.lease, result);
    assert.equal(db.tickets.get(ticket.id).status, 'open');
    await store.finish(mini.lease, result);
    assert.equal(db.tickets.get(ticket.id).status, 'closed');
    await store.createRun(ticket.id, { side: 'cloud', model: 'm' });
    assert.equal(db.tickets.get(ticket.id).status, 'open');
});

test("a run's tokens and cost are the sum of its calls, and unknown if one did not report", async () => {
    const { store, runs } = await setup();
    const { lease } = await claim(store, 'a');
    await store.saveSteps(lease, [step('rules'), step('sort', call(10)), step('draft', call(20))]);
    let run = await store.findRun(runs[0].id);
    assert.deepEqual([run.tokensIn, run.tokensOut, run.costUsd], [30, 10, 0.002]);
    await store.saveSteps(lease, [step('sort', call(null, null)), step('draft', call(20))]);
    run = await store.findRun(runs[0].id);
    assert.deepEqual([run.tokensIn, run.tokensOut, run.costUsd], [null, 10, null]);
});

test('a NUL character, which Postgres refuses, is left out', async () => {
    const { store, runs } = await setup();
    assert.equal((await store.createTicket({ text: 'a\0b', visitorId: 'v' })).text, 'ab');
    const { lease } = await claim(store, 'a');
    await store.finish(lease, { ...result, steps: [{ ...step('check'), result: 'x\0y' }], reply: 'o\0k' });
    const run = await store.findRun(runs[0].id);
    assert.equal(run.reply, 'ok');
    assert.equal(run.steps[0].result, 'xy');
});

test('half of a surrogate pair, which Postgres refuses in JSON, is replaced', async () => {
    const { store, runs } = await setup();
    const { lease } = await claim(store, 'a');
    const steps = [{ ...step('check'), result: 'x\ud83d' }];
    await store.saveSteps(lease, steps);
    assert.equal((await store.findRun(runs[0].id)).steps[0].result, 'x�');
    const proposal = { action: 'refund', orderId: '\ude00y', amountCents: 1 };
    await store.finish(lease, { ...result, steps, reply: 'A whole one 😀', proposal });
    const run = await store.findRun(runs[0].id);
    assert.equal(run.steps[0].result, 'x�');
    assert.equal(run.proposal.orderId, '�y');
    assert.equal(run.reply, 'A whole one 😀');
});

// Claims a run and lets the lease end, as a try that failed does
async function fail(db, store, more) {
    const claimed = await claim(store, 'a', more);
    db.pass(61);
    return claimed;
}

test('a claim that is given back does not count, and puts the run back in the queue', async () => {
    const { store, runs } = await setup();
    for (let i = 0; i < MAX_CLAIMS * 2; i++) {
        const { lease } = await claim(store, 'a');
        assert.equal(await store.release(lease), true);
    }
    const run = await store.findRun(runs[0].id);
    assert.deepEqual([run.status, run.leaseHolder, run.leaseUntil], ['queued', null, null]);
    assert.equal((await claim(store, 'b')).run.id, runs[0].id);
});

test('a claim cannot be given back once its lease is lost', async () => {
    const { db, store, runs } = await setup();
    const { lease } = await fail(db, store);
    assert.equal(await store.release(lease), false);
    assert.equal((await store.findRun(runs[0].id)).status, 'running');
});

test('a run that is given up does not hold back the next of its side', async () => {
    const { db, store, ticket, runs } = await setup(['mini', 'mini']);
    const mini = { side: 'mini' };
    for (let i = 0; i < MAX_CLAIMS; i++) assert.equal((await fail(db, store, mini)).run.id, runs[0].id);
    assert.equal((await claim(store, 'a', mini)).run.id, runs[1].id);
    const given = await store.findRun(runs[0].id);
    assert.deepEqual([given.status, given.outcome], ['done', 'failed']);
    // The mini costs nothing, also when what it used is not known
    assert.deepEqual([given.tokensIn, given.tokensOut, given.costUsd], [null, null, 0]);
    // The ticket has another run still open
    assert.equal(db.tickets.get(ticket.id).status, 'open');
});

test("a run that is given up answers in the ticket's language", async () => {
    const db = fakeStoreDatabase();
    const store = createStore(db);
    const ticket = await store.createTicket({ text: 'Hola, ¿dónde está mi pedido? Gracias.', visitorId: 'v' });
    const run = await store.createRun(ticket.id, { side: 'cloud', model: 'm' });
    for (let i = 0; i < MAX_CLAIMS; i++) await fail(db, store);
    assert.equal(await claim(store, 'a'), undefined);
    assert.equal((await store.findRun(run.id)).reply, HOLDING_REPLY.es);
});

test('a short Spanish danger ticket gets the Spanish reply when its run is given up', async () => {
    const db = fakeStoreDatabase();
    const store = createStore(db);
    const ticket = await store.createTicket({ text: 'Me quemé.', visitorId: 'v' });
    const run = await store.createRun(ticket.id, { side: 'cloud', model: 'm' });
    for (let i = 0; i < MAX_CLAIMS; i++) await fail(db, store);
    assert.equal(await claim(store, 'a'), undefined);
    const done = await store.findRun(run.id);
    assert.deepEqual([done.reply, done.review.language], [HOLDING_REPLY.es, 'es']);
});

test('an id that is not one is not found, without asking the database', async () => {
    const { db, store } = await setup();
    const before = db.log.length;
    assert.equal(await store.findRun('1; drop table runs'), undefined);
    assert.equal(await store.findTicket('nope'), undefined);
    assert.deepEqual(await store.ticketRuns('nope'), []);
    assert.equal(db.log.length, before);
});

const at = { configurable: { thread_id: 't', checkpoint_ns: '', checkpoint_id: 'c' } };
const checkpoint = { v: 4, id: 'c', ts: '', channel_values: { a: 1 }, channel_versions: { a: 1 }, versions_seen: {} };
const writes = {
    put: (saver) => saver.put(at, checkpoint, { source: 'loop', step: 1, parents: {} }, { a: 1 }),
    putWrites: (saver) => saver.putWrites(at, [['a', 1]], 'task'),
    'putWrites of an error': (saver) => saver.putWrites(at, [['__error__', 'no']], 'task'),
};

test('the checkpointer saves in one transaction that first holds the lease', async () => {
    for (const [name, write] of Object.entries(writes)) {
        const { db, store } = await setup();
        const { lease } = await claim(store, 'a');
        const before = db.log.length;
        await write(leasedCheckpointer(db, lease));
        const log = db.log.slice(before);
        assert.equal(log[0], 'begin', name);
        assert.match(log[1], /^select id from runs .*lease_until > now\(\) for share$/, name);
        assert.deepEqual(log.slice(-2), ['commit', 'release'], name);
        // The saver's own begin and commit must not end the transaction early
        assert.equal(log.filter((sql) => /^(begin|commit)$/i.test(sql)).length, 2, name);
        assert.ok(log.slice(2, -2).length > 0 && log.slice(2, -2).every((sql) => /checkpoint/.test(sql)), name);
    }
});

test('the checkpointer saves nothing for a worker that lost the lease', async () => {
    for (const [name, write] of Object.entries(writes)) {
        const { db, store } = await setup();
        const { lease } = await claim(store, 'a');
        db.pass(61);
        await claim(store, 'b');
        const before = db.log.length;
        await assert.rejects(write(leasedCheckpointer(db, lease)), LeaseLost, name);
        const log = db.log.slice(before);
        assert.ok(!log.some((sql) => /checkpoint/.test(sql)), name);
        assert.deepEqual(log.slice(-2), ['rollback', 'release'], name);
    }
});
