// What code reads in a ticket before, and instead of, a model: danger words, a claim of damage and
// order numbers. English and Spanish. The words are matched without accents or capitals.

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
    ['theft', 'en', /\b(steal(s|ing)?|stolen|stole|theft|thief|thieves|rob(s|bed|bing|bery)|fraud\w*|unauthori[sz]ed|chargeback|(didn't|did not|never) (make|made|authori[sz]ed?) (this|that) (purchase|order|payment|charge))\b/],
    ['theft', 'es', /\b(rob(o|a|an|ar|aron|ando|ad[oa]s?|arme|arnos)|ladron(es)?|fraude|fraudulent[oa]s?|estafa\w*|cargo no autorizado)\b/],
];
// Common words of each language. The language with more of them is the ticket's, so that a name or "LA"
// doesn't make an English ticket Spanish. A word of the English danger list can't tell: "hospital" and
// "legal" are both.
const ENGLISH =
    /\b(the|and|i|i'm|my|is|was|were|are|it|in|of|to|on|you|your|for|with|this|that|have|from|when|can|please|thanks|thank|hi|hello|order|caught)\b/g;
// These two count once each, however often they come. Not "é", which is in "café" too.
const SPANISH_MARKS = [/[¿¡]/, /[áíóúñ]/];
const SPANISH = /\b(el|la|los|las|un|una|unos|unas|es|fue|esta|nos|muy|pero|para|quiero|quisiera|queria|necesito|tengo|puedo|donde|cuando|pedido|dinero|lampara|taza|mi|mis|se|que|con|del|por|hola|gracias|estoy|voy|han)\b/g;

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

// Read by code, for a ticket that no model has read
export function languageOf(ticket: string): 'en' | 'es' {
    const text = folded(ticket);
    const written = ticket.normalize('NFC').toLowerCase();
    const count = (words: RegExp) => [...text.matchAll(words)].length;
    const spanish = count(SPANISH) + SPANISH_MARKS.filter((mark) => mark.test(written)).length;
    return spanish > count(ENGLISH) ? 'es' : 'en';
}

export function findDanger(ticket: string): Alarm | null {
    const text = folded(ticket);
    for (const [danger, language, words] of DANGER) {
        const found = words.exec(text);
        if (found) return { danger, language: language === 'es' ? 'es' : languageOf(ticket), word: found[0] };
    }
    return null;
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
