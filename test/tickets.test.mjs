import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { DatabaseError } from '../lib/db.ts';
import { needsSetup } from '../lib/demo.ts';
import { CHECK_SCHEMA, SORT_SCHEMA } from '../lib/graph/prompts.ts';
import { LIMIT_MESSAGES } from '../lib/limits.ts';
import { createSession, SESSION_SECONDS } from '../lib/session.ts';
import { isSetUp } from '../lib/setup.ts';
import { createFileShop } from '../lib/shop.ts';
import { createStore } from '../lib/store.ts';
import { findTicket, listTickets, PAGE_SIZE, pickUp, sendTicket } from '../lib/tickets.ts';
import { addressOf, cookieOptions, newVisitor, readVisitor } from '../lib/visitor.ts';
import { fakeStoreDatabase } from './fake-store-database.mjs';

const SECRET = 'a-test-secret';
const TICKET = 'Hi, the two mugs from order A1042 are not what I hoped for. Can I get a refund?';
const REPLY = 'A refund of $28 is possible for order A1042. It waits for approval.';

function setup() {
    const db = fakeStoreDatabase();
    const models = { cloud: 'cloud-model', mini: 'mini-model' };
    const tickets = { store: createStore(db), secret: SECRET, models };
    const send = (more) => sendTicket(tickets, { cookie: undefined, address: '192.0.2.1', text: TICKET, ...more });
    return { db, tickets, send };
}

// `before` runs as the model is asked, and can throw
function worker(tickets, before = () => {}) {
    const asked = [];
    const clock = () => new Date('2030-03-15T12:00:00Z');
    const checkpointer = new MemorySaver();
    const answers = {
        sort: { category: 'refund', orderId: 'A1042', language: 'en', needsPerson: false },
        draft: REPLY,
        check: { problem: null, ok: true },
    };
    return {
        asked,
        store: tickets.store,
        clock,
        shop: createFileShop(clock),
        checkpointer: () => checkpointer,
        model: (run) => ({
            async complete({ schema }) {
                const kind = schema === SORT_SCHEMA ? 'sort' : schema === CHECK_SCHEMA ? 'check' : 'draft';
                asked.push(kind);
                before(kind);
                const usage = { side: 'cloud', model: run.model, ms: 1, tokensIn: 10, tokensOut: 5, costUsd: 0.001 };
                return { ...usage, answer: answers[kind] };
            },
        }),
    };
}

test('a ticket is stored with a queued cloud run, and a new visitor gets a signed cookie', async () => {
    const { db, send } = setup();
    const sent = await send();
    assert.equal(sent.status, 201);
    const ticket = db.tickets.get(sent.id);
    assert.equal(ticket.text, TICKET);
    assert.equal(ticket.visitorId, readVisitor(sent.cookie, SECRET));
    const run = db.runs.get(sent.runId);
    assert.deepEqual([run.ticketId, run.side, run.model, run.status], [sent.id, 'cloud', 'cloud-model', 'queued']);

    // A visitor with a cookie keeps it
    const again = await send({ cookie: sent.cookie });
    assert.equal(again.cookie, undefined);
    assert.equal(db.tickets.get(again.id).visitorId, ticket.visitorId);
});

test('the address is kept only as a keyed hash', async () => {
    const { db, tickets, send } = setup();
    const first = db.tickets.get((await send()).id);
    const second = db.tickets.get((await send()).id);
    assert.equal(first.addressKey, second.addressKey);
    assert.ok(!JSON.stringify([...db.tickets.values(), ...db.runs.values()]).includes('192.0.2.1'));

    const other = await sendTicket({ ...tickets, secret: 'another' }, { address: '192.0.2.1', text: TICKET });
    assert.notEqual(db.tickets.get(other.id).addressKey, first.addressKey);
});

test('a ticket is at most 1,000 characters and not empty', async () => {
    const { db, send } = setup();
    assert.equal((await send({ text: 'x'.repeat(1000) })).status, 201);
    assert.deepEqual(await send({ text: 'x'.repeat(1001) }), { status: 400, error: LIMIT_MESSAGES.characters });
    for (const text of ['', '   ', '\0\0', undefined, 42, ['a']]) {
        assert.deepEqual(await send({ text }), { status: 400, error: LIMIT_MESSAGES.empty });
    }
    assert.equal(db.tickets.size, 1);
});

test('one address can send 10 tickets an hour', async () => {
    const { db, send } = setup();
    for (let i = 0; i < 10; i++) assert.equal((await send()).status, 201);
    // A new cookie doesn't help
    assert.deepEqual(await send({ cookie: undefined }), { status: 429, error: LIMIT_MESSAGES.hour });
    assert.equal(db.tickets.size, 10);
    assert.equal(db.runs.size, 10);
    assert.equal((await send({ address: '192.0.2.2' })).status, 201);
    db.pass(3599);
    assert.equal((await send()).status, 429);
    db.pass(1);
    assert.equal((await send()).status, 201);
});

test('the site takes 100 tickets a day', async () => {
    const { db, send } = setup();
    for (let i = 0; i < 100; i++) assert.equal((await send({ address: `address-${i % 20}` })).status, 201);
    assert.deepEqual(await send({ address: 'a new one' }), { status: 429, error: LIMIT_MESSAGES.day });
    // Also for an address at its own limit: waiting an hour wouldn't help
    assert.equal((await send({ address: 'address-0' })).error, LIMIT_MESSAGES.day);
    assert.equal(db.tickets.size, 100);
    db.pass(86_400);
    assert.equal((await send()).status, 201);
});

test('the limits are counted in one transaction, behind a lock', async () => {
    const { db, send } = setup();
    await send();
    // The switch is read before it
    const [begin, lock, count] = db.log.slice(db.log.indexOf('begin'));
    assert.equal(begin, 'begin');
    assert.match(lock, /^select pg_advisory_xact_lock/);
    assert.match(count, /^select count/);
    assert.deepEqual(db.log.slice(-2), ['commit', 'release']);
});

test('a forged cookie is nobody', async () => {
    const { db, tickets, send } = setup();
    const mine = await send();
    const [id, signature] = mine.cookie.split('.');
    const other = newVisitor(SECRET);
    const forged = [
        undefined,
        '',
        id,
        `${id}.`,
        `${id}.x`,
        `${id}.${signature}x`,
        `${id}.${signature}.more`,
        `${id}.${other.cookie.split('.')[1]}`,
        `${other.id}.${signature}`,
        `${id}.${'é'.repeat(signature.length)}`,
        newVisitor('another secret').cookie,
    ];
    for (const cookie of forged) {
        assert.equal(readVisitor(cookie, SECRET), undefined, cookie);
        assert.deepEqual(rights(await findTicket(tickets, cookie, mine.id)), [false, false], cookie);
    }
    // Sending with one makes a new visitor
    const sent = await send({ cookie: `${id}.x` });
    assert.notEqual(db.tickets.get(sent.id).visitorId, id);
    assert.ok(readVisitor(sent.cookie, SECRET));
});

test('the cookie is out of reach of scripts and other sites', () => {
    const { httpOnly, secure, sameSite, path } = cookieOptions(true);
    assert.deepEqual([httpOnly, secure, sameSite, path], [true, true, 'lax', '/']);
    assert.equal(cookieOptions(false).secure, false);
});

// Whether a ticket is this visitor's own, and whether they may decide it
const rights = ({ own, mayDecide }) => [own, mayDecide];

test('anyone sees a ticket, and it is theirs to decide only if they sent it', async () => {
    const { tickets, send } = setup();
    const mine = await send();
    const theirs = await send({ address: '192.0.2.2' });
    assert.deepEqual(rights(await findTicket(tickets, mine.cookie, mine.id)), [true, true]);
    for (const cookie of [theirs.cookie, undefined]) {
        const found = await findTicket(tickets, cookie, mine.id);
        assert.equal(found.view.text, TICKET);
        assert.deepEqual(rights(found), [false, false]);
    }
    assert.equal(await findTicket(tickets, mine.cookie, '00000000-0000-4000-8000-999999999999'), undefined);
    assert.equal(await findTicket(tickets, mine.cookie, 'not-an-id'), undefined);
});

test('a ticket from before tickets were public is there only for its visitor and the owner', async () => {
    const { db, tickets, send } = owned();
    const mine = await send();
    const theirs = await send({ address: '192.0.2.2' });
    db.tickets.get(mine.id).public = false;
    assert.equal((await findTicket(tickets, mine.cookie, mine.id)).view.text, TICKET);
    assert.equal((await findTicket(tickets, undefined, mine.id, session())).view.text, TICKET);
    assert.equal(await findTicket(tickets, theirs.cookie, mine.id), undefined);
    assert.equal(await findTicket(tickets, undefined, mine.id), undefined);
    const ids = async (as) => (await listTickets(tickets, as, 1)).tickets.map(({ id }) => id);
    assert.deepEqual(await ids(undefined), [theirs.id]);
    assert.deepEqual(await ids(session()), [theirs.id, mine.id]);
});

test('the browser is given only the fields of the view', async () => {
    const { tickets, send } = setup();
    const sent = await send();
    await pickUp(worker(tickets), sent.runId);
    const { view } = await findTicket(tickets, sent.cookie, sent.id);
    const fields = 'costUsd language miniAway outcome proposal reply side status steps text tokensIn tokensOut totalMs';
    assert.deepEqual(Object.keys(view).sort(), fields.split(' '));
    for (const step of view.steps) assert.deepEqual(Object.keys(step), ['name', 'result', 'ms', 'call']);
    assert.equal(view.status, 'waiting');
    assert.equal(view.reply, REPLY);
    assert.deepEqual([view.tokensIn, view.tokensOut, view.costUsd], [30, 15, 0.003]);
});

test("the view has the ticket's language, before the run and from the run once it has ended", async () => {
    const { tickets, send } = setup();
    const sent = await send({ text: '¿Dónde está mi pedido?' });
    const language = async () => (await findTicket(tickets, sent.cookie, sent.id)).view.language;
    assert.equal(await language(), 'es');
    // The sort's answer here is English, to tell the run's language from what code reads in the text
    await pickUp(worker(tickets), sent.runId);
    assert.equal(await language(), 'en');
});

test('a short Spanish danger ticket is read as Spanish before the run', async () => {
    const { tickets, send } = setup();
    const sent = await send({ text: 'Me quemé.' });
    assert.equal((await findTicket(tickets, sent.cookie, sent.id)).view.language, 'es');
});

const AUTH = { sessionSecret: 's'.repeat(32), ownerId: 1001 };
const session = () => createSession('made-up-owner', AUTH);

// As `setup`, with sign-in set up
function owned() {
    const { db, tickets } = setup();
    const signedIn = { ...tickets, auth: AUTH };
    const send = (more) => sendTicket(signedIn, { address: '192.0.2.1', text: TICKET, ...more });
    return { db, tickets: signedIn, send };
}

// Sessions that must not count: made up, signed with another key or for another account, or ended
function forgedSessions() {
    const [payload, signature] = session().split('.');
    const flipped = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
    return [
        undefined,
        '',
        payload,
        `${payload}.${flipped}`,
        createSession('made-up-owner', { ...AUTH, sessionSecret: 'x'.repeat(32) }),
        createSession('made-up-owner', { ...AUTH, ownerId: 2002 }),
        createSession('made-up-owner', AUTH, Date.now() - SESSION_SECONDS * 1000),
    ];
}

test('the owner sees every ticket', async () => {
    const { tickets, send } = owned();
    const first = await send();
    const second = await send({ address: '192.0.2.2', text: 'Where is order A1036?' });

    for (const sent of [first, second]) {
        const found = await findTicket(tickets, undefined, sent.id, session());
        assert.equal(found.own, false);
    }
    assert.equal((await findTicket(tickets, first.cookie, first.id, session())).own, true);
    assert.equal(await findTicket(tickets, undefined, 'not-an-id', session()), undefined);

    const listed = await listTickets(tickets, session(), 1);
    assert.deepEqual(
        listed.tickets.map(({ id, side, status }) => [id, side, status]),
        [
            [second.id, 'cloud', 'queued'],
            [first.id, 'cloud', 'queued'],
        ],
    );
    assert.equal(listed.more, false);
});

test("each line of the list has the ticket's language, as the ticket page takes it", async () => {
    const { tickets, send } = owned();
    const sent = await send({ text: '¿Dónde está mi pedido?' });
    await send({ address: '192.0.2.2', text: 'Where is order A1036?' });
    const languages = async () => (await listTickets(tickets, session(), 1)).tickets.map(({ language }) => language);
    assert.deepEqual(await languages(), ['en', 'es']);
    // The sort's answer here is English, to tell the run's language from what code reads in the text
    await pickUp(worker(tickets), sent.runId);
    assert.deepEqual(await languages(), ['en', 'en']);
});

test('the list comes in pages, and a page number that makes no sense is the first', async () => {
    const { tickets, send } = owned();
    for (let i = 0; i < PAGE_SIZE + 1; i++) await send({ session: session() });
    const first = await listTickets(tickets, session(), 1);
    assert.deepEqual([first.tickets.length, first.page, first.more], [PAGE_SIZE, 1, true]);
    const second = await listTickets(tickets, session(), 2);
    assert.deepEqual([second.tickets.length, second.page, second.more], [1, 2, false]);
    for (const page of [0, -1, 1.5, NaN, Infinity, 1e30]) {
        assert.equal((await listTickets(tickets, session(), page)).page, 1, String(page));
    }
});

test('a forged session gives nobody what is the owner’s', async () => {
    const { db, tickets, send } = owned();
    const mine = await send();
    const theirs = await send({ address: '192.0.2.2' });
    db.tickets.get(theirs.id).public = false;
    for (const forged of forgedSessions()) {
        assert.equal(await findTicket(tickets, mine.cookie, theirs.id, forged), undefined, forged);
        assert.equal(await findTicket(tickets, undefined, theirs.id, forged), undefined, forged);
        assert.deepEqual(rights(await findTicket(tickets, undefined, mine.id, forged)), [false, false], forged);
        assert.equal((await findTicket(tickets, mine.cookie, mine.id, forged)).view.text, TICKET);
        assert.deepEqual((await listTickets(tickets, forged, 1)).tickets.map(({ id }) => id), [mine.id], forged);
    }
    // Without sign-in set up, not even a good session counts
    const off = { ...tickets, auth: null };
    assert.equal(await findTicket(off, mine.cookie, theirs.id, session()), undefined);
    assert.deepEqual((await listTickets(off, session(), 1)).tickets.map(({ id }) => id), [mine.id]);
});

test("the owner has no ticket limit, and takes none of the visitors' places", async () => {
    const { db, send } = owned();
    const owner = await send({ session: session() });
    assert.equal(db.tickets.get(owner.id).addressKey, null);
    assert.equal(db.tickets.get(owner.id).visitorId, readVisitor(owner.cookie, SECRET));
    for (let i = 0; i < 110; i++) assert.equal((await send({ session: session() })).status, 201);
    for (let i = 0; i < 10; i++) assert.equal((await send()).status, 201);
    assert.equal((await send()).status, 429);
    assert.equal((await send({ session: session() })).status, 201);
    // The length of a ticket is still limited
    assert.equal((await send({ session: session(), text: 'x'.repeat(1001) })).status, 400);
});

test('a forged session does not lift the limits', async () => {
    const { send } = owned();
    for (let i = 0; i < 10; i++) assert.equal((await send()).status, 201);
    for (const forged of forgedSessions()) assert.equal((await send({ session: forged })).status, 429, forged);
});

test('an interrupted run is picked up again once its lease has ended', async () => {
    const { db, tickets, send } = setup();
    const sent = await send();
    let stop = true;
    const web = worker(tickets, (kind) => {
        if (stop && kind === 'draft') throw new Error('the function was stopped');
    });
    await assert.rejects(pickUp(web, sent.runId), /stopped/);
    stop = false;

    // While the lease holds, asking does nothing
    await pickUp(web, sent.runId);
    assert.deepEqual(web.asked, ['sort', 'draft']);
    const halfway = (await findTicket(tickets, sent.cookie, sent.id)).view;
    assert.equal(halfway.status, 'running');
    assert.equal(halfway.totalMs, null);
    assert.equal(halfway.steps.length, 4);

    db.pass(61);
    await pickUp(web, sent.runId);
    assert.deepEqual(web.asked, ['sort', 'draft', 'draft', 'check']);
    const { view } = await findTicket(tickets, sent.cookie, sent.id);
    assert.equal(view.status, 'waiting');
    assert.equal(view.reply, REPLY);
    assert.equal(view.totalMs, null);
    assert.deepEqual(view.steps.slice(0, 4), halfway.steps);

    // A run that waits is left alone
    await pickUp(web, sent.runId);
    assert.equal(web.asked.length, 4);
});

test('the demo is set up only with a database, the key and the secret', () => {
    const env = { DATABASE_URL: 'postgres://x', OPENROUTER_API_KEY: 'k', VISITOR_SECRET: 's' };
    assert.equal(isSetUp(env), true);
    for (const name of Object.keys(env)) {
        assert.equal(isSetUp({ ...env, [name]: undefined }), false, name);
        assert.equal(isSetUp({ ...env, [name]: ' ' }), false, name);
    }
    // A schema from before this version
    assert.equal(needsSetup(new DatabaseError('42703')), true);
    assert.equal(needsSetup(new DatabaseError('42P01')), true);
    assert.equal(needsSetup(new DatabaseError('ECONNREFUSED')), false);
});

test("the visitor's address is read from the headers that the host sets", () => {
    assert.equal(addressOf(new Headers({ 'x-real-ip': '192.0.2.1', 'x-forwarded-for': '192.0.2.9' })), '192.0.2.1');
    assert.equal(addressOf(new Headers({ 'x-forwarded-for': '192.0.2.2, 10.0.0.1' })), '192.0.2.2');
    assert.equal(addressOf(new Headers()), 'unknown');
});
