// What the check is asked, what it still rejects, and how `npm run ticket` shows what it did not pass.
// The model is a fake, so these can't say how a real one judges: `npm run eval` does that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { checkReply } from '../lib/graph/check.ts';
import { createSupportGraph, HOLDING_REPLY } from '../lib/graph/index.ts';
import { CHECK_SCHEMA, checkMessages, draftMessages } from '../lib/graph/prompts.ts';
import { createModel, sideSettings } from '../lib/model.ts';
import { createFileShop } from '../lib/shop.ts';

const clock = () => new Date('2030-03-15T12:00:00Z');
const facts = ['Today is 2030-03-15.', 'Its dates: placed on 2030-03-08, delivered on 2030-03-12.'];
const [system, user] = checkMessages('It was delivered on 2030-03-12.', facts).map((message) => message.content);

test('the check is still told to fail what it must catch', () => {
    assert.match(system, /fails if it states something that is not in the facts, contradicts them/);
    assert.match(system, /promises something they don't promise, or says that something was done when it was not\./);
    assert.match(system, /wrong only if the reply uses it for something else than the facts do/);
    assert.match(system, /fails if it says that it is done, or that it will be done without approval\./);
    assert.equal(user, `Facts:\n- ${facts[0]}\n- ${facts[1]}\n\nReply: "It was delivered on 2030-03-12."`);
});

test('the check is told that a later message is a promise too', () => {
    assert.match(system, /promise to write, call or tell the customer something later is one they don't promise/);
});

test('the draft is told not to ask for what the customer gave, or to repeat its rules', () => {
    const [{ content }] = draftMessages('Where is order A1036?', facts, 'en');
    assert.match(content, /The customer has already written to us\./);
    assert.match(content, /Don't ask for what the ticket already gives, such as the order number/);
    assert.match(content, /Don't tell them to write to us, even where a help page does, unless they ask how to do something or how to reach us\./);
    assert.match(content, /never mention the facts or these rules, or say what you may not offer/);
    assert.match(content, /no times, gifts, discounts, calls or later messages\./);
});

test('the draft and the check are told that a reply gives no next step that the facts lack', () => {
    const [{ content }] = draftMessages('Where is order A1036?', facts, 'es');
    assert.match(content, /Give no next step that the facts don't give/);
    assert.match(content, /such as a courier or a bank/);
    assert.match(system, /fails if it gives the customer a next step that the facts do not contain/);
    // A missing order number is still asked for
    assert.match(content, /we need in order to answer, such as a missing or wrong order number, is fine\./);
    assert.match(system, /we need in order to answer, such as a missing or wrong order number, is not such a step\./);
});

test('the check is told what a correct reply may do', () => {
    assert.match(system, /need not use every fact.*in another language than the facts/);
    assert.match(system, /"Today is" gives today's date and nothing else/);
    assert.match(system, /may say that it will be done once it is approved/);
});

test('the check is not told that code looked up a number that it did not', () => {
    for (const reply of ['It will arrive on the 20th.', 'We will pay back 500 once approved.']) {
        assert.equal(checkReply(reply, facts, 'en'), null, reply);
    }
    assert.match(system, /such as a day without its month or a sum without its currency, was not looked up/);
    assert.match(system, /it is wrong if it is not in the facts\./);
    // What the prompt says was found is what the code rejects when the facts lack it
    for (const said of ['March 20', '2030-03-20', '$500', '500 euros', '50%', 'A9999']) {
        assert.match(checkReply(`It says ${said}.`, facts, 'en') ?? '', /not in the facts/, said);
    }
});

test('the check gives its verdict first, in the schema and in the prompt', () => {
    assert.deepEqual(Object.keys(CHECK_SCHEMA.properties), ['ok', 'problem']);
    assert.deepEqual(CHECK_SCHEMA.required, ['ok', 'problem']);
    assert.match(system, /Answer with JSON: ok \(.*\), then problem \(null if ok is true/);
});

test('a new draft follows the facts where the reason for rejecting the last one differs', () => {
    const rejected = { reply: 'It was delivered on 2030-03-12.', problem: 'The facts say 2030-03-15.' };
    const again = draftMessages('When did it come?', facts, 'en', rejected)[1].content;
    assert.match(again, /reason may be mistaken: where it differs from the facts above, follow the facts\./);
    assert.doesNotMatch(draftMessages('When did it come?', facts, 'en')[1].content, /mistaken/);
});

const sort = JSON.stringify({ category: 'shipping', orderId: 'A1036', language: 'en', needsPerson: false });
const draft = 'Order A1036 has arrived.';

// The graph with the real model client, over a fake of the provider that gives these answers in turn
async function run(contents) {
    const left = [...contents];
    const fetch = async () => {
        const content = left.shift();
        assert.notEqual(content, undefined, 'an unexpected call');
        return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
    };
    const model = createModel({ ...sideSettings('mini', {}), fetch });
    const graph = createSupportGraph({ model, shop: createFileShop(clock), clock });
    const state = await graph.invoke({ ticket: 'Where is order A1036?' });
    assert.equal(left.length, 0);
    return state;
}

test('a verdict of not ok rejects the draft, whether or not it says why', async () => {
    for (const problem of ['It says that the order arrived.', null]) {
        const no = JSON.stringify({ ok: false, problem });
        const state = await run([sort, draft, no, draft, no]);
        assert.equal(state.outcome, 'person');
        assert.equal(state.reply, HOLDING_REPLY.en);
        assert.equal(state.rejected, problem ?? 'The reply states something that is not in the facts.');
    }
});

test('an answer that is cut off after an ok verdict is not a pass', async () => {
    const cut = '{"ok": true, "problem": ';
    const state = await run([sort, draft, cut, cut]);
    assert.equal(state.outcome, 'person');
    assert.equal(state.reply, HOLDING_REPLY.en);
    assert.match(state.personReason, /model call failed \(answer\)/);
});

// Runs the script of `npm run ticket`, with its fetch replaced by one that gives these answers in turn
async function script(contents) {
    const fake = `const left = ${JSON.stringify(contents)};
        globalThis.fetch = async () =>
            Response.json({ choices: [{ message: { content: left.shift() }, finish_reason: 'stop' }] });`;
    const { stdout } = await promisify(execFile)(process.execPath, [
        '--import',
        `data:text/javascript,${encodeURIComponent(fake)}`,
        fileURLToPath(new URL('../scripts/ticket.mjs', import.meta.url)),
        'Where is order A1036?',
        '--side',
        'mini',
    ]);
    return stdout;
}

test('npm run ticket shows each rejected draft, and the facts', async () => {
    const no = JSON.stringify({ ok: false, problem: 'It says that the order arrived.' });
    const out = await script([sort, 'First "draft".\nSecond line.', no, 'Another draft.', no]);
    assert.match(out, /check +Failed: It says that the order arrived\..*\n\nRejected draft: /);
    assert.ok(out.includes('Rejected draft: "First \\"draft\\".\\nSecond line."\n'), out);
    assert.ok(out.includes('Rejected draft: "Another draft."\n'), out);
    assert.match(out, /\nFacts:\n- Today is /);
});

test('npm run ticket shows a draft that the check could not judge', async () => {
    const out = await script([sort, draft, 'no JSON', 'no JSON']);
    assert.ok(out.includes('Unchecked draft: "Order A1036 has arrived."\n'), out);
    assert.match(out, /\nFacts:\n/);
});

test('npm run ticket shows no draft or facts when the first draft passes', async () => {
    const out = await script([sort, 'Order A1036 has shipped.', JSON.stringify({ ok: true, problem: null })]);
    assert.doesNotMatch(out, /Rejected|Unchecked|Facts:/);
    assert.match(out, /End: replied/);
});
