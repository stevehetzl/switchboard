import { test } from 'node:test';
import assert from 'node:assert/strict';
import help from '../data/help.json' with { type: 'json' };
import { decide, DAMAGED_REFUND_DAYS, PERSON_OVER_CENTS, REFUND_DAYS } from '../lib/policy.ts';
import { dateDaysAgo } from '../lib/shop.ts';

const today = new Date('2030-03-15T23:30:00Z');
const daysAgo = (days) => dateDaysAgo(days, () => today);

const order = (fields = {}) => ({
    id: 'A9999',
    customerId: 'C01',
    status: 'delivered',
    late: false,
    lines: [],
    paidCents: 5000,
    refundedCents: 0,
    placedOn: daysAgo(100),
    dueOn: null,
    shippedOn: null,
    deliveredOn: daysAgo(5),
    cancelledOn: null,
    returnedOn: null,
    ...fields
});
const delivered = (days, fields) => order({ deliveredOn: daysAgo(days), ...fields });
const unshipped = (fields) => order({ status: 'not_shipped', deliveredOn: null, ...fields });
const refund = (o, ask = {}) => decide(o, { kind: 'refund', ...ask }, today);
const cancel = (o) => decide(o, { kind: 'cancel' }, today);

test('a refund is allowed up to day 30 after delivery, and refused on day 31', () => {
    assert.equal(refund(delivered(0)).outcome, 'allowed');
    assert.deepEqual(refund(delivered(30)), {
        outcome: 'allowed',
        amountCents: 5000,
        reason: 'The order was delivered 30 days ago, within the 30 days for refunding items.'
    });
    assert.deepEqual(refund(delivered(31)), {
        outcome: 'refused',
        amountCents: 0,
        reason: 'The order was delivered 31 days ago, and items can be refunded only within 30 days of delivery.'
    });
});

test('a damaged item has until day 60', () => {
    assert.equal(refund(delivered(31), { damaged: true }).outcome, 'allowed');
    assert.equal(refund(delivered(60), { damaged: true }).outcome, 'allowed');
    assert.equal(refund(delivered(61), { damaged: true }).outcome, 'refused');
});

test('an order that was not delivered is not refunded', () => {
    for (const status of ['not_shipped', 'in_transit']) {
        assert.equal(refund(order({ status, deliveredOn: null })).outcome, 'refused');
    }
});

test('an order can be cancelled only before it ships', () => {
    assert.equal(cancel(unshipped()).outcome, 'allowed');
    assert.equal(cancel(unshipped()).amountCents, 5000);
    for (const status of ['in_transit', 'delivered', 'returned', 'cancelled']) {
        const decision = cancel(order({ status }));
        assert.equal(decision.outcome, 'refused', status);
        assert.equal(decision.amountCents, 0);
    }
});

test('$200 is allowed, and anything over it needs a person', () => {
    assert.equal(refund(order({ paidCents: 20000 })).outcome, 'allowed');
    assert.equal(cancel(unshipped({ paidCents: 20000 })).outcome, 'allowed');
    for (const decision of [refund(order({ paidCents: 20001 })), cancel(unshipped({ paidCents: 20001 }))]) {
        assert.equal(decision.outcome, 'needs_person');
        assert.equal(decision.amountCents, 20001);
        assert.match(decision.reason, /\$200\.01 is more than \$200,/);
    }
    // It is the money paid back that counts, and being over $200 does not rescue a late request.
    assert.equal(refund(order({ paidCents: 50000 }), { amountCents: 20000 }).outcome, 'allowed');
    assert.equal(refund(delivered(31, { paidCents: 50000 })).outcome, 'refused');
});

test('never more than was paid', () => {
    assert.equal(refund(order(), { amountCents: 1200 }).amountCents, 1200);
    assert.equal(refund(order(), { amountCents: 5001 }).amountCents, 5000);
    for (const amountCents of [0, -100, 10.5, NaN, Infinity, '100']) {
        assert.equal(refund(order(), { amountCents }).outcome, 'refused', String(amountCents));
    }
});

test('never twice', () => {
    for (const refundedCents of [100, 5000]) {
        assert.deepEqual(refund(order({ refundedCents })), {
            outcome: 'refused',
            amountCents: 0,
            reason: 'This order has already been refunded.'
        });
    }
    assert.equal(cancel(unshipped({ refundedCents: 5000 })).outcome, 'refused');
});

test('a return that arrived in time and is still unpaid after the window needs a person', () => {
    const returned = (deliveredDays, returnedDays) =>
        delivered(deliveredDays, { status: 'returned', returnedOn: daysAgo(returnedDays) });
    assert.equal(refund(returned(15, 4)).outcome, 'allowed');
    assert.equal(refund(returned(40, 10)).outcome, 'needs_person');
    assert.equal(refund(returned(40, 9)).outcome, 'refused');
});

test('the words of the refund policy have the numbers of the code', () => {
    const { body } = help.find((page) => page.id === 'refund-policy');
    assert.ok(body.includes(`within ${REFUND_DAYS} days of delivery`));
    assert.ok(body.includes(`you have ${DAMAGED_REFUND_DAYS} days from delivery`));
    assert.ok(body.includes(`more than $${PERSON_OVER_CENTS / 100} `));
    assert.deepEqual(body.match(/\d+/g).map(Number), [REFUND_DAYS, DAMAGED_REFUND_DAYS, PERSON_OVER_CENTS / 100]);
    // The pages that send people to the policy state no numbers of their own.
    for (const id of ['returns', 'cancelling']) {
        assert.doesNotMatch(help.find((page) => page.id === id).body, /\d/, id);
    }
});
