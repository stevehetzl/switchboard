// How much of an order a ticket asks to have refunded or cancelled: which of its lines, and how many of
// each. Code reads it from the ticket, in English and Spanish, and no model has a part in it. It is read
// the careful way: a ticket that may mean a part that code can't work out is left to a person, and so is
// one for several items that names none of them and doesn't ask for the whole order. A part can be
// refunded, and an order is cancelled only as a whole.
import type { Order, OrderLine } from '../shop.ts';
import { readAmounts, readDates } from './check.ts';
import { plain, writtenOrderIds } from './rules.ts';

export type Asked =
    // `part` says which items, such as "1 x Stoneware mug", and is null for the whole order
    | { amountCents: number; part: string | null }
    // Why code can't tell
    | { unclear: string };

// The words a ticket may use for a product, by the last word of its name: for one, then for several
export const NOUNS: Record<string, [string, string]> = {
    lamp: ['lamp|lampara', 'lamps|lamparas'],
    light: ['reading light|light|lamp|lampara', 'reading lights|lights|lamps|lamparas'],
    shelf: ['shelf|estante|estanteria|repisa', 'shelves|estantes|estanterias|repisas'],
    unit: ['shelf unit|unit|shelf|estanteria', 'shelf units|units|shelves|estanterias'],
    bookcase: ['bookcase|bookshelf|libreria|estanteria', 'bookcases|bookshelves|librerias|estanterias'],
    sideboard: ['sideboard|aparador', 'sideboards|aparadores'],
    mug: ['mug|cup|taza', 'mugs|cups|tazas'],
    teapot: ['teapot|tetera', 'teapots|teteras'],
    bowl: ['bowl|cuenco|bol|ensaladera', 'bowls|cuencos|boles|ensaladeras'],
    // The plates of a set are not sold one by one: see PIECES
    set: ['plate set|set of plates|set|juego', 'plate sets|sets of plates|sets|juegos|plates|platos'],
    throw: ['throw|blanket|manta', 'throws|blankets|mantas'],
    cover: ['cushion cover|cover|cushion|funda|cojin', 'cushion covers|covers|cushions|fundas|cojines'],
    rug: ['rug|alfombra', 'rugs|alfombras'],
    mirror: ['mirror|espejo', 'mirrors|espejos'],
    rack: ['coat rack|rack|perchero', 'coat racks|racks|percheros'],
    basket: ['basket|cesta|cesto', 'baskets|cestas|cestos'],
};
// A piece of what is sold as one: one of them, or a number of them, is a part that has no price
const PIECES = /^(plates?|platos?)$/;
// Words that often mean something else, so they don't show that a ticket is about another product
const VAGUE = /^(lights?|units?|sets?|juegos?|covers?)$/;

const NUMBER_WORDS: Record<string, number> = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7,
    ocho: 8, nueve: 9, diez: 10, doce: 12,
};
const NUMBER = `(?:\\d{1,2}|${Object.keys(NUMBER_WORDS).join('|')})`;
// What may stand between a number and the thing counted, apart from the words of the products' names
const DESCRIBING = 'chipped|cracked|broken|damaged|new';

// A share of something, or a fee, with no line or count that code could work out. "a bit chipped" and
// "damaged in shipping" are neither.
const SHARE = new RegExp(
    [
        '\\b(half|partial(ly)?|part of (the|my|this|that) (order|money|price|refund|amount|cost|payment)|part refund|some of|a few|a couple|portion|percent|(the|price) difference(?! between)|discount)\\b',
        '\\b(parcial(mente)?|la mitad|una parte|parte del (pedido|dinero|importe|reembolso)|algun[oa]s|unos cuantos|(la diferencia|diferencia de precio)(?! entre)|descuento)\\b',
        '%|\\b1/2\\b',
        // Less than everything, said outright. "part of the lamp is cracked" is not that.
        '\\b(partly|in part|part of (it|that|this|these|those|them|what)|fraction|chunk|less than(?! ;)|(not|\\w+n\'t( \\w+)?) (the )?(full|whole|entire) (amount|price|refund|sum)|reduc(ed|tion)|goodwill|something (back|off)|(knock|take|took) (\\w+ ){0,2}off|money off|(store )?credit(?! card))\\b',
        '\\b(en parte|parte de (lo|eso|esto|ello|ellos|ellas)|una fraccion|menos de(?! ;)|no (todo|entero|completo)|rebaja|algo de vuelta|un vale)\\b',
        '\\ba (third|quarter)\\b(?![ -](time|floor|of an hour))',
        '\\b(un tercio|(tercera|cuarta) parte|un cuarto del? (precio|dinero|importe|pedido))\\b',
        '\\b(some (of my |of the )?money|a (little|bit) (of (the |my )?(money|refund|price)|back)|compensat(e|ed|ion)|compensacion|compensar\\w*|algo de(l| mi)? dinero)\\b',
        '\\b(shipping|delivery|postage) (fees?|costs?|charges?|money|refund)\\b',
        '\\b(refund(ing)?|money back|reimburse)( me)?( (for|on|of))?( (the|my))? (shipping|delivery|postage)\\b',
        '\\b(paid (for|in)|cost of) (the )?(shipping|delivery|postage)\\b',
        '\\b(gastos|costes?|costos?) de envio\\b',
        '\\b(reembols\\w*|devol\\w*|devuel\\w*|dinero)( del?)?( (el|los|mi|mis))? envio\\b',
    ].join('|'),
);
// A currency that is left once the sums in figures were read: a sum in words, as in "twenty dollars"
const MONEY_WORDS =
    /[$€£]|\b(dollars?|bucks|quid|cents|dolar(es)?|euros?|pounds?|pesos?|libras?|centavos?|centimos?|usd|eur|gbp)\b/;

// A number that may be a sum with no currency: "refund 20 for the lamp", "can I get 20 back", "refund me
// twelve". Read where one item was bought, once the numbers that are something else were taken out, so
// any that is left will do. The small ones in words must follow the request: "my two cats" is no sum.
const TENS =
    'thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|trece|catorce|quince|veinte|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien';
const BARE_SUM = new RegExp(
    `\\b(?!1\\b(?![.,]\\d))\\d+([.,]\\d+)*\\b|\\b(${TENS})\\b` +
        '|\\b(refund(ing)?|return(ing)?|back|reimburse|reembols\\w*|devol\\w*|devuel\\w*|dinero)' +
        '( (me|us|for|of|de|just|only|solo|solamente|about|around|maybe|up to|at least|unos|al menos))*' +
        ` (?!(one|uno)\\b)(${Object.keys(NUMBER_WORDS).join('|')})\\b` +
        `|\\b(?!(one|uno)\\b)(${Object.keys(NUMBER_WORDS).join('|')}) (back|off|refund|de (reembolso|vuelta))\\b`,
);

// Ways to ask for the order as a whole. "orderid" stands for an order number.
const WHOLE = [
    // "refund order A1042", "money back for my order", "return the whole order"
    "\\b(refund(ing)?|return(ing)?|send(ing)? back|money back)( me)?( (for|on|of))?( (my|the|this|that|our))?( (whole|entire|full))?( order( (number )?orderid)?| orderid)\\b",
    '\\b(reembolso|reembolsar(me)?|devolucion|devolver|dinero)( (de|del|por))?( (mi|el|este))?( todo el)?( pedido( orderid)?| orderid)\\b',
    '\\b(whole|entire) (order|thing)\\b',
    '\\beverything\\b',
    '\\ball of (it|them)\\b',
    '\\b(it|them) all\\b',
    '\\bevery (single )?(cent|penny|item)\\b',
    '\\btodo el (pedido|dinero)\\b',
].join('|');

// Ways to ask to cancel the order as a whole
const CANCEL_VERB = '(cancel(l?ing)?|call(ing)? off)';
// What may stand between the verb and "order", or an order number
const THE_ORDER =
    '( (my|the|this|that|our))?( (whole|entire|full|recent|last|latest|new))?( order( (number|no\\.?))?( \\(?orderid\\b\\)?)?| orderid)\\b';
// The same in Spanish, where the verb may carry "me" or "nos"
const ANULA = '(cancel|anul)(ar|a|e|en|o)(me|nos)?';
const EL_PEDIDO = '( (mi|el|este|todo el|todo mi))?( ultimo)?( pedido( (numero|no\\.?))?( orderid)?| orderid)\\b';
// Ways that ask for the order to be cancelled, by name
const CANCEL_BY_NAME = [
    // "cancel order A1049", "cancel my whole order", "cancellation of the order", "order A1049 cancelled"
    `\\b${CANCEL_VERB}${THE_ORDER}`,
    `\\bcancell?ation (of|for|on)${THE_ORDER}`,
    '\\border( orderid)?( to be)? cancell?ed\\b',
    `\\b${ANULA}${EL_PEDIDO}`,
    `\\b((quiero|solicito|pido) )?((la|una) )?(cancelacion|anulacion) (de|del)${EL_PEDIDO}`,
].join('|');
// Words for all of it, which may also be said of something else: "thanks for everything"
const ALL_OF_IT = ['\\b(whole|entire) (order|thing)\\b', '\\beverything\\b', '\\btodo el pedido\\b'].join('|');
// Ways that only point at it: what "it" is, the rest of the ticket says
const CANCEL_BY_PRONOUN = [
    // "cancel it", and "please cancel" where the sentence ends there
    `\\b${CANCEL_VERB} it\\b( all\\b)?`,
    '\\bcancel(?=( please)?([.!?]|$))',
    '\\b(cancel|anul)(ar|a|e|en)(me|nos)?l[oa]\\b( todo\\b)?',
    '\\b(cancel|anul)(ar|a|e|en)(?=( por favor)?([.!?]|$))',
    '\\ball of (it|them)\\b',
    '\\b(it|them) all\\b',
].join('|');
const CANCEL_WHOLE = `${CANCEL_BY_NAME}|${ALL_OF_IT}|${CANCEL_BY_PRONOUN}`;

// Words that name no part of an order, in English and Spanish. Where a ticket only says "it", any other
// word may be what "it" is, as in "the lid. Please cancel it.", and so may one next to a request by
// name, as in "cancel order A1048, the lid". A word that is missing here only costs a person a look,
// so no word for what could be a part of a product belongs here.
const PLAIN_WORDS = [
    // The request, and the order
    'cancel\\w*|call(ing)?|off|order(ed)?|orderid|number|placed|made|bought|got|refund|money|back|full',
    'address|colou?r|size|mistake|accident|wrong|picked|changed?|mind|plans?|decided|longer|need(ed)?|want(ed)?',
    'send|sent|about|everything|whole|entire|thing',
    // Before it leaves, and why
    'ship(s|ped|ping|ment)?|dispatch(ed|es)?|deliver(s|y|ed)?|arrives?|arrived|goes|go|out|late|delay(ed)?',
    'found|cheaper|elsewhere|somewhere|else|twice|duplicate|accidentally|mistakenly|reali[sz]ed|moving|moved|afford',
    'instead|must|should|possibly|may|might|able|unable|unfortunately|really|too|since|until|while|later',
    // Politeness
    'hi|hello|hey|dear|please|thanks?|you|your|many|much|kind(ly)?|best|regards|cheers|sorry|ok|advance|confirm\\w*|help|request(ing)?|ask(ing)?|wish|hope',
    'good|very|nice|great|lovely|wonderful|warm(est)?|kindest|sincerely|yours|faithfully|team|everyone|sir|madam',
    'appreciated?|grateful|apologi[sz]e|apologies|trouble|inconvenience|time|understanding|weekend|night',
    // When
    'today|yesterday|tonight|morning|afternoon|evening|day|week|month|hour|minute|moment',
    'now|just|ago|already|earlier|before|after|soon|yet|still|again|immediately|asap|when|possible|right|away',
    // The rest of a plain sentence
    "i|i'(d|m|ve|ll)|me|my|we|us|our|it|it's|this|that|the|a|an|and|or|but|so|because|as|if|all|any",
    "of|on|in|at|to|for|from|with|by|not|no|do|does|did|is|are|was|were|am|be|been|home",
    "have|has|had|can|could|would|will|like|get|let|know|how|there|then|them|anymore|also|actually",
    "(do|does|did|is|are|was|were|has|have|had|ca|could|would|wo)n't|cannot|these|those|both|two",
    // Spanish
    '(cancel|anul)\\w*|pedido|pedi(do)?|compre|comprado|hice|hecho|puse|acabo|hacer|numero|dinero',
    'reembols\\w*|devol\\w*|devuel\\w*|completo|total|todo',
    'direccion|color|equivoque|equivocad[oa]|equivocacion|error|cambie|cambiado|opinion|idea',
    'hola|buen[oa]s?|dias?|tardes?|noches?|saludos?|cordial(es)?|atentamente|gracias|much(as|isimas)|antemano',
    'favor|disculpen|siento|muy|mal',
    'hoy|ayer|anoche|manana|tarde|ahora|ya|antes|hace|todavia|aun|envi(o|a|ar|en|ado|aron)|salga|llegue|llegado|entreg(a|ar|ado|uen)|posible|pronto|cuanto',
    'quiero|queria|quisiera|necesito|puedo|puede[n]?|he|hemos|ha|es|esta|este|yo|nos|mi|mis',
    'ambos|ambas|dos|el|la|las|lo|los|un|una|y|o|pero|porque|que|como|si|de|del|en|con|por|para|al|se',
].join('|');
const PLAIN_WORD = new RegExp(`^(${PLAIN_WORDS})$`);
const isPlain = (text: string) => (text.match(/[\p{L}\d']+/gu) ?? []).every((word) => PLAIN_WORD.test(word));

// What differs between asking for money back and asking to cancel
interface Wording {
    // Ways to ask for the order as a whole
    whole: string;
    // A request in English or Spanish. The items of another language can't be read: "un des deux mugs".
    request: RegExp;
    // Only a refund can be of a part, so only there does it matter which items the request itself names,
    // and whether a number is a smaller sum of money
    parts: boolean;
}

const REFUND: Wording = {
    whole: WHOLE,
    request: /\b(refund\w*|return(s|ed|ing)?|money|(send|sending|sent)( (it|them))? back|reimburse\w*|reembols\w*|devol\w*|devuel\w*|dinero)\b/,
    parts: true,
};
const CANCEL: Wording = {
    whole: CANCEL_WHOLE,
    request: /\b(cancel\w*|call(ing)? ((it|this|that|my order) )?off|anul\w*)\b/,
    parts: false,
};

// How long ago, how long for and how often. "a few days" is no share of anything.
const HOW_MANY = `\\d+|${NUMBER}|half an?|(a )?few|(a )?couple( of)?|a|an|several|some|un par de|un[oa]s cuant[oa]s|un|una|un[oa]s|algun[oa]s|vari[oa]s|poc[oa]s`;
const HOW_LONG = `\\b(\\d+ (to|or) )?(${HOW_MANY})( (working|business|more|full|whole))?[ -](days?|weeks?|months?|years?|hours?|minutes?|times?|dias?|semanas?|mes(es)?|anos?|horas?|minutos?|vez|veces)\\b( (and a half|or (two|so)|y medi[oa]))?`;
const TIMES = new RegExp(HOW_LONG, 'g');
// Numbers that count no items: how long ago, and how big
const NOT_A_COUNT = new RegExp(
    [
        HOW_LONG,
        '\\b\\d+([.,]\\d+)? ?(v|w|volts?|watts?|cm|mm|ml|kg)\\b',
        '\\b(the other day|no one|el otro dia)\\b',
    ].join('|'),
    'g',
);
// What is left of a ticket for several items once its items were read, and still picks out some of them
const PICKS = new RegExp(
    `\\b(${NUMBER}|${TENS}|\\d\\w*|x\\d+|single|another|others?|some|several|most|ones|rest|remaining|pair|dozen|(first|second|third|last) of|(the|my) (first|second|third|last)(?! (time|days?|weeks?|months?|years?|order|message|email|minute))|(el|la) (primer[oa]?|segund[oa]|tercer[oa]?|ultim[oa])(?! (vez|dia|semana|mes|ano|pedido|mensaje|correo))|at least|or more|more than(?! ;)|otr[oa]s?|una(?! (devolucion|pregunta|solicitud|respuesta|compra|duda|consulta|foto|grieta|vez|pena))|unas|unos|vari[oa]s|item|thing|piece|product|articulo|producto|pieza)\\b`,
);
// Two items, both of them
const BOTH = /\b(both|ambos|ambas|los dos|las dos|the two( of them)?)\b/g;
// Said of several items, these pick out the ones that are meant: "the broken mugs", "the mugs that leak"
const WHICH_BEFORE = /\b(chipped|cracked|broken|damaged) $/;
const WHICH_AFTER = /^ (that|which|que|rot[oa]s|danad[oa]s|rajad[oa]s|astillad[oa]s)\b/;
// Words that leave something out of what is asked for, or keep it
const LEAVES_OUT = new RegExp(
    [
        '\\b(except|excluding|exception of|apart from|aside from|besides|other than|but not|not including|not counting|without|instead of|minus|excepto|salvo)\\b',
        '\\b(sin (el|la|los|las|un|una|mi|mis)|sin (contar|incluir)|no incluy\\w*)\\b',
        '\\b(all|everything) but\\b',
        '\\b(order|orderid|thing) but (the|my|one|for)\\b',
        '\\bkeep(ing)?\\b(?! (me|us|in (touch|mind))\\b)',
        "\\b(i|we)('ve| have)? kept\\b",
        '\\b(hold|holding|hang|hanging) on ?to\\b',
        '\\b(me|nos) (quedo|quedamos|quede|quedare|quedaremos|(voy|vamos) a quedar)\\b',
        '\\b(quedar(me|nos)|conserv(o|amos|ar|are|aremos))\\b',
        '\\btodos? menos\\b',
        '(?<!\\b(al|por lo) )\\bmenos (el|la|los|las|un|una)\\b',
    ].join('|'),
);
// After a list of items, a verb that may make the last of them the start of another clause, as in
// "refund the shelf and the mugs are lovely". A list that opens its sentence is that verb's subject.
const PREDICATE =
    /^('s|'re|( (really|all|both|still|also|actually))* (is|are|was|were|has|have|had|do|does|did|isn't|aren't|wasn't|weren't|don't|doesn't|didn't|can|can't|could|will|won't|would|looks?|looked|seems?|seemed|fits?|works?|stays?|arrived|came|es|son|esta|estan|era|eran|fue|fueron|queda|quedan|me gustan?))\b/;
const OPENS = /(^|[.!?:] ?)((the|my|both|el|la|los|las|mi|mis) )*$/;

interface Mention {
    start: number;
    end: number;
    // The order's lines that the word can mean
    lines: OrderLine[];
    // How many of them, or all of them, or several with no number, or one with no saying which
    count: number | 'all' | 'several' | 'which';
}

const lastWord = (name: string) => plain(name).toLowerCase().split(' ').at(-1)!;
const nounsOf = (line: OrderLine) => NOUNS[lastWord(line.name)] ?? [lastWord(line.name), `${lastWord(line.name)}s`];
// The longest first, so that "cushion covers" is not read as "cushion"
const either = (words: string[]) => [...new Set(words)].sort((a, b) => b.length - a.length).join('|');
const unitsOf = (lines: OrderLine[]) => lines.reduce((sum, line) => sum + line.quantity, 0);
const numberOf = (word: string) => NUMBER_WORDS[word] ?? Number(word);
const unclear = (why: string) => ({ unclear: why });
const describing = (order: Order) =>
    `${either(order.lines.flatMap((line) => plain(line.name).toLowerCase().split(' ')))}|${DESCRIBING}`;

// Said after "for" or "of", these say what is wanted back or when, and name no part of the order. They
// count so only where the clause ends or a reason follows: not "for a refund on the pot".
const NO_THING = [
    '((a|the) )?(full )?refund|(my|the) money( back)?|today|yesterday|this (morning|afternoon|evening)',
    '((un|el) )?reembolso( completo| total)?|(recibir|obtener) (un|el|mi) reembolso( completo| total)?',
    '(mi|el) dinero|que me (devuelvan|reembolsen)( (el|mi) dinero)?|hoy|ayer|esta (manana|tarde)',
].join('|');
const CLAUSE_ENDS =
    '(( ?,)? (please|por favor|thanks|thank you|gracias|because|as|since|porque|ya que)\\b|, (i|it|we|orderid)\\b| ?[.!?;]|$)';
const ONLY_WHY_OR_WHEN = `(?! (${NO_THING})( (${NO_THING}))*${CLAUSE_ENDS})`;

// An order number set in brackets, or after a colon or "#", reads as one that is not
const bare = (text: string) =>
    text
        .replace(/ ?[[(] ?orderid ?[\])]/g, ' orderid')
        .replace(/\b(order|pedido|number|numero|no\.?)( ?[:#])+ ?(?=orderid\b)/g, '$1 ');

// Whether a phrase that would ask for the whole order is itself about something else: "cancel the order
// for the pot", "the pot on my order cancelled", "my pot order cancelled". The order's items are each
// written as "|" in `rest`.
function narrowsCancel(rest: string, order: Order): boolean {
    const item = (determiners: string) => `( (${determiners}))?( (${describing(order)})){0,3} \\|`;
    const adjective = '(whole|entire|full|recent|last|latest|new)';
    const cancelled = 'order( orderid)?( to be)? cancell?ed\\b';
    return new RegExp(
        [
            `\\b(${CANCEL_VERB}|cancell?ation (of|for|on))${THE_ORDER} (for|of)\\b` +
                `(?! (me|us|both|orderid)\\b|${item('the|my|this|that|these|those|our')})${ONLY_WHY_OR_WHEN}`,
            `(\\b${ANULA}|\\b(cancelacion|anulacion) (de|del))${EL_PEDIDO} (de|del|para)\\b` +
                `(?! orderid\\b|${item('el|la|los|las|mi|mis|este|esta|estos|estas')})${ONLY_WHY_OR_WHEN}`,
            `(?<!(\\||\\ball|\\bwhole|\\beverything) )\\b(on|in|from|of)( (my|the|this|that|our))?( ${adjective})? ${cancelled}`,
            `\\b(my|the|this|that|our) (?!(${adjective.slice(1, -1)}|orderid)\\b)\\w+ ${cancelled}`,
        ].join('|'),
    ).test(rest);
}

// The words of the sentence that comes next, whatever punctuation is before it
const FOLLOWS = /^[^\p{L}\d|]*([^.!?]*)/u;
// What is before it in its own sentence, and the whole of the sentence before that
const PRECEDES = /([^.!?]*[.!?]+)?[^.!?]*$/;

// Whether a cancellation may mean a thing that code doesn't know. The order's items are each written
// as "|" in `rest`.
function mayMeanUnknown(rest: string, order: Order): boolean {
    // The words of an item's name are part of it: "the linen covers". And the dots of "i.e." end no sentence.
    const marked = rest
        .replace(new RegExp(`\\b((${describing(order)}) )+(?=\\|)`, 'g'), '')
        .replace(/\b\p{L}(\.\p{L}\b)+\.?/gu, (short) => short.replaceAll('.', ''));

    // With the order named, or its items right after the verb, what is next to the request can still be what
    // is meant: "cancel order A1048, the lid", "cancel both covers, the zips", "About the lid. Please cancel
    // order A1048." After it, that is read to the end of the sentence, or of the next one where the request
    // ends its own; before it, from the start of the sentence before.
    const byName = `${CANCEL_BY_NAME}|\\b${CANCEL_VERB}( (the|my|this|that))? (everything|(whole|entire) (order|thing))\\b`;
    const items = `\\b(${CANCEL_VERB}|${ANULA})( (both|all|the two|ambos|ambas|los dos|las dos|todos|todas))?( of)?( (the|my|these|those|our|this|that|el|la|los|las|mi|mis))?( ${NUMBER})? \\|+`;
    const politely = '( ?,? ?(please|por favor|thanks|thank you|gracias)\\b)*';
    const requests = [...marked.matchAll(new RegExp(`(${byName}|${items})${politely}`, 'g'))];
    const besideUnknown = requests.some(
        ({ 0: phrase, index }) =>
            !isPlain(PRECEDES.exec(marked.slice(0, index))![0]) ||
            !isPlain(FOLLOWS.exec(marked.slice(index + phrase.length))![1]),
    );
    if (besideUnknown) return true;
    // A "cancel it" beside it still only points: "The lid. Please cancel it. Confirm the cancellation of
    // the order."
    if (requests.length && !new RegExp(CANCEL_BY_PRONOUN).test(marked)) return false;

    // The items themselves, right after the verb, say what "it" is: "cancel both covers"
    return !new RegExp(items).test(marked) && !isPlain(marked);
}

// What adds a further thing to an item, as in "the mug and the lid" or "the mug from orderid, plus a lid".
// The word that it captures is the first one that says what is added.
const ADDING = '(and|plus|y|e|as well as|along with|together with|junto con)';
const BEFORE_A_THING =
    'also|too|then|even|just|as well|please|por favor|tambien|ademas|the|a|an|my|this|that|these|those|our|its|el|la|los|las|un|una|mi|mis|su';
// A sentence that opens with one of these goes on with the one before it: "Plus the lid."
const GOES_FURTHER = '(?:also|and|plus|as well as|along with|together with|y|tambien|ademas)';
// A further thing may be set in brackets: "the mug (and the lid)"
const BRACKET = '[\\[(] ?';
const JOINS =
    ` ?(${BRACKET})?[,&+]| ?[.!?] (${BRACKET})?${GOES_FURTHER}(?![\\w'])` +
    `| ?${BRACKET}(${ADDING}|${GOES_FURTHER})(?![\\w'])| ${ADDING}(?![\\w'])`;
// Skipped before what is added, as "for" and "de" may come again: "for the mug and for the lid"
const SKIPPED = `${BEFORE_A_THING}|for|of|on|de|del|por|para`;
// What follows a join, up to the first word that says what is added, which is captured
const ADDED_WORD = `(${JOINS}| ?;| (${SKIPPED})(?![\\w']))*` + ` ?(?!(${SKIPPED})(?![\\w']))([\\p{L}'-]+)`;
// An item, with what may follow it before the next thing: the order that it is from, and "please"
const AFTER_ITEM =
    '\\|( please| por favor)?' +
    '( (from|on|in|of|de|del|en)( (my|the|this|that|our|el|mi|este))?( (order|pedido))?( (number|numero|no\\.?))?)?' +
    '( ?,? ?orderid\\b)?( please| por favor)?';
// A join right after an item, or after the order that it is from
const ADDED = new RegExp(`${AFTER_ITEM}(${JOINS}| ?;)${ADDED_WORD}`, 'gu');
// A join anywhere further on. Not ";", which may stand for how long ago.
const ADDED_LATER = new RegExp(`(${JOINS})${ADDED_WORD}`, 'gu');
// "With the lid." goes on with the one before it too, but "With kind regards" does not
const WITH_A_THING = '(?:with|con) (?:the|its|a|an|el|la|su|un|una)';
const NEXT_SENTENCE = new RegExp(
    `(?<=[.!?]) (?!(?:${BRACKET})?(?:${GOES_FURTHER}|${WITH_A_THING})(?![\\w'])|orderid\\b)`,
);
// "With" and "con" add a thing, as in "the mug with the lid", and also describe the item, as in "the mug
// with a crack". What follows one, to the end of its clause, is captured.
const WITH = `(?: ?,)? ?(?<![\\p{L}'-])(?:with|con)(?![\\p{L}'-])`;
// A digit or "/" is part of a word: "2 lids", and "on/off", which is not the "on" that ends a clause
const WORD = "[\\p{L}\\d'/-]";
// A word doesn't start or end with "-" or "/", so a dash that stands alone ends the phrase
const WHOLE_WORD = `'?[\\p{L}\\d](?:${WORD}*[\\p{L}\\d'])?`;
const ENDS_CLAUSE =
    'and|plus|or|but|because|since|as|that|which|who|so|if|when|for|from|in|on|at|to|please|thanks|thank|y|e|o|pero|porque|que|para|por|en|de|del|gracias';
// A "that" right after "with" ends nothing, as in "with that lid"
const WITH_PHRASE = `${WITH}((?: that(?!${WORD}))?(?: (?!(?:${ENDS_CLAUSE})(?!${WORD}))${WHOLE_WORD})*)`;
const WITH_AFTER_ITEM = new RegExp(`${AFTER_ITEM}${WITH_PHRASE}`, 'gu');
const WITH_LATER = new RegExp(WITH_PHRASE, 'gu');
// Words that come before the word for a thing
const DETERMINERS = 'the|a|an|its|my|your|his|her|our|their|some|el|la|los|las|un|una|su|sus|mi|mis';
// What may be set around the words that follow "with", and the ";" that stands for a sum or a time. Such a
// mark is taken out before those words are read only where no word for a thing has come yet, as in "with
// (the) lid" or "with a ; crack", or where it is before the "with". Anywhere else it ends the phrase: "with
// the lid; it arrived broken".
const MARKS = '(?: ?[()[\\]"“”«»;:–—]| -+(?= ))+ ?';
const AROUND = new RegExp(
    `(?<=(?<![\\p{L}'-])(?:with|con|that|${DETERMINERS}))${MARKS}|${MARKS}(?=(?:with|con)(?![\\p{L}'-]))`,
    'gu',
);
// A word for damage or for what is wrong, as in "with the chipped handle", or a name that is only a way to
// pay, makes what follows "with" no added thing. No word for a thing that could be added belongs here.
const DESCRIPTION = new RegExp(
    '^(' +
        [
            'cracks?|chips?|scratch(es)?|dents?|holes?|stains?|marks?|damage|defects?|flaws?|faults?|problems?|issues?|quality',
            'chipped|cracked|broken|damaged|scratched|dented|stained|torn|bent|crushed|snapped|shattered|smashed|loose|crooked|faulty|defective|missing',
            'grietas?|rajas?|rajaduras?|fisuras?|mellas?|golpes?|aranazos?|rasgunos?|rayon(es)?|abolladuras?|agujeros?',
            'manchas?|danos?|defectos?|desperfectos?|roturas?|fallos?|problemas?|calidad',
            '(rot|rajad|astillad|agrietad|desportillad|mellad|danad|rayad|manchad|abollad|torcid|suelt|defectuos)[oa]s?',
            'paypal|visa|mastercard',
        ].join('|') +
        ')$',
);
// A card or cash may also be a thing that is added, as in "with the gift card". It is a means of payment
// only right after a word for paying, as in "paid with my credit card".
const PAID_WITH = /\b(paid|pay|paying|pago|pague|pagado|pagada|pagamos)( for)?( it|( (the|my|this|that))? \|+)? (with|con)$/;
const MEANS = /^(card|cash|credit|debit|gift|tarjeta|efectivo)$/;
// What follows "with" was cut off if it ends on one of these, with no item and no end of sentence next
const DETERMINER = new RegExp(`(^| )(${DETERMINERS})$`);
const WITH_AGAIN = /(?<![\p{L}'-])(?:with|con)(?![\p{L}'-])/u;
// A sentence of its own may close with an adding word instead: "The lid too.", "La tapa también, gracias."
// Only where the word ends the clause, so that "too late" adds nothing. A reason ends it too, and so does
// a dash, which needs spaces around it only when it is a hyphen.
const AS_ADDED = "(?<![\\w'])(?:too|also|as well|tambien)(?![\\w'])";
const CLOSES_AS_ADDED = new RegExp(
    AS_ADDED +
        '(?: ?,? ?(?:please|por favor|thanks|thank you|gracias|orderid)\\b)*' +
        '(?= ?(?:[,;:()\\[\\]–—]|--)| - | (?:because|as|since|porque|ya que)\\b|$)',
    'gu',
);
// In such a sentence these say how an item is, and name no other: "It arrived chipped too."
const HOW_IT_IS = new RegExp(`^(${DESCRIBING}|(rot|rajad|astillad|danad)[oa])$`);
// Words that are not plain ones, but go on with the sentence and name no thing
const GOES_ON = /^(they|he|she|which|that's|there's|return(ing)?|give|issue|email|reply|contact|tell|estan|llego|llegaron)$/;
// Plain words in a cancellation that, added to an item, ask for money that is not for it
const FEE = /^(shipping|delivery|postage|envio)$/;

// Whether what follows "with" adds no thing: it describes the item, says what the item has none of, says
// what was paid with, or has only plain words, as in "with thanks"
function addsNothing(match: RegExpExecArray): boolean {
    const phrase = match.at(-1)!;
    const end = match.index + match[0].length;
    if (DETERMINER.test(phrase) && !/^ ?([.!?]|\||$)/.test(match.input.slice(end))) return false;
    const paid = PAID_WITH.test(match.input.slice(0, end - phrase.length));
    // Each "with" is judged on its own: "with a crack with the lid"
    return phrase.split(WITH_AGAIN).every((part, i) => {
        const words = part.match(/[\p{L}\d'-]+/gu) ?? [];
        if (words.some((word) => FEE.test(word))) return false;
        if (paid && i === 0 && isPlain(words.filter((word) => !MEANS.test(word)).join(' '))) return true;
        return words[0] === 'no' || words.some((word) => DESCRIPTION.test(word)) || isPlain(part);
    });
}

// Whether something that code doesn't know is added to an item: right after one, further on in a
// sentence that asks for it, as in "refund the mug I ordered and the lid", or in a later sentence that
// closes a clause by saying that it is one more, where any word before that may name it: "Can you refund
// the lid too?" The order's items are each written as "|" in `rest`.
function addsUnknown(rest: string, order: Order, request: RegExp): boolean {
    // The words of an item's name are part of it: "and the narrow oak bookcase"
    const marked = bare(rest).replace(new RegExp(`\\b((${describing(order)}) )+(?=\\|)`, 'g'), '');
    const asking = marked.split(NEXT_SENTENCE).filter((sentence) => sentence.includes('|') && request.test(sentence));
    // In a sentence that asks, only what comes after its first item is further on
    const found = (right: RegExp, later: RegExp, tidy = (text: string) => text) => [
        ...tidy(marked).matchAll(right),
        ...asking.map(tidy).flatMap((text) => [...text.matchAll(later)].filter(({ index }) => index > text.indexOf('|'))),
    ];
    const unwrapped = (text: string) => text.replace(AROUND, ' ');
    const alone = marked
        .split(/[.!?]+/)
        .slice(1)
        .flatMap((sentence) => {
            // Up to the last such word: "It arrived chipped too, the lid too."
            const found = [...sentence.trimEnd().matchAll(CLOSES_AS_ADDED)].at(-1);
            if (!found) return [];
            // An adding word before it names nothing
            const before = sentence.slice(0, found.index).replace(new RegExp(AS_ADDED, 'gu'), ' ');
            return before.match(/[\p{L}'-]+/gu) ?? [];
        })
        .filter((word) => !HOW_IT_IS.test(word));
    const joined = found(ADDED, ADDED_LATER).map((match) => match.at(-1)!);
    return (
        [...joined, ...alone].some((word) => FEE.test(word) || (!isPlain(word) && !GOES_ON.test(word))) ||
        found(WITH_AFTER_ITEM, WITH_LATER, unwrapped).some((match) => !addsNothing(match))
    );
}

// The words for the order's items where the ticket has them, each with what is said of how many
function readMentions(text: string, order: Order): Mention[] | string {
    const own = either(order.lines.flatMap((line) => nounsOf(line).flatMap((words) => words.split('|'))));
    // "one of the two", "both", "all six", "a chipped", "una de las"
    const before = new RegExp(
        `\\b(?<count>${NUMBER}|a single|single|a|an|un|una|both|all|ambos|ambas|todos|todas)(?<of> of| de)?` +
            `(?: (?:the|my|these|those|our|las|los|mis|estas|estos))?(?: (?<total>${NUMBER}))?(?: (?:${describing(order)})){0,2} $`,
    );

    const mentions: Mention[] = [];
    // "a cup of tea" is not a mug that was bought
    for (const found of text.matchAll(new RegExp(`\\b(${own})\\b(?! of (tea|coffee)| de (te|cafe))`, 'g'))) {
        const word = found[0];
        const lines = order.lines.filter((line) => nounsOf(line).some((words) => words.split('|').includes(word)));
        const several = lines.some((line) => nounsOf(line)[1].split('|').includes(word));
        const quantifier = before.exec(text.slice(0, found.index));
        const { count: said, of, total } = quantifier?.groups ?? {};
        const units = unitsOf(lines);
        if (PIECES.test(word) && (!several || said)) return 'It is about some of the plates of a set.';
        const which = WHICH_BEFORE.test(text.slice(0, found.index)) || WHICH_AFTER.test(text.slice(found.index + word.length));
        // Of two, "several" can only be both
        if (several && !said && units > 2 && which) return `It can’t be told which of the ${word} are meant.`;

        let count: Mention['count'] = several ? 'several' : units === 1 ? 1 : 'which';
        if (said) {
            if (total && numberOf(total) !== units && (of || /^(both|all|tod)/.test(said))) {
                return 'The number of items in the ticket is not the order’s.';
            }
            if (/^(both|amb)/.test(said)) {
                if (units !== 2) return 'It says "both", and that is not how many there are.';
                count = 'all';
            } else if (/^(all|tod)/.test(said)) {
                count = 'all';
            } else {
                count = /^(a|an|un|una|a single|single)$/.test(said) ? 1 : numberOf(said);
                if (count > units) return 'It names more items than were bought.';
            }
        }
        mentions.push({ start: quantifier?.index ?? found.index, end: found.index + word.length, lines, count });
    }
    return mentions;
}

// How two of the order's items are joined, as in "the shelf and one mug", or null. Without a join one
// of them may only be spoken of: "the mugs don't fit on the shelf".
function joinOf(between: string, order: Order): 'and' | 'comma' | null {
    const joined = '(?<joined>,| ?,? ?(and|y|e|plus|&|as well as))';
    const list = `^${joined}( (the|my|el|la|los|las|mi|mis))?( (${describing(order)})){0,3} $`;
    const found = new RegExp(list).exec(between);
    if (!found) return null;
    return found.groups!.joined === ',' ? 'comma' : 'and';
}

// The lines that a request itself names, as in "money back for the shelf and one mug". An item that is
// only spoken of may be one that is fine, or one that is kept.
function linesAskedFor(text: string, mentions: Mention[], order: Order): Set<OrderLine> {
    const request = new RegExp(
        "(?<!(\\bnot|n't|\\bnever|\\bno)\\b[^.!?,;]{0,30})" +
            '\\b(refund(ing)?|return(ing)?|send(ing)?( (it|them))? back|money back|reimburse|reembols\\w*|devolver(me)?|devolucion|dinero)' +
            '( me)?( (for|on|of|de|del|por))?( (just|only|solo|solamente))?' +
            '( (the|my|this|that|these|those|our|el|la|los|las|mi|mis|este|esta|estos|estas))?' +
            `( (${describing(order)})){0,3} $`,
    );
    const named = new Set<OrderLine>();
    let tied = false;
    let end = 0;
    for (const mention of mentions) {
        const joined: boolean = tied && joinOf(text.slice(end, mention.start), order) !== null;
        tied = joined || request.test(text.slice(0, mention.start));
        end = mention.end;
        if (tied) for (const line of mention.lines) named.add(line);
    }
    return named;
}

// How many of each line the mentions ask for, or why that can't be told
function countLines(text: string, mentions: Mention[], order: Order): Map<OrderLine, number> | string {
    // From the end, as a comma joins two items only in a list that "and" closes further on. A comma
    // alone may start another clause: "refund the shelf, the mugs are lovely".
    let closed = false;
    for (let i = mentions.length - 1; i > 0; i--) {
        const [one, next] = [mentions[i - 1], mentions[i]];
        const same = one.lines.length === next.lines.length && one.lines.every((line) => next.lines.includes(line));
        if (same) {
            closed = false;
            continue;
        }
        const join = joinOf(text.slice(one.end, next.start), order);
        if (join === 'and') closed = true;
        const list = join === 'and' || (join === 'comma' && closed);
        const runsOn = PREDICATE.test(text.slice(next.end)) && !OPENS.test(text.slice(0, one.start));
        if (!list || runsOn) return 'It names different items, and not as one list.';
    }

    const said = new Map<OrderLine, Set<number | null>>();
    for (const { lines, count } of mentions) {
        // A word for two lines, such as "lamps" for two kinds of lamp, can only mean all of both
        if (lines.length > 1 && count !== 'all' && count !== 'several' && count !== unitsOf(lines)) {
            return 'It can’t be told which of the items is meant.';
        }
        for (const line of lines) {
            const counts = said.get(line) ?? new Set();
            said.set(line, counts);
            const all = count === 'all' || count === 'several' || lines.length > 1;
            counts.add(all ? line.quantity : count === 'which' ? null : count);
        }
    }

    const asked = new Map<OrderLine, number>();
    for (const [line, counts] of said) {
        // "one of the mugs is chipped, refund the mug": a "one" that was said settles "the mug". Any other
        // number may be how many were bought, as in "I got both mugs, refund the chipped mug".
        const numbers = [...counts].filter((count) => count !== null);
        if (numbers.length !== 1 || (counts.has(null) && numbers[0] !== 1)) {
            return `It can’t be told how many of the ${line.name} are meant.`;
        }
        asked.set(line, numbers[0]);
    }
    return asked;
}

// The lines a ticket names, with how many of each, and the sums of money it writes
type Read = { counts: Map<OrderLine, number>; sums: string[] } | { unclear: string };

function read(ticket: string, order: Order, language: string, wording: Wording): Read {
    const tidy = (written: string) => written.toLowerCase().replace(/\s+/g, ' ');
    // Before the dates are taken out, as "1/2" reads as one
    if (SHARE.test(tidy(plain(ticket)).replace(TIMES, ';'))) return unclear('It asks for a share of what was paid.');
    let text = tidy(readDates(ticket, 'en').rest);
    for (const id of writtenOrderIds(ticket)) {
        text = text.replace(new RegExp(`#?\\ba[- ]?${id.slice(1)}\\b`, 'g'), 'orderid');
    }

    // The sums of money are compared with the answer at the end, and their figures count nothing
    const sums = [...readAmounts(text)];
    for (const [, shown] of sums) text = text.replaceAll(shown, ';');
    if (MONEY_WORDS.test(text)) return unclear('It names a sum of money that can’t be read.');
    text = text.replace(NOT_A_COUNT, ';');
    if (!wording.parts) text = bare(text);

    const units = unitsOf(order.lines);
    const mentions = readMentions(text, order);
    if (typeof mentions === 'string') return unclear(mentions);

    // Another of the shop's products, and none of the order's
    const own = new Set(order.lines.flatMap((line) => nounsOf(line).flatMap((words) => words.split('|'))));
    const others = Object.values(NOUNS)
        .flatMap((forms) => forms.flatMap((words) => words.split('|')))
        .filter((word) => !own.has(word) && !VAGUE.test(word));
    const other = new RegExp(`\\b(the|a|an|my|this|that|these|those|el|la|los|las|un|una|mi|mis|del) (\\w+ )?(${either(others)})\\b`);
    if (!mentions.length && other.test(text)) return unclear('It names a product that is not on the order.');

    // "just the shade": a part of something that has one price
    const only = /\b(?:just|only|solo|solamente)(?: for)? (?:the|el|la|los|las) ([\w ]+)|\bthe (\w+) only\b/g;
    const whole = new RegExp(`^(\\w+ )?(${either([...own])}|order|orderid|money|pedido|dinero)\\b`);
    if ([...text.matchAll(only)].some(([, after, last]) => !whole.test(after ?? last))) {
        return unclear('It asks for only a part of something.');
    }

    let asked = new Map(order.lines.map((line) => [line, line.quantity]));
    if (wording.parts && units === 1 && BARE_SUM.test(text)) return unclear('It names a number that may be a smaller sum of money.');
    // With one item there is nothing to pick from, unless the ticket counts more of them
    if (units > 1) {
        const leftOut = new RegExp(`\\bnot (the|my) (${either([...own, ...others])})\\b`);
        if (LEAVES_OUT.test(text) || leftOut.test(text)) return unclear('It leaves something out.');
        if (!['en', 'es'].includes(language) || !wording.request.test(text)) {
            return unclear('Its items can be read only in a request in English or Spanish.');
        }

        const asWhole = new RegExp(wording.whole, 'g');
        let rest = text;
        // Not ";", which stands for how long ago: "more than one mug" is not "more than a week"
        for (const { start, end } of mentions) rest = rest.slice(0, start) + '|'.repeat(end - start) + rest.slice(end);
        if (!wording.parts && narrowsCancel(rest, order)) {
            return unclear('It asks to cancel something that code can’t read.');
        }
        const marked = rest;
        rest = rest.replace(asWhole, ';');
        const both = units === 2 && rest.search(BOTH) >= 0;
        if (both) rest = rest.replace(BOTH, ';');
        // Of more than two, "both" is left over and picks out some
        if (PICKS.test(rest) || rest.search(BOTH) >= 0) {
            return unclear('It picks out items in a way that can’t be read.');
        }

        // "cancel the pot": what is named is neither the order nor a word for one of its items
        const elsewhere = `\\b(${CANCEL_VERB}|${ANULA}) (the|my|this|that|these|those|el|la|los|las|mi|mis)\\b`;
        if (!wording.parts && new RegExp(`${elsewhere}(?!( (${describing(order)})){0,3} \\|)`).test(rest)) {
            return unclear('It asks to cancel something that code can’t read.');
        }

        // After the checks above, whose reasons say more
        if (!wording.parts && mayMeanUnknown(marked, order)) {
            return unclear('It may mean something that code can’t read.');
        }

        const asksAll = text.search(asWhole) >= 0 || both;
        if (mentions.length) {
            const counted = countLines(text, mentions, order);
            if (typeof counted === 'string') return unclear(counted);
            const isPart = order.lines.some((line) => counted.get(line) !== line.quantity);
            if (asksAll && isPart) return unclear('It asks for the whole order and for a part of it.');
            const named = isPart && wording.parts ? linesAskedFor(text, mentions, order) : null;
            if (named && [...counted.keys()].some((line) => !named.has(line))) {
                return unclear('It speaks of an item without asking for a refund of it.');
            }
            // A part may not be all that is meant if something else is named too: "the mug and the shelf"
            if (isPart && wording.parts && (other.test(text) || addsUnknown(marked, order, wording.request))) {
                return unclear('It names something that may not be on the order.');
            }
            asked = counted;
        } else if (!asksAll) {
            return unclear('It names none of the items, and doesn’t ask for the whole order.');
        }
    }

    return { counts: asked, sums: sums.map(([key]) => key) };
}

// The lines that were counted, as they are said, such as "1 x Stoneware mug"
const said = (order: Order, counts: Map<OrderLine, number>) =>
    order.lines
        .filter((line) => counts.has(line))
        .map((line) => `${counts.get(line)} x ${line.name}`)
        .join(' and ');

// Not the price of one item: "refund order A1042: $14" may ask for less than the items come to
const fits = (sums: string[], ...amounts: number[]) => sums.every((key) => amounts.some((cents) => key === `$${cents}`));
const WRONG_SUM = 'It names a sum of money that doesn’t fit the items.';

// The language is the sort's. It can only send a ticket to a person, and has no part in an amount.
export function askedRefund(ticket: string, order: Order, language = 'en'): Asked {
    const found = read(ticket, order, language, REFUND);
    if ('unclear' in found) return found;
    const { counts, sums } = found;
    const sum = order.lines.reduce((total, line) => total + (counts.get(line) ?? 0) * line.unitPriceCents, 0);
    const amountCents = Math.min(sum, order.paidCents);
    if (!fits(sums, amountCents, order.paidCents)) return unclear(WRONG_SUM);
    return { amountCents, part: amountCents < order.paidCents ? said(order, counts) : null };
}

// Whether a cancellation is meant for the whole order: null when it is, and if not, why code can't take
// it so. A request for a part of the order is one of those reasons.
export function notWholeCancel(ticket: string, order: Order, language = 'en'): string | null {
    // With one item too, where there is nothing that could be counted
    if (/\bpart of (order\b|#?a[- ]?\d{4}\b)/i.test(ticket)) return 'It is about a part of the order.';
    const found = read(ticket, order, language, CANCEL);
    if ('unclear' in found) return found.unclear;
    const { counts, sums } = found;
    if (order.lines.some((line) => counts.get(line) !== line.quantity)) {
        return `It asks to cancel only ${said(order, counts)}.`;
    }
    return fits(sums, order.paidCents) ? null : WRONG_SUM;
}
