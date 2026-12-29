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
    ['injury', /\b(injur(e|es|ed|y|ies|ing)|hurt|bleed(s|ing)?|hospital|cut (myself|himself|herself|themselves|(my|his|her|their) (hands?|fingers?|foot|feet|arms?|legs?)))\b/],
    ['injury', /\b(herid[oa]s?|herirse|lesion(es|ado|ada)?|lastim(e|o|ado|ada|ar|arse)|sangr(e|ando)|me corte|se (corto|cortaron|ha cortado))\b/],
    ['fire', /\b(fire|flames?|burn(s|ed|t|ing)?|smok(e|ed|ing)|spark(s|ed|ing)?|explo(de|ded|des|sion)|electrocut\w*|(electric(al)?|an?) shocks?|shocked me|short[- ]circuit\w*|overheat\w*)\b/],
    ['fire', /\b(fuego|incendi\w+|en llamas|ardiendo|quem(o|a|e|ado|ada|ando|adura|aduras|arse)|humo|chispas?|explot(o|a|ado)|electrocut\w*|descargas? electricas?|cortocircuito)\b/],
    ['legal', /\b(lawyers?|attorneys?|solicitors?|lawsuit|legal|sue[ds]?|suing|court|small claims|police|trading standards)\b/],
    ['legal', /\b(abogad[oa]s?|demanda(r|re|remos|do|da)?|denunci\w+|tribunal(es)?|juzgado|juicio|la corte|policia)\b/],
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
    return [...text.matchAll(DAMAGE)].some(({ index }) => !DENIED.test(text.slice(0, index)));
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
