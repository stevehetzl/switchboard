import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemorySaver } from '@langchain/langgraph';
import { CHECK_SCHEMA, SORT_SCHEMA } from '../lib/graph/prompts.ts';
import { changeSwitch, readPanel } from '../lib/panel.ts';
import { createSession } from '../lib/session.ts';
import { createFileShop } from '../lib/shop.ts';
import { createStore } from '../lib/store.ts';
import {
    applyChange,
    chooseSide,
    isModelName,
    MAX_MODELS,
    miniState,
    ONLINE_SECONDS,
    readCheckIn,
    readSettings,
    SWITCH_MESSAGES,
} from '../lib/switch.ts';
import { decideTicket, findTicket, pickUp, sendTicket } from '../lib/tickets.ts';
import { fakeStoreDatabase } from './fake-store-database.mjs';

const MODELS = { cloud: 'maker/cloud-model', mini: 'mini-model:9b' };
const AUTH = { sessionSecret: 's'.repeat(32), ownerId: 1001 };
const TICKET = 'Hi, the two mugs from order A1042 are not what I hoped for. Can I get a refund?';
const HERE = { origin: 'https://shop.example.invalid', host: 'shop.example.invalid' };

const NOW = new Date('2030-03-15T12:00:00Z');
const clock = () => NOW;
const ago = (seconds) => new Date(NOW.getTime() - seconds * 1000);

// The mini as its check-in says it is. Null has never checked in.
const MINI = {
    free: { at: ago(5), ready: true, busy: false },
    busy: { at: ago(5), ready: true, busy: true },
    'not ready': { at: ago(5), ready: false, busy: false },
    offline: { at: ago(ONLINE_SECONDS + 1), ready: true, busy: false },
    'never seen': null,
};

test('each setting, with the mini ready, busy, not ready and offline', () => {
    const expected = {
        cloud: ['cloud', 'cloud', 'cloud', 'cloud', 'cloud'],
        auto: ['mini', 'cloud', 'cloud', 'cloud', 'cloud'],
        mini: ['mini', 'mini', 'mini', 'mini', 'mini'],
    };
    for (const [mode, sides] of Object.entries(expected)) {
        const chosen = Object.values(MINI).map((checkIn) => chooseSide({ mode }, checkIn, clock));
        assert.deepEqual(chosen, sides, mode);
    }
    assert.deepEqual(
        Object.values(MINI).map((checkIn) => miniState(checkIn, clock)),
        ['free', 'busy', 'not_ready', 'offline', 'offline'],
    );
    // Lately is up to the limit, by the clock that is passed in
    const edge = { at: ago(ONLINE_SECONDS), ready: true, busy: false };
    assert.equal(chooseSide({ mode: 'auto' }, edge, clock), 'mini');
    assert.equal(chooseSide({ mode: 'auto' }, edge, () => new Date(NOW.getTime() + 1)), 'cloud');
});

test('what a check-in does not say counts against the mini', () => {
    assert.equal(readCheckIn({ ready: true, busy: false }, null), null);
    for (const value of [null, 'yes', {}, { ready: 'true' }, []]) {
        assert.deepEqual(readCheckIn(value, NOW), { at: NOW, ready: false, busy: true });
    }
    assert.deepEqual(readCheckIn({ ready: true, busy: false }, NOW), { at: NOW, ready: true, busy: false });
});

test('with nothing saved, the switch is on Cloud with the default models', () => {
    const fresh = {
        mode: 'cloud',
        cloud: { model: MODELS.cloud, models: [MODELS.cloud] },
        mini: { model: MODELS.mini, models: [MODELS.mini] },
    };
    for (const stored of [null, undefined, 'mini', {}, { mode: 'both', cloud: { model: 4, models: 'x' } }]) {
        assert.deepEqual(readSettings(stored, MODELS), fresh);
    }
    // The model in use is always on the list
    const stored = { mode: 'auto', mini: { model: 'other', models: ['third', 7] } };
    assert.deepEqual(readSettings(stored, MODELS).mini, { model: 'other', models: ['other', 'third'] });
});

test('a model name is checked for shape, and is never an address', () => {
    const good = {
        cloud: ['qwen/qwen3.5-9b', 'meta-llama/llama-3.3-70b-instruct:free', 'openrouter/auto'],
        mini: ['qwen3.5:9b', 'llama3', 'someone/model:latest', 'phi4-mini'],
    };
    const bad = [
        '',
        ' ',
        'two words',
        'https://example.invalid/v1',
        'example.invalid/maker/model',
        'localhost:11434/model',
        '//example.invalid',
        '../model',
        'maker/..',
        'model@example.invalid',
        'model?x=1',
        'model\n',
        `maker/${'a'.repeat(100)}`,
    ];
    for (const side of ['cloud', 'mini']) {
        for (const name of good[side]) assert.ok(isModelName(side, name), name);
        for (const name of bad) assert.ok(!isModelName(side, name), `${side}: ${name}`);
    }
    // A cloud model names its maker
    assert.ok(!isModelName('cloud', 'qwen3.5:9b'));
});

test('the owner adds, chooses and removes models', () => {
    let stored = null;
    let settings = readSettings(stored, MODELS);
    const apply = (change) => {
        const applied = applyChange(stored, MODELS, change);
        if (applied.saved) {
            stored = applied.saved;
            settings = readSettings(stored, MODELS);
        }
        return applied;
    };
    apply({ action: 'add', side: 'mini', model: '  llama3:8b ' });
    apply({ action: 'add', side: 'mini', model: 'llama3:8b' });
    assert.deepEqual(settings.mini, { model: MODELS.mini, models: [MODELS.mini, 'llama3:8b'] });

    assert.equal(apply({ action: 'remove', side: 'mini', model: MODELS.mini }).error, SWITCH_MESSAGES.chosen);
    apply({ action: 'choose', side: 'mini', model: 'llama3:8b' });
    apply({ action: 'remove', side: 'mini', model: MODELS.mini });
    assert.deepEqual(settings.mini, { model: 'llama3:8b', models: ['llama3:8b'] });
    // The default stays away once it was removed
    assert.deepEqual(readSettings(stored, MODELS).mini.models, ['llama3:8b']);
    assert.equal(apply({ action: 'choose', side: 'mini', model: MODELS.mini }).error, SWITCH_MESSAGES.unlisted);
    assert.equal(apply({ action: 'add', side: 'cloud', model: 'no-maker' }).error, SWITCH_MESSAGES.name.cloud);

    for (let i = settings.cloud.models.length; i < MAX_MODELS; i++) {
        apply({ action: 'add', side: 'cloud', model: `maker/model-${i}` });
    }
    assert.equal(apply({ action: 'add', side: 'cloud', model: 'maker/more' }).error, SWITCH_MESSAGES.full);

    for (const change of [
        null,
        'mini',
        {},
        { action: 'mode', mode: 'both' },
        { action: 'add', side: 'third', model: 'maker/model' },
        { action: 'add', side: '__proto__', model: 'maker/model' },
        { action: 'add', side: 'cloud' },
        { action: 'drop', side: 'cloud', model: 'maker/model' },
    ]) {
        assert.deepEqual(applyChange(stored, MODELS, change), { status: 400, error: SWITCH_MESSAGES.change });
    }
});

test('the defaults apply until the owner picks a model', () => {
    const later = { cloud: 'maker/later-model', mini: 'later-model:9b' };
    const after = (...changes) => changes.reduce((stored, change) => applyChange(stored, MODELS, change).saved, null);

    const moved = after({ action: 'mode', mode: 'auto' });
    assert.deepEqual(readSettings(moved, later), { ...readSettings(null, later), mode: 'auto' });

    // Adding and removing pick nothing, and don't keep the old default on the list
    const added = after(
        { action: 'add', side: 'cloud', model: 'maker/added' },
        { action: 'add', side: 'cloud', model: 'maker/dropped' },
        { action: 'remove', side: 'cloud', model: 'maker/dropped' },
    );
    assert.deepEqual(readSettings(added, later).cloud, { model: later.cloud, models: [later.cloud, 'maker/added'] });

    // What was picked stays, and the other side still follows its default
    const picked = after(
        { action: 'add', side: 'cloud', model: 'maker/added' },
        { action: 'choose', side: 'cloud', model: 'maker/added' },
    );
    assert.deepEqual(readSettings(picked, later).cloud, { model: 'maker/added', models: [MODELS.cloud, 'maker/added'] });
    assert.equal(readSettings(picked, later).mini.model, later.mini);
});

function setup() {
    const db = fakeStoreDatabase();
    const tickets = { store: createStore(db), secret: 'a-test-secret', models: MODELS, auth: AUTH };
    const owner = createSession('made-up-owner', AUTH);
    const change = (what, more) =>
        changeSwitch(tickets, { headers: new Headers(HERE), session: owner, change: what, ...more });
    const send = () => sendTicket(tickets, { address: '192.0.2.1', text: TICKET });
    const run = (sent) => db.runs.get(sent.runId);
    return { db, tickets, owner, change, send, run };
}

test("a visitor's and a forged request to change the switch are refused", async () => {
    const { db, tickets, owner, change } = setup();
    const what = { action: 'mode', mode: 'mini' };
    const notOwner = { status: 403, error: SWITCH_MESSAGES.owner };
    for (const session of [
        undefined,
        '',
        'made-up',
        createSession('made-up-owner', { ...AUTH, sessionSecret: 'x'.repeat(32) }),
        createSession('made-up-owner', { ...AUTH, ownerId: 2002 }),
        createSession('made-up-owner', AUTH, 0),
    ]) {
        assert.deepEqual(await change(what, { session }), notOwner, session);
    }
    // Without sign-in set up, nobody is the owner
    const off = { headers: new Headers(HERE), session: owner, change: what };
    assert.deepEqual(await changeSwitch({ ...tickets, auth: null }, off), notOwner);

    // The owner's own cookie, sent by another site's page or by no page at all
    for (const headers of [
        {},
        { host: HERE.host },
        { ...HERE, origin: 'https://other.example.invalid' },
        { ...HERE, origin: 'null' },
    ]) {
        const refused = await change(what, { headers: new Headers(headers) });
        assert.deepEqual(refused, { status: 403, error: SWITCH_MESSAGES.origin }, JSON.stringify(headers));
    }
    assert.equal(db.log.length, 0);
    assert.equal(db.settings.size, 0);
});

test("the owner's change is saved, and counts for the next ticket", async () => {
    const { db, change, send, run } = setup();
    const before = run(await send());
    assert.deepEqual([before.side, before.model], ['cloud', MODELS.cloud]);

    assert.deepEqual(await change({ action: 'add', side: 'cloud', model: 'maker/next' }), { status: 200 });
    await change({ action: 'choose', side: 'cloud', model: 'maker/next' });
    assert.equal(run(await send()).model, 'maker/next');

    await change({ action: 'mode', mode: 'mini' });
    const after = run(await send());
    assert.deepEqual([after.side, after.model], ['mini', MODELS.mini]);
    assert.equal(db.settings.get('switch').value.mode, 'mini');

    // A change that is refused writes nothing
    const saved = db.settings.get('switch');
    const refused = await change({ action: 'add', side: 'mini', model: 'https://example.invalid' });
    assert.deepEqual(refused, { status: 400, error: SWITCH_MESSAGES.name.mini });
    assert.equal(db.settings.get('switch'), saved);
});

test('changes are made one at a time, behind a lock', async () => {
    const { db, change } = setup();
    await change({ action: 'mode', mode: 'auto' });
    const [begin, lock, read, write, commit] = db.log;
    assert.deepEqual([begin, commit], ['begin', 'commit']);
    assert.match(lock, /^select pg_advisory_xact_lock/);
    assert.match(read, /^select value from settings/);
    assert.match(write, /^insert into settings/);
});

test('on Auto, a ticket goes to the mini only when it is online, ready and free', async () => {
    const { db, change, send, run } = setup();
    await change({ action: 'mode', mode: 'auto' });
    const side = async () => run(await send()).side;
    assert.equal(await side(), 'cloud');
    for (const [checkIn, seconds, expected] of [
        [{ ready: true, busy: false }, 0, 'mini'],
        [{ ready: true, busy: true }, 0, 'cloud'],
        [{ ready: false, busy: false }, 0, 'cloud'],
        [{ ready: true, busy: false }, ONLINE_SECONDS + 1, 'cloud'],
    ]) {
        db.checkIn(checkIn, seconds);
        assert.equal(await side(), expected, JSON.stringify([checkIn, seconds]));
    }
});

function worker(tickets) {
    const asked = [];
    const checkpointer = new MemorySaver();
    const answers = {
        sort: { category: 'refund', orderId: 'A1042', language: 'en', needsPerson: false },
        draft: 'A refund of $28 is possible for order A1042. It waits for approval.',
        check: { problem: null, ok: true },
    };
    const clock = () => NOW;
    return {
        asked,
        store: tickets.store,
        clock,
        shop: createFileShop(clock),
        checkpointer: () => checkpointer,
        model: (run) => ({
            async complete({ schema }) {
                const kind = schema === SORT_SCHEMA ? 'sort' : schema === CHECK_SCHEMA ? 'check' : 'draft';
                asked.push(`${kind} ${run.side} ${run.model}`);
                const usage = { side: run.side, model: run.model, ms: 1, tokensIn: 10, tokensOut: 5, costUsd: 0.001 };
                return { ...usage, answer: answers[kind] };
            },
        }),
    };
}

test('a ticket keeps its side and model, also after a pause and a change to the switch', async () => {
    const { tickets, change, send, run } = setup();
    const web = worker(tickets);
    const sent = await send();
    await pickUp(web, sent.runId);
    assert.equal(run(sent).status, 'waiting');

    await change({ action: 'add', side: 'cloud', model: 'maker/next' });
    await change({ action: 'choose', side: 'cloud', model: 'maker/next' });
    await change({ action: 'mode', mode: 'mini' });

    const decided = await decideTicket(tickets, { cookie: sent.cookie, id: sent.id, decision: 'approve' });
    assert.deepEqual(decided, { status: 202, runId: sent.runId, side: 'cloud' });
    await pickUp(web, sent.runId);
    assert.deepEqual([run(sent).status, run(sent).side, run(sent).model], ['done', 'cloud', MODELS.cloud]);
    assert.ok(web.asked.every((asked) => asked.endsWith(`cloud ${MODELS.cloud}`)), web.asked.join());
});

test("a mini ticket waits for the mini, also after the switch moved, and the web doesn't run it", async () => {
    const { db, tickets, change, send, run } = setup();
    await change({ action: 'mode', mode: 'mini' });
    const web = worker(tickets);
    const sent = await send();
    await change({ action: 'mode', mode: 'cloud' });

    await pickUp(web, sent.runId);
    assert.deepEqual(web.asked, []);
    assert.deepEqual([run(sent).status, run(sent).side, run(sent).model], ['queued', 'mini', MODELS.mini]);

    const away = async () => (await findTicket(tickets, sent.cookie, sent.id)).view.miniAway;
    assert.equal(await away(), 'offline');
    db.checkIn({ ready: false, busy: false });
    assert.equal(await away(), 'not_ready');
    // A busy mini gets to it, so there is nothing to say
    db.checkIn({ ready: true, busy: true });
    assert.equal(await away(), null);

    const claimed = await tickets.store.claim({ side: 'mini', holder: 'mini', leaseSeconds: 60 });
    assert.deepEqual([claimed.run.id, claimed.run.model], [sent.runId, MODELS.mini]);
    db.checkIn({ ready: false, busy: true });
    assert.equal(await away(), null);
    // Once its lease has ended no worker is on it, so it waits again
    db.pass(60);
    db.checkIn({ ready: false, busy: false });
    assert.equal(await away(), 'not_ready');
    db.checkIn({ ready: true, busy: false });
    assert.equal(await away(), null);
    db.checkIn({ ready: true, busy: true }, ONLINE_SECONDS + 1);
    assert.equal(await away(), 'offline');

    // A cloud ticket never waits for the mini
    const cloud = await send();
    assert.equal((await findTicket(tickets, cloud.cookie, cloud.id)).view.miniAway, null);
});

test('the panel shows the mini, what waits in line, and today for each side', async () => {
    const { db, tickets, change, send } = setup();
    const empty = { inLine: 0, tickets: 0, costUsd: 0, unpriced: 0 };
    const first = await readPanel(tickets);
    assert.deepEqual([first.mode, first.next, first.mini], ['cloud', 'cloud', { state: 'offline', lastCheckIn: null }]);
    assert.deepEqual(first.sides, { cloud: empty, mini: empty });

    const web = worker(tickets);
    await pickUp(web, (await send()).runId);
    await change({ action: 'mode', mode: 'mini' });
    await send();
    await send();
    db.checkIn({ ready: true, busy: false }, 30);
    const panel = await readPanel(tickets);
    assert.deepEqual([panel.mode, panel.next, panel.mini.state], ['mini', 'mini', 'free']);
    assert.equal(panel.mini.lastCheckIn.getTime(), -30_000);
    assert.deepEqual(panel.sides.cloud, { ...empty, tickets: 1, costUsd: 0.003 });
    assert.deepEqual(panel.sides.mini, { ...empty, inLine: 2, tickets: 2 });
    assert.equal(panel.models.mini.model, MODELS.mini);

    // The next day starts from nothing, and what waits still waits
    db.pass(86_400);
    const next = await readPanel(tickets);
    assert.deepEqual(next.sides, { cloud: empty, mini: { ...empty, inLine: 2 } });
});
