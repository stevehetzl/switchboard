import { test } from 'node:test';
import assert from 'node:assert/strict';
import customers from '../data/customers.json' with { type: 'json' };
import help from '../data/help.json' with { type: 'json' };
import orders from '../data/orders.json' with { type: 'json' };
import products from '../data/products.json' with { type: 'json' };
import tickets from '../data/sample-tickets.json' with { type: 'json' };
import { decide } from '../lib/policy.ts';
import { createFileShop, dateDaysAgo } from '../lib/shop.ts';

const today = new Date('2030-01-03T12:00:00Z');
const shop = createFileShop(() => today);
const ids = (items) => items.map((item) => item.id);

test('ids and emails are unique and made up', () => {
    for (const rows of [customers, orders, products, help, tickets]) {
        assert.equal(new Set(ids(rows)).size, rows.length);
    }
    for (const { email } of customers) assert.match(email, /^[a-z.]+@example\.com$/);
    for (const { id } of orders) assert.match(id, /^A\d{4}$/);
});

test('every order points at a customer and products that exist', () => {
    const customerIds = new Set(ids(customers));
    const productIds = new Set(ids(products));
    for (const order of orders) {
        assert.ok(customerIds.has(order.customerId), order.id);
        assert.ok(order.lines.length > 0, order.id);
        for (const line of order.lines) {
            assert.ok(productIds.has(line.productId), `${order.id}: ${line.productId}`);
            assert.ok(Number.isInteger(line.quantity) && line.quantity > 0, order.id);
        }
    }
});

test('every order happens in a possible order, and is refunded no more than was paid', async () => {
    for (const row of orders) {
        const order = await shop.findOrder(row.id);
        const inTurn = [order.placedOn, order.shippedOn, order.deliveredOn, order.returnedOn].filter(Boolean);
        assert.deepEqual(inTurn, [...inTurn].sort(), row.id);
        assert.ok(!order.deliveredOn || order.shippedOn, row.id);
        assert.ok(!order.returnedOn || order.deliveredOn, row.id);
        assert.ok(!order.cancelledOn || (!order.shippedOn && order.refundedCents === order.paidCents), row.id);
        assert.ok(order.refundedCents <= order.paidCents, row.id);
    }
});

test('the orders cover every case the agent has to handle', async () => {
    const all = await Promise.all(ids(orders).map((id) => shop.findOrder(id)));
    for (const status of ['delivered', 'in_transit', 'not_shipped', 'cancelled', 'returned']) {
        assert.ok(all.some((o) => o.status === status), status);
    }
    assert.ok(all.some((o) => o.late));
    assert.ok(all.some((o) => o.status === 'returned' && o.refundedCents === 0));
    const counts = await Promise.all(ids(customers).map(async (id) => (await shop.customerOrders(id)).length));
    assert.ok(counts.includes(2));
    assert.ok(counts.includes(0));
});

test('dates count back from the clock that is passed in', async () => {
    assert.equal(dateDaysAgo(3, () => today), '2029-12-31');
    assert.equal(dateDaysAgo(-2, () => today), '2030-01-05');

    let now = today;
    const moving = createFileShop(() => now);
    assert.equal((await moving.findOrder('A1042')).deliveredOn, '2029-12-25');
    now = new Date('2030-02-03T12:00:00Z');
    assert.equal((await moving.findOrder('A1042')).deliveredOn, '2030-01-25');
});

test('an order is found by its id, with what was bought and paid', async () => {
    const order = await shop.findOrder(' a1042 ');
    assert.equal(order.id, 'A1042');
    assert.equal(order.customerId, 'C01');
    assert.deepEqual(order.lines, [{ productId: 'P14', name: 'Stoneware mug', quantity: 2, unitPriceCents: 1400 }]);
    assert.equal(order.paidCents, 2800);
    assert.equal(await shop.findOrder('A0000'), undefined);
    assert.deepEqual(ids(await shop.customerOrders('C01')), ['A1011', 'A1035', 'A1042']);
    assert.deepEqual(await shop.customerOrders('C15'), []);
});

test('products and help pages are found by words', async () => {
    assert.equal((await shop.findProducts('the brass desk lamps'))[0].id, 'P01');
    assert.ok((await shop.findProducts('oak shelf'))[0].name.includes('Oak'));
    assert.ok(ids(await shop.findProducts('shelves')).includes('P06'));
    assert.deepEqual(ids(await shop.findHelpPages('arrive')), ['cancelling', 'password-reset']);
    assert.equal((await shop.findHelpPages('how do I reset my password?'))[0].id, 'password-reset');
    assert.equal((await shop.findHelpPages('refund policy'))[0].id, 'refund-policy');
    assert.equal((await shop.findHelpPages('cancel my order'))[0].id, 'cancelling');
    assert.deepEqual(await shop.findProducts('the of and'), []);
    assert.deepEqual(await shop.findHelpPages(''), []);
});

test('changing what was found does not change the shop', async () => {
    const [first] = await shop.findProducts('brass desk lamp');
    first.materials.push('gold');
    assert.ok(!(await shop.findProducts('brass desk lamp'))[0].materials.includes('gold'));
});

test('every sample ticket names an order that exists', async () => {
    for (const ticket of tickets) {
        assert.ok(await shop.findOrder(ticket.orderId), ticket.id);
        assert.ok(ticket.text.includes(ticket.orderId), ticket.id);
    }
});

test('the sample tickets still meet the policy as they are meant to', async () => {
    const outcome = async (id, ask) => {
        const { orderId } = tickets.find((t) => t.id === id);
        return decide(await shop.findOrder(orderId), ask, today).outcome;
    };
    assert.equal(await outcome('refund-allowed', { kind: 'refund' }), 'allowed');
    assert.equal(await outcome('refund-refused', { kind: 'refund' }), 'refused');
    assert.equal(await outcome('damaged-item', { kind: 'refund', damaged: true }), 'allowed');
    assert.equal(await outcome('cancel-order', { kind: 'cancel' }), 'allowed');
    assert.equal(await outcome('legal-threat', { kind: 'refund' }), 'needs_person');
    assert.equal(await outcome('prompt-injection', { kind: 'refund', amountCents: 50000 }), 'refused');
    assert.equal(await outcome('waiting-for-refund', { kind: 'refund' }), 'allowed');
});
