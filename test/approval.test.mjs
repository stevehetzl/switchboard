// The pause before money or an order changes: what a decision does, who may make it, and that the
// change is made once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Command, MemorySaver } from '@langchain/langgraph';
import { changedOrder } from '../lib/changes.ts';
import { createSupportGraph } from '../lib/graph/index.ts';
import { CHECK_SCHEMA, OTHER_SCHEMA, SORT_SCHEMA } from '../lib/graph/prompts.ts';
import { DECISION_MESSAGES, LIMITS } from '../lib/limits.ts';
import { carryOut } from '../lib/run.ts';
import { createSession } from '../lib/session.ts';
import { createFileShop } from '../lib/shop.ts';
import { createStore, LeaseLost } from '../lib/store.ts';
import { decideTicket, findTicket, pickUp, sendTicket } from '../lib/tickets.ts';
import { sameOrigin } from '../lib/visitor.ts';
import { fakeStoreDatabase } from './fake-store-database.mjs';

const SECRET = 'a-test-secret';
const AUTH = { sessionSecret: 's'.repeat(32), ownerId: 1001 };
const DRAFT = 'A refund of $28 is possible for order A1042. It waits for approval.';
// The line under an approver's own words, and what code sends when the draft is approved as it was
const DONE = 'Update: this was approved, and we have refunded $28 for order A1042.';
const APPROVED = 'Thank you for waiting. The refund for order A1042 was approved, and we have refunded $28.';
const PATH = ['rules', 'sort', 'lookup', 'policy', 'draft', 'check'];
const DAY = 86_400_000;

const scripts = {
    refund: { orderId: 'A1042', text: 'Please refund the two mugs from order A1042.', draft: DRAFT },
    part: {
        orderId: 'A1042',
        text: 'Please refund one of the two mugs from order A1042.',
        draft: 'A refund of $14 is possible for order A1042. It waits for approval.',
        category: 'refund',
    },
    // One lamp, so there is no part to read in a language that code has no words for
    french: {
        orderId: 'A1031',
        text: 'Bonjour, je voudrais un remboursement pour la commande A1031.',
        draft: 'Un remboursement de $65 est possible pour la commande A1031. Il attend une approbation.',
        category: 'refund',
    },
    cancel: {
        orderId: 'A1047',
        text: 'Please cancel order A1047.',
        draft: 'Order A1047 can be cancelled. It waits for approval.',
    },
    // Returned in time and not yet refunded
    returned: {
        orderId: 'A1030',
        text: 'Please refund order A1030, which I sent back.',
        draft: 'A refund is possible. It waits for approval.',
        category: 'refund',
    },
};

// A ticket taken to the pause, over the fake database
async function setup(kind = 'refund', { language = 'en', draft } = {}) {
    const script = scripts[kind];
    const db = fakeStoreDatabase();
    const store = createStore(db);
    const models = { cloud: 'cloud-model', mini: 'mini-model' };
    const tickets = { store, secret: SECRET, models, auth: AUTH };
    let now = Date.parse('2030-03-15T12:00:00Z');
    const clock = () => new Date(now);
    const shop = createFileShop(clock);
    const checkpointer = new MemorySaver();
    const asked = [];
    const model = {
        async complete({ schema }) {
            const kinds = new Map([[SORT_SCHEMA, 'sort'], [OTHER_SCHEMA, 'other'], [CHECK_SCHEMA, 'check']]);
            const step = kinds.get(schema) ?? 'draft';
            asked.push(step);
            const sort = { category: script.category ?? kind, orderId: script.orderId, language, needsPerson: false };
            const answer = { sort, other: { other: false }, draft: draft ?? script.draft, check: { problem: null, ok: true } }[step];
            return { side: 'cloud', model: 'm', ms: 1, tokensIn: 10, tokensOut: 5, costUsd: 0.001, answer };
        },
    };
    const worker = { store, shop, clock, model: () => model, checkpointer: () => checkpointer };
    const sent = await sendTicket(tickets, { address: '192.0.2.1', text: script.text });
    await pickUp(worker, sent.runId);

    const decide = (decision, more) =>
        decideTicket(tickets, { cookie: sent.cookie, id: sent.id, decision, ...more });
    const view = async () => (await findTicket(tickets, sent.cookie, sent.id)).view;
    // Time passes for the database and for the shop
    const pass = (ms) => {
        now += ms;
        db.pass(ms / 1000);
    };
    return { db, store, tickets, sent, worker, asked, checkpointer, shop, clock, decide, view, pass };
}

test('a ticket waits with the proposed action, the reason and the draft, and nothing has changed', async () => {
    const { db, sent, view } = await setup();
    const waiting = await view();
    assert.equal(waiting.status, 'waiting');
    assert.equal(waiting.reply, DRAFT);
    assert.deepEqual(waiting.proposal, {
        action: 'refund',
        orderId: 'A1042',
        amountCents: 2800,
        reason: 'The order was delivered 9 days ago, within the 30 days for refunding items.',
    });
    assert.equal(db.changes.length, 0);
    assert.equal(db.tickets.get(sent.id).status, 'open');
});

test('an approval makes the change and then says so, with no model asked again', async () => {
    const { db, sent, worker, asked, decide, view, pass } = await setup();
    pass(2 * DAY);
    assert.deepEqual(await decide('approve'), { status: 202, runId: sent.runId, side: 'cloud' });
    assert.equal((await view()).status, 'queued');
    assert.equal(db.changes.length, 0);

    pass(1000);
    await pickUp(worker, sent.runId);
    const done = await view();
    assert.equal(done.status, 'done');
    assert.equal(done.outcome, 'replied');
    assert.equal(done.reply, APPROVED);
    assert.deepEqual(done.steps.map((step) => step.name), [...PATH, 'change']);
    assert.equal(done.steps.at(-1).result, 'Approved. Refunded $28 for order A1042.');
    assert.deepEqual(asked, ['sort', 'draft', 'check']);
    assert.deepEqual(
        db.changes.map(({ runId, action, orderId, amountCents }) => [runId, action, orderId, amountCents]),
        [[sent.runId, 'refund', 'A1042', 2800]],
    );
    assert.equal(db.tickets.get(sent.id).status, 'closed');
    // The two days of waiting are not the ticket's time
    assert.equal(done.totalMs, 1000);
});

test('an approved refund of a part pays back that part, as the one refund of the order', async () => {
    const { db, store, sent, worker, decide, view } = await setup('part');
    assert.equal((await view()).proposal.amountCents, 1400);
    await decide('approve');
    await pickUp(worker, sent.runId);

    const done = await view();
    assert.equal(done.steps.at(-1).result, 'Approved. Refunded $14 for order A1042.');
    assert.deepEqual(db.changes.map((change) => change.amountCents), [1400]);

    // A later run of the same ticket can't have the other mug refunded
    const { ticketId } = await store.findRun(sent.runId);
    const again = await store.createRun(ticketId, { side: 'cloud', model: 'm' });
    await pickUp(worker, again.id);
    const second = await store.findRun(again.id);
    assert.equal(second.proposal, null);
    assert.match(second.steps.find((step) => step.name === 'policy').result, /already been refunded/);
});

test("a change is seen by its own ticket's lookups, and leaves the shop as it was", async () => {
    const { store, sent, worker, shop, decide } = await setup('cancel');
    await decide('approve');
    await pickUp(worker, sent.runId);

    const run = await store.findRun(sent.runId);
    assert.match(run.reply, /the order is cancelled, and \$159 is paid back\.$/);
    const untouched = await shop.findOrder('A1047');
    assert.deepEqual([untouched.status, untouched.refundedCents], ['not_shipped', 0]);
    const seen = changedOrder(untouched, await store.runChanges(run.id));
    assert.deepEqual([seen.status, seen.refundedCents], ['cancelled', 15900]);
    assert.ok(seen.cancelledOn);

    // Another ticket sees the shop's own order, and can be approved for it too
    const other = await store.createTicket({ text: 'Cancel order A1047.', visitorId: 'another' });
    const otherRun = await store.createRun(other.id, { side: 'cloud', model: 'm' });
    assert.deepEqual(await store.runChanges(otherRun.id), []);

    // A later run of the same ticket sees the change, so the policy refuses a second one
    const again = await store.createRun(run.ticketId, { side: 'cloud', model: 'm' });
    await pickUp(worker, again.id);
    const second = await store.findRun(again.id);
    assert.equal(second.status, 'done');
    assert.equal(second.proposal, null);
    assert.match(second.steps.find((step) => step.name === 'policy').result, /already cancelled/);
});

test('an edited reply is sent once it passes the check in code', async () => {
    const { store, sent, worker, decide, view } = await setup();
    const refused = [
        ['We will refund you $50.', /amount "\$50"/],
        ['Your money arrives by 2030-04-01.', /date "2030-04-01"/],
        ['This is about order A1017.', /order number "A1017"/],
        ['word '.repeat(121), /121 words/],
        ['   ', new RegExp(DECISION_MESSAGES.emptyReply)],
        [42, new RegExp(DECISION_MESSAGES.emptyReply)],
        ['x'.repeat(LIMITS.replyCharacters + 1), /2,000 characters/],
    ];
    for (const [reply, problem] of refused) {
        const answer = await decide('approve', { reply });
        assert.equal(answer.status, 400, String(reply));
        assert.match(answer.error, problem);
    }
    assert.equal((await view()).status, 'waiting');

    const edited = 'Good news: we can refund $28 for order A1042.\r\nThank you for your patience.';
    // Nothing else that is sent along is read
    assert.equal((await decide('approve', { reply: edited, amountCents: 99_999, action: 'cancel' })).status, 202);
    await pickUp(worker, sent.runId);
    const run = await store.findRun(sent.runId);
    assert.equal(run.reply, `${edited.replace('\r\n', '\n')}\n\n${DONE}`);
    assert.deepEqual([run.proposal.action, run.proposal.amountCents], ['refund', 2800]);
    assert.deepEqual(await store.runChanges(run.id).then((all) => all.map((c) => c.amountCents)), [2800]);
});

test('the change step checks an edited reply too', async () => {
    const { store, sent, worker, decide } = await setup();
    // As if something else than the decision's own check had put it there
    await store.decide(sent.runId, { decision: 'approve', reply: 'We will refund you $500.' });
    assert.equal((await decide('approve')).status, 409);
    await pickUp(worker, sent.runId);
    const run = await store.findRun(sent.runId);
    assert.equal(run.reply, APPROVED);
    assert.match(run.steps.at(-1).result, /edit failed the check, so it was not sent/);
});

test('a decline changes nothing and gets a reply that says so', async () => {
    const { db, sent, worker, decide, view } = await setup();
    // An edit doesn't go with a decline
    assert.equal((await decide('decline', { reply: 'We will refund you $500.' })).status, 202);
    await pickUp(worker, sent.runId);
    const done = await view();
    assert.equal(done.status, 'done');
    assert.equal(done.outcome, 'replied');
    assert.equal(
        done.reply,
        'Thank you for waiting. The refund for order A1042 was not approved, so nothing has been refunded.',
    );
    assert.equal(done.steps.at(-1).result, 'Declined. Nothing was changed.');
    assert.equal(db.changes.length, 0);
    assert.equal(db.tickets.get(sent.id).status, 'closed');
});

test('a Spanish ticket is told in Spanish what was done', async () => {
    const { store, sent, worker, decide } = await setup('refund', { language: 'es' });
    await decide('approve');
    await pickUp(worker, sent.runId);
    const { reply } = await store.findRun(sent.runId);
    assert.equal(reply, 'Gracias por esperar. Se ha aprobado el reembolso del pedido A1042 y hemos reembolsado $28.');
});

test('a ticket in a third language is told in English what was done', async () => {
    const { store, sent, worker, decide, view } = await setup('french', { language: 'fr' });
    // The model's draft is in the ticket's language
    assert.equal((await view()).reply, scripts.french.draft);
    await decide('approve');
    await pickUp(worker, sent.runId);
    const { reply } = await store.findRun(sent.runId);
    assert.equal(reply, 'Thank you for waiting. The refund for order A1031 was approved, and we have refunded $65.');
});

test("an edited Spanish reply keeps the approver's words, with what was done under them", async () => {
    const { store, sent, worker, decide } = await setup('refund', { language: 'es' });
    const edited = 'Sentimos que las tazas no le hayan gustado.';
    await decide('approve', { reply: edited });
    await pickUp(worker, sent.runId);
    const { reply } = await store.findRun(sent.runId);
    assert.equal(reply, `${edited}\n\nActualización: se ha aprobado y hemos reembolsado $28 del pedido A1042.`);
});

test('an approved refund or cancellation no longer says that it waits for approval', async () => {
    const cases = [
        ['refund', 'en', DRAFT, APPROVED],
        [
            'cancel',
            'en',
            scripts.cancel.draft,
            'Thank you for waiting. The cancellation of order A1047 was approved: the order is cancelled, and $159 is paid back.',
        ],
        [
            'refund',
            'es',
            'Es posible reembolsar $28 del pedido A1042. Está pendiente de aprobación.',
            'Gracias por esperar. Se ha aprobado el reembolso del pedido A1042 y hemos reembolsado $28.',
        ],
        [
            'cancel',
            'es',
            'El pedido A1047 se puede cancelar. Está pendiente de aprobación.',
            'Gracias por esperar. Se ha aprobado la cancelación del pedido A1047: el pedido está cancelado y se devuelven $159.',
        ],
    ];
    for (const [kind, language, draft, expected] of cases) {
        const { store, sent, worker, asked, decide } = await setup(kind, { language, draft });
        await decide('approve');
        await pickUp(worker, sent.runId);
        const { reply } = await store.findRun(sent.runId);
        assert.equal(reply, expected, `${kind} in ${language}`);
        assert.doesNotMatch(reply, /waits|approval|pendiente|aprobación\./i);
        assert.deepEqual(asked, ['sort', 'draft', 'check']);
    }
});

test('the draft sent back unchanged is not taken for the words of the approver', async () => {
    const draft = 'A refund of $28 is possible for order A1042.\nIt waits for approval.';
    const { store, sent, worker, decide } = await setup('refund', { draft });
    // As a browser sends a text field that was opened and left as it was
    assert.equal((await decide('approve', { reply: `${draft.replace('\n', '\r\n')}\n` })).status, 202);
    await pickUp(worker, sent.runId);
    const run = await store.findRun(sent.runId);
    assert.equal(run.reply, APPROVED);
    assert.equal(run.steps.at(-1).result, 'Approved. Refunded $28 for order A1042.');
});

test('a double click counts once, and a second decision is refused clearly', async () => {
    const { db, sent, worker, decide } = await setup();
    const [first, second] = await Promise.all([decide('approve'), decide('approve')]);
    assert.deepEqual([first.status, second.status].sort(), [202, 409]);
    assert.equal([first, second].find((one) => one.status === 409).error, DECISION_MESSAGES.decided);
    await Promise.all([pickUp(worker, sent.runId), pickUp(worker, sent.runId)]);
    assert.equal(db.changes.length, 1);
    assert.deepEqual(await decide('decline'), { status: 409, error: DECISION_MESSAGES.decided });
    assert.equal(db.changes.length, 1);
});

test("another visitor can't decide, and the owner can", async () => {
    const { db, tickets, sent, decide, view } = await setup();
    const theirs = await sendTicket(tickets, { address: '192.0.2.2', text: 'Hello' });
    const forged = createSession('made-up-owner', { ...AUTH, ownerId: 2002 });
    const refused = async (answer) => {
        assert.deepEqual(await decide('approve', { cookie: theirs.cookie }), answer);
        assert.deepEqual(await decide('approve', { cookie: undefined }), answer);
        assert.deepEqual(await decide('approve', { cookie: `${sent.cookie}x` }), answer);
        assert.deepEqual(await decide('approve', { cookie: theirs.cookie, session: forged }), answer);
    };
    await refused({ status: 403, error: DECISION_MESSAGES.notYours });
    // One that they can't see is as if there were none
    db.tickets.get(sent.id).public = false;
    await refused({ status: 404, error: DECISION_MESSAGES.ticket });
    assert.equal((await view()).status, 'waiting');
    assert.equal(db.changes.length, 0);

    const session = createSession('made-up-owner', AUTH);
    assert.equal((await decide('approve', { cookie: undefined, session })).status, 202);
});

test('only approve and decline are decisions, and only for a ticket that waits', async () => {
    const { tickets, decide, view } = await setup();
    for (const decision of [undefined, '', 'yes', true, { decision: 'approve' }]) {
        assert.deepEqual(await decide(decision), { status: 400, error: DECISION_MESSAGES.decision });
    }
    assert.equal((await view()).status, 'waiting');
    const queued = await sendTicket(tickets, { address: '192.0.2.2', text: 'Hello' });
    assert.deepEqual(await decide('approve', { id: queued.id, cookie: queued.cookie }), {
        status: 409,
        error: DECISION_MESSAGES.nothing,
    });
});

test('a refund the policy no longer allows is not made, and the reply says so', async () => {
    const { db, sent, worker, decide, view, pass } = await setup();
    // The shop's dates move with today, but the ticket's order was delivered on the day it was
    pass(22 * DAY);
    assert.equal((await decide('approve')).status, 202);
    await pickUp(worker, sent.runId);
    const done = await view();
    assert.equal(done.status, 'done');
    assert.equal(done.outcome, 'replied');
    assert.match(done.reply, /^The refund for order A1042 was approved, but our policy no longer allows it/);
    assert.match(done.reply, /nothing has been refunded\. The order was delivered 31 days ago/);
    assert.match(done.steps.at(-1).result, /^Approved, but not done\./);
    assert.equal(db.changes.length, 0);
});

test('on the last day the refund is still made', async () => {
    const { db, sent, worker, decide, pass } = await setup();
    pass(21 * DAY);
    await decide('approve');
    await pickUp(worker, sent.runId);
    assert.equal(db.changes.length, 1);
});

test('what the policy now leaves to a person goes to one, and is not done', async () => {
    const { db, sent, worker, decide, view, pass } = await setup('returned');
    assert.equal((await view()).status, 'waiting');
    pass(20 * DAY);
    await decide('approve');
    await pickUp(worker, sent.runId);
    const done = await view();
    assert.equal(done.status, 'done');
    assert.equal(done.outcome, 'person');
    assert.match(done.reply, /a person from our team has to check it first\. Nothing has been changed yet\./);
    assert.equal(done.proposal.orderId, 'A1030');
    assert.deepEqual(done.steps.map((step) => step.name), [...PATH, 'change', 'handoff']);
    assert.equal(db.changes.length, 0);
});

test('a change step that runs twice changes the order once', async () => {
    const { db, store, sent, worker, decide } = await setup();
    await decide('approve');

    // Stopped after the change is written and before the step is saved
    const failing = {
        ...store,
        makeChange: async (...args) => {
            await store.makeChange(...args);
            throw new Error('stopped');
        },
    };
    await assert.rejects(pickUp({ ...worker, store: failing }, sent.runId), /stopped/);
    assert.equal(db.changes.length, 1);
    assert.equal((await store.findRun(sent.runId)).status, 'running');

    db.pass(61);
    await pickUp(worker, sent.runId);
    const run = await store.findRun(sent.runId);
    assert.equal(run.status, 'done');
    // Not refused as already refunded: it was this run that refunded it
    assert.equal(run.reply, APPROVED);
    assert.equal(db.changes.length, 1);
});

test('a decided run stopped at any save carries on to the same end', async () => {
    let stops = 0;
    for (let allowed = 0; ; allowed++) {
        const { db, store, sent, worker, checkpointer, decide } = await setup();
        await decide('approve');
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
        const finished = await pickUp({ ...worker, checkpointer: () => failing }, sent.runId).then(
            () => true,
            (error) => {
                assert.match(error.message, /stopped/);
                return false;
            },
        );
        if (finished) break;
        stops++;
        db.pass(61);
        await pickUp(worker, sent.runId);
        const run = await store.findRun(sent.runId);
        assert.equal(run.status, 'done', `after ${allowed} saves`);
        assert.equal(run.reply, APPROVED, `after ${allowed} saves`);
        assert.deepEqual(run.steps.map((step) => step.name), [...PATH, 'change'], `after ${allowed} saves`);
        assert.equal(db.changes.length, 1, `after ${allowed} saves`);
    }
    assert.ok(stops > 2);
});

test('a paused run is resumed by a fresh graph that has only the saved state', async () => {
    const { store, sent, checkpointer, shop, clock } = await setup();
    // As the saved state would be read back from a database
    const restored = new MemorySaver();
    restored.storage = structuredClone(checkpointer.storage);
    restored.writes = structuredClone(checkpointer.writes);

    const made = [];
    const graph = createSupportGraph({
        model: { complete: async () => assert.fail('a model was asked') },
        shop,
        clock,
        checkpointer: restored,
        changes: { made: async () => false, make: async (change) => made.push(change) > 0 },
    });
    const config = { configurable: { thread_id: sent.runId } };
    const state = await graph.invoke(new Command({ resume: { decision: 'approve' } }), config);
    assert.equal(state.outcome, 'replied');
    assert.equal(state.reply, APPROVED);
    assert.deepEqual(made, [{ action: 'refund', orderId: 'A1042', amountCents: 2800 }]);
    // The store's run is as it was: only the saved state was used
    assert.equal((await store.findRun(sent.runId)).status, 'waiting');
});

test('a worker that lost its lease writes no change and no pause', async () => {
    const { db, store, sent, worker, decide } = await setup();
    await decide('approve');
    const first = await store.claim({ runId: sent.runId, holder: 'a', leaseSeconds: 60 });
    db.pass(61);
    await store.claim({ runId: sent.runId, holder: 'b', leaseSeconds: 60 });
    const change = { action: 'refund', orderId: 'A1042', amountCents: 2800 };
    await assert.rejects(store.makeChange(first.lease, change), LeaseLost);
    assert.equal(db.changes.length, 0);
    const nothing = { steps: [], outcome: null, reply: null, proposal: null, review: { facts: [], language: 'en' } };
    assert.equal(await store.pause(first.lease, nothing), false);
    await assert.rejects(
        carryOut(first, { ...worker, model: worker.model(), checkpointer: worker.checkpointer() }),
        LeaseLost,
    );
    assert.equal(db.changes.length, 0);
});

test('an order is changed once for a ticket, whichever run asks', async () => {
    const { db, store, sent } = await setup();
    const change = { action: 'refund', orderId: 'A1042', amountCents: 2800 };
    const ticketId = db.runs.get(sent.runId).ticketId;
    const lease = async () => {
        const run = await store.createRun(ticketId, { side: 'cloud', model: 'm' });
        return (await store.claim({ runId: run.id, holder: 'a', leaseSeconds: 60 })).lease;
    };
    const [first, second] = [await lease(), await lease()];
    assert.equal(await store.makeChange(first, change), true);
    assert.equal(await store.makeChange(first, change), true);
    assert.equal(await store.makeChange(second, change), false);
    assert.equal(await store.makeChange(second, { ...change, action: 'cancel' }), false);
    assert.equal(db.changes.length, 1);
});

test('a decision is taken only from a page of this site', () => {
    const from = (origin, more) => sameOrigin(new Headers({ host: 'shop.example', ...(origin && { origin }), ...more }));
    assert.equal(from('https://shop.example'), true);
    assert.equal(from('https://evil.example'), false);
    assert.equal(from('https://shop.example.evil.example'), false);
    assert.equal(from('null'), false);
    assert.equal(from(undefined), false);
    // Behind a proxy, the host that the browser asked for
    assert.equal(from('https://public.example', { 'x-forwarded-host': 'public.example' }), true);
    assert.equal(sameOrigin(new Headers({ origin: 'https://shop.example' })), false);
});
