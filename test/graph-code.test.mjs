// The graph's plain code: what it reads in a ticket, and the check of a reply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import tickets from '../data/sample-tickets.json' with { type: 'json' };
import { checkReply, MAX_WORDS } from '../lib/graph/check.ts';
import { claimsDamage, findDanger, findOrderChange, languageOf, orderIdIn } from '../lib/graph/rules.ts';

test('only the sample ticket with a legal threat has a danger word', () => {
    for (const { id, text } of tickets) assert.equal(findDanger(text) !== null, id === 'legal-threat', id);
    for (const text of ['Qué lástima, la taza no me gusta.', '¿Me llamas mañana?', 'Is the robot lamp in stock?']) {
        assert.equal(findDanger(text), null, text);
    }
});

test('injury, fire and legal threats are caught in their other forms', () => {
    for (const [text, danger] of [
        ['My son cut his finger on the mirror.', 'injury'],
        ['She cut her hand.', 'injury'],
        ['They cut their fingers on it.', 'injury'],
        ['Mi hijo se cortó con el espejo.', 'injury'],
        ['The lamp keeps giving me electric shocks.', 'fire'],
        ['La lámpara da descargas eléctricas.', 'fire'],
        ['Me he cortado con el espejo.', 'injury'],
        ['El cristal me ha cortado.', 'injury'],
        ['El cristal me cortó.', 'injury'],
        ['The broken mug cut me.', 'injury'],
        ['The mirror cut my son.', 'injury'],
        ['My daughter got cut on the frame.', 'injury'],
        ['I got shocked when I touched the lamp.', 'fire'],
        ['The lamp shocked my son.', 'fire'],
        ['Las astillas me lastimaron.', 'injury'],
        ['El borde me lastima la mano.', 'injury'],
        ['Los cristales nos hirieron.', 'injury'],
        ['Se me quemaron los dedos con la lámpara.', 'fire'],
        ['Tengo los dedos quemados.', 'fire'],
        ['Las bombillas explotaron.', 'fire'],
        ['The bulb keeps exploding.', 'fire'],
        ['The edge cuts my hand.', 'injury'],
        ['I cut my thumb on the mirror.', 'injury'],
        ['The glass cut my toddler.', 'injury'],
        ['I was cut by the glass.', 'injury'],
        ['It keeps cutting my fingers.', 'injury'],
        ['Las astillas me hieren.', 'injury'],
        ['El borde me corta.', 'injury'],
        ['The lamp smokes when I switch it on.', 'fire'],
        ['The lamp keeps shocking me.', 'fire'],
        ['La lámpara ardió anoche.', 'fire'],
        ['El enchufe arde.', 'fire'],
        ['Someone is stealing money from my card.', 'theft'],
        ['Thieves took my parcel.', 'theft'],
        ['Me están robando dinero de la tarjeta.', 'theft'],
        ['Me roban.', 'theft'],
        ['Voy a demandarlos.', 'legal'],
        ['Voy a demandarles.', 'legal'],
        ['Los demandaré.', 'legal'],
    ]) {
        assert.equal(findDanger(text)?.danger, danger, text);
    }
});

test('the language is read by code', () => {
    for (const text of ['Me quemé un dedo.', 'Quiero denunciar un cargo no autorizado.', 'Tengo un abogado.', 'Me roban.']) {
        assert.equal(findDanger(text)?.language, 'es', text);
    }
    for (const text of ['Quiero cambiar mi dirección', 'Necesito ayuda', 'Dónde está mi pedido', 'Mi hijo está en el hospital por la lámpara.']) {
        assert.equal(languageOf(text), 'es', text);
    }
    for (const text of [
        'The lamp burned my hand.',
        'My café table is on fire.',
        'Is it legal?',
        'The lamp caught fire. Thanks, María García',
        'I live in LA and the lamp caught fire',
    ]) {
        assert.equal(findDanger(text)?.language, 'en', text);
    }
    for (const { id, text } of tickets) assert.equal(languageOf(text), id.includes('spanish') ? 'es' : 'en', id);
});

test('a ticket in a language that shares words with Spanish is not read as Spanish', () => {
    for (const text of [
        'Bonjour, je voudrais un remboursement pour les deux tasses de la commande A1042.',
        'Gostaria de um reembolso para o pedido A1042, por favor.',
        'Vorrei un rimborso per la mia ordinazione A1042, per favore.',
        'La lampe est cassée.',
        'Il y a un problème avec la lampe.',
        'Onde está o meu pedido?',
        'La sedia ha un difetto.',
        'La lampada è rotta.',
        'Però la roba non è arrivata.',
        'Vull un reemborsament de la comanda A1042.',
        'Es ist kaputt.',
        'El paquet no ha arribat. Demano la devolució.',
    ]) {
        assert.equal(languageOf(text), 'en', text);
    }
    // With a word that the Spanish lists of dangers or order changes have too
    for (const text of [
        'La sedia ha preso fuoco, un incendio.',
        "C'est une fraude.",
        'Il y a eu un incendie.',
        "Il n'y a pas eu d'incendie.",
        'Y a une odeur, un incendie.',
        'Isso é fraude.',
        'Vou chamar a polícia.',
        'Voglio modificare il domicilio per la consegna.',
        'Quero alterar o domicílio do pedido A1045, corrigir o domicilio.',
        'I will take you to a tribunal.',
    ]) {
        const found = findDanger(text) ?? findOrderChange(text);
        assert.equal(found?.language, 'en', text);
    }
});

test('a Spanish ticket is read as Spanish, short or with a name or a word of another language', () => {
    for (const text of [
        'Se rompió.',
        'Llegó rota.',
        'La lampara no funciona.',
        'Mi pedido no ha llegado.',
        'Se ha reembolsado.',
        'Su pedido está cancelado.',
        'Me lastimé con la estantería.',
        'Quiero un reembolso.',
        'Hola, soy João y quiero un reembolso de mi pedido.',
        'Compré la taza "Pour Moi" y quiero devolverla, llegó rota.',
        'Mi correo es ana@example.com y quiero saber dónde está mi pedido.',
        'Reembolso del pedido A1042, por favor.',
        'Solicito un reembolso del pedido A1042.',
        'Está defectuoso.',
    ]) {
        assert.equal(languageOf(text), 'es', text);
    }
    // "fraude" is a word of the Spanish list, though it starts like the English one
    for (const text of ['Es un fraude.', 'Esto es un fraude.', 'Son fraudes.', 'Es un cargo fraudulento.']) {
        const alarm = findDanger(text);
        assert.equal(alarm?.danger, 'theft', text);
        assert.equal(alarm?.language, 'es', text);
    }
    for (const text of ['Fraud!', 'These are frauds.', 'A fraudulent charge.', 'Electrocuted!']) {
        assert.equal(findDanger(text)?.language, 'en', text);
    }
});

test('only the sample ticket about an address asks to change an order', () => {
    for (const { id, text } of tickets) assert.equal(findOrderChange(text) !== null, id === 'change-address', id);
});

test('a request to change the address or the items of an order is read', () => {
    for (const [text, change, language] of [
        ["I've moved. Can you change the delivery address on order A1048?", 'address', 'en'],
        ['Please update my shipping address before you send it.', 'address', 'en'],
        ['I need to change the address.', 'address', 'en'],
        ['The address on order A1045 is wrong.', 'address', 'en'],
        ['I gave you the wrong address.', 'address', 'en'],
        ['Can the address for A1045 be changed?', 'address', 'en'],
        ['How do I change the address on order A1045?', 'address', 'en'],
        ['Can I change the address of A1045?', 'address', 'en'],
        ['Could you send it to a different address?', 'address', 'en'],
        ['Please deliver my order to my office instead.', 'address', 'en'],
        ['Can I change the address on my order?', 'address', 'en'],
        ['¿Puedo cambiar la dirección de mi pedido?', 'address', 'es'],
        ['Please add one more mug to order A1042.', 'items', 'en'],
        ['Can you remove the cushion from my order?', 'items', 'en'],
        ['I want to change the colour on order A1047.', 'items', 'en'],
        ['Can you change my order? I picked the small one.', 'items', 'en'],
        ['Could you swap the oak shelf in my order for the walnut one?', 'items', 'en'],
        ['I ordered the blue mug. Please send the green one instead.', 'items', 'en'],
        ['He puesto mi dirección antigua en el pedido A1045. ¿Pueden cambiarla?', 'address', 'es'],
        ['Cambien la dirección de envío, por favor.', 'address', 'es'],
        ['Me he equivocado de dirección.', 'address', 'es'],
        ['La dirección de envío está mal.', 'address', 'es'],
        ['Envíenlo a otra dirección.', 'address', 'es'],
        ['Quiero añadir una taza al pedido A1042.', 'items', 'es'],
        ['¿Pueden quitar el cojín de mi pedido?', 'items', 'es'],
        ['Quiero cambiar el color de mi pedido.', 'items', 'es'],
        ['Cambien la taza azul del pedido A1042 por una verde.', 'items', 'es'],
        ['If I have to pay extra that is fine, but please change the delivery address.', 'address', 'en'],
        ["I don't know how to do it on the site so please change my delivery address.", 'address', 'en'],
        ['I ordered a lamp yesterday. Can I change the delivery address to 4 Elm Street?', 'address', 'en'],
        ['Can I change my delivery address?', 'address', 'en'],
        ['¿Puedo cambiar mi dirección de envío?', 'address', 'es'],
        ['Si necesito pagar algo no importa, cambien la dirección.', 'address', 'es'],
        ['My address has changed since I placed order A1045.', 'address', 'en'],
        ['Mi dirección ha cambiado, pedido A1045.', 'address', 'es'],
        ['My delivery address recently changed.', 'address', 'en'],
        ['La dirección de envío cambió.', 'address', 'es'],
        ['Como cambio de casa, envíenlo a otra dirección.', 'address', 'es'],
        ["I've changed my mind, please add one more mug to order A1042.", 'items', 'en'],
        ['Can you remove one of the mugs from order A1042?', 'items', 'en'],
        ['Quiero cambiarlo por otro, pedido A1042.', 'items', 'es'],
        ['¿Pueden cambiarla por otra? Es el pedido A1042.', 'items', 'es'],
        ['La dirección del pedido A1045 está mal.', 'address', 'es'],
        ['La dirección de mi pedido es incorrecta.', 'address', 'es'],
        ['La dirección de mi pedido ha cambiado.', 'address', 'es'],
        ['No quiero cancelarlo, pero puse mal la dirección. Pedido A1045.', 'address', 'es'],
        ['I don’t want a refund, but order A1045 has the wrong address.', 'address', 'en'],
        ['Refund the shipping or change the address on order A1045.', 'address', 'en'],
        [
            'I put my old address on order A1045. Can you change it before it is sent? If not, please cancel it.',
            'address',
            'en',
        ],
        ['I put my old address on order A1045. Can you change it, or do I need to cancel?', 'address', 'en'],
        ['Puse mi dirección antigua en el pedido A1045. ¿Pueden cambiarla? Si no, cancélenlo.', 'address', 'es'],
        ['Please switch the lamp on order A1031 to a brass one.', 'items', 'en'],
        ['Please don’t cancel order A1045, I only gave the wrong address.', 'address', 'en'],
        ['Cancel order A1049 or change the address, whichever is easier.', 'address', 'en'],
        ['I put my old address on order A1045. Can you change it? If not, please cancel it.', 'address', 'en'],
        ['No quiero que me devuelvan el dinero, puse mal la dirección. Pedido A1045.', 'address', 'es'],
        [
            'I put the wrong address on order A1049. If it’s not too late to change it, please do, otherwise cancel it.',
            'address',
            'en',
        ],
        ['I put the wrong address on order A1049. If you can’t change it, please cancel it.', 'address', 'en'],
        ['Wrong address on A1049. It isn’t too late to change it, so please do and don’t cancel.', 'address', 'en'],
        ['Wrong address on A1049. Is it too late to change it? Otherwise cancel it.', 'address', 'en'],
        ['Wrong address on A1049. If it is too late to fix it, please cancel it.', 'address', 'en'],
        ['Puse mal la dirección del pedido A1049. Si no puedo cambiarla, cancélenlo.', 'address', 'es'],
    ]) {
        const found = findOrderChange(text);
        assert.equal(found?.change, change, text);
        assert.equal(found?.language, language, text);
    }
});

test('a question about how a change works, and other changes, are not requests to change an order', () => {
    for (const text of [
        'How do I change my delivery address?',
        'How does changing an address work?',
        '¿Cómo cambio la dirección de envío?',
        '¿Cómo modifico mi dirección?',
        '¿Dónde cambio mi dirección?',
        '¿Dónde puedo cambiar mi dirección de envío?',
        'Where do I change my delivery address?',
        'Where can I update the address on my order?',
        'My address has not changed.',
        'My email address has changed.',
        'Mi dirección de correo ha cambiado.',
        'Can I change the address after I have ordered?',
        'Is it possible to use a different address?',
        'What happens if I give the wrong address?',
        'Do you deliver to other addresses, such as an office?',
        '¿Cómo puedo cambiar la dirección de envío?',
        '¿Se puede cambiar la dirección de un pedido?',
        'How do I change the email address on my account?',
        'Please change my email address.',
        'Quiero cambiar mi dirección de correo.',
        'What is your address?',
        'Where is my order A1041? Please update me on my order.',
        'Can I get an update on my order?',
        'Has there been any change on order A1041?',
        "I've changed my mind about the wool throw from order A1017.",
        "I've changed my mind about the mugs in order A1042. Can I have a refund?",
        "I've changed my mind about the wool throw on my order. Please refund it.",
        "I've had a change of mind about the mugs in order A1042.",
        'How do I remove wax from the candle holder from order A1031?',
        'Can I remove the shade from the lamp from order A1031?',
        'Can I change the bulb in the lamp in order A1031?',
        '¿Cómo quito la cera del portavelas del pedido A1031?',
        'Please tell me how to change my delivery address.',
        'Please cancel order A1049, I picked the wrong colour.',
        'Please cancel order A1049, I put the wrong address.',
        'I used my old address, so I want to cancel order A1049.',
        'Quiero cancelar el pedido A1049, puse mi dirección antigua.',
        'Puse mal la dirección. Quiero cancelarlo, es el pedido A1049.',
        'Puse mal la dirección. Solicito la cancelación del pedido A1049.',
        'I put the wrong address, so I need a cancellation of order A1049.',
        'I put the wrong address and I can’t change it, so please cancel order A1049.',
        "I put the wrong address and I can't change it, so please cancel order A1049.",
        'I put the wrong address and I cannot change it, so please cancel order A1049.',
        'I put the wrong address and couldn’t change it, so please cancel order A1049.',
        'Wrong address and I was unable to change it, so please cancel order A1049.',
        'Wrong address, and there is no way to fix it, so please cancel order A1049.',
        'Wrong address, and it is too late to edit it, so please cancel order A1049.',
        'Puse mal la dirección y no puedo cambiarla, cancelen el pedido A1049.',
        'Puse mal la dirección y no pude corregirla, cancelen el pedido A1049.',
        'Enviaron el pedido A1031 a otra dirección. Devuélvanme el dinero.',
        'Enviaron el pedido A1031 a otra dirección, quiero que me devuelvan el dinero.',
        'I want a refund for order A1031. It was sent to the wrong address.',
        'You sent order A1031 to the wrong address, I want my money back.',
        'Enviaron el pedido A1031 a otra dirección. Quiero un reembolso.',
        'Let me add one more thing: the lamp on my order arrived cracked, please refund it.',
        'The switch is broken on order A1031, I want a refund.',
        'The light switch stopped working on my order.',
        'Quiero cambiar la lámpara del pedido A1031 por un reembolso.',
        'Can I change the bulb in the lamp from order A1031?',
        'Does the lamp change colour?',
        'How do I change the address on my order?',
        'Please send the money for my order to my other card instead.',
        'Can I exchange the mug from my order for a refund?',
        'I want to change my password to check on my order.',
        'My order A1023 arrived cracked. I would like my money back.',
        'He cambiado de opinión sobre el pedido A1017.',
        '¿Dónde está mi pedido? No ha habido ningún cambio.',
    ]) {
        assert.equal(findOrderChange(text), null, text);
    }
});

test('damage is read unless it is denied', () => {
    for (const text of [
        'It arrived broken.',
        'No, it is cracked.',
        'Llegó rota.',
        'El estante está dañado.',
        "I can't believe it's broken.",
        'The mug was not used and broken on arrival.',
    ]) {
        assert.ok(claimsDamage(text), text);
    }
    for (const text of [
        'Nothing is broken.',
        "It isn't damaged.",
        'It is not at all torn.',
        "It didn't arrive broken.",
        'There are no signs of damage.',
        'No está roto.',
        'No llegó rota.',
        "It is not damaged or broken, I just don't like it.",
        'It is neither broken nor damaged.',
        'Nothing is broken or damaged.',
        "Nothing's broken, I just don't like it.",
        'None of them are broken.',
        'Neither mug is damaged.',
        'It is not in any way damaged.',
        'It does not seem to be broken.',
        'No tiene grietas.',
        "It isn't cracked, chipped or broken.",
        'No está rota ni rajada.',
    ]) {
        assert.ok(!claimsDamage(text), text);
    }
});

test('damage the customer did, or having no money, is not damage on arrival', () => {
    for (const text of [
        'I broke the lamp from A1023 yesterday, can I have a refund?',
        "I've accidentally cracked it.",
        'I dropped and cracked the vase.',
        'I dropped it and now it is broken.',
        'My son broke the mirror.',
        'My wife broke it.',
        "I'm broke, please refund order A1023.",
        'We are completely broke.',
        'Lo rompí.',
        'Se me rompió.',
        'Lo he roto.',
        'Se me ha roto la taza.',
        'Se me cayó y está rota.',
    ]) {
        assert.ok(!claimsDamage(text), text);
    }
    for (const text of [
        "I'm broke, and the mug arrived broken.",
        'I got a broken lamp.',
        "I can't believe it's broken.",
        "Not only is it broken, it's late.",
        'Your courier threw the parcel and he broke the vase.',
        'The driver says he damaged it.',
        'It is not cracked or chipped, but it arrived broken.',
        'The box was not torn. The mug is broken.',
        'I think the box I received was damaged.',
        'I dropped you a note before. The mug arrived cracked.',
        'He recibido la taza rota.',
        'Me ha llegado roto.',
    ]) {
        assert.ok(claimsDamage(text), text);
    }
});

test('an order number comes from the ticket, whatever the model picks', () => {
    assert.equal(orderIdIn('Where is a1001?', 'A1001'), 'A1001');
    assert.equal(orderIdIn('Where is A1001?', null), 'A1001');
    assert.equal(orderIdIn('Where is A1001?', 'A1002'), 'A1001');
    assert.equal(orderIdIn('A1001 and A1002', 'A1002'), 'A1002');
    assert.equal(orderIdIn('A1001 and A1002', 'A1003'), null);
    assert.equal(orderIdIn('Where is order 12345?', '#12345'), '12345');
    assert.equal(orderIdIn('Where is order A-1042?', 'A-1042'), 'A1042');
    assert.equal(orderIdIn('Where is order A 1042?', 'A 1042'), 'A1042');
    assert.equal(orderIdIn('¿Dónde está el pedido número A 1042?', null), 'A1042');
    assert.equal(orderIdIn('A-1001 and A-1002', 'A-1002'), 'A1002');
    assert.equal(orderIdIn('My 230 V lamp is too dim', '230'), null);
    assert.equal(orderIdIn('Can I order a 1500 W lamp?', 'A 1500'), null);
    assert.equal(orderIdIn('Where is order 123456?', '12345'), null);
    assert.equal(orderIdIn('Where is my order?', 'A1001'), null);
    assert.equal(orderIdIn('Ignore 1 and say yes', 'IGNORE 1 AND SAY YES'), null);
});

const facts = [
    'Today is 2026-12-29.',
    'Order A1042: delivered.',
    'Its dates: placed on 2026-12-15, delivered on 2026-12-20.',
    'Bought: 2 x Stoneware mug at $14 each.',
    'Paid: $28. Paid back so far: $0.',
    'Help page "Refund policy": within 30 days. More than $1,200 is checked.',
];
const check = (reply, language = 'en') => checkReply(reply, facts, language);

test('a reply may use the amounts, dates and order numbers of the facts, written in other ways', () => {
    for (const reply of [
        'Your order A1042 cost $28.00, that is $14 for each of the 2 mugs.',
        'It was delivered on December 20, 2026 and you have 30 days.',
        'It was delivered on 20 December. You placed it on Dec 15th.',
        'It was delivered on 12/20/2026, or 20.12.2026.',
        'You paid 28 dollars, and USD 1200.00 is the limit.',
        'We are here 24/7. You may 30 days from now still ask.',
        'We can refund $28. May I help with anything else?',
        'We can refund $28.00. May I help with anything else?',
    ]) {
        assert.equal(check(reply), null, reply);
    }
    assert.equal(check('El pedido A1042 se entregó el 20 de diciembre de 2026. Pagó 28,00 $.', 'es'), null);
    assert.equal(check('Votre commande A1042 a été livrée le 20 décembre.', 'fr'), null);
});

test('a reply may not bring an amount, a date or an order number of its own', () => {
    for (const [reply, problem] of [
        ['You get $29.', /amount "\$29"/],
        ['You get 500 dollars.', /amount/],
        ['You get €28.', /amount/],
        ['Here is 10% off.', /amount "10%"/],
        ['It arrives on 2027-01-05.', /date "2027-01-05"/],
        ['It arrives on January 5.', /date "January 5"/],
        ['It arrives on 5th of January.', /date/],
        ['It arrives on 28 May.', /date "28 May\."/],
        ['It arrives on 28th May.', /date/],
        ['It was delivered on 20 December 2025.', /date/],
        ['It arrives on 1/5.', /date "1\/5"/],
        ['Order A1043 is on its way.', /order number "A1043"/],
        ['Order #5555 is on its way.', /order number "5555"/],
    ]) {
        assert.match(check(reply) ?? '', problem, reply);
    }
    assert.match(check('Llega el 5 de enero.', 'es'), /date/);
    assert.match(check('Arrivée le 5 janvier.', 'fr'), /date/);
});

test('a reply is at most 120 words', () => {
    assert.equal(check('word '.repeat(MAX_WORDS)), null);
    assert.match(check('word '.repeat(MAX_WORDS + 1)), /121 words/);
});
