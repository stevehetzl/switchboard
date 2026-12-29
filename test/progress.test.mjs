import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DRAFTS } from '../lib/graph/index.ts';
import { cost, duration, news, pathOf, proposalLine, replyLang, tokens } from '../lib/progress.ts';

const step = (name, result = 'ok') => ({ name, result, ms: 1, call: null });
const drawn = (status, ...steps) => pathOf({ status, steps }).map((node) => `${node.name}:${node.state}`);
const MAIN = ['rules', 'sort', 'lookup', 'policy', 'draft', 'check'];

test('a queued ticket has the whole path still to come', () => {
    assert.deepEqual(drawn('queued'), [...MAIN, 'handoff'].map((name) => `${name}:waiting`));
});

test('a running ticket is on the step after the last one that finished', () => {
    assert.deepEqual(drawn('running').slice(0, 2), ['rules:active', 'sort:waiting']);
    assert.deepEqual(drawn('running', step('rules'), step('sort')), [
        'rules:done',
        'sort:done',
        'lookup:active',
        'policy:waiting',
        'draft:waiting',
        'check:waiting',
        'handoff:waiting',
    ]);
    const passed = MAIN.map((name) => step(name, name === 'check' ? 'Passed' : 'ok'));
    assert.deepEqual(drawn('running', ...passed), [...MAIN.map((name) => `${name}:done`), 'handoff:waiting']);
});

test('a failed check leads to another draft, and the last one to a person', () => {
    const steps = MAIN.map((name) => step(name, name === 'check' ? 'Failed: wrong' : 'ok'));
    assert.deepEqual(drawn('running', ...steps).slice(5), [
        'check:done',
        'draft:active',
        'check:waiting',
        'handoff:waiting',
    ]);
    for (let drafts = 1; drafts < DRAFTS; drafts++) steps.push(step('draft'), step('check', 'Failed: wrong'));
    assert.deepEqual(drawn('running', ...steps).slice(-2), ['check:done', 'handoff:active']);
});

test('the handoff is drawn last, after the steps it passed by', () => {
    assert.deepEqual(drawn('done', step('rules'), step('handoff')), [
        'rules:done',
        ...MAIN.slice(1).map((name) => `${name}:skipped`),
        'handoff:done',
    ]);
    const replied = MAIN.map((name) => step(name));
    assert.equal(drawn('done', ...replied).at(-1), 'handoff:skipped');
});

test('a screen reader is told each step that finished, and the reply', () => {
    const before = { status: 'running', steps: [step('rules')], reply: null };
    const sorted = { ...before, steps: [step('rules'), step('sort', 'refund')] };
    assert.deepEqual(news(before, sorted), [{ text: 'Sort finished: refund' }]);
    assert.deepEqual(news(sorted, sorted), []);
    const done = { ...sorted, status: 'done', reply: 'Hello' };
    assert.deepEqual(news(sorted, done), [{ text: 'The reply has arrived:', reply: 'Hello', lang: undefined }]);
    assert.deepEqual(news(done, done), []);
});

test('a ticket with a proposed action has the approval on its path', () => {
    const passed = MAIN.map((name) => step(name, name === 'check' ? 'Passed' : 'ok'));
    const proposal = { action: 'refund', orderId: 'A1042', amountCents: 2800, reason: 'In time.' };
    const approval = (status, ...steps) => pathOf({ status, steps, proposal }).map((n) => `${n.name}:${n.state}`);
    assert.deepEqual(approval('waiting', ...passed).slice(-2), ['change:waiting', 'handoff:waiting']);
    assert.deepEqual(approval('queued', ...passed).slice(-2), ['change:waiting', 'handoff:waiting']);
    assert.deepEqual(approval('running', ...passed).slice(-2), ['change:active', 'handoff:waiting']);
    assert.deepEqual(approval('done', ...passed, step('change')).slice(-2), ['change:done', 'handoff:skipped']);
    assert.deepEqual(approval('done', ...passed, step('change'), step('handoff')).slice(-2), [
        'change:done',
        'handoff:done',
    ]);
});

test('a screen reader is told that a ticket waits, with the draft', () => {
    const before = { status: 'running', steps: [], reply: null };
    const waiting = { status: 'waiting', steps: [], reply: 'Hello' };
    const line = { text: 'The ticket waits for approval. The draft reply:', reply: 'Hello', lang: undefined };
    assert.deepEqual(news(before, waiting), [line]);
    assert.deepEqual(news(waiting, waiting), []);
});

test("a Spanish ticket's reply is read out as Spanish, as a draft and when it has arrived", () => {
    const before = { status: 'running', steps: [], reply: null };
    for (const status of ['waiting', 'done']) {
        const [line] = news(before, { status, steps: [], reply: 'Hola', language: 'es' });
        assert.deepEqual([line.reply, line.lang], ['Hola', 'es']);
    }
    // Code would write to this ticket in English, so its reply isn't marked
    assert.equal(replyLang({ language: 'fr' }), undefined);
});

test('times, tokens, costs and proposals are written out', () => {
    assert.deepEqual([duration(850), duration(2400)], ['850 ms', '2.4 s']);
    assert.deepEqual([cost(null), cost(0), cost(0.000123)], ['cost not reported', '$0', '$0.000123']);
    assert.equal(tokens(null, 5), '? tokens in, 5 out');
    assert.match(proposalLine({ action: 'refund', orderId: 'A1042', amountCents: 2800 }), /refund of \$28 for order A1042/);
    assert.match(proposalLine({ action: 'cancel', orderId: 'A1047', amountCents: 100 }), /cancel order A1047, with \$1 /);
});
