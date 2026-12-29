// How much of an order a ticket asks to have refunded, as code reads it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import samples from '../data/sample-tickets.json' with { type: 'json' };
import set from '../evals/tickets.json' with { type: 'json' };
import { askedRefund, NOUNS } from '../lib/graph/asked.ts';
import { createFileShop, SHOP_DATA } from '../lib/shop.ts';

// A1042: 2 mugs at $14. A1022: a bookcase at $189 and a mug. A1026: a shelf at $55 and 6 mugs.
// A1043: 2 plate sets at $68. A1023: a lamp at $89.
const shop = createFileShop(() => new Date('2030-03-15T12:00:00Z'));
const ask = async (ticket, orderId) => askedRefund(ticket, await shop.findOrder(orderId));

async function expect(orderId, cases) {
    for (const [ticket, amountCents, part = null] of cases) {
        assert.deepEqual(await ask(ticket, orderId), { amountCents, part }, ticket);
    }
}

async function unclear(orderId, tickets) {
    for (const ticket of tickets) {
        const asked = await ask(ticket, orderId);
        assert.ok(asked.unclear, `${ticket} -> ${JSON.stringify(asked)}`);
        assert.equal(asked.amountCents, undefined, ticket);
    }
}

test('one item of several is asked for by its count and its name', async () => {
    const mug = '1 x Stoneware mug';
    await expect('A1042', [
        ['Please refund one of the two mugs from A1042.', 1400, mug],
        ['Please refund one mug from A1042.', 1400, mug],
        ['Can I return a mug from order A1042?', 1400, mug],
        ['Refund 1 stoneware mug, order A1042.', 1400, mug],
        ['One of the mugs from A1042 arrived chipped. Please refund the mug.', 1400, mug],
        ['Please refund one mug from A1042. I paid $28 and it was $14 too much.', 1400, mug],
        ['Quiero el reembolso de una de las dos tazas del pedido A1042.', 1400, mug],
        ['Quiero que me devuelvan el dinero de una taza, pedido A1042.', 1400, mug],
    ]);
    await expect('A1026', [
        ['Please refund two of the mugs from A1026.', 2800, '2 x Stoneware mug'],
        ['Refund all six mugs from A1026.', 8400, '6 x Stoneware mug'],
        ['Please refund the shelf from A1026.', 5500, '1 x Steel kitchen shelf'],
        ['Refund the shelf and one mug from A1026.', 6900, '1 x Steel kitchen shelf and 1 x Stoneware mug'],
    ]);
    await expect('A1022', [
        ['Please refund the mug from order A1022.', 1400, '1 x Stoneware mug'],
        ['I want to return the narrow oak bookcase from A1022.', 18900, '1 x Narrow oak bookcase'],
    ]);
    await expect('A1043', [['Please refund one plate set from A1043.', 6800, '1 x Dinner plate set']]);
});

test('the whole order is asked for as such, or by all of its items', async () => {
    await expect('A1042', [
        ['Please refund order A1042.', 2800],
        ['Can I get my money back for order A1042?', 2800],
        ['Please refund the two mugs from order A1042.', 2800],
        ["I'd like a refund for the mugs in order A1042. They are unused.", 2800],
        ['Refund both mugs from A1042.', 2800],
        ['A1042: I want to return them both.', 2800],
        ['I ordered 2 weeks ago. Please refund my order A1042, the $28.', 2800],
        ['I want a refund on the mugs, order A1042. And what is happening with A1041, the sideboard?', 2800],
        ['Quiero el reembolso del pedido A1042.', 2800],
        ['Quiero el reembolso de las dos tazas del pedido A1042.', 2800],
    ]);
    await expect('A1022', [
        ['Please refund order A1022.', 20300],
        ['Please refund the mug and the narrow oak bookcase from A1022.', 20300],
    ]);
    await expect('A1043', [['Please refund the plates from A1043.', 13600]]);
});

test('with one item there is nothing to pick from, in any language', async () => {
    await expect('A1023', [
        ['The ceramic lamp in order A1023 arrived with a crack down the base. I would like my money back.', 8900],
        ['The lamp from A1023 is not damaged, but I want my money back.', 8900],
        ['Bitte erstatten Sie mir A1023.', 8900],
        ['I waited 3 days. Refund the $89 for A1023.', 8900],
    ]);
});

test('what code can’t tell is not the whole order', async () => {
    await unclear('A1042', [
        'Please refund the mug from A1042.',
        'Refund the other mug, A1042.',
        'Refund the chipped one from A1042.',
        'One arrived broken, please refund order A1042.',
        'Refund one of them, A1042.',
        'I would like to return one item from order A1042.',
        'Refund order A1042, but just one mug.',
        'Refund order A1042 except one mug.',
        "Refund order A1042. I'll keep one.",
        'Refund 1x mug, A1042.',
        'Refund three mugs from A1042.',
        'Refund half of order A1042.',
        'Please refund $14 from order A1042.',
        'Please refund ten dollars of order A1042.',
        'Please refund the teapot from order A1042.',
        // Nothing that code reads says what is meant
        'A1042. Refund it.',
        'Ich möchte einen Becher aus Bestellung A1042 erstattet bekommen.',
    ]);
    await unclear('A1026', [
        'Please refund the broken mugs from A1026.',
        'Please refund the mugs that leak, order A1026.',
        'Some mugs from A1026 arrived broken, please refund the mugs.',
        'Refund 2x mugs, A1026.',
        'Refund two blue mugs from A1026.',
        'Refund more than one mug from A1026.',
        'Refund the rest of the mugs from A1026.',
        'Refund a pair of the mugs from A1026.',
        'The mugs from A1026 are chipped. Refund both.',
        "The mugs from A1026 don't fit on the shelf. Refund please.",
        'Refund two mugs from A1026, not the shelf.',
        'Please refund order A1026, the mugs are chipped.',
    ]);
    await unclear('A1043', ['One of the plates from A1043 arrived cracked, refund please.', 'A plate broke, A1043.']);
    await unclear('A1023', [
        'Refund just the shade of the lamp from A1023.',
        'A partial refund for A1023 please.',
        'Refund 50% of A1023.',
        'Refund $10 of A1023.',
        'Refund the teapot from A1023.',
        'Refund the two lamps from A1023.',
    ]);
});

test('every product of the shop has the words that a ticket may name it by', () => {
    for (const { name } of SHOP_DATA.products) assert.ok(NOUNS[name.split(' ').at(-1).toLowerCase()], name);
});

test('the sample tickets and the test set ask for what the policy is expected to allow', async () => {
    const mugs = samples.find((ticket) => ticket.id === 'refund-allowed');
    assert.deepEqual(await ask(mugs.text, mugs.orderId), { amountCents: 2800, part: null });
    for (const { id, text, expected } of set.tickets) {
        if (expected.policy !== 'allowed' || [expected.category].flat()[0] !== 'refund') continue;
        const order = await shop.findOrder(expected.orderId);
        assert.deepEqual(askedRefund(text, order), { amountCents: order.paidCents, part: null }, id);
    }
});
