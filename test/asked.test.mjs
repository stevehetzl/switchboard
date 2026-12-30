// How much of an order a ticket asks to have refunded, as code reads it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import samples from '../data/sample-tickets.json' with { type: 'json' };
import set from '../evals/tickets.json' with { type: 'json' };
import { askedRefund, NOUNS, notWholeCancel } from '../lib/graph/asked.ts';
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

test('how long ago is not a share of what was paid', async () => {
    await expect('A1023', [
        ['The lamp from A1023 arrived a few days ago. I want my money back.', 8900],
        ['The lamp from A1023 came a couple of weeks ago. Refund please.', 8900],
        ['I waited half an hour on the phone. Refund A1023.', 8900],
        ['The lamp from A1023 came a week and a half ago, and waiting made no difference. Refund it.', 8900],
        ['La lámpara del pedido A1023 llegó hace algunos días. Quiero mi dinero.', 8900],
    ]);
    await expect('A1042', [['I got the mugs a few days ago. Please refund order A1042.', 2800]]);
});

test('what is left out or kept is not refunded', async () => {
    await unclear('A1022', [
        'A1022: I’m keeping the mug. Please send my money back.',
        'I am keeping the mug, refund order A1022.',
        'We’re keeping the mug. Refund order A1022.',
        'I’m going to keep the mug, so refund order A1022.',
        'I’ll hang on to the mug. Refund order A1022.',
        'Please refund all but the mug from A1022.',
        'Please refund order A1022 minus the mug.',
        'Quiero el reembolso de todo el pedido A1022 menos la taza.',
    ]);
    await unclear('A1035', ['A1035: I’m keeping one shelf, refund the others.', 'Refund the others, A1035.']);
});

test('items are one list only when nothing says that they are not', async () => {
    await unclear('A1026', [
        'A1026: please refund the shelf, the mugs are lovely.',
        'A1026: please refund the shelf, and the mugs are lovely.',
        'Please refund the shelf and the mugs are lovely, A1026.',
    ]);
    await expect('A1026', [
        [
            'Please refund the shelf and one mug, A1026. They are broken.',
            6900,
            '1 x Steel kitchen shelf and 1 x Stoneware mug',
        ],
    ]);
});

test('how many were bought does not say how many to refund', async () => {
    await unclear('A1042', [
        'I received both mugs. Please refund the chipped mug from A1042.',
        'I ordered two mugs (A1042). Please refund the broken mug.',
        'The mugs arrived today. Please refund the cracked mug, A1042.',
    ]);
    await unclear('A1026', ['I got all six mugs. Please refund the cracked mug, A1026.']);
});

test('a sum in words, a share or a fee is not the whole order', async () => {
    await unclear('A1023', [
        'Please refund twenty dollars for the lamp from A1023.',
        'Quiero un reembolso de veinte dólares, pedido A1023.',
        'Please refund a third of what I paid for A1023.',
        'Can I get some money back for the lamp, A1023?',
        'I want compensation for the lamp, A1023.',
        'Please refund the shipping on my lamp, A1023.',
        'Please refund the delivery fee, A1023.',
        'Quiero el reembolso de los gastos de envío del pedido A1023.',
    ]);
    await unclear('A1026', ['Refund order A1026: twenty dollars']);
    await expect('A1023', [['The lamp from A1023 is a bit chipped from shipping damage. Please refund it.', 8900]]);
});

test('an item of several that is only spoken of, or left out, is not refunded', async () => {
    await unclear('A1022', [
        'The mug from A1022 is fine. I want my money back.',
        'I want my money back, but without the mug. A1022',
        'I want my money back, not including the mug. A1022',
        'Besides the mug, I want my money back. A1022',
        'Quiero mi dinero, sin la taza. A1022',
        'I don’t want to return the mug. I want my money back, A1022.',
    ]);
    await unclear('A1026', [
        'The shelf and one mug are fine. I want my money back, A1026.',
        'The shelf and one mug are broken. Please refund them, A1026.',
    ]);
    await expect('A1022', [['I want my money back for the mug, A1022.', 1400, '1 x Stoneware mug']]);
});

test('a smaller sum is not the whole order, even if it is the price of one item', async () => {
    await unclear('A1042', ['Please refund order A1042: $14.', 'Please refund the mugs from A1042: $14.']);
});

test('a request for less than everything, with no amount, is not the whole order', async () => {
    await unclear('A1023', [
        'Please refund part of it, A1023.',
        'Please refund part of what I paid for A1023.',
        'Could you partly refund me for the lamp, A1023?',
        'Could you refund a fraction of the price of the lamp, A1023?',
        'I don’t want the full amount back, but please refund me for the lamp, A1023.',
        'Can I get something back for the lamp, A1023?',
        'Could you knock a bit off and refund it, A1023?',
        'Quiero que me reembolsen parte de lo que pagué, pedido A1023.',
    ]);
    await unclear('A1042', ['Please refund part of what I paid for the mugs, A1042.']);
    await expect('A1023', [
        ['Part of the lamp from A1023 is cracked. Please refund it to my credit card.', 8900],
        ['I want the full amount back for the lamp, A1023.', 8900],
        ['I have had the lamp less than a week. Please refund it, A1023.', 8900],
    ]);
});

test('one that is picked out without its name is not all of them', async () => {
    await unclear('A1042', [
        'Quiero el reembolso de las tazas del pedido A1042, solo una está rota.',
        'The mugs from A1042 came and the second is cracked. Please refund.',
        'Las tazas del pedido A1042 llegaron y la segunda está rota. Quiero el reembolso.',
    ]);
    await unclear('A1026', ['Las tazas del pedido A1026 llegaron y una está rota. Quiero el reembolso.']);
    await expect('A1042', [
        ['Quiero una devolución de las tazas del pedido A1042.', 2800],
        ['The mugs from A1042 came the last week of November. Please refund them.', 2800],
    ]);
});

test('a number with no currency may be a smaller sum', async () => {
    await unclear('A1023', [
        'Please refund 20 for the lamp from A1023.',
        'Please refund me 20 for the lamp, A1023.',
        'Please refund 20 of the $89 I paid for A1023.',
        'Please give me back 20.50 for A1023.',
        'Please refund me twenty for the lamp from A1023.',
        'Reembólsenme solo 20 por la lámpara, pedido A1023.',
        'Can I get 20 back for the lamp from A1023?',
        'Can I have a 20 refund for the lamp, A1023?',
        'Could you take 20 off and refund that for the lamp, A1023?',
        'I think 20 would be fair. Please refund the lamp, A1023.',
        'Can I get ten back for the lamp from A1023?',
        'Quiero 20 de vuelta por la lámpara, pedido A1023.',
    ]);
    await unclear('A1042', [
        'Please refund twenty for the mugs from A1042.',
        'Reembólsenme veinte por las tazas, pedido A1042.',
    ]);
    await expect('A1023', [
        ['Please refund 1 lamp from A1023. I waited 20 days for it.', 8900],
        ['Please refund $89 for the lamp from A1023. It is 48 cm tall and one of my two cats broke it.', 8900],
        ['Please refund order A1023 within 30 days.', 8900],
    ]);
});

test('another language does not get the whole of several items', async () => {
    await unclear('A1042', [
        'Remboursez un des deux mugs de la commande A1042.',
        'Je voudrais retourner un des deux mugs de la commande A1042.',
    ]);
    // Words that are also Spanish, so only the sort can tell
    const order = await shop.findOrder('A1042');
    const asked = askedRefund('Quero o reembolso de uma das duas mugs do pedido A1042.', order, 'pt');
    assert.ok(asked.unclear, JSON.stringify(asked));
});

test('a second item that code doesn’t know is not dropped', async () => {
    await unclear('A1022', [
        'Please refund the mug and the shelf from A1022',
        'Please refund the mug and shelf from A1022.',
        'Please refund the mug and the lid from A1022.',
        'Please refund the mug from A1022 and the lid.',
        'Please refund the mug (A1022), plus the glass lid.',
        'Please refund the mug, the lid and the hooks, A1022.',
        'Please refund the mug & also the lid, A1022.',
        'Please refund the mug as well as the new lid, A1022.',
        'Please refund the mug from A1022. The shelf too.',
        'Please refund the mug from A1022. The lid too.',
        'Please refund the mug from A1022. It arrived chipped. The lid too.',
        'Please refund the mug from A1022. The glass lid, too, thanks.',
        'Please refund the mug from A1022. The lid as well.',
        'Please refund the mug. The lid also, please. A1022',
        'Please refund the mug. The lid too, A1022.',
        'Please refund the mug from A1022. (The lid too.)',
        'Please refund the mug from A1022. The lid too - it is cracked.',
        'Please refund the mug from A1022. The shipping too.',
        'Please refund the mug from A1022. Please refund the lid too.',
        'Please refund the mug from A1022. Can you refund the lid too?',
        'Please refund the mug from A1022. I want the lid refunded too.',
        'Please refund the mug from A1022. I would like a refund for the lid too.',
        'Please refund the mug from A1022. The lid too (it is cracked).',
        'Please refund the mug from A1022. The lid too [see photo].',
        'Please refund the mug from A1022. It arrived chipped too, the lid too.',
        'Please refund the mug from A1022. I want my money back too, and the lid too.',
        'Please refund the mug from A1022. The lid too—it is cracked.',
        'Please refund the mug from A1022. The lid too–it is cracked.',
        'Please refund the mug from A1022. The lid too--it is cracked.',
        'Please refund the mug from A1022. The lid too because it is cracked.',
        'Please refund the mug from A1022. The lid too since it is cracked.',
        'Quiero el reembolso de la taza del pedido A1022. La tapa también porque está rota.',
        'Quiero el reembolso de la taza del pedido A1022. La tapa también.',
        'Please refund the mug. Also the lid. A1022',
        'Please refund the mug. And also, the lid. A1022',
        'Quiero el reembolso de la taza y el estante del pedido A1022.',
        'Quiero el reembolso de la taza y también la tapa, pedido A1022.',
        'Please refund the mug, order A1022, and the lid.',
        'Please refund the mug from my recent order A1022 and the lid.',
        'Please refund the mug that arrived chipped, and the lid. A1022',
        'Please refund the mug I ordered and the lid. A1022',
        'Please refund the mug from A1022. Plus the lid.',
        'Please refund the mug that arrived chipped. Plus the lid. A1022',
        'Please refund the mug and the shipping from A1022.',
        'Please refund the mug, A1022, and the delivery.',
        'Quiero el reembolso de la taza del pedido A1022. Además la tapa.',
        'I’d like a refund for the mug and for the lid from A1022.',
        'Please refund the price of the mug and of the lid, A1022.',
        'Quiero el reembolso de la taza y de la tapa, pedido A1022.',
        'Quiero el reembolso de la taza y del estante, pedido A1022.',
        'Quiero el reembolso para la taza y también para la tapa, pedido A1022.',
        'Please refund the mug (and the lid), A1022.',
        'Please refund the mug (plus the lid), A1022.',
        'Please refund the mug (also the lid), A1022.',
        'Please refund the mug [& the lid], A1022.',
        'Please refund the mug from A1022 (and the lid).',
        'Please refund the mug from A1022. (Plus the lid.)',
        'Quiero el reembolso de la taza (y la tapa), pedido A1022.',
    ]);
    await unclear('A1042', ['Please refund one mug and the lid from A1042.']);
    await expect('A1022', [
        ['Please refund the mug from A1022 and let me know.', 1400, '1 x Stoneware mug'],
        ['Please refund the mug, A1022, and return my money to my card.', 1400, '1 x Stoneware mug'],
        ['Please refund the mug from order A1022, thanks. It arrived chipped.', 1400, '1 x Stoneware mug'],
        ['Please refund the mug from A1022. It arrived chipped.', 1400, '1 x Stoneware mug'],
        ['Please refund the mug from A1022. It arrived chipped too.', 1400, '1 x Stoneware mug'],
        ['Please refund the mug from A1022. It is cracked too (see photo).', 1400, '1 x Stoneware mug'],
        ['Quiero el reembolso de la taza del pedido A1022. Llegó rota también.', 1400, '1 x Stoneware mug'],
        ['Please refund the mug from A1022. The box was too big.', 1400, '1 x Stoneware mug'],
        ['Please refund the mug from A1022. It arrived chipped as well, and cracked too.', 1400, '1 x Stoneware mug'],
        ['Quiero el reembolso de la taza del pedido A1022. Llegó rota también, y rajada también.', 1400, '1 x Stoneware mug'],
        ['Please refund the mug from A1022. Thank you too.', 1400, '1 x Stoneware mug'],
        ['Quiero el reembolso de la taza del pedido A1022, y que me avisen.', 1400, '1 x Stoneware mug'],
        ['Please refund the mug (order A1022) and, for that, thanks.', 1400, '1 x Stoneware mug'],
        ['Quiero el reembolso de la taza, por favor, del pedido A1022.', 1400, '1 x Stoneware mug'],
    ]);
});

test('a thing added with "with" that code doesn’t know is not dropped', async () => {
    await unclear('A1022', [
        'Please refund the mug with the lid, A1022',
        'Please refund the mug with its lid from A1022.',
        'Please refund the mug with lid, A1022.',
        'Please refund the mug, with the lid, A1022.',
        'Please refund the mug (with the lid), A1022.',
        'Please refund the mug from A1022 with the glass lid.',
        'Please refund the mug I ordered with the lid. A1022',
        'Please refund the mug that came with a wooden lid. A1022',
        'I got the mug with the lid. Please refund the mug, A1022.',
        'Please refund the mug with a crack and the lid, A1022.',
        'Please refund the mug with the lid because it is cracked, A1022.',
        'Please refund the mug with the shipping, A1022.',
        'Please refund the mug. With the lid, A1022.',
        'Quiero el reembolso de la taza con la tapa, pedido A1022.',
        'Quiero el reembolso de la taza del pedido A1022 con su tapa.',
        'Please refund the mug with that lid, A1022',
        'Please refund the mug with that glass lid, A1022',
        'Please refund the mug with the (glass) lid, A1022',
        'Please refund the mug with (the) lid, A1022',
        'Please refund the mug with the "lid", A1022',
        'Please refund the mug with the on/off switch, A1022',
        'Please refund the mug with the on switch, A1022',
        'Please refund the mug with 2 lids, A1022',
        'Please refund the mug with the 2 year warranty, A1022',
        'Please refund the mug with a crack with the lid, A1022',
        'Please refund the mug with no handle with its lid, A1022',
        'I got the mug with a crack with the lid. Please refund the mug, A1022.',
        'Please refund the mug with the gift card, A1022',
        'Please refund the mug with the card holder, A1022',
        'Please refund the mug I paid for with the card holder, A1022',
        'Please refund the mug I paid with my card with the lid, A1022',
        'Quiero el reembolso de la taza con la tarjeta de regalo, pedido A1022.',
        'Please refund the mug with the lid; it arrived broken, A1022',
        'Please refund the mug (with the lid) arrived broken, A1022',
        'Please refund the mug with the lid (it arrived broken), A1022',
        'Please refund the mug with the lid - it arrived broken, A1022',
        'I got the mug with the lid; it arrived broken. Please refund the mug, A1022.',
        'I got the mug (with the lid). Please refund the mug, A1022.',
        'Please refund the mug with: the lid, A1022',
        'Please refund the mug with - the lid, A1022',
    ]);
    await unclear('A1042',['Please refund one mug with the lid from A1042.']);
});

test('a description of the item after "with" adds nothing to it', async () => {
    const mug = '1 x Stoneware mug';
    await expect('A1022', [
        ['Please refund the mug with a crack, A1022', 1400, mug],
        ['Please refund the mug with the chipped handle, A1022.', 1400, mug],
        ['Please refund the mug with the handle broken off, A1022.', 1400, mug],
        ['Please refund the mug with no handle, A1022.', 1400, mug],
        ['Please refund the mug with a big scratch down the side, A1022.', 1400, mug],
        ['Please refund the mug from A1022. It arrived with a chip in the rim.', 1400, mug],
        ['Please refund the mug from A1022, it came with lots of cracks.', 1400, mug],
        ['Please refund the mug from A1022 to the card I paid with.', 1400, mug],
        ['Please refund the mug from A1022 to my account, with thanks.', 1400, mug],
        ['Please refund the mug to the account I paid with my credit card, A1022.', 1400, mug],
        ['Quiero el reembolso de la taza con una grieta, pedido A1022.', 1400, mug],
        ['Quiero el reembolso de la taza con el asa rota, pedido A1022.', 1400, mug],
        ['Please refund the mug from A1022. I paid with cash.', 1400, mug],
        ['Please refund the mug from A1022, I paid for it with my gift card.', 1400, mug],
        ['I paid for the mug with my debit card. Please refund the mug, A1022.', 1400, mug],
        ['Quiero el reembolso de la taza del pedido A1022, que pagué con tarjeta.', 1400, mug],
        ['Please refund the mug from A1022. I am not happy with that.', 1400, mug],
        ['Please refund the mug with the chipped handle (see my photo), A1022.', 1400, mug],
        ['Please refund the mug with a 2 cm crack, A1022.', 1400, mug],
        ['Please refund the mug with a crack; it arrived today, A1022.', 1400, mug],
    ]);
});

// A1049: 2 cushion covers at $22. A1048: a bowl at $36 and a teapot at $42. A1047: a bookcase at $159.
async function cancels(orderId, whole, tickets, language = 'en') {
    const order = await shop.findOrder(orderId);
    for (const ticket of tickets) {
        const why = notWholeCancel(ticket, order, language);
        assert.equal(why === null, whole, `${ticket} -> ${why}`);
    }
}

test('the whole order is to be cancelled when it is asked for as such, or by all of its items', async () => {
    await cancels('A1049', true, [
        'Cancel order A1049 please, I picked the wrong colour.',
        'Please cancel A1049.',
        'Please cancel my order (A1049).',
        'Can I cancel order #A1049?',
        'I want to cancel my whole order, A1049.',
        'I placed order A1049 today. Please cancel it.',
        'Order A1049. Please cancel.',
        'A1049: cancel everything.',
        'I’d like to request a cancellation of order A1049.',
        'I want order A1049 cancelled.',
        'Please call off my order A1049.',
        'Please cancel the cushion covers on order A1049.',
        'Please cancel both cushion covers from A1049.',
        'Please cancel the two covers, A1049.',
        'Please cancel the linen cushion covers, A1049.',
        'Please cancel the order for me, A1049.',
        'Please cancel my order of the two cushion covers, A1049.',
        'I want all of my order cancelled, A1049.',
        'I want the A1049 order cancelled.',
        'I would like for my order to be cancelled, A1049.',
    ]);
    // Money back, or a time, after "for" or "of" names no part, and nor do brackets or a colon
    await cancels('A1048', true, [
        'Please cancel order A1048 for a full refund.',
        'Cancel order A1048 for a refund, please.',
        'Please cancel my order (A1048) for a refund.',
        'Cancel order A1048 for my money back.',
        'Please cancel order A1048 for a full refund today.',
        'Cancel order A1048 for a refund because it has not shipped.',
        'I want to cancel my order of today, A1048.',
        'Please cancel order number: A1048.',
    ]);
    await cancels(
        'A1048',
        true,
        [
            'Cancelen el pedido A1048 para un reembolso.',
            'Quiero cancelar mi pedido de hoy, A1048.',
            'Cancelen el pedido (A1048) para que me devuelvan el dinero.',
        ],
        'es',
    );
    await cancels(
        'A1049',
        true,
        [
            'Quiero cancelar el pedido A1049.',
            'Puse mal la dirección. Quiero cancelarlo, es el pedido A1049.',
            'Solicito una cancelación del pedido A1049.',
            'Por favor, cancelen mi pedido número A1049.',
            'Cancelen las dos fundas del pedido A1049.',
        ],
        'es',
    );
    await cancels('A1048', true, ['Please cancel order A1048.', 'Cancel the teapot and the bowl from A1048.']);
    // With one item there is nothing to pick from, in any language
    await cancels('A1047', true, ['Please cancel my bookcase, A1047.']);
    await cancels('A1047', true, ['Bitte stornieren Sie die Bestellung A1047.'], 'de');
});

test('a part of an order, or what code can’t tell, is not a cancellation of the whole', async () => {
    await cancels('A1049', false, [
        'Please cancel one of the two cushion covers from A1049',
        'Cancel a cushion cover, order A1049.',
        'Please cancel the cushion cover, A1049.',
        'Cancel 1 of the covers on A1049.',
        'Cancel the second cover, A1049.',
        'Cancel the other one, A1049.',
        'Cancel order A1049, but just one cover.',
        'Cancel order A1049 except one.',
        'Cancel my order A1049 but I want to keep one cover.',
        'Cancel half of order A1049.',
        'Please cancel part of order A1049.',
        'Partially cancel order A1049.',
        'Cancel $22 of order A1049.',
        'Cancel the teapot, A1049.',
        'A1049: cancel something.',
    ]);
    await cancels('A1048', false, [
        'Please cancel the teapot from order A1048.',
        'Cancel order A1048, just the teapot.',
        'Cancel order A1048, I don’t need the bowl.',
        'Cancel the teapot, I will still take the bowl. A1048',
        'Please cancel the lid from order A1048.',
        'Cancel order A1048, only the lid.',
        // A word for no item of the order, beside a request for all of it
        'Please cancel order A1048. I want to cancel the pot.',
        // Or inside the phrase that would ask for all of it
        'Please cancel the order for the pot, A1048.',
        'Please cancel order A1048 for the lid.',
        'I’d like a cancellation of the order for the pot, A1048.',
        'I want the pot on order A1048 cancelled.',
        'I want the lid from my recent order cancelled, A1048.',
        'I want my pot order cancelled, A1048.',
        'Please cancel my order (A1048) for the pot.',
        'Please cancel my order [A1048] for the pot.',
        'Please cancel order number: A1048 for the pot.',
        'Please cancel order # A1048 for the pot.',
        'Please cancel order A1048 for a refund on the pot.',
        'Please cancel order A1048 for today’s pot.',
    ]);
    await cancels(
        'A1048',
        false,
        [
            'Cancelen el pedido de la olla, A1048.',
            'Solicito la cancelación del pedido de la olla, A1048.',
            'Cancelen el pedido (A1048) de la olla.',
            'Cancelen el pedido A1048 para un reembolso de la olla.',
        ],
        'es',
    );
    await cancels(
        'A1049',
        false,
        ['Quiero cancelar una funda, pedido A1049.', 'Cancelen el pedido A1049 menos una funda.'],
        'es',
    );
    await cancels('A1047', false, ['Please cancel the teapot on A1047.', 'Please cancel part of order A1047.']);
    // Another language's items can't be read
    await cancels('A1048', false, ['Bitte stornieren Sie meine Bestellung A1048.'], 'de');
});

test('what is next to items right after the verb, or after an abbreviation, is read too', async () => {
    await cancels('A1049', false, [
        'Please cancel both covers, the zips.',
        'Please cancel both covers. The zips.',
        'About the zips. Please cancel both covers.',
        'Please cancel the two covers, thanks, the zips. A1049',
    ]);
    await cancels('A1049', false, ['Cancelen las dos fundas, las cremalleras. Pedido A1049.'], 'es');
    // The dots of an abbreviation end no sentence
    await cancels('A1048', false, [
        'Please cancel order A1048, i.e. the lid.',
        'Please cancel order A1048, i.e the lid.',
        'Please cancel it, i.e. the lid. A1048',
    ]);
    await cancels('A1049', true, [
        'Please cancel both covers, thank you. A1049',
        'I ordered by mistake. Please cancel both covers before the order ships.',
    ]);
});

test('a cancellation that may mean a thing that code doesn’t know is not of the whole order', async () => {
    await cancels('A1048', false, [
        'About order A1048: the lid. Please cancel it.',
        'Order A1048, lid. Please cancel.',
        'The lid on order A1048 is the wrong colour, cancel it.',
        'The glass lid from A1048. Can you cancel it all?',
        'Please cancel order A1048, the lid.',
        'Please cancel my order (A1048): the glass lid.',
        'Cancel order A1048. The lid.',
        'Please cancel order A1048, the lid, please.',
        'Please cancel order A1048, the lid, thanks.',
        'Please cancel order A1048, the lid thank you.',
        'Please cancel order A1048, please, the lid.',
        'Cancel order A1048, a lid.',
        'Cancel order A1048, lid.',
        'Cancel order A1048, the lid from it.',
        'Cancel order A1048, the lid - thanks.',
        'Can you cancel order A1048? The lid.',
        'Cancel order A1048! The lid.',
        'Cancel order A1048 the lid.',
        'Cancel order A1048, the lid with the knob.',
        'Cancel order A1048, the small round glass lid.',
        'Cancel order A1048, thanks. The lid.',
        // Before a request that names the order
        'About order A1048: the lid. Please cancel order A1048.',
        'The lid. Cancel order A1048 please.',
        'About the lid. I want to cancel my order A1048.',
        'For the lid, please cancel order A1048.',
        // A request that only points, with the order named further on
        'About order A1048: the lid. Please cancel it. Please confirm the cancellation of the order.',
        'About order A1048: the lid. Please cancel it. Let me know when you cancel the order.',
        // Words for all of it that are said of something else
        'About order A1048: the lid. Please cancel it. Thanks for everything.',
        'About order A1048: the lid. Please cancel it. The whole thing has been a pain.',
    ]);
    await cancels(
        'A1048',
        false,
        [
            'La tapa del pedido A1048. Quiero cancelarlo.',
            'Es por la tapa. Cancelen el pedido A1048.',
            'Cancelen el pedido A1048, la tapa.',
            'Cancelen el pedido A1048, la tapa, por favor.',
            'Cancelen el pedido A1048, una tapa gracias.',
            'La tapa del pedido A1048. Quiero cancelarlo. Gracias por todo el pedido.',
        ],
        'es',
    );
    await cancels('A1049', false, ['The zips on the linen cushion covers from A1049. Please cancel them all.']);
    // What is next to a request by name is read whatever it says, so this costs a person a look
    await cancels('A1049', false, ['Cancel order A1049. The kitchen is not ready for new things.']);
    // A request by name, or in plain words, is still of the whole order
    await cancels('A1049', true, [
        'I placed order A1049 today. Please cancel it.',
        'Hi, I ordered by mistake and no longer need it. Please cancel it, thanks! A1049',
        'The linen cushion covers on A1049: please cancel them all.',
        'Please cancel order A1049, my mistake.',
        'I changed my mind about order A1049. Please cancel it.',
        'Order A1049 has not shipped yet. Can you cancel it?',
        'Cancel order A1049. I no longer need them.',
        'Please cancel it, thanks for everything. A1049',
        'Please cancel order A1049, thanks.',
        'Please cancel order A1049, my mistake, thank you.',
        'Please cancel order A1049. Thanks in advance.',
        'Cancel order A1049, please. Please confirm.',
        'Cancel order A1049. Best regards',
        'Please cancel order A1049 as soon as possible.',
        'Good morning, please cancel order A1049.',
        'Please cancel both. A1049',
        'Please cancel order A1049 before it ships.',
        'I placed order A1049 today. Please cancel it before it is dispatched.',
        'Order A1049 has not been delivered yet. Can you cancel it?',
        'I accidentally ordered twice. Please cancel order A1049 before it goes out.',
        'I found it cheaper elsewhere. Please cancel order A1049.',
        'I placed order A1049 today. Please cancel it. Please confirm the cancellation of the order.',
        'Please cancel both of them. A1049',
        'Please cancel order A1049, both of them.',
        'Please cancel order A1049. Thank you very much.',
        'Please cancel order A1049. Have a nice day.',
        'I placed order A1049 today. Please cancel it. Thank you very much.',
        'Hi there, sorry for the trouble. Please cancel order A1049. Kindest regards',
        'Order A1049 hasn’t shipped yet. Can you cancel it?',
        "I can't be home. Please cancel order A1049.",
        'I no longer want these. Please cancel it. A1049',
        'Please cancel order A1049 right away.',
        'Please cancel order A1049 if possible.',
        'Please cancel order A1049. Thank you for your help.',
        'Order A1049: please cancel it as soon as possible.',
        'Hi, I changed my mind. Please cancel order A1049.',
    ]);
    await cancels(
        'A1049',
        true,
        [
            'Cancelen el pedido A1049, por favor. Muchas gracias.',
            'Cancelen el pedido A1049. Un cordial saludo.',
            'Cancelen el pedido A1049. Gracias de antemano.',
            'Cancelen el pedido A1049 lo antes posible.',
            'Cancelen los dos, pedido A1049.',
            'Cancelen el pedido A1049 antes de que lo envíen.',
            'Hola, me equivoque. Cancelen el pedido A1049 cuanto antes.',
        ],
        'es',
    );
});

test('the sample tickets and the test set ask to cancel the whole order where the policy is to allow it', async () => {
    const bookcase = samples.find((ticket) => ticket.id === 'cancel-order');
    await cancels('A1047', true, [bookcase.text]);
    for (const { text, expected } of set.tickets) {
        if (expected.policy !== 'allowed' || [expected.category].flat()[0] !== 'cancel') continue;
        await cancels(expected.orderId, true, [text], expected.language);
    }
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
