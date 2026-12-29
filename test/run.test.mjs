import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { HOLDING_REPLY } from '../lib/graph/index.ts';
import { CHECK_SCHEMA, SORT_SCHEMA } from '../lib/graph/prompts.ts';
import { createModel, sideSettings } from '../lib/model.ts';
import { pathOf } from '../lib/progress.ts';
import { carryOut } from '../lib/run.ts';
import { createFileShop } from '../lib/shop.ts';
import { createStore, LeaseLost, MAX_CLAIMS } from '../lib/store.ts';
import { fakeStoreDatabase } from './fake-store-database.mjs';

const clock = () => new Date('2030-03-15T12:00:00Z');
const shop = createFileShop(clock);
const TICKET = 'Hi, the two mugs from order A1042 are not what I hoped for. Can I get a refund?';
const REPLY = 'A refund of $28 is possible for order A1042. It waits for approval.';
const PATH = ['rules', 'sort', 'lookup', 'policy', 'draft', 'check'];

const answers = {
    sort: { category: 'refund', orderId: 'A1042', language: 'en', needsPerson: false },
    draft: REPLY,
    check: { problem: null, ok: true },
};

// `before` runs as the model is asked, and can throw or wait
function fakeModel(before = () => {}) {
    const kinds = [];
    return {
        kinds,
        async complete({ schema }) {
            const kind = schema === SORT_SCHEMA ? 'sort' : schema === CHECK_SCHEMA ? 'check' : 'draft';
            kinds.push(kind);
            await before(kind);
            const usage = { side: 'cloud', model: 'm', ms: 1, tokensIn: 10, tokensOut: 5, costUsd: 0.001 };
            return { ...usage, answer: answers[kind] };
        },
    };
}

async function setup(text = TICKET, side = 'cloud') {
    const db = fakeStoreDatabase();
    const store = createStore(db);
    const ticket = await store.createTicket({ text, visitorId: 'visitor' });
    const run = await store.createRun(ticket.id, { side, model: 'm' });
    const checkpointer = new MemorySaver();
    const claim = () => store.claim({ runId: run.id, holder: 'worker', leaseSeconds: 60 });
    const go = (claimed, model, more) =>
        carryOut(claimed, { store, model, shop, clock, checkpointer, leaseSeconds: 60, ...more });
    return { db, store, ticket, run, checkpointer, claim, go };
}

test('a claimed run is carried out up to the approval, with the run as the thread', async () => {
    const { db, store, ticket, run, checkpointer, claim, go } = await setup();
    await go(await claim(), fakeModel());
    const done = await store.findRun(run.id);
    assert.equal(done.status, 'waiting');
    assert.equal(done.outcome, 'needs_approval');
    assert.equal(done.reply, REPLY);
    const { reason } = done.proposal;
    assert.deepEqual(done.proposal, { action: 'refund', orderId: 'A1042', amountCents: 2800, reason });
    // It holds no lease, and no claim takes it
    assert.deepEqual([done.leaseHolder, done.leaseUntil], [null, null]);
    db.pass(86_400);
    assert.equal(await claim(), undefined);
    assert.deepEqual(done.steps.map((step) => step.name), PATH);
    assert.deepEqual([done.tokensIn, done.tokensOut, done.costUsd], [30, 15, 0.003]);
    assert.equal(db.tickets.get(ticket.id).status, 'open');
    assert.ok(await checkpointer.getTuple({ configurable: { thread_id: run.id } }));
});

test("a run's steps are written while it goes on", async () => {
    const { store, run, claim, go } = await setup();
    let halfway;
    const model = fakeModel(async (kind) => {
        if (kind !== 'draft') return;
        await new Promise((resolve) => setTimeout(resolve, 20));
        halfway = await store.findRun(run.id);
    });
    await go(await claim(), model);
    assert.equal(halfway.status, 'running');
    assert.deepEqual(halfway.steps.map((step) => step.name), PATH.slice(0, 4));
});

test('a run whose lease ended is claimed again and carries on from its last saved step', async () => {
    const { db, store, run, claim, go } = await setup();
    const stop = fakeModel((kind) => {
        if (kind === 'draft') throw new Error('stopped');
    });
    await assert.rejects(go(await claim(), stop), /stopped/);
    assert.equal(await claim(), undefined);
    db.pass(61);
    const model = fakeModel();
    await go(await claim(), model);
    assert.deepEqual(model.kinds, ['draft', 'check']);
    const done = await store.findRun(run.id);
    assert.equal(done.status, 'waiting');
    assert.deepEqual(done.steps.map((step) => step.name), PATH);
    // The stopped try may have used some for its draft
    assert.deepEqual([done.tokensIn, done.tokensOut, done.costUsd], [null, null, null]);
});

test('a run stopped at any save carries on to the same end', async () => {
    let stops = 0;
    for (let allowed = 0; ; allowed++) {
        const { db, store, run, checkpointer, claim, go } = await setup();
        let saves = 0;
        const failing = new MemorySaver();
        failing.storage = checkpointer.storage;
        failing.writes = checkpointer.writes;
        for (const name of ['put', 'putWrites']) {
            const save = failing[name].bind(failing);
            failing[name] = async (...args) => {
                if (++saves > allowed) throw new Error('stopped');
                return save(...args);
            };
        }
        const first = fakeModel();
        const finished = await go(await claim(), first, { checkpointer: failing }).then(
            () => true,
            (error) => {
                assert.match(error.message, /stopped/);
                return false;
            },
        );
        if (finished) break;
        stops++;
        db.pass(61);
        const second = fakeModel();
        await go(await claim(), second);
        const done = await store.findRun(run.id);
        assert.equal(done.reply, REPLY, `after ${allowed} saves`);
        assert.deepEqual(done.steps.map((step) => step.name), PATH, `after ${allowed} saves`);
        // The path has three calls. With more answers than that, one of them is in no saved step.
        const lost = first.kinds.length + second.kinds.length > 3;
        const totals = lost ? [null, null, null] : [30, 15, 0.003];
        assert.deepEqual([done.tokensIn, done.tokensOut, done.costUsd], totals, `after ${allowed} saves`);
    }
    assert.ok(stops > 5);
});

test('a run that reached its pause but was not paused is paused without the model', async () => {
    const { db, store, run, claim, go } = await setup();
    const unfinished = {
        ...store,
        pause: async () => {
            throw new Error('stopped');
        },
    };
    await assert.rejects(go(await claim(), fakeModel(), { store: unfinished }), /stopped/);
    db.pass(61);
    const model = fakeModel();
    await go(await claim(), model);
    assert.deepEqual(model.kinds, []);
    const done = await store.findRun(run.id);
    assert.equal(done.reply, REPLY);
    assert.equal(done.status, 'waiting');
    // Nothing was left to ask, so nothing was lost
    assert.deepEqual(totalsOf(done), [30, 15, 0.003]);
});

// A checkpointer that saves nothing from what the step made on, as when the process stops right then
function losing(checkpointer, step) {
    const failing = new MemorySaver();
    failing.storage = checkpointer.storage;
    failing.writes = checkpointer.writes;
    let stopped = false;
    for (const name of ['put', 'putWrites']) {
        const save = failing[name].bind(failing);
        failing[name] = async (...args) => {
            stopped ||=
                name === 'putWrites' &&
                args[1].some(([channel, value]) => channel === 'steps' && value.some((made) => made.name === step));
            if (stopped) throw new Error('stopped');
            return save(...args);
        };
    }
    return failing;
}

const totalsOf = ({ tokensIn, tokensOut, costUsd }) => [tokensIn, tokensOut, costUsd];

test('a try that stopped after the model answered, before its step was saved, leaves totals not reported', async () => {
    for (const [side, costUsd] of [['cloud', null], ['mini', 0]]) {
        const { db, store, run, checkpointer, claim, go } = await setup(TICKET, side);
        const used = { side, costUsd: side === 'mini' ? 0 : 0.001 };
        const sided = (model) => ({ complete: async (asked) => ({ ...(await model.complete(asked)), ...used }) });
        const first = fakeModel();
        const stopping = { checkpointer: losing(checkpointer, 'draft') };
        await assert.rejects(go(await claim(), sided(first), stopping), /stopped/);
        assert.deepEqual(first.kinds, ['sort', 'draft']);
        db.pass(61);

        // The check rejects the draft once, so that the same try runs the step a second time
        let checks = 0;
        const second = sided(fakeModel());
        const rejecting = {
            async complete(asked) {
                const result = await second.complete(asked);
                if (asked.schema !== CHECK_SCHEMA || ++checks > 1) return result;
                return { ...result, answer: { problem: 'no', ok: false } };
            },
        };
        await go(await claim(), rejecting);
        const done = await store.findRun(run.id);
        assert.equal(done.status, 'waiting');
        assert.deepEqual(totalsOf(done), [null, null, costUsd], side);
        const calls = done.steps.filter((step) => step.call);
        assert.deepEqual(calls.map((step) => step.name), ['sort', 'draft', 'check', 'draft', 'check']);
        // Only the call of the step that was lost is not reported
        assert.deepEqual(calls.map((step) => step.call.tokensIn), [10, null, 10, 10, 10], side);
        assert.equal(calls[1].call.costUsd, costUsd);
        // The day's spend says that it is at least what is shown. The mini's is known to be nothing.
        const [today] = await store.sidesToday();
        assert.equal(today.unpriced, side === 'mini' ? 0 : 1);
    }
});

test('a claim given back between steps keeps the totals that are known', async () => {
    const { store, run, claim, go } = await setup();
    const stopping = {
        ...store,
        saveSteps: async (lease, steps) => {
            await store.saveSteps(lease, steps);
            if (steps.at(-1)?.name !== 'sort') return true;
            await store.release(lease);
            return false;
        },
    };
    await assert.rejects(go(await claim(), fakeModel(), { store: stopping }), LeaseLost);
    await go(await claim(), fakeModel());
    assert.deepEqual(totalsOf(await store.findRun(run.id)), [30, 15, 0.003]);
});

test('a try that stopped after the decision keeps the totals that are known', async () => {
    const { db, store, run, checkpointer, claim, go } = await setup();
    await go(await claim(), fakeModel());
    await store.decide(run.id, { decision: 'approve' });
    const stopping = { checkpointer: losing(checkpointer, 'change') };
    await assert.rejects(go(await claim(), fakeModel(), stopping), /stopped/);
    db.pass(61);
    await go(await claim(), fakeModel());
    const done = await store.findRun(run.id);
    assert.equal(done.status, 'done');
    assert.deepEqual(totalsOf(done), [30, 15, 0.003]);
});

test('a worker that lost its lease stops and leaves the run to the new one', async () => {
    const { db, store, run, claim, go } = await setup();
    let second;
    const slow = fakeModel(async (kind) => {
        if (kind !== 'draft') return;
        db.pass(61);
        second = await claim();
    });
    await assert.rejects(go(await claim(), slow), LeaseLost);
    // It did not go on to the check
    assert.deepEqual(slow.kinds, ['sort', 'draft']);
    const taken = await store.findRun(run.id);
    assert.equal(taken.status, 'running');
    assert.equal(taken.reply, null);
    await go(second, fakeModel());
    assert.equal((await store.findRun(run.id)).status, 'waiting');
});

test('the lease is renewed while the run goes on, and no longer after it', async () => {
    const { db, claim, go } = await setup();
    const renewals = () => db.log.filter((sql) => sql.startsWith('update runs set lease_until')).length;
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const model = fakeModel((kind) => (kind === 'draft' ? wait(100) : undefined));
    await go(await claim(), model, { leaseSeconds: 0.06 });
    const during = renewals();
    assert.ok(during >= 2, `${during} renewals`);
    await wait(60);
    assert.equal(renewals(), during);
});

test('a run whose model call failed counts what its answers used, or says it is not known', async () => {
    const answered = (content, finish = 'stop') => () =>
        Response.json({
            choices: [{ message: { content }, finish_reason: finish }],
            usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 },
        });
    const sort = answered(JSON.stringify(answers.sort));
    const cutOff = answered('A refund of', 'length');
    const unfit = answered('not JSON');
    const gone = () => {
        throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    };
    const cases = [
        ['sort', [unfit, unfit], [20, 10, 0.002]],
        ['draft', [sort, cutOff], [20, 10, 0.002]],
        ['check', [sort, answered(REPLY), unfit, unfit], [40, 20, 0.004]],
        ['draft', [sort, gone, gone], [null, null, null]],
    ];
    for (const [failedAt, responses, totals] of cases) {
        const { store, run, claim, go } = await setup();
        const fetch = async () => responses.shift()();
        const settings = sideSettings('cloud', { OPENROUTER_API_KEY: 'made-up' });
        await go(await claim(), createModel({ ...settings, fetch, retryDelayMs: 0 }));
        const done = await store.findRun(run.id);
        assert.equal(done.outcome, 'person');
        assert.deepEqual([done.tokensIn, done.tokensOut, done.costUsd], totals, failedAt);
        const step = done.steps.at(-2);
        assert.equal(step.name, failedAt);
        assert.equal(step.call.model, settings.model);
    }
});

// Not a model's error, so it stops the run, and it holds what must never be shown
const failsAtDraft = () =>
    fakeModel((kind) => {
        if (kind === 'draft') throw new Error('a bug with postgresql://owner:s3cret@db.example.invalid');
    });

test('a run that fails every time it is claimed is ended as failed', async () => {
    const { db, store, ticket, run, claim, go } = await setup();
    for (let tries = 0; tries < MAX_CLAIMS; tries++) {
        await assert.rejects(go(await claim(), failsAtDraft()), /a bug/);
        db.pass(61);
    }
    assert.equal((await store.findRun(run.id)).status, 'running');

    assert.equal(await claim(), undefined);
    const done = await store.findRun(run.id);
    assert.deepEqual([done.status, done.outcome, done.reply], ['done', 'failed', HOLDING_REPLY.en]);
    assert.deepEqual([done.leaseHolder, done.leaseUntil, done.proposal], [null, null, null]);
    assert.ok(done.finishedAt);
    assert.deepEqual(done.steps.map((step) => step.name), [...PATH.slice(0, 4), 'handoff']);
    assert.match(done.steps.at(-1).result, /^Gave up after 5 tries/);
    assert.doesNotMatch(JSON.stringify(done), /s3cret|db\.example|a bug/);
    // What the failed tries used was not saved, so the sum of the saved steps could be too small
    assert.deepEqual([done.tokensIn, done.tokensOut, done.costUsd], [null, null, null]);
    assert.equal(db.tickets.get(ticket.id).status, 'closed');
    db.pass(61);
    assert.equal(await claim(), undefined);
});

// The store as it is, but no run can be finished with it
const unfinishing = (store) => ({
    ...store,
    finish: async () => {
        throw new Error('stopped');
    },
});

test('a run that succeeds on its last try goes on, and has all its tries again after the pause', async () => {
    const { db, store, run, claim, go } = await setup();
    for (let tries = 1; tries < MAX_CLAIMS; tries++) {
        await assert.rejects(go(await claim(), failsAtDraft()), /a bug/);
        db.pass(61);
    }
    await go(await claim(), fakeModel());
    assert.equal((await store.findRun(run.id)).status, 'waiting');

    await store.decide(run.id, { decision: 'approve' });
    for (let tries = 1; tries < MAX_CLAIMS; tries++) {
        await assert.rejects(go(await claim(), fakeModel(), { store: unfinishing(store) }), /stopped/);
        db.pass(61);
    }
    await go(await claim(), fakeModel());
    const done = await store.findRun(run.id);
    assert.deepEqual([done.status, done.outcome], ['done', 'replied']);
});

test('a run given up after its change was made says so, and keeps what it used', async () => {
    const { db, store, ticket, run, claim, go } = await setup();
    await go(await claim(), fakeModel());
    await store.decide(run.id, { decision: 'approve' });
    for (let tries = 0; tries < MAX_CLAIMS; tries++) {
        await assert.rejects(go(await claim(), fakeModel(), { store: unfinishing(store) }), /stopped/);
        db.pass(61);
    }
    assert.equal(await claim(), undefined);
    const done = await store.findRun(run.id);
    assert.deepEqual([done.status, done.outcome, done.reply], ['done', 'failed', HOLDING_REPLY.en]);
    assert.equal(done.proposal.action, 'refund');
    assert.match(done.steps.at(-1).result, /The approved change to the order was made\.$/);
    assert.deepEqual([done.tokensIn, done.tokensOut, done.costUsd], [30, 15, 0.003]);
    assert.equal(db.changes.length, 1);
    assert.equal(db.tickets.get(ticket.id).status, 'closed');
});

test('a run given up after its handoff was saved shows why it was given up', async () => {
    const { db, store, run, claim, go } = await setup('My kettle caught fire.');
    for (let tries = 0; tries < MAX_CLAIMS; tries++) {
        await assert.rejects(go(await claim(), fakeModel(), { store: unfinishing(store) }), /stopped/);
        db.pass(61);
    }
    assert.equal(await claim(), undefined);
    const done = await store.findRun(run.id);
    assert.deepEqual(done.steps.map((step) => step.name), ['rules', 'handoff', 'handoff']);
    const drawn = pathOf(done).filter((node) => node.name === 'handoff');
    assert.equal(drawn.length, 1);
    assert.match(drawn[0].step.result, /^Gave up after 5 tries/);
});
