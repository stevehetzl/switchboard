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

// A word too many only costs a person a look, so these lean towards catching. English, then Spanish.
const DANGER: [Danger, RegExp][] = [
    ['injury', /\b(injur(e|es|ed|y|ies|ing)|hurt|bleed(s|ing)?|hospital|got cut|cut (myself|himself|herself|themselves|me|him|her|us|them|(my|his|her|their) (hands?|fingers?|foot|feet|arms?|legs?)|(my|our) (son|daughter|child|children|kids?|baby|wife|husband|partner|mum|mom|dad)))\b/],
    ['injury', /\b(herid[oa]s?|herirse|lesion(es|ado|ada)?|lastim(e|o|ado|ada|ar|arse)|sangr(e|ando)|(me|te|se|le|nos|les) (cort(e|o|aron)|(he|has|ha|hemos|han) cortado))\b/],
    ['fire', /\b(fire|flames?|burn(s|ed|t|ing)?|smok(e|ed|ing)|spark(s|ed|ing)?|explo(de|ded|des|sion)|electrocut\w*|(electric(al)?|an?) shocks?|shocked|shocks (me|him|her|us|them|my)|short[- ]circuit\w*|overheat\w*)\b/],
    ['fire', /\b(fuego|incendi\w+|en llamas|ardiendo|quem(o|a|e|ado|ada|ando|adura|aduras|arse)|humo|chispas?|explot(o|a|ado)|electrocut\w*|descargas? electricas?|cortocircuito)\b/],
    ['legal', /\b(lawyers?|attorneys?|solicitors?|lawsuit|legal|sue[ds]?|suing|court|small claims|police|trading standards)\b/],
    ['legal', /\b(abogad[oa]s?|demand(a\w*|o|en|emos)|denunci\w+|tribunal(es)?|juzgado|juicio|la corte|policia)\b/],
    ['theft', /\b(stolen|stole|theft|thief|robbed|fraud\w*|unauthori[sz]ed|chargeback|(didn't|did not|never) (make|made|authori[sz]ed?) (this|that) (purchase|order|payment|charge))\b/],
    ['theft', /\b(robad[oa]s?|robaron|robo|ladron|fraude|fraudulent[oa]s?|estafa\w*|cargo no autorizado)\b/],
];
// Signs that a ticket is in Spanish. A danger word can't tell: "hospital" and "legal" are both.
const SPANISH = /[¿¡]|\b(el|la|los|las|una|mi|mis|se|que|con|del|por|hola|gracias|estoy|voy|han)\b/;

const DAMAGE =
    /\b(damaged?|broken?|broke|crack(ed|s)?|chipped|shattered|smashed|torn|dented|defective|faulty|rot[oa]s?|danad[oa]s?|rajad[oa]s?|agrietad[oa]s?|grietas?|astillad[oa]s?|abollad[oa]s?|defectuos[oa]s?|rasgad[oa]s?)\b/g;
// Up to two of these may stand between a negation and the damage, with no punctuation. Any other word
// can move the negation off the damage, as in "I can't believe it's broken".
const BETWEEN =
    'a|an|any|single|at all|even|actually|visibly|visible|signs? of|is|are|was|were|be|been|being|arrived?|arrives|come|came|got|get|looks?|seems?|' +
    'un|una|esta|estan|estaba|estaban|ha|han|sido|llego|llegaron|llegado|viene|vino';
const DENIED = new RegExp(`(\\b(not|no|never|nothing|without|sin|ni|nada)\\b|n't\\b)( +(${BETWEEN})){0,2} +$`);

// Damage that the customer says they did is not damage that an item arrived with, and "broke" can mean
// having no money. Both are read in the words before.
const OWN_DOING = new RegExp(
    [
        // "I broke", "we've cracked", "my son smashed"
        "\\b(i|we|my (son|daughter|child|kid|dog|cat))('ve| have| has| had)?( +(accidentally|just|then|also|stupidly))* +$",
        // "I dropped it and it cracked", to the end of the sentence
        "\\b(i|we)('ve| have| had)?( +accidentally)? +(dropped|knocked)\\b[^.!?]*$",
        // "lo he roto", "se me ha roto", "se me cayo y esta roto"
        '\\b(he|hemos|se (me|nos) (ha|han))( +(lo|la|los|las))? +$',
        '\\b(se (me|nos) cayo|(lo|la) deje caer)\\b[^.!?]*$',
    ].join('|'),
);
const NO_MONEY = /\b(i'm|i am|we're|we are|went|going|flat)( +(so|a bit|completely|totally|really|pretty|now))* +$/;

export function plain(text: string): string {
    return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[‘’]/g, "'");
}

function folded(text: string): string {
    return plain(text).toLowerCase().replace(/\s+/g, ' ');
}

export function findDanger(ticket: string): Alarm | null {
    const text = folded(ticket);
    for (const [danger, words] of DANGER) {
        const found = words.exec(text);
        if (found) return { danger, language: SPANISH.test(text) ? 'es' : 'en', word: found[0] };
    }
    return null;
}

export function claimsDamage(ticket: string): boolean {
    const text = folded(ticket);
    return [...text.matchAll(DAMAGE)].some(({ 0: word, index }) => {
        const before = text.slice(0, index);
        return !DENIED.test(before) && !OWN_DOING.test(before) && !(word === 'broke' && NO_MONEY.test(before));
    });
}

// The order numbers of the shop's form that a ticket names
export function writtenOrderIds(ticket: string): string[] {
    return [...new Set([...ticket.matchAll(/\bA\d{4}\b/gi)].map(([id]) => id.toUpperCase()))];
}

// The order a ticket is about. A model picks among what the ticket says; it can't bring a number of
// its own, and what comes back is safe to put in a prompt.
export function orderIdIn(ticket: string, picked: unknown): string | null {
    const wanted = typeof picked === 'string' ? picked.trim().replace(/^#/, '').toUpperCase() : '';
    const written = writtenOrderIds(ticket);
    if (written.includes(wanted)) return wanted;
    if (written.length === 1) return written[0];
    if (written.length > 1 || !/^[A-Z0-9-]{1,12}$/.test(wanted) || !/\d/.test(wanted)) return null;
    return ticket.toUpperCase().includes(wanted) ? wanted : null;
}
