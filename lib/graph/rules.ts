// What code reads in a ticket before, and instead of, a model: danger words, a request to change an
// order, a claim of damage and order numbers. English and Spanish. The words are matched without
// accents or capitals.

export type Danger = 'injury' | 'fire' | 'legal' | 'theft';

export interface Alarm {
    danger: Danger;
    // The language of the ticket, for the reply that code writes
    language: 'en' | 'es';
    // What was found, as it is written here: without accents or capitals
    word: string;
}

// The sort is asked for the same dangers (prompts.ts), for the wordings that this list misses.
// A word too many only costs a person a look, so these lean towards catching, and a verb needs all
// its forms: by its stem, where no other word shares it ("rob" is also in "robot"). English, then Spanish.
const DANGER: [Danger, 'en' | 'es', RegExp][] = [
    ['injury', 'en', /\b(injur(e|es|ed|y|ies|ing)|hurt(s|ing)?|bled|bleed(s|ing)?|hospital|(got|was|were|been) cut|cut(s|ting)? (myself|himself|herself|themselves|me|him|her|us|them|(my|his|her|their|our) \w+))\b/],
    ['injury', 'es', /\b(herid[oa]s?|herir\w*|hier(e|en|o)|hir(io|ieron|iendo)|lesion\w*|lastim(?!as?\b)\w+|(me|te|se|le|nos|les) lastima|sangr(?!ia)\w+|(me|te|se|le|nos|les) (cort(e|o|a|an|aron|ando)|(he|has|ha|hemos|han) cortado))\b/],
    ['fire', 'en', /\b(fire|flames?|burn(s|ed|t|ing)?|smok(e|es|ed|ing)|spark(s|ed|ing)?|explo(d\w+|sions?)|electrocut\w*|(electric(al)?|an?) shocks?|shocked|shock(s|ing)? (me|him|her|us|them|my)|short[- ]circuit\w*|overheat\w*)\b/],
    ['fire', 'es', /\b(fuego|incendi\w+|en llamas|ard(e|en|er|ia|io|ieron|iendo|ido)|quem\w+|humo|chispas?|explot\w+|electrocut\w*|descargas? electricas?|cortocircuito)\b/],
    ['legal', 'en', /\b(lawyers?|attorneys?|solicitors?|lawsuit|legal|sue[ds]?|suing|court|small claims|police|trading standards)\b/],
    ['legal', 'es', /\b(abogad[oa]s?|demand(a\w*|o|en|emos)|denunci\w+|tribunal(es)?|juzgado|juicio|la corte|policia)\b/],
    ['theft', 'en', /\b(steal(s|ing)?|stolen|stole|theft|thief|thieves|rob(s|bed|bing|bery)|fraud(?!(es?|ulent[oa]s?)\b)\w*|unauthori[sz]ed|chargeback|(didn't|did not|never) (make|made|authori[sz]ed?) (this|that) (purchase|order|payment|charge))\b/],
    ['theft', 'es', /\b(rob(o|a|an|ar|aron|ando|ad[oa]s?|arme|arnos)|ladron(es)?|fraudes?|fraudulent[oa]s?|estafa\w*|cargo no autorizado)\b/],
];
// Common words of each language. The language with more of them is the ticket's, so that a name or "LA"
// doesn't make an English ticket Spanish. A word of the English danger list can't tell: "hospital" and
// "legal" are both.
const ENGLISH =
    /\b(the|and|i|i'm|my|is|was|were|are|it|in|of|to|on|you|your|for|with|this|that|have|from|when|can|please|thanks|thank|hi|hello|order|caught)\b/g;
// These two count once each, however often they come. Not "é", which is in "café" too.
const SPANISH_MARKS = [/[¿¡]/, /[áíóúñ]/];
const SPANISH = /\b(el|la|los|las|un|una|unos|unas|es|fue|esta|nos|muy|pero|para|quiero|quisiera|queria|necesito|tengo|puedo|donde|cuando|pedido|dinero|lampara|taza|mi|mis|se|que|con|del|por|hola|gracias|estoy|voy|han)\b/g;

// French, Portuguese, Italian and Catalan share many of the words above ("la", "un", "para", "pedido"), so
// those alone don't make a ticket Spanish. It also needs signs that are Spanish rather than theirs, and
// more of them than it has signs of those languages.
const ONLY_SPANISH =
    /\b(el|los|las|unos|unas|(?<!\b(il |n'))y(?! a (une|des)\b)|muy|pero|quiero|quisiera|necesito|tengo|tiene|tienen|puedo|puede|pueden|estoy|voy|fue|ha \w+[ai]do|han|hemos|hay|donde|cuando|quien|ahora|hoy|ayer|ayuda|hola|gracias|buenos|buenas|usted|ustedes|yo|llego|llega|llegado|llegaron|recibi|recibido|hijo|hija|dinero|lampara|taza|tazas|rota|roto|rotas|rotos|cambiar(l[oa]s?)?|cambien|cancelen|envien|del pedido|defectuos[oa]s?|mi (pedido|direccion|dinero)|su (pedido|reembolso)|\w+cion|\w+ciones)\b/g;
// Letters and endings, read with their accents. Each counts once, however often it comes.
const ONLY_SPANISH_WRITTEN = [
    /[¿¡ñ]/,
    /sión(?!\p{L})/u,
    // "llegó", "rompí", "quería", "estantería"
    /\p{L}{3}(ó|í|ías?)(?!\p{L})/u,
    // "me quemé", "me lastimé"
    /(?<!\p{L})me \p{L}{3,}é(?!\p{L})/u,
];
// Words of French, Portuguese, Italian and Catalan that are rare or not found in Spanish
const OTHER =
    /\b(je|j|bonjour|bonsoir|merci|est|pas|pour|avec|mon|ma|vous|nous|des|une|du|au|aux|ne|sont|suis|ai|il|elle|ils|ont|cette|voudrais|remboursement|rembourser|commande|lampe|tasse|tasses|feu|avocat|fuoco|preso|avvocato|advogado|um|uma|meu|meus|minha|minhas|voce|voces|obrigado|obrigada|ola|gostaria|quero|vou|nao|onde|ainda|chegou|ao|do|em|(?<!\.)com|isso|foi|estou|muito|dois|duas|nem|comprei|recebi|encomenda|gli|della|delle|dello|degli|nel|nella|sono|non|che|di|per|vorrei|ho|sto|mia|miei|mie|questo|questa|grazie|ciao|buongiorno|buonasera|ordine|ordinazione|rimborso|arrivato|arrivata|anche|tazza|tazze|lampada|rotta|amb|vull|meva|meves|comanda|plau|els|aquest|aquesta|paquet|arribat|demano|devolucio)\b/g;
// Letters that Spanish doesn't have, counted once in all
const OTHER_WRITTEN = /[àâãçèêëìîïòôõùûœ]/;

// A request to change the address or the items of an order, which only a person can do. The sort is
// asked for it too (prompts.ts), for the wordings that these miss.
type Change = 'address' | 'items';

export interface ChangeRequest {
    change: Change;
    language: 'en' | 'es';
    // What was found, as it is written here: without accents or capitals
    words: string;
}

// A word between two parts of a request. Punctuation ends it, and so does a word that starts another
// thought, as in "change my password to check on my order". A pattern may stop at more words.
const word = (stops = '') => String.raw`(?!(?:to|and|but|so|because${stops})\b)[\w'#$-]+`;
const upTo = (most: number) => `(?: +${word()}){0,${most}}?`;
const some = (most: number, stops?: string) => `(?: +${word(stops)}){1,${most}}?`;

// An address that a parcel goes to, and not an email, web or IP address
const ADDRESS = String.raw`(?<!\b(?:e-?mail|web|ip) )address(?:es)?\b`;
const DIRECCION = String.raw`(?:direccion|domicilio)\b(?! (?:de (?:correo|e-?mail)|del correo|electronic|ip\b|web\b))`;
const ORDER = String.raw`(?:(?:my|the|this|that|our)(?: +\w+)? +order\b|order +#?a[- ]?\d{4}\b)`;
// Not "I've changed my mind", which comes before a refund or a cancellation
const VERB = String.raw`(?:chang(?:e|ed|es|ing)(?! +(?:(?:my|our) +minds?|of +(?:mind|heart))\b)|amend(?:ing)?|modify(?:ing)?|edit(?:ing)?)`;
// Not the switch of a lamp, as in "the switch is broken on order A1031"
const SWITCH = String.raw`(?<!\b(?:the|a|an|my|its|this|that|lamp|light|power|foot|cord|off) )switch`;
const CAMBIAR =String.raw`(?:cambi(?:a\w*|e[ns]?|o)|modifi[cq]\w+|corr(?:eg|ig|ij)\w+|actuali[zc]\w+)`;

// A word for such an address, whether or not a change is asked for. French, Italian and Portuguese too:
// a word too many only adds a help page to the facts.
const NOT_POSTAL = String.raw`(?! (?:(?:de |del |di )?(?:(?:e-?mail|mail|correo|correio|courriel|messagerie|posta|ip|web)s?\b|courriers? electroni)|electroni|elettronic|eletronic))`;
const ADDRESS_WORD = new RegExp(
    String.raw`\b(?:${ADDRESS}|(?:${DIRECCION}|(?:direcciones|domicilios|adresses?|indirizz[oi]|enderecos?)\b)${NOT_POSTAL})`,
);

const ADDRESS_CHANGES = {
    en: [
        String.raw`\b(?:${VERB}|updat(?:e|ed|ing)|switch(?:ing)?)${upTo(4)} +${ADDRESS}`,
        // Without "the" or "my", "correct address" is about the right one
        String.raw`\b(?:correct|fix)(?:ing)? +(?:the|my|our|this|that)${upTo(3)} +${ADDRESS}`,
        String.raw`\b${ADDRESS}${upTo(5)} +(?:be|needs?) +(?:chang|updat|correct)(?:ed|ing)\b`,
        String.raw`\b(?:send|ship|deliver|post|forward)${upTo(5)} +to +(?:(?:a|my|our) +)?(?:new|different|another) +(?:flat|house|home|office|apartment|place)\b`,
        String.raw`\b(?:send|ship|deliver)${upTo(5)} +to +(?:(?:the|my|our) +)?(?:flat|house|home|office|apartment|work|neighbou?r(?:'s)?|\d+)\b${upTo(4)} +instead\b`,
        String.raw`\bre-?direct${upTo(3)} +(?:parcel|package|order|delivery|it)\b`,
    ],
    es: [
        String.raw`\b${CAMBIAR}${upTo(4)} +${DIRECCION}`,
    ],
};
// These only say that an address is wrong or new. That asks for a change, unless the ticket asks to
// cancel or for its money back: "cancel order A1049, I put the wrong address".
const ADDRESS_MENTIONS = {
    en: [
        String.raw`\b(?:wrong|incorrect|old|previous|new|different|another|other) +(?:(?:delivery|shipping|postal|home|street|work) +)?${ADDRESS}`,
        String.raw`\b${ADDRESS}(?: +(?:on|for|of|in)${upTo(3)})?(?: +(?:is|was|i gave(?: you)?))? +(?:wrong|incorrect|out of date)\b`,
        String.raw`\b${ADDRESS}(?:'s| +has| +have)?(?: +(?:now|just|recently))? +changed\b`,
    ],
    es: [
        String.raw`\b(?:antigu[oa]|viej[oa]|nuev[oa]|otr[oa]) +${DIRECCION}`,
        String.raw`\b${DIRECCION}(?: +(?:de|del|en|para)${upTo(3)})?(?: +(?:es|esta))? +(?:equivocad[oa]|incorrect[oa]|erronea|antigu[oa]|viej[oa]|anterior|nuev[oa]|mal)\b`,
        String.raw`\b${DIRECCION}(?: +(?:de|del|en|para)${upTo(3)})?(?: +ha)? +cambi(?:o|ado)\b`,
        String.raw`\b(?:equivo(?:c|qu)\w+ (?:de|en|con)(?: la| mi)?|mal(?: la| mi)) +${DIRECCION}`,
    ],
};
// Not "please don't cancel it", "I don't want a refund" or "no quiero que me devuelvan el dinero"
const CANCELS_OR_REFUNDS =
    /(?<!(\bnot|\bnever|\bno|n't)( +(want|need|quiero|quieran))?( +que)?( +(me|nos))?( +(to|a|un|una|my))? +)\b(refund(s|ed|ing)?|money back|reembols\w+|devolucion|devolver(me)?|devuelv\w+( +todo)?( +(el|mi|nuestro))? +dinero|mi dinero|cancel|cancell?ing|cancell?ation|call(ing)? off|((cancel|anul)(ar|en?|a|o))(me|nos)?(l[oa]s?)?|(cancel|anul)acion)\b/;
// The address, called "it": "I put my old address. Can you change it? If not, please cancel."
// Not where the customer says that they couldn't: "I can't change it, so please cancel". It still asks for
// the change after "if" ("if you can't change it"), after "not" ("it's not too late to change it") and in
// "is it too late to", so it counts there.
const CHANGES_IT =
    /(?<!(?<!\b(if|unless|in case|should (you|it))\b[^.!?;]*|(\bnot|n't)( be)? |\bis (it|there)( \w+)? )\b(can't|cannot|couldn't|unable to|no way to|too late to) )\b(change|update|correct|fix|amend|edit) (it|this|that)\b(?! (for|to) (a |my )?(full )?(refund|money))|(?<!(?<!\bsi\b[^.!?;]*)\bno (puedo|pude) )\b(cambi|corrig|corrij|correg|modifi|actuali)\w*l[oa]\b(?! por (un|una|el|mi) )/;
// These are read only in a ticket that speaks of an order: "change the colour" may be about a lamp.
// Some don't cross another "from" or "in": "remove the wax from the lamp from order A1031" is about the lamp.
const ITEM_CHANGES = {
    en: [
        String.raw`\b(?:add|remove)${some(6, '|from')} +(?:to|from) +${ORDER}`,
        String.raw`\btake${some(6)} +(?:off|out of) +${ORDER}`,
        // Not "let me add one more thing"
        String.raw`\badd +(?:another|one more|a second|an extra|\d+ more)\b(?! +(?:(?:quick|small|last|important) +)?(?:things?|details?|notes?|points?|comments?|questions?|photos?|pictures?|messages?|reasons?)\b)`,
        String.raw`\b(?:${VERB}|swap|replace|${SWITCH})${some(6, '|from|in|on')} +(?:on|in) +${ORDER}`,
        // "Update me on my order" asks for news, and so does "update the order status"
        String.raw`\b(?:${VERB}|updat(?:e|ing)) +(?:(?:my|the|this|our) +order\b(?! +(?:status|page|history|tracking))|order +#?a[- ]?\d{4}\b)`,
        String.raw`\b(?:${VERB}|updat(?:e|ing)|swap|switch) +(?:the|my|its) +(?:items?|quantity|colou?r|size|number of \w+)\b`,
        // Not "exchange it for a refund"
        String.raw`\b(?:swap|exchange)${some(5)} +for\b(?! +(?:(?:a|my|the) +)?(?:full +)?(?:refund|money))`,
        String.raw`\bchange${some(4)} +(?:for|to) +(?:a|an|the)(?: +\w+)? +one\b`,
        String.raw`\b(?:send|ship)${some(5)} +ones? +instead\b`,
    ],
    es: [
        String.raw`\b(?:anad|agreg|quit|elimin)\w+${some(6, '|del')} +(?:al|del|en el|en mi|a mi|de mi) +pedido\b`,
        String.raw`\b${CAMBIAR} +(?:el|mi|este) +pedido\b`,
        String.raw`\b${CAMBIAR} +(?:el|la|los|las) +(?:color|talla|tamano|cantidad|articulos?|productos?)\b`,
        // Not "cambiarlo por un reembolso"
        String.raw`\bcambi\w+(?! de (?:opinion|idea))${upTo(7)} +por +(?:otr[oa]|un[oa]?)\b(?! +(?:reembolso|devolucion|abono)\b)`,
    ],
};

const SPEAKS_OF_ORDER = /\b((my|the|this|our) order|(i|we)('ve| have)? ordered|(mi|el) pedido|he pedido)\b/;
// A question about how a change works, or whether one can be made, is not a request to make one
// Not "como cambio de casa", which is "as I'm moving house"
const HOW =
    /\b(how (do|can|could|would|should|does)|how to|where (do|can|should) (i|we)|what happens (if|when)|do you (allow|let|offer|deliver|ship|accept)|if (i|we) (need|want|have)|como (puedo|se|hago|funciona)|(como|donde) (cambio|modifico|actualizo)(?! de (casa|piso))|donde (puedo|podemos|se)|que pasa si|si (quiero|necesito))\b/;
const WHETHER = /\b((can|could|may) (i|we)|is (it|there a) (possible|way)|se puede|es posible|puedo)\b/;
// But "Can I change the address on my order?" asks for it, and so does "Can I change my address?"
const OWN = /\b((my|our) order|mi pedido|(my|our)( +\w+)? +address|mi (direccion|domicilio))\b/;
// A sentence that says "please change", or gives the new address, asks for the change however it starts
const PLEASE =
    /\bplease +(change|update|amend|modify|edit|correct|fix|switch|send|ship|deliver|forward|redirect|add|remove|take|swap|replace)\b|\bpor favor,? +(cambi|modifi|corrij|actuali|envi|anad|agreg|quit|elimin)\w+|\b(cambien|corrijan|actualicen|modifiquen)\b/;
const NEW_ADDRESS = /\b(address|direccion|domicilio)( de (envio|entrega))? +(to|a|por)( +(la|el))? +(#?\d|calle\b|avenida\b|plaza\b)/;
const isQuestion = (sentence: string) =>
    !PLEASE.test(sentence) &&
    !NEW_ADDRESS.test(sentence) &&
    (HOW.test(sentence) || (WHETHER.test(sentence) && !OWN.test(sentence)));

export function findOrderChange(ticket: string): ChangeRequest | null {
    const text = folded(ticket);
    const named = writtenOrderIds(ticket).length > 0;
    // A sentence is taken as a question only while no order number is written
    const sentences = text.split(/[.!?]+(?: |$)/).filter((sentence) => named || !isQuestion(sentence));
    const kinds: [Change, typeof ADDRESS_CHANGES][] = [['address', ADDRESS_CHANGES]];
    if (!CANCELS_OR_REFUNDS.test(text) || CHANGES_IT.test(text)) kinds.push(['address', ADDRESS_MENTIONS]);
    if (named || SPEAKS_OF_ORDER.test(text)) kinds.push(['items', ITEM_CHANGES]);
    for (const [change, patterns] of kinds) {
        for (const language of ['en', 'es'] as const) {
            for (const pattern of patterns[language]) {
                for (const sentence of sentences) {
                    const found = new RegExp(pattern).exec(sentence);
                    if (!found) continue;
                    const reply = language === 'es' ? languageOfSpanishFind(ticket) : languageOf(ticket);
                    return { change, language: reply, words: found[0] };
                }
            }
        }
    }
    return null;
}

const DAMAGE =
    'damaged?|broken?|broke|crack(ed|s)?|chipped|shattered|smashed|torn|dented|defective|faulty|rot[oa]s?|danad[oa]s?|rajad[oa]s?|agrietad[oa]s?|grietas?|astillad[oa]s?|abollad[oa]s?|defectuos[oa]s?|rasgad[oa]s?';
// Up to three of these may stand between a negation and the damage, with no punctuation. Any other word
// can move the negation off the damage, as in "I can't believe it's broken".
const BETWEEN =
    'a|an|any|single|at all|even|actually|visibly|visible|signs? of|is|are|was|were|be|been|being|arrived?|arrives|come|came|got|get|looks?|seems?|to|in any way|of (them|it|these|those)|' +
    'un|una|esta|estan|estaba|estaban|ha|han|sido|llego|llegaron|llegado|viene|vino|tiene|tienen|hay';
// A denial covers a list of damage too: "not cracked, chipped or broken"
const DENIED = new RegExp(
    `(\\b(not|no|never|none|nothing('s)?|neither( +\\w+)?|without|sin|ni|nada)|n't)( +(${BETWEEN})){0,3} +(${DAMAGE})\\b` +
        `((, *(${DAMAGE}))*,? +(or|nor|ni|o)( +(${BETWEEN})){0,2} +(${DAMAGE})\\b)*`,
    'g',
);

// Damage that the customer says they did is not damage that an item arrived with, and "broke" can mean
// having no money. Both are read in the words before.
const OWN_DOING = new RegExp(
    [
        // "I broke", "we've cracked", "my son smashed"
        "\\b(i|we|my (son|daughter|child|kid|baby|wife|husband|partner|dog|cat))('ve| have| has| had)?( +(accidentally|just|then|also|stupidly))* +$",
        // "I dropped it and it cracked", to the end of the sentence
        "\\b(i|we)('ve| have| had)?( +accidentally)? +(dropped|knocked)\\b[^.!?]*$",
        // "se me cayo y esta roto"
        '\\b(se (me|nos) cayo|(lo|la) deje caer)\\b[^.!?]*$',
    ].join('|'),
);
// "lo he roto", "se me ha roto". Only before a Spanish word: "he broke it" is about someone else.
const OWN_DOING_ES = /\b(he|hemos|se (me|nos) (ha|han)) +$/;
const SPANISH_DAMAGE = /[oa]s?$/;
const NO_MONEY = /\b(i'm|i am|we're|we are|went|going|flat)( +(so|a bit|completely|totally|really|pretty|now))* +$/;

export function plain(text: string): string {
    return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[‘’]/g, "'");
}

function folded(text: string): string {
    return plain(text).toLowerCase().replace(/\s+/g, ' ');
}

export function speaksOfAddress(ticket: string): boolean {
    return ADDRESS_WORD.test(folded(ticket));
}

// How much of a ticket reads as English, as Spanish and as another language
function signs(ticket: string) {
    const text = folded(ticket);
    const written = ticket.normalize('NFC').toLowerCase();
    const count = (words: RegExp) => [...text.matchAll(words)].length;
    const marked = (marks: RegExp[]) => marks.filter((mark) => mark.test(written)).length;
    return {
        english: count(ENGLISH),
        spanish: count(SPANISH) + marked(SPANISH_MARKS),
        onlySpanish: count(ONLY_SPANISH) + marked(ONLY_SPANISH_WRITTEN),
        other: count(OTHER) + marked([OTHER_WRITTEN]),
    };
}

// Read by code, for a ticket that no model has read
export function languageOf(ticket: string): 'en' | 'es' {
    const { english, spanish, onlySpanish, other } = signs(ticket);
    return spanish > english && onlySpanish > other ? 'es' : 'en';
}

// For a ticket in which a Spanish wording was found, as of a danger word. That is a sign of Spanish by
// itself, so a short ticket needs no other: "Me quemé." But other languages have some of these words too.
function languageOfSpanishFind(ticket: string): 'en' | 'es' {
    const { english, spanish, onlySpanish, other } = signs(ticket);
    return english > spanish || other > onlySpanish ? 'en' : 'es';
}

export function findDanger(ticket: string): Alarm | null {
    const text = folded(ticket);
    for (const [danger, language, words] of DANGER) {
        const found = words.exec(text);
        if (!found) continue;
        const reply = language === 'es' ? languageOfSpanishFind(ticket) : languageOf(ticket);
        return { danger, language: reply, word: found[0] };
    }
    return null;
}

// All that the graph's rules step reads in a ticket. Its language is read this way also where no run has
// one yet, so that a short ticket such as "Me quemé." is Spanish everywhere.
export function readTicket(ticket: string): { alarm: Alarm | null; asked: ChangeRequest | null; language: 'en' | 'es' } {
    const alarm = findDanger(ticket);
    const asked = alarm ? null : findOrderChange(ticket);
    return { alarm, asked, language: (alarm ?? asked)?.language ?? languageOf(ticket) };
}

export function claimsDamage(ticket: string): boolean {
    const text = folded(ticket).replace(DENIED, '-');
    return [...text.matchAll(new RegExp(`\\b(${DAMAGE})\\b`, 'g'))].some(({ 0: word, index }) => {
        const before = text.slice(0, index);
        if (OWN_DOING.test(before)) return false;
        if (SPANISH_DAMAGE.test(word)) return !OWN_DOING_ES.test(before);
        return !(word === 'broke' && NO_MONEY.test(before));
    });
}

// The order numbers of the shop's form that a ticket names: "A1042", also written "A-1042", or
// "A 1042" after a word for an order. Elsewhere, and with a small "a", that is "a 1500 W lamp".
export function writtenOrderIds(ticket: string): string[] {
    const written =
        /\b[Aa]-?(\d{4})\b|\b(?:[Oo]rder|ORDER|[Pp]edido|PEDIDO)(?: +(?:[Nn]umber|[Nn]o\.?|[Nn][uú]mero))? +#?A (\d{4})\b/g;
    return [...new Set([...ticket.matchAll(written)].map(([, joined, spaced]) => `A${joined ?? spaced}`))];
}

// The order a ticket is about. A model picks among what the ticket says; it can't bring a number of
// its own, and what comes back is safe to put in a prompt.
export function orderIdIn(ticket: string, picked: unknown): string | null {
    const pick = typeof picked === 'string' ? picked.trim().replace(/^#/, '').toUpperCase() : '';
    const wanted = pick.replace(/^A[- ](?=\d{4}$)/, 'A');
    const written = writtenOrderIds(ticket);
    if (written.includes(wanted)) return wanted;
    if (written.length === 1) return written[0];
    // A number of another form counts only as a whole word with four digits or more: not "230 V"
    if (written.length > 1 || !/^[A-Z0-9-]{4,12}$/.test(wanted) || !/(\d.*){4}/.test(wanted)) return null;
    const words: string[] = ticket.toUpperCase().match(/[\p{L}\d]+(-[\p{L}\d]+)*/gu) ?? [];
    return words.includes(wanted) ? wanted : null;
}
