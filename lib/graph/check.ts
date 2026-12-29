// The check in code of a drafted reply: it is short enough, and every amount, date and order number in
// it is among the facts. A model checks the rest.
import { plain } from './rules.ts';

export const MAX_WORDS = 120;

interface Day {
    year?: number;
    month: number;
    day?: number;
}

// One way a date is written. "03/04" can be read two ways, and either may be the fact.
interface Mention {
    shown: string;
    readings: Day[];
}

const ENGLISH = 'january february march april may june july august september october november december';
const SPANISH = 'enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre';
// Not "ago", Spanish for August: "2 ago" is English for something else
const SHORT: Record<string, number> = {
    jan: 1, ene: 1, feb: 2, mar: 3, apr: 4, abr: 4, jun: 6, jul: 7, aug: 8,
    sep: 9, sept: 9, setiembre: 9, oct: 10, nov: 11, dec: 12, dic: 12,
};

const bare = (name: string) => plain(name).toLowerCase().replace(/\.$/, '');

// The month names of English, Spanish and the ticket's own language
function monthNames(language: string): Map<string, number> {
    const names = new Map(Object.entries(SHORT));
    for (const list of [ENGLISH, SPANISH]) list.split(' ').forEach((name, i) => names.set(name, i + 1));
    const local = new Intl.DateTimeFormat(language, { month: 'long', timeZone: 'UTC' });
    for (let i = 0; i < 12; i++) {
        const name = bare(local.format(Date.UTC(2001, i, 15)));
        if (/^[^\d\s]{3,}$/.test(name)) names.set(name, i + 1);
    }
    return names;
}

// The dates in a text, and the text without them
export function readDates(text: string, language: string): { dates: Mention[]; rest: string } {
    const names = monthNames(language);
    const month = `(${[...names.keys()].sort((a, b) => b.length - a.length).join('|')})`;
    const dates: Mention[] = [];
    let rest = plain(text);

    function take(pattern: string, read: (groups: string[]) => Day[] | null) {
        rest = rest.replace(new RegExp(pattern, 'gi'), (shown: string, ...args: unknown[]) => {
            const readings = read(args.slice(0, -2) as string[]);
            if (!readings) return shown;
            dates.push({ shown: shown.trim(), readings });
            return ' ; ';
        });
    }
    // "may 5" is rarely a date; "May 5" is
    const named = (name: string, day?: string, year?: string): Day[] | null =>
        name === 'may'
            ? null
            : [{ month: names.get(name.toLowerCase())!, day: day ? +day : undefined, year: year ? +year : undefined }];
    const numbers = (first: string, second: string, year?: string): Day[] => {
        const full = year ? (year.length === 2 ? 2000 + +year : +year) : undefined;
        return [
            { year: full, month: +second, day: +first },
            { year: full, month: +first, day: +second },
        ];
    };

    take('\\b(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})\\b', ([y, m, d]) => [{ year: +y, month: +m, day: +d }]);
    take('\\b(\\d{1,2})[-/.](\\d{1,2})[-/.](\\d{4}|\\d{2})\\b', ([a, b, y]) => numbers(a, b, y));
    take('\\b(\\d{1,2})/(\\d{1,2})\\b', ([a, b]) => (a === '24' && b === '7' ? null : numbers(a, b)));
    take(
        `\\b(\\d{1,2})(st|nd|rd|th|er|º|\\.)?(?:\\s+(?:of|de))?\\s+${month}\\b\\.?(?:,?\\s+(?:del?\\s+)?(\\d{4})\\b)?`,
        // "$28. May I help?" is a sentence that ends and one that starts
        ([d, suffix, name, y]) => (suffix === '.' && name === 'May' ? null : named(name, d, y)),
    );
    take(
        `\\b${month}\\b\\.?\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4})\\b)?`,
        ([name, d, y]) => named(name, d, y),
    );
    take(`\\b${month}\\b\\.?\\s+(?:de\\s+)?(\\d{4})\\b`, ([name, y]) => named(name, undefined, y));
    return { dates, rest };
}

const sameDay = (said: Day, fact: Day) =>
    said.month === fact.month &&
    (said.day === undefined || said.day === fact.day) &&
    (said.year === undefined || said.year === fact.year);

// "1,234.50" and "1.234,50" are both 123450
function hundredths(number: string): number {
    const [, whole, part = ''] = /^(.*?)(?:[.,](\d{1,2}))?$/.exec(number)!;
    return Number(whole.replace(/[.,]/g, '')) * 100 + Number(part.padEnd(2, '0'));
}

const NUMBER = '(\\d+(?:[.,]\\d+)*)';
const CURRENCY: Record<string, string> = { '€': '€', eur: '€', euro: '€', euros: '€', '£': '£', gbp: '£', pound: '£', pounds: '£' };

// Each amount and percentage as a key, such as "$4200", with the way it was written
export function readAmounts(text: string): Map<string, string> {
    const found = new Map<string, string>();
    const add = (shown: string, unit: string, number: string) =>
        found.set(`${unit}${hundredths(number)}`, shown.trim());
    const unitOf = (word: string) => CURRENCY[word.toLowerCase()] ?? '$';
    for (const [shown, unit, number] of text.matchAll(new RegExp(`(\\$|€|£|\\bUSD|\\bEUR|\\bGBP)\\s?${NUMBER}`, 'gi'))) {
        add(shown, unitOf(unit), number);
    }
    const after = '(\\$(?!\\s?\\d)|€(?!\\s?\\d)|£(?!\\s?\\d)|(?:USD|EUR|GBP|dollars?|bucks|d[oó]lar(?:es)?|euros?|pounds?)\\b)';
    for (const [shown, number, unit] of text.matchAll(new RegExp(`\\b${NUMBER}\\s?${after}`, 'gi'))) {
        add(shown, unitOf(unit), number);
    }
    for (const [shown, number] of text.matchAll(new RegExp(`\\b${NUMBER}\\s?%`, 'g'))) add(shown, '%', number);
    return found;
}

// Order numbers as written here ("A1042"), and whatever is called an order number ("order #1042")
function readOrderIds(text: string): string[] {
    const patterns = [
        /\b([A-Z]-?\d{3,})\b/gi,
        /#\s?([A-Z]?-?\d{3,})\b/gi,
        /\b(?:order|pedido)(?:\s+(?:number|no\.?|numero|id))?\s+#?([A-Z]?-?\d{3,})\b/gi,
    ];
    return patterns.flatMap((pattern) => [...text.matchAll(pattern)].map((m) => m[1].replace('-', '').toUpperCase()));
}

// What is wrong with a reply, or null. The facts are the lines the reply was written from.
export function checkReply(reply: string, facts: string[], language: string): string | null {
    const words = reply.trim().split(/\s+/).length;
    if (words > MAX_WORDS) return `The reply has ${words} words, and the limit is ${MAX_WORDS}.`;

    const known = facts.join('\n');
    const said = readDates(reply, language);
    const truth = readDates(known, language);

    const days = truth.dates.flatMap((mention) => mention.readings.slice(0, 1));
    const date = said.dates.find((mention) => !mention.readings.some((r) => days.some((fact) => sameDay(r, fact))));
    if (date) return `The reply has the date "${date.shown}", which is not in the facts.`;

    const amounts = readAmounts(truth.rest);
    for (const [key, shown] of readAmounts(said.rest)) {
        if (!amounts.has(key)) return `The reply has the amount "${shown}", which is not in the facts.`;
    }

    const ids = new Set(readOrderIds(truth.rest));
    const id = readOrderIds(said.rest).find((one) => !ids.has(one));
    if (id) return `The reply has the order number "${id}", which is not in the facts.`;
    return null;
}
