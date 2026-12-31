import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { CHECK_SCHEMA, SORT_SCHEMA } from '../lib/graph/prompts.ts';
import { createFileShop } from '../lib/shop.ts';
import { createStore } from '../lib/store.ts';
import { decideTicket, sendTicket, startRun } from '../lib/tickets.ts';
import { createMiniWorker, installedModels, LISTEN_MS, RECHECK_MS, SWEEP_MS } from '../lib/worker.ts';
import { fakeStoreDatabase } from './fake-store-database.mjs';

const MODELS = { cloud: 'maker/cloud-model', mini: 'mini-model:9b' };
const TICKET = 'Hi, the two mugs from order A1042 are not what I hoped for. Can I get a refund?';
const answers = {
    sort: { category: 'refund', orderId: 'A1042', language: 'en', needsPerson: false },
    draft: 'A refund of $28 is possible for order A1042. It waits for approval.',
    check: { problem: null, ok: true },
};
const clock = () => new Date('2030-03-15T12:00:00Z');

function setup() {
    const db = fakeStoreDatabase();
    const store = createStore(db);
    db.settings.set('switch', { value: { mode: 'mini' } });
    const bell = {
        rang: null,
        states: [],
        read: async () => ({ ring: bell.rang, checkIn: null }),
        ring: async () => void (bell.rang = `${bell.rang ?? ''}!`),
        checkIn: async ({ ready, busy }) => void bell.states.push(`${ready ? 'ready' : 'not ready'}${busy ? ', busy' : ''}`),
    };
    const checkpointer = new MemorySaver();
    const it = { db, store, bell, ms: 0, installed: [MODELS.mini], asked: [], before: () => {}, said: [] };
    it.start = () =>
        createMiniWorker({
            store,
            clock,
            bell,
            shop: createFileShop(clock),
            checkpointer: () => checkpointer,
            model: (run) => ({
                async complete({ schema }) {
                    const kind = schema === SORT_SCHEMA ? 'sort' : schema === CHECK_SCHEMA ? 'check' : 'draft';
                    it.asked.push(kind);
                    await it.before(kind);
                    const usage = { side: 'mini', model: run.model, ms: 1, tokensIn: 10, tokensOut: 5, costUsd: 0 };
                    return { ...usage, answer: answers[kind] };
                },
            }),
            holder: 'mini',
            models: MODELS,
            installed: async () => it.installed,
            log: (what) => it.said.push(what),
            now: () => it.ms,
        });
    const web = { store, secret: 'a-test-secret', models: MODELS, mini: { checkIn: async () => null, ring: bell.ring } };
    it.web = web;
    it.send = async () => {
        const sent = await sendTicket(web, { address: '192.0.2.1', text: TICKET });
        await startRun(web, sent.runId, sent.side);
        return sent;
    };
    it.run = (sent) => db.runs.get(sent.runId);
    // The database's log since it was last asked for
    it.queries = () => db.log.splice(0).length;
    return it;
}

test('a ring brings the worker to a ticket, and another to its decision', async () => {
    const it = setup();
    const worker = it.start();
    await worker.round();
    const sent = await it.send();
    assert.equal(it.run(sent).status, 'queued');
    await worker.round();
    assert.equal(it.run(sent).status, 'waiting');
    assert.deepEqual(it.bell.states, ['ready', 'ready, busy', 'ready']);

    const decided = await decideTicket(it.web, { cookie: sent.cookie, id: sent.id, decision: 'approve' });
    await startRun(it.web, decided.runId, decided.side);
    await worker.round();
    assert.equal(it.run(sent).status, 'done');
    assert.deepEqual(it.asked, ['sort', 'draft', 'check']);
});

test('the database is left alone until there is a reason to ask', async () => {
    const it = setup();
    const worker = it.start();
    await worker.round();
    assert.ok(it.queries() > 0);
    for (let i = 0; i < 5; i++) await worker.round();
    assert.equal(it.queries(), 0);
    // A run may have been under a lease as the worker started
    it.ms = RECHECK_MS;
    await worker.round();
    assert.ok(it.queries() > 0);
    it.ms += SWEEP_MS - 1;
    await worker.round();
    assert.equal(it.queries(), 0);
    // A ticket whose ring was lost is found by the hourly look
    it.web.mini.ring = async () => {};
    const sent = await it.send();
    it.ms += 1;
    await worker.round();
    assert.equal(it.run(sent).status, 'waiting');
});

test('it listens less often while the switch is on the cloud, from the ring of a flip on', async () => {
    const it = setup();
    const worker = it.start();
    // Until the switch is read
    assert.equal(worker.wait(), LISTEN_MS.cloud);
    await worker.round();
    assert.equal(worker.wait(), LISTEN_MS.mini);
    for (const mode of ['cloud', 'mini']) {
        it.db.settings.set('switch', { value: { mode } });
        await it.bell.ring();
        await worker.round();
        assert.equal(worker.wait(), LISTEN_MS[mode]);
    }
});

test('without Ollama or the model nothing is claimed, and it starts by itself once they are there', async () => {
    const it = setup();
    const worker = it.start();
    const sent = await it.send();
    for (const installed of [undefined, [], ['other:1b']]) {
        it.installed = installed;
        await worker.round();
        assert.equal(it.run(sent).status, 'queued');
        assert.equal(it.run(sent).claims, 0);
    }
    it.queries();
    await worker.round();
    assert.equal(it.queries(), 0);
    assert.ok(!it.bell.states.some((state) => state.startsWith('ready')));
    // The log says why, once for each reason
    assert.deepEqual(it.said, ["Not ready: Ollama doesn't answer", `Not ready: Ollama lacks ${MODELS.mini}`]);
    it.installed = [MODELS.mini];
    await worker.round();
    assert.equal(it.run(sent).status, 'waiting');
});

test('a run on a model that Ollama lacks is left in line, and the others go on', async () => {
    const it = setup();
    const lacking = await it.send();
    it.run(lacking).model = 'gone:1b';
    const sent = await it.send();
    await it.start().round();
    assert.deepEqual([it.run(lacking).status, it.run(sent).status], ['queued', 'waiting']);
});

test('Ollama stopping partway leaves the rest in line', async () => {
    const it = setup();
    const worker = it.start();
    const first = await it.send();
    const second = await it.send();
    it.before = (kind) => kind === 'check' && (it.installed = undefined);
    await worker.round();
    assert.deepEqual([it.run(first).status, it.run(second).status], ['waiting', 'queued']);
    assert.equal(it.bell.states.at(-1), 'not ready');
    it.before = () => {};
    it.installed = [MODELS.mini];
    await worker.round();
    assert.equal(it.run(second).status, 'waiting');
});

test('a ring does not put off the second look for a run that was under a lease', async () => {
    const it = setup();
    const crashed = await it.send();
    await it.store.claim({ runId: crashed.runId, holder: 'earlier', leaseSeconds: 60 });
    const worker = it.start();
    await worker.round();
    await it.send();
    it.ms = 5000;
    await worker.round();
    assert.equal(it.run(crashed).status, 'running');
    it.db.pass(61);
    it.ms = RECHECK_MS;
    await worker.round();
    assert.equal(it.run(crashed).status, 'waiting');
});

test('a decided run goes on although its model is gone', async () => {
    const it = setup();
    const worker = it.start();
    const sent = await it.send();
    await worker.round();
    it.run(sent).model = 'gone:1b';
    const decided = await decideTicket(it.web, { cookie: sent.cookie, id: sent.id, decision: 'approve' });
    await startRun(it.web, decided.runId, decided.side);
    await worker.round();
    assert.equal(it.run(sent).status, 'done');
});

test("the cloud's runs are not the worker's", async () => {
    const it = setup();
    it.db.settings.set('switch', { value: { mode: 'cloud' } });
    const sent = await sendTicket(it.web, { address: '192.0.2.1', text: TICKET });
    await it.start().round();
    assert.equal(it.run(sent).status, 'queued');
});

test('a stop gives the run back between steps, and the next worker finishes it with every call counted', async () => {
    const it = setup();
    const worker = it.start();
    const sent = await it.send();
    it.before = (kind) => kind === 'draft' && worker.stop();
    await worker.round();
    // The draft under way was let finish, and the check was not asked for
    assert.deepEqual(it.asked, ['sort', 'draft']);
    const { status, claims, leaseHolder } = it.run(sent);
    assert.deepEqual([status, claims, leaseHolder], ['queued', 0, null]);

    it.before = () => {};
    await it.start().round();
    assert.deepEqual(it.asked, ['sort', 'draft', 'check']);
    assert.deepEqual([it.run(sent).status, it.run(sent).tokensIn], ['waiting', 30]);
});

test('a lost lease ends the work on a run, which is claimed again later', async () => {
    const it = setup();
    const worker = it.start();
    const sent = await it.send();
    it.before = (kind) => kind === 'draft' && it.db.pass(61);
    await worker.round();
    assert.equal(it.run(sent).status, 'running');
    it.before = () => {};
    await worker.round();
    assert.equal(it.run(sent).status, 'running');
    it.ms = RECHECK_MS;
    await worker.round();
    assert.equal(it.run(sent).status, 'waiting');
});

test('an error of the database or of InvokeDB does not end the worker', async () => {
    const it = setup();
    const worker = it.start();
    const { readSwitch } = it.store;
    const { read } = it.bell;
    it.store.readSwitch = async () => { throw new Error('down'); };
    it.bell.read = async () => { throw new Error('down'); };
    await worker.round();
    await worker.round();
    // Each is said once: the database isn't asked again at once
    assert.deepEqual(it.said.slice(0, 2), ['The bell could not be read', 'The database could not be read']);
    assert.equal(it.said.filter((what) => what.includes('could not')).length, 2);
    it.store.readSwitch = readSwitch;
    it.bell.read = read;
    const sent = await it.send();
    it.ms = RECHECK_MS;
    await worker.round();
    assert.equal(it.run(sent).status, 'waiting');
});

test('run() checks in at the start, and as not ready at the end', async () => {
    const it = setup();
    const worker = it.start();
    const running = worker.run();
    await new Promise((resolve) => setTimeout(resolve, 20));
    worker.stop();
    await running;
    assert.deepEqual(it.bell.states, ['not ready', 'ready', 'not ready']);
});

test("Ollama's models are read by name, with and without the tag latest", async () => {
    const list = async () => Response.json({ data: [{ id: 'a:9b' }, { id: 'b:latest' }, {}] });
    assert.deepEqual(await installedModels('http://ollama.invalid/v1/', list), ['a:9b', 'b:latest', 'b']);
    assert.equal(await installedModels('http://ollama.invalid/v1', async () => { throw new Error('refused'); }), undefined);
    assert.equal(await installedModels('http://ollama.invalid/v1', async () => new Response('', { status: 500 })), undefined);
});
