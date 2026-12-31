import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { findComparison, listComparisons, saveComparison, sendComparison } from '../lib/compare.ts';
import { differences } from '../lib/differences.ts';
import { CHECK_SCHEMA, SORT_SCHEMA } from '../lib/graph/prompts.ts';
import { COMPARISON_MESSAGES, DECISION_MESSAGES, LIMIT_MESSAGES } from '../lib/limits.ts';
import { carryOut, LEASE_SECONDS } from '../lib/run.ts';
import { createSession } from '../lib/session.ts';
import { createFileShop } from '../lib/shop.ts';
import { createStore } from '../lib/store.ts';
import { decideTicket, listTickets, pickUp, sendTicket } from '../lib/tickets.ts';
import { fakeStoreDatabase } from './fake-store-database.mjs';

const TICKET = 'Hi, the two mugs from order A1042 are not what I hoped for. Can I get a refund?';
const REPLY = 'A refund of $28 is possible for order A1042. It waits for approval.';
const AUTH = { sessionSecret: 's'.repeat(32), ownerId: 1001 };
const session = () => createSession('made-up-owner', AUTH);
const HEADERS = new Headers({ origin: 'https://shop.example', host: 'shop.example' });

// `categories` is what each side's model sorts the ticket as
function setup(categories = {}) {
    const db = fakeStoreDatabase();
    const store = createStore(db);
    const models = { cloud: 'cloud-model', mini: 'mini-model' };
    const tickets = { store, secret: 'a-test-secret', models, auth: AUTH, mini: db.mini };
    const clock = () => new Date('2030-03-15T12:00:00Z');
    const checkpointer = new MemorySaver();
    const worker = {
        store,
        clock,
        shop: createFileShop(clock),
        checkpointer: () => checkpointer,
        model: (run) => ({
            async complete({ schema }) {
                const category = categories[run.side] ?? 'refund';
                const answer =
                    schema === SORT_SCHEMA
                        ? { category, orderId: 'A1042', language: 'en', needsPerson: false }
                        : schema === CHECK_SCHEMA
                          ? { problem: null, ok: true }
                          : category === 'refund'
                            ? REPLY
                            : 'Order A1042 was delivered.';
                const costUsd = run.side === 'mini' ? 0 : 0.001;
                return { side: run.side, model: run.model, ms: 1, tokensIn: 10, tokensOut: 5, costUsd, answer };
            },
        }),
    };
    const send = (more) => sendComparison(tickets, { session: session(), text: TICKET, ...more });
    // As the mini's worker does
    async function runMini() {
        const claimed = await store.claim({ side: 'mini', holder: 'mini', leaseSeconds: LEASE_SECONDS });
        const { shop, model } = worker;
        await carryOut(claimed, { store, shop, clock, model: model(claimed.run), checkpointer });
    }
    const save = (id, saved, more) =>
        saveComparison(tickets, { headers: HEADERS, session: session(), id, saved, ...more });
    const decide = (id, side, decision, more = { session: session() }) =>
        decideTicket(tickets, { id, side, decision, ...more });
    const view = async (id) => (await findComparison(tickets, undefined, id, session())).view;
    return { db, store, tickets, worker, send, runMini, save, decide, view };
}

test('a comparison is one ticket with a run on each side, with the model that the side is on', async () => {
    const { db, send } = setup();
    const sent = await send();
    assert.equal(sent.status, 201);
    assert.equal(db.tickets.size, 1);
    const ticket = db.tickets.get(sent.id);
    assert.deepEqual([ticket.compared, ticket.addressKey, ticket.savedAt], [true, null, null]);
    assert.deepEqual(
        [...db.runs.values()].map((run) => [run.id, run.ticketId, run.side, run.model, run.status]),
        [
            [sent.runIds.cloud, sent.id, 'cloud', 'cloud-model', 'queued'],
            [sent.runIds.mini, sent.id, 'mini', 'mini-model', 'queued'],
        ],
    );
});

test("with the mini offline its side waits, and the cloud's side goes on", async () => {
    const { db, worker, send, view } = setup();
    const sent = await send();
    await pickUp(worker, sent.runIds.cloud);
    const { sides } = await view(sent.id);
    assert.deepEqual([sides.cloud.status, sides.cloud.miniAway, sides.cloud.model], ['waiting', null, 'cloud-model']);
    assert.deepEqual([sides.mini.status, sides.mini.miniAway, sides.mini.steps], ['queued', 'offline', []]);
    db.checkIn({ ready: true, busy: false, models: ['mini-model'] });
    assert.equal((await view(sent.id)).sides.mini.miniAway, null);
});

test('the two runs are decided and changed on their own', async () => {
    const { db, store, worker, send, runMini, decide, view } = setup();
    const sent = await send();
    await pickUp(worker, sent.runIds.cloud);

    // Approved in the cloud before the mini's run has started
    assert.deepEqual(await decide(sent.id, 'cloud', 'approve'), {
        status: 202,
        runId: sent.runIds.cloud,
        side: 'cloud',
    });
    await pickUp(worker, sent.runIds.cloud);
    await runMini();

    // The mini's run doesn't see the cloud's refund, and proposes the same one
    let { sides } = await view(sent.id);
    assert.equal(sides.cloud.status, 'done');
    assert.equal(sides.mini.status, 'waiting');
    assert.equal(sides.mini.proposal.amountCents, 2800);
    assert.equal((await decide(sent.id, 'cloud', 'approve')).status, 409);

    assert.equal((await decide(sent.id, 'mini', 'approve')).status, 202);
    await runMini();
    sides = (await view(sent.id)).sides;
    assert.equal(sides.mini.status, 'done');
    assert.match(sides.mini.steps.at(-1).result, /^Approved\. Refunded \$28/);
    for (const runId of Object.values(sent.runIds)) {
        assert.deepEqual(
            (await store.runChanges(runId)).map(({ amountCents }) => amountCents),
            [2800],
        );
    }
    assert.equal(db.changes.length, 2);
    assert.equal(db.tickets.get(sent.id).status, 'closed');
});

test('declining one run leaves the other waiting', async () => {
    const { db, worker, send, runMini, decide, view } = setup();
    const sent = await send();
    await pickUp(worker, sent.runIds.cloud);
    await runMini();
    assert.equal((await decide(sent.id, 'mini', 'decline')).status, 202);
    await runMini();
    const { sides } = await view(sent.id);
    assert.deepEqual([sides.cloud.status, sides.mini.status], ['waiting', 'done']);
    assert.equal(db.changes.length, 0);
    assert.equal(db.tickets.get(sent.id).status, 'open');
});

test('a decision on a comparison has to name its side', async () => {
    const { worker, send, decide } = setup();
    const sent = await send();
    await pickUp(worker, sent.runIds.cloud);
    for (const side of [undefined, 'both', 7]) {
        assert.deepEqual(await decide(sent.id, side, 'approve'), { status: 400, error: DECISION_MESSAGES.side });
    }
});

test('a visitor can not run a ticket on both sides', async () => {
    const { db, send } = setup();
    for (const forged of [undefined, '', 'x.y', createSession('made-up-owner', { ...AUTH, ownerId: 2002 })]) {
        assert.deepEqual(await send({ session: forged }), { status: 403, error: COMPARISON_MESSAGES.owner });
    }
    assert.equal(db.tickets.size, 0);
    assert.equal(db.runs.size, 0);
    assert.deepEqual(await send({ text: 'x'.repeat(1001) }), { status: 400, error: LIMIT_MESSAGES.characters });
});

test("a visitor sees only a saved comparison, and can't save, take down or decide one", async () => {
    const { db, tickets, worker, send, save, decide } = setup();
    const sent = await send();
    await pickUp(worker, sent.runIds.cloud);
    const visitor = await sendTicket(tickets, { address: '192.0.2.1', text: TICKET });
    const seen = () => findComparison(tickets, visitor.cookie, sent.id);

    assert.equal(await seen(), undefined);
    assert.equal(await findComparison(tickets, undefined, sent.id), undefined);
    const refused = { status: 403, error: COMPARISON_MESSAGES.owner };
    assert.deepEqual(await save(sent.id, true, { session: undefined }), refused);
    assert.equal(db.tickets.get(sent.id).savedAt, null);

    await save(sent.id, true);
    const found = await seen();
    assert.deepEqual([found.mayDecide, found.owner, found.saved], [false, false, true]);
    assert.deepEqual(await save(sent.id, false, { session: undefined }), refused);
    assert.notEqual(db.tickets.get(sent.id).savedAt, null);
    for (const cookie of [undefined, visitor.cookie]) {
        const answer = await decide(sent.id, 'cloud', 'approve', { cookie });
        assert.deepEqual(answer, { status: 404, error: DECISION_MESSAGES.ticket });
    }
    assert.equal(db.runs.get(sent.runIds.cloud).status, 'waiting');
});

test('saving takes a request from this site that says which way', async () => {
    const { db, send, save } = setup();
    const sent = await send();
    const other = new Headers({ origin: 'https://other.example', host: 'shop.example' });
    assert.equal((await save(sent.id, true, { headers: other })).status, 403);
    for (const saved of [undefined, 'true', 1]) assert.equal((await save(sent.id, saved)).status, 400);
    assert.equal(db.tickets.get(sent.id).savedAt, null);
});

test("a visitor's ticket can't be saved, nor one that ran on one side", async () => {
    const { db, tickets, save } = setup();
    const theirs = await sendTicket(tickets, { address: '192.0.2.1', text: TICKET });
    const mine = await sendTicket(tickets, { session: session(), address: '192.0.2.1', text: TICKET });
    for (const id of [theirs.id, mine.id, 'not-an-id']) {
        assert.deepEqual(await save(id, true), { status: 404, error: COMPARISON_MESSAGES.none });
        assert.equal(await findComparison(tickets, undefined, id), undefined);
    }
    // Not even if it were marked as a comparison
    db.tickets.get(theirs.id).compared = true;
    assert.equal((await save(theirs.id, true)).status, 404);
    assert.ok([...db.tickets.values()].every((ticket) => ticket.savedAt === null));
    assert.deepEqual((await listComparisons(tickets, 1)).comparisons, []);
});

test('a saved comparison is listed, and one that was taken down is gone for visitors', async () => {
    const { db, tickets, send, save } = setup();
    const first = await send();
    db.pass(10);
    const second = await send({ text: '¿Dónde está mi pedido?' });
    const listed = async () => (await listComparisons(tickets, 1)).comparisons;
    assert.deepEqual(await listed(), []);

    db.pass(10);
    await save(second.id, true);
    db.pass(10);
    await save(first.id, true);
    assert.deepEqual(
        (await listed()).map(({ id, language }) => [id, language]),
        [
            [first.id, 'en'],
            [second.id, 'es'],
        ],
    );
    assert.equal((await findComparison(tickets, undefined, first.id)).view.text, TICKET);

    assert.deepEqual(await save(first.id, false), { status: 200, saved: false });
    assert.deepEqual(
        (await listed()).map(({ id }) => id),
        [second.id],
    );
    assert.equal(await findComparison(tickets, undefined, first.id), undefined);
    assert.equal((await findComparison(tickets, undefined, first.id, session())).saved, false);
});

test("the owner's list has where each side of a comparison stands", async () => {
    const { tickets, worker, send, save } = setup();
    const sent = await send();
    await pickUp(worker, sent.runIds.cloud);
    const [line] = (await listTickets(tickets, session(), 1)).tickets;
    // Visitors get it once it is saved
    assert.deepEqual((await listTickets(tickets, undefined, 1)).tickets, []);
    await save(sent.id, true);
    assert.deepEqual((await listTickets(tickets, undefined, 1)).tickets, [line]);
    assert.deepEqual(line.both, [
        { side: 'cloud', status: 'waiting', outcome: 'needs_approval' },
        { side: 'mini', status: 'queued', outcome: null },
    ]);
});

test('what differed is the category, the order, the policy result and the end', async () => {
    const { worker, send, runMini, view } = setup({ mini: 'shipping' });
    const sent = await send();
    await pickUp(worker, sent.runIds.cloud);
    assert.deepEqual(
        (await view(sent.id)).differences.map(({ cloud, mini, differs }) => [cloud, mini, differs]),
        [
            ['Refund', null, false],
            ['A1042', null, false],
            ['Allowed, $28 paid back', null, false],
            ['Waits for approval', null, false],
        ],
    );
    await runMini();
    assert.deepEqual((await view(sent.id)).differences, [
        { what: 'Category', cloud: 'Refund', mini: 'Shipping', differs: true },
        { what: 'Order', cloud: 'A1042', mini: 'A1042', differs: false },
        { what: 'Policy result', cloud: 'Allowed, $28 paid back', mini: 'Nothing to decide', differs: true },
        { what: 'How it ended', cloud: 'Waits for approval', mini: 'Replied', differs: true },
    ]);
});

test('a run that went to a person early was not sorted, and a decision shows in how it ended', () => {
    const step = (name, more) => ({ name, result: 'ok', ms: 1, call: null, at: '', ...more });
    const early = { status: 'done', outcome: 'person', approval: null, steps: [step('rules'), step('handoff')] };
    const declined = {
        status: 'done',
        outcome: 'replied',
        approval: { decision: 'decline' },
        steps: [
            step('sort', { sorted: { category: 'cancel', orderId: null } }),
            step('policy', { decided: { outcome: 'refused', amountCents: 0 } }),
        ],
    };
    assert.deepEqual(
        differences(early, declined).map(({ cloud, mini }) => [cloud, mini]),
        [
            ['Not sorted', 'Cancellation'],
            ['Not sorted', 'No order'],
            ['Not reached', 'Refused'],
            ['Passed to a person', 'Replied, after a decline'],
        ],
    );
});
