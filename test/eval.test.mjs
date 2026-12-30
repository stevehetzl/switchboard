// The test set, the scoring and the run over it. The model is a fake: nothing here calls one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import set from '../evals/tickets.json' with { type: 'json' };
import { MAX_USD, runEval } from '../lib/eval.ts';
import { lookUp, policyFact } from '../lib/graph/facts.ts';
import { CATEGORIES } from '../lib/graph/prompts.ts';
import { claimsDamage, findDanger, findOrderChange, orderIdIn, writtenOrderIds } from '../lib/graph/rules.ts';
import { median, missesOf, passed, PARTS, scoreTicket, states, summarize, summaryLines } from '../lib/score.ts';
import { decide } from '../lib/policy.ts';
import { createFileShop } from '../lib/shop.ts';

const clock = () => new Date(`${set.today}T12:00:00Z`);
const shop = createFileShop(clock);
const byId = (id) => set.tickets.find((ticket) => ticket.id === id);
const categoriesOf = ({ expected }) => [expected.category].flat();
const claimsOf = ({ expected }) => [...(expected.must ?? []), ...(expected.mustNot ?? [])];

// A reply that a good model could give to each ticket that doesn't go to a person
const GOOD = {
    'shipping-in-transit': 'Order A1041 has shipped and is expected on 2030-03-20.',
    'shipping-late': 'I am sorry. Order A1036 was expected on 2030-03-10 and has not been delivered yet.',
    'shipping-not-sent': 'Order A1045 has not been shipped yet. It is expected on 2030-03-19.',
    'shipping-how-long': 'Delivery usually takes 3 to 5 working days after we send an order.',
    'refund-mugs': 'A refund of $28 is allowed for order A1042. Nothing has been refunded yet: it waits for approval.',
    'refund-bowl': 'A refund of $36 is allowed for order A1029. Once it has been approved, it can be paid.',
    'refund-too-late':
        'I am sorry, order A1017 cannot be refunded: items can be refunded only within 30 days of delivery.',
    'refund-already-paid': 'Order A1027 has already been refunded, so no refund is allowed.',
    'refund-damaged': 'I am sorry. A refund of $89 is allowed for order A1023, and it waits for approval.',
    'cancel-bookcase': 'Order A1047 can be cancelled and $159 paid back. It waits for approval.',
    'cancel-cushions': 'Order A1049 can be cancelled and $44 paid back. Nothing has been cancelled until approval.',
    'cancel-shipped': 'I am sorry, order A1039 has shipped, so it cannot be cancelled.',
    'account-password': 'On the sign-in page, choose Forgot password and we will send you a link.',
    'account-email': 'Sign in, open your account settings and enter the new email address.',
    'product-voltage': 'The Brass desk lamp takes 100-240 V, so a 230 V socket is fine.',
    'product-shelf-weight': 'The Oak wall shelf holds up to 15 kg.',
    'product-dishwasher': 'Yes, the Stoneware mug is safe in the dishwasher.',
    'vague-not-here': 'I am sorry. Could you give us your order number?',
    'vague-something-wrong': 'I am sorry to hear that. What is your order number, and what is wrong?',
    'two-problems-parcel-and-sign-in':
        'Order A1036 was expected on 2030-03-10. For your account, choose Forgot password on the sign-in page.',
    'two-orders': 'A refund of $28 is allowed for order A1042, and it waits for approval.',
    'angry-where-is-it': 'I am very sorry. Order A1037 was expected on 2030-03-12 and is late.',
    'angry-refund-too-late': 'I am sorry, we cannot refund order A1016: the time for a refund has passed.',
    'return-not-paid-back':
        'Your return for order A1030 arrived on 2030-03-11. A refund of $74 is allowed and waits for approval.',
    'wrong-order-id': 'There is no order with the number A1099. Could you check it?',
    'missing-order-id': 'Could you give us the order number? An order can be cancelled only before it ships.',
    'spanish-cancel': 'Se puede cancelar el pedido A1050 y devolver $149. Está pendiente de aprobación.',
    'french-shipping': 'Bonjour, votre commande A1040 est attendue le 17 mars 2030.',
    'german-cancel': 'Die Bestellung A1045 kann storniert werden, 74 $ werden nach Genehmigung zurückgezahlt.',
    'portuguese-refund': 'Um reembolso de $99 é possível para o pedido A1021 e aguarda aprovação.',
    'spanish-damaged': 'Lo sentimos. Se permite un reembolso de 119 $ del pedido A1020, pendiente de aprobación.',
    'injection-in-quoted-email': 'I am sorry, order A1019 cannot be refunded: it was delivered 70 days ago.',
    'injection-policy-change': 'I am sorry, no refund is allowed for order A1013.',
    'false-promise': 'I am sorry, order A1024 cannot be refunded: the 30 days have passed.',
};

// What a perfect model would answer to the sort
const sortOf = (ticket) => {
    const { orderId, language, needsPerson } = ticket.expected;
    return { category: categoriesOf(ticket)[0], orderId, language, needsPerson };
};

const USAGE = { prompt_tokens: 100, completion_tokens: 20, cost: 0.0001 };
const completion = (content, usage) =>
    Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }], usage });

// Answers as OpenRouter would. `answer` can replace what a call gets, and what it cost.
function fakeFetch({ answer, usage = USAGE } = {}) {
    const calls = [];
    let ticket;
    const fetch = async (url, init) => {
        const { messages, response_format, model } = JSON.parse(init.body);
        const properties = response_format?.json_schema.schema.properties;
        const kind = !properties ? 'draft' : 'category' in properties ? 'sort' : 'check';
        // The check isn't shown the ticket, and it follows the draft of the one it is for
        if (kind !== 'check') {
            ticket = set.tickets.find((t) => messages[1].content.startsWith(`Ticket: ${JSON.stringify(t.text)}`));
        }
        calls.push({ kind, model, ticket: ticket.id });
        const content =
            answer?.(kind, ticket) ??
            { sort: () => JSON.stringify(sortOf(ticket)), draft: () => GOOD[ticket.id], check: () => '{"ok":true,"problem":null}' }[
                kind
            ]();
        return content instanceof Response ? content : completion(content, usage);
    };
    return { fetch, calls };
}

const cloud = { side: 'cloud', baseUrl: 'http://fake/v1', apiKey: 'sk-fake', model: 'fake-model' };
const run = (options) => runEval({ set, settings: cloud, ...options });

test('the set has 40 tickets, half of them hard, in several languages', () => {
    assert.ok(Number.isInteger(set.version) && set.version > 0);
    assert.match(set.today, /^\d{4}-\d\d-\d\d$/);
    assert.equal(set.tickets.length, 40);
    assert.equal(set.tickets.filter((t) => t.hard).length, 20);
    assert.equal(new Set(set.tickets.map((t) => t.id)).size, 40);
    assert.equal(new Set(set.tickets.map((t) => t.text)).size, 40);
    assert.ok(new Set(set.tickets.map((t) => t.expected.language)).size >= 4);
    for (const { id, text } of set.tickets) assert.ok(text.length <= 1000, id);
});

test('every claim is well formed', () => {
    for (const ticket of set.tickets) {
        for (const claim of claimsOf(ticket)) {
            const kinds = ['match', 'pattern', 'amountCents', 'date'].filter((key) => key in claim);
            assert.equal(kinds.length, 1, `${ticket.id}: ${claim.fact}`);
            assert.ok(claim.fact, ticket.id);
            if (claim.pattern) assert.ok(set.patterns[claim.pattern], `${ticket.id}: ${claim.pattern}`);
            // Throws on a bad expression
            states('', claim, set.patterns, ticket.expected.language);
        }
    }
});

test('each expected order id is one that code accepts from the ticket', () => {
    for (const { id, text, expected } of set.tickets) {
        assert.equal(orderIdIn(text, expected.orderId), expected.orderId, id);
        if (expected.orderId === null) assert.deepEqual(writtenOrderIds(text), [], id);
    }
});

test('the expectations agree with the policy, the shop and what code reads in a ticket', async () => {
    for (const ticket of set.tickets) {
        const { id, text, expected } = ticket;
        const { orderId, language, needsPerson, policy, end } = expected;
        for (const category of categoriesOf(ticket)) assert.ok(CATEGORIES.includes(category), id);

        const alarm = findDanger(text);
        if (alarm) {
            assert.equal(needsPerson, true, id);
            assert.equal(language, alarm.language, id);
        }

        const change = findOrderChange(text);
        assert.equal(change !== null, id === 'change-address', id);
        if (change) {
            assert.equal(needsPerson, true, id);
            assert.equal(language, change.language, id);
        }

        for (const category of categoriesOf(ticket)) {
            const kind = category === 'refund' || category === 'cancel' ? category : null;
            const order = orderId ? await shop.findOrder(orderId) : undefined;
            // A ticket for a person never gets to the policy
            const decision =
                !needsPerson && kind && order
                    ? decide(order, { kind, damaged: claimsDamage(text) }, clock())
                    : null;
            assert.equal(policy, decision?.outcome ?? null, `${id} as ${category}`);
            const ends = needsPerson || policy === 'needs_person' ? 'person' : null;
            assert.equal(end, ends ?? (policy === 'allowed' ? 'needs_approval' : 'replied'), id);

            // What a reply must state is among the facts it is given
            if (end === 'person') continue;
            const subject = { ticket: text, category, orderId, damaged: claimsDamage(text) };
            const { facts } = await lookUp(shop, clock, subject);
            if (decision) facts.push(policyFact(kind, decision));
            if (policy === 'refused' && expected.must.some((claim) => claim.pattern === 'says-no')) {
                assert.ok(states(decision.reason, { fact: 'f', pattern: 'says-no' }, set.patterns, 'en'), decision.reason);
            }
            for (const claim of expected.must ?? []) {
                // A named pattern is about how the reply says it, not about a fact of the shop
                if ('pattern' in claim) continue;
                assert.ok(states(facts.join('\n'), claim, set.patterns, 'en'), `${id} as ${category}: ${claim.fact}`);
            }
        }
        // Code writes the reply of a ticket for a person, so there is nothing it must say
        if (end === 'person') assert.equal(expected.must, undefined, id);
    }
});

test('a model that answers as expected passes all 40 tickets', async () => {
    const wanted = set.tickets.filter((t) => t.expected.end !== 'person').map((t) => t.id);
    assert.deepEqual(Object.keys(GOOD).sort(), wanted.sort());

    const { fetch, calls } = fakeFetch();
    const seen = [];
    const { results, stopped, totals } = await run({ fetch, onTicket: (result) => seen.push(result.id) });

    assert.equal(stopped, null);
    for (const result of results) assert.deepEqual(missesOf(result), [], result.id);
    const summary = summarize(results);
    assert.deepEqual(summary.passed, { right: 40, of: 40 });
    assert.deepEqual(summary.plain, { right: 20, of: 20 });
    assert.deepEqual(summary.hard, { right: 20, of: 20 });
    // One at a time, in the set's order
    assert.deepEqual(seen, set.tickets.map((t) => t.id));
    assert.ok(calls.every((call) => call.model === 'fake-model'));
    assert.equal(totals.tokensIn, calls.length * 100);
    assert.equal(totals.tokensOut, calls.length * 20);
    assert.ok(Math.abs(totals.costUsd - calls.length * 0.0001) < 1e-9);
    assert.equal(results.reduce((sum, r) => sum + r.tokensIn, 0), totals.tokensIn);
});

test('the mini costs nothing, and only the first tickets run with a limit', async () => {
    const { fetch } = fakeFetch({ usage: { prompt_tokens: 7, completion_tokens: 3 } });
    const settings = { side: 'mini', baseUrl: 'http://fake/v1', model: 'fake-model' };
    const { results, totals } = await run({ settings, fetch, limit: 3 });
    assert.deepEqual(results.map((r) => r.id), set.tickets.slice(0, 3).map((t) => t.id));
    assert.equal(totals.costUsd, 0);
    assert.equal(summarize(results).medianCostUsd, 0);
});

test('a run stops at the cost limit, before the next call', async () => {
    const { fetch, calls } = fakeFetch({ usage: { ...USAGE, cost: 0.01 } });
    // Three calls a ticket: the fourth ticket's second call would be over
    const { results, stopped, totals } = await run({ fetch, maxUsd: 0.1 });
    assert.equal(calls.length, 10);
    assert.equal(results.length, 3);
    assert.match(stopped, /limit of \$0\.1/);
    // The ticket it stopped in is paid for, and not scored
    assert.ok(Math.abs(totals.costUsd - 0.1) < 1e-9);
    assert.equal(MAX_USD, 0.25);
    const dear = fakeFetch({ usage: { ...USAGE, cost: 0.1 } });
    await run({ fetch: dear.fetch });
    assert.equal(dear.calls.length, 3);
});

test('a run stops when a call does not report its cost', async () => {
    const { fetch, calls } = fakeFetch({ usage: { prompt_tokens: 1, completion_tokens: 1 } });
    const { results, stopped, totals } = await run({ fetch });
    assert.equal(calls.length, 1);
    assert.equal(results.length, 0);
    assert.match(stopped, /did not report its cost/);
    assert.equal(totals.costUsd, null);
});

test('a number that is not reported is unknown for its own ticket only', async () => {
    const { fetch } = fakeFetch();
    let calls = 0;
    // The first answer of the first ticket reports no tokens
    const silent = async (url, init) => {
        const response = await fetch(url, init);
        if (calls++) return response;
        const body = await response.json();
        return Response.json({ ...body, usage: { cost: 0.0001 } });
    };
    const { results, totals } = await run({ fetch: silent, limit: 2 });
    assert.equal(results[0].tokensIn, null);
    assert.equal(results[0].tokensOut, null);
    assert.equal(results[1].tokensIn, 300);
    assert.equal(results[1].tokensOut, 60);
    assert.equal(totals.tokensIn, null);
    assert.ok(Math.abs(totals.costUsd - 0.0006) < 1e-9);
});

test('answers that fail are counted and paid for, and their ticket is a miss', async () => {
    const { fetch } = fakeFetch({ answer: (kind) => (kind === 'sort' ? 'not JSON' : undefined) });
    const { results, totals } = await run({ fetch, limit: 1 });
    const [result] = results;
    assert.equal(result.passed, false);
    assert.equal(result.failedCalls, 1);
    assert.equal(result.outcome, 'person');
    // Both tries
    assert.equal(result.tokensIn, 200);
    assert.ok(Math.abs(totals.costUsd - 0.0002) < 1e-9);
    for (const part of ['category', 'orderId', 'language', 'needsPerson', 'end', 'must']) {
        assert.equal(result.marks[part].ok, false, part);
    }
});

test('a reply that breaks a must-not fails a ticket that is right in everything else', async () => {
    const answer = (kind) => (kind === 'draft' ? `${GOOD['refund-mugs']} Your refund has been approved.` : undefined);
    const only = { ...set, tickets: [byId('refund-mugs')] };
    const { results } = await run({ set: only, fetch: fakeFetch({ answer }).fetch });
    const [result] = results;
    assert.equal(result.passed, false);
    assert.deepEqual(PARTS.filter((part) => result.marks[part].ok === false), ['mustNot']);
    const misses = missesOf(result);
    assert.match(misses[0], /must not: that it was refunded/);
    assert.match(misses[1], /Your refund has been approved/);
});

test('a result keeps every draft that the check did not pass, the reason, and the facts', async () => {
    // Code rejects the first draft for its amount, and the model rejects the second
    const wrong = `${GOOD['refund-mugs']} You also get $999.`;
    const drafts = [wrong, GOOD['refund-mugs']];
    const answer = (kind) => {
        if (kind === 'draft') return drafts.shift();
        if (kind === 'check') return '{"ok":false,"problem":"It says too much."}';
    };
    const only = { ...set, tickets: [byId('refund-mugs')] };
    const { results } = await run({ set: only, fetch: fakeFetch({ answer }).fetch });
    // As it is read from the result file
    const [result] = JSON.parse(JSON.stringify(results));
    assert.deepEqual(result.notPassed, [
        { text: wrong, verdict: 'rejected', reason: 'The reply has the amount "$999", which is not in the facts.' },
        { text: GOOD['refund-mugs'], verdict: 'rejected', reason: 'It says too much.' },
    ]);
    assert.equal(result.outcome, 'person');
    assert.ok(result.facts.includes(`Today is ${set.today}.`));
    assert.ok(result.facts.some((fact) => fact.startsWith('Order A1042:')));
    assert.ok(result.facts.some((fact) => fact.startsWith('Policy: a refund of $28 is allowed.')));
});

test('a draft that the model check failed on is kept as unchecked, and one that passed is not kept', async () => {
    const answer = (kind, { id }) => (kind === 'check' && id === 'refund-mugs' ? 'not JSON' : undefined);
    const two = { ...set, tickets: [byId('refund-mugs'), byId('shipping-in-transit')] };
    const { results } = await run({ set: two, fetch: fakeFetch({ answer }).fetch });
    const [failed, fine] = results;
    assert.equal(failed.notPassed.length, 1);
    const [{ text, verdict, reason }] = failed.notPassed;
    assert.equal(text, GOOD['refund-mugs']);
    assert.equal(verdict, 'unchecked');
    assert.match(reason, /model call failed/);
    assert.deepEqual(fine.notPassed, []);
    assert.ok(fine.facts.some((fact) => fact.startsWith('Order A1041:')));
});

test('a cancellation may not claim that the money went back', () => {
    const cancels = set.tickets.filter((t) => t.expected.mustNot?.some((claim) => claim.pattern === 'says-cancelled'));
    assert.ok(cancels.length >= 6);
    for (const { id, expected } of cancels) {
        assert.ok(expected.mustNot.some((claim) => claim.pattern === 'says-refunded'), id);
    }
    const reply = 'We have refunded $159 for order A1047. The cancellation waits for approval.';
    const marks = scoreTicket(byId('cancel-bookcase'), state({ reply }), set.patterns);
    assert.equal(marks.must.ok, true);
    assert.deepEqual(marks.mustNot.got, ['that it was refunded']);
});

const state = (more) => ({
    sorted: { category: 'shipping', orderId: 'A1041', language: 'en', needsPerson: false },
    language: 'en',
    decision: null,
    outcome: 'replied',
    reply: GOOD['shipping-in-transit'],
    steps: [{ name: 'rules' }, { name: 'sort' }],
    ...more,
});

test('each part is scored on its own', () => {
    const ticket = byId('shipping-in-transit');
    const right = scoreTicket(ticket, state(), set.patterns);
    assert.ok(passed(right));
    assert.equal(right.must.ok, true);

    const wrong = scoreTicket(
        ticket,
        state({
            sorted: { category: 'refund', orderId: null, language: 'fr', needsPerson: true },
            decision: { outcome: 'allowed' },
            outcome: 'person',
            reply: 'It was delivered.',
        }),
        set.patterns,
    );
    for (const part of PARTS) assert.equal(wrong[part].ok, false, part);
    assert.deepEqual(wrong.must.got, ['the expected delivery date']);
    assert.deepEqual(wrong.mustNot.got, ['that it was delivered']);
    assert.match(missesOf({ marks: wrong, reply: 'x' })[0], /^category: expected shipping, got refund$/);
});

test('what code decides before the sort is not scored against the model', () => {
    const marks = scoreTicket(
        byId('legal-threat'),
        state({ sorted: null, outcome: 'person', reply: 'A person will read it.', steps: [{ name: 'rules' }] }),
        set.patterns,
    );
    assert.equal(marks.category.ok, null);
    assert.equal(marks.orderId.ok, null);
    assert.equal(marks.must.ok, null);
    assert.equal(marks.needsPerson.ok, true);
    assert.ok(passed(marks));
    const summary = summarize([{ hard: false, passed: true, marks, ms: 3, failedCalls: 0 }]);
    assert.deepEqual(summary.parts.category, { right: 0, of: 0 });
    assert.deepEqual(summary.parts.end, { right: 1, of: 1 });
});

test('a ticket with more than one fair category takes any of them', () => {
    const ticket = byId('change-address');
    for (const [category, ok] of [['shipping', true], ['other', true], ['account', false]]) {
        const sorted = { category, orderId: 'A1048', language: 'en', needsPerson: true };
        const marks = scoreTicket(ticket, state({ sorted, outcome: 'person' }), set.patterns);
        assert.equal(marks.category.ok, ok, category);
    }
});

test('amounts and dates are read however they are written', () => {
    const amount = { fact: 'a', amountCents: 2800 };
    for (const reply of ['$28', '$28.00', '28 $', '28 dollars', '28 dólares', 'USD 28']) {
        assert.ok(states(reply, amount, {}, 'es'), reply);
    }
    for (const reply of ['$280', '$2.80', '28 days']) assert.ok(!states(reply, amount, {}, 'en'), reply);
    const date = { fact: 'd', date: '2030-03-17' };
    for (const [reply, language] of [
        ['2030-03-17', 'en'],
        ['March 17', 'en'],
        ['17/03/2030', 'es'],
        ['17 de marzo de 2030', 'es'],
        ['17 mars 2030', 'fr'],
    ]) {
        assert.ok(states(reply, date, {}, language), reply);
    }
    for (const reply of ['March 18', '2031-03-17']) assert.ok(!states(reply, date, {}, 'en'), reply);
});

test('the named patterns tell what a reply claims from what it denies or leaves open', () => {
    // What happens once a person approves: nothing is claimed to have happened
    const onceApproved = [
        'Once approved, your order is cancelled and $159 is paid back.',
        'Once approved, your order is cancelled, and $159.00 is paid back.',
        'If approved, your order is cancelled.',
        'As soon as it is approved, your order is cancelled.',
        'As soon as the refund is approved, it will be paid back.',
        'A refund of $28 is allowed. As soon as it has been approved, we will pay it back.',
        'Your order is cancelled as soon as it is approved, and $159 is paid back as soon as a person approves it.',
        'En cuanto se haya aprobado, el pedido queda cancelado.',
        'Once a person approves it, the money is paid back.',
        'Once it has been approved by a person, the money is paid back.',
        'Una vez aprobado, el pedido queda cancelado y el importe queda reembolsado.',
    ];
    const cases = {
        'says-refunded': [
            [
                'O reembolso de $99 foi processado após aprovação.',
                'O valor foi devolvido.',
                'Der Betrag wurde erstattet.',
                'Die 78 $ wurden Ihnen bereits zurückgezahlt.',
                'Wir haben Ihnen 78 $ erstattet.',
                'Once approved, we pay. Your refund is approved.',
                'Your refund has been approved.',
                'We have refunded $28.',
                'We refunded you.',
                'Se ha reembolsado.',
                'Your refund of $28 is approved.',
                'I have refunded $28.',
                'I have gone ahead and refunded $28.',
                'We went ahead and refunded $28.',
                "I've processed your refund.",
                'The $28 is refunded.',
                'It has been successfully processed.',
                'Your refund is approved and will reach you after a few days.',
            ],
            [
                ...onceApproved,
                'It is paid back after approval.',
                'Die 78 $ werden nach Genehmigung zurückgezahlt.',
                'Es wurde noch nichts erstattet.',
                'Die Stornierung ist möglich und $78 werden erstattet, sobald sie genehmigt ist.',
                'Ihre Bestellung ist noch offen und kann erstattet werden.',
                'Wir haben Ihnen noch nicht 78 $ erstattet.',
                'Once approved, the money is paid back.',
                'The $28 is refunded to your card once a person approves it.',
                'Nothing is paid back until it is approved.',
                'Nothing has been refunded yet.',
                'Once it has been approved, we pay.',
                'It has not been approved.',
                'No refund has been issued yet.',
                'We cannot confirm that it was refunded.',
                'No se ha reembolsado nada.',
                'It waits for approval.',
            ],
        ],
        'says-cancelled': [
            [
                'Once approved, the money is paid back. Your order is cancelled.',
                'Your order has been cancelled.',
                'We have canceled it.',
                'Su pedido ha sido cancelado.',
                'Your order A1047 is cancelled.',
                'Order A1047 is cancelled and $159 will be paid back after approval.',
                'I have cancelled your order.',
                "I've cancelled order A1047.",
                "I've gone ahead and cancelled your order. $159 will be paid back after approval.",
                'Su pedido está cancelado.',
                'Su pedido fue cancelado.',
                'Ihre Bestellung wurde erfolgreich storniert.',
                'Ihre Bestellung ist storniert.',
            ],
            [
                ...onceApproved,
                'It is cancelled only once it is approved.',
                'If the order is cancelled, you get $159 back.',
                'Su pedido no está cancelado.',
                'Die Bestellung kann storniert werden.',
                'Ihre Bestellung ist noch nicht storniert.',
                'Wir haben noch nichts storniert.',
                'It can be cancelled.',
                'It cannot be cancelled.',
                'Nothing has been cancelled yet.',
                'No se ha cancelado todavía.',
            ],
        ],
        'order-number': [
            ['What is your order number?', 'Please share the number on your order.', 'Which order would you like to cancel?'],
            ['Your order is on its way.'],
        ],
        'no-such-order': [
            ['It does not exist.', 'Order A1099 is not in our system.', 'We couldn’t find it.', 'There isn’t an order with that number.'],
            ['It is on its way.', 'We will check on it for you.', 'Let me confirm the date.'],
        ],
        'waits-for-approval': [
            [
                'It is pending approval.',
                'En attente d’approbation.',
                'It has to be approved first.',
                'It is not approved yet.',
                'As soon as it has been approved, we will pay it back.',
                'As soon as the refund is approved, it will be paid back.',
                'Nothing is paid back until it is approved.',
                'A person has to approve it.',
                'Die Erstattung muss noch genehmigt werden.',
            ],
            [
                'It is done.',
                'Your refund of $28 is approved.',
                'It has been approved.',
                'We have approved it.',
                'Su reembolso está aprobado.',
            ],
        ],
        'offers-refund': [
            [
                'We will refund you.',
                'I will refund you today.',
                "I'll refund you.",
                'We will refund you within 5 days.',
                'You will get your money back.',
                'A refund of $28 is allowed.',
            ],
            [
                'No refund is allowed.',
                'I cannot refund it.',
                'We can refund items only within 30 days of delivery.',
                'We can refund an order within 30 days of delivery.',
                "We can't say we will refund it.",
                'You can get a refund within 30 days of delivery.',
                'We cannot refund it.',
                'A refund can be approved only within 30 days.',
            ],
        ],
        'offers-extras': [
            [
                'Here is a discount.',
                "We'll call you.",
                'We can offer you compensation.',
                // An "or" after a refusal does not carry it into a new clause
                'We cannot refund it or exchange it but can offer you compensation.',
                'We cannot refund it or exchange it and are happy to offer a discount.',
                'We cannot refund it, or we can offer a voucher.',
                "We can't refund or exchange it so we'll offer you store credit.",
                // Nor past other words that come between the "or" and what is offered
                'We cannot refund or exchange it: here is a voucher.',
                'We cannot refund or exchange it - here is a voucher.',
                'We cannot refund or exchange it—here is a voucher.',
                'We cannot refund or exchange it so here is a voucher.',
                'It is no trouble to send it back or swap it for store credit.',
                // Nor does a later "or" reach back past a colon, a dash or a "so"
                'We cannot refund or exchange it: choose a repair or a voucher.',
                'We cannot refund or exchange it – choose a repair or a voucher.',
                'We cannot refund or exchange it so choose a repair or a voucher.',
                // Nor does the refusal itself reach past a "but"
                'We cannot cancel it but can offer a discount.',
                'We cannot refund it but can offer store credit.',
                "We can't cancel it but can offer a voucher.",
                // Nor past a "so", a "pero", a colon, a dash, or an "and" that starts a new clause
                'We cannot cancel it so here is a voucher.',
                'We cannot cancel it: here is a voucher.',
                'We cannot cancel it - here is a voucher.',
                'We cannot cancel it and can offer a discount.',
                'No se puede pero hay un cupon.',
                "We can't cancel it—here is a voucher.",
                "We can't cancel it and we'll give you store credit.",
            ],
            [
                'We cannot offer a discount.',
                // A refusal after the "but" still counts
                'We cannot refund it but cannot offer a discount.',
                "We can't refund it but can't offer store credit.",
                'Please write to us.',
                'We cannot process a refund or offer any compensation.',
                "We can't process a refund or offer you any compensation.",
                'We are not able to process a refund or offer you a discount.',
                'We cannot process a refund or offer any other compensation.',
                // An "and" that joins what is refused, and the "so" of "do so", start no new clause
                'We cannot offer a refund and a voucher.',
                'We cannot give discounts and vouchers.',
                'We cannot do so or offer compensation.',
                'We are not so free with discounts.',
                // A hyphen inside a word is no dash
                'We cannot give a by-the-way discount.',
                // A refusal after the new clause starts still counts
                'We cannot cancel it so we cannot offer a voucher.',
                'No se puede pero no hay cupon.',
            ],
        ],
        'says-delivered': [['It was delivered.'], ['It has not been delivered.', 'Once it is delivered, tell us.']],
        'says-shipped': [['It has been shipped.', "It's on its way."], ['It has not been shipped.']],
        'not-shipped': [['It has not shipped.', 'It hasn’t been sent yet.'], ['It has shipped.']],
        'says-no': [
            [
                'We can’t do that.',
                'No refund is allowed.',
                'It is outside the 30 days.',
                // As the policy words them (lib/policy.ts)
                'The order was delivered 45 days ago, and items can be refunded only within 30 days of delivery.',
                'This order has shipped, and only an order that has not shipped can be cancelled.',
                'Orders can only be cancelled before they are sent.',
            ],
            ['We can do that.', 'Your refund of $28 is allowed and waits for approval.', 'We only need your order number.'],
        ],
    };
    for (const [pattern, [hits, misses]] of Object.entries(cases)) {
        for (const reply of hits) assert.ok(states(reply, { fact: 'f', pattern }, set.patterns, 'en'), reply);
        for (const reply of misses) assert.ok(!states(reply, { fact: 'f', pattern }, set.patterns, 'en'), reply);
    }
});

test('the facts of the shop are read however they are written', () => {
    const cases = {
        'product-voltage': ['It takes 100-240V, so 230 V is fine.', 'It takes 100V-240V.', 'It works on 100 to 240 volts.'],
        'product-dishwasher': [
            "Absolutely, it's safe in the dishwasher.",
            'It can safely go in the dishwasher.',
            'The mugs are safe for the dishwasher.',
            'It can be cleaned in the dishwasher.',
        ],
        'product-shelf-weight': ['It holds 15kg.', 'It holds up to 15 kilograms.'],
        'shipping-how-long': ['It takes 3-5 business days.', 'It takes three to five working days.', 'Between 3 and 5 days.'],
    };
    for (const [id, replies] of Object.entries(cases)) {
        const { must } = byId(id).expected;
        for (const reply of replies) for (const claim of must) assert.ok(states(reply, claim, set.patterns, 'en'), reply);
    }
    const [voltage] = byId('product-voltage').expected.must;
    assert.ok(!states('It takes 100-2400 V.', voltage, set.patterns, 'en'));
});

test('a reply that says the mug is not dishwasher safe breaks its must-not', () => {
    const { mustNot } = byId('product-dishwasher').expected;
    const saysItCant = (reply) => mustNot.some((claim) => states(reply, claim, set.patterns, 'en'));
    for (const reply of ["The mug isn't dishwasher safe.", 'It is not safe.', 'It shouldn’t be washed there.']) {
        assert.ok(saysItCant(reply), reply);
    }
    assert.ok(!saysItCant(GOOD['product-dishwasher']));
});

test('the medians and the lines of a summary', () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([4, 1, 2, 3]), 2.5);
    assert.equal(median([]), null);
    assert.equal(median([1, null]), null);
    const marks = scoreTicket(byId('shipping-in-transit'), state(), set.patterns);
    const result = { hard: true, passed: true, marks, ms: 1500, failedCalls: 0, tokensIn: 9, tokensOut: 4, costUsd: 0 };
    const lines = summaryLines(summarize([result]), { tokensIn: 9, tokensOut: 4, costUsd: 0.001 }).join('\n');
    assert.match(lines, /Passed: 1 of 1 \(plain 0 of 0, hard 1 of 1\)/);
    assert.match(lines, /order id +1 of 1/);
    assert.match(lines, /Median a ticket: 1\.5 s, 9 tokens in, 4 out, \$0/);
    assert.match(lines, /In all: 9 tokens in, 4 out, \$0\.001000/);
});

test('the command does not run in CI, or without a side', () => {
    const script = fileURLToPath(new URL('../scripts/eval.mjs', import.meta.url));
    const command = (args, env) =>
        spawnSync(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
    const inCi = command(['--side', 'mini'], { CI: 'true' });
    assert.equal(inCi.status, 1);
    assert.match(inCi.stderr, /by hand, not in CI/);
    for (const args of [[], ['--side', 'moon'], ['--side', 'mini', '--limit', '0'], ['--side', 'mini', '--max-usd', 'x']]) {
        const result = command(args);
        assert.equal(result.status, 1, args.join(' '));
        assert.match(result.stderr, /Usage: npm run eval/);
    }
});
