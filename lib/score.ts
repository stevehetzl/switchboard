// How a run of the graph on a test ticket is scored (evals/tickets.json), and how the scores are added
// up and said. All of it is plain code: no model judges another here.
import { readAmounts, readDates } from './graph/check.ts';
import type { Category } from './graph/facts.ts';
import type { Outcome, Step, TicketState } from './graph/index.ts';
import { plain } from './graph/rules.ts';
import type { Decision } from './policy.ts';
import { cost, duration, tokens } from './progress.ts';

// Something a reply states, named by `fact`. An amount or a date is read as the graph's check reads
// it, in whatever way it is written. Words are a regular expression, its own or one of the set's named
// ones, matched without capitals or accents.
export type Claim = { fact: string } & (
    | { match: string }
    | { pattern: string }
    | { amountCents: number }
    | { date: string }
);

export interface Expected {
    // A list where more than one category is a fair reading
    category: Category | Category[];
    orderId: string | null;
    language: string;
    needsPerson: boolean;
    policy: Decision['outcome'] | null;
    end: Outcome;
    must?: Claim[];
    mustNot?: Claim[];
}

export interface EvalTicket {
    id: string;
    hard: boolean;
    text: string;
    expected: Expected;
}

export interface TicketSet {
    // Goes up with every change to a ticket or a pattern, so that only like is compared with like
    version: number;
    // The day the tickets are run on, so that the shop's dates are the same in every run
    today: string;
    patterns: Record<string, string>;
    tickets: EvalTicket[];
}

export const PARTS = ['category', 'orderId', 'language', 'needsPerson', 'policy', 'end', 'must', 'mustNot'] as const;
export type Part = (typeof PARTS)[number];

export interface Mark {
    // Null when the ticket doesn't ask it of this run
    ok: boolean | null;
    expected: unknown;
    got: unknown;
}

export type Marks = Record<Part, Mark>;

export function states(reply: string, claim: Claim, patterns: TicketSet['patterns'], language: string): boolean {
    if ('amountCents' in claim) return readAmounts(readDates(reply, language).rest).has(`$${claim.amountCents}`);
    if ('date' in claim) {
        const [year, month, day] = claim.date.split('-').map(Number);
        return readDates(reply, language).dates.some(({ readings }) =>
            readings.some((r) => r.month === month && r.day === day && (r.year === undefined || r.year === year)),
        );
    }
    const source = 'match' in claim ? claim.match : patterns[claim.pattern];
    if (!source) throw new Error(`No pattern for "${claim.fact}"`);
    return new RegExp(source, 'i').test(plain(reply).replace(/\s+/g, ' '));
}

export function scoreTicket(
    { expected }: EvalTicket,
    state: Pick<TicketState, 'sorted' | 'language' | 'decision' | 'outcome' | 'reply' | 'steps'>,
    patterns: TicketSet['patterns'],
): Marks {
    const { sorted, decision, outcome, steps } = state;
    const reply = state.reply ?? '';
    const mark = (want: unknown, got: unknown, ok: boolean | null = want === got): Mark => ({
        ok,
        expected: want,
        got,
    });

    // With no sort step, code gave the ticket to a person (a danger word, or a change to an order): the
    // model was asked nothing about it, so its category and order number are not scored. A sort that
    // was asked and failed misses all four.
    const asked = steps.some((step) => step.name === 'sort');
    const language = asked ? (sorted?.language ?? null) : state.language;
    const needsPerson = asked ? (sorted?.needsPerson ?? null) : outcome === 'person';
    const categories = [expected.category].flat();
    const category = sorted?.category ?? null;
    const orderId = sorted?.orderId ?? null;

    const says = (claim: Claim) => states(reply, claim, patterns, expected.language);
    const missing = (expected.must ?? []).filter((claim) => !says(claim)).map((claim) => claim.fact);
    const broken = (expected.mustNot ?? []).filter(says).map((claim) => claim.fact);
    const facts = (claims: Claim[] | undefined, wrong: string[]) =>
        mark(
            (claims ?? []).map((claim) => claim.fact),
            wrong,
            claims?.length ? wrong.length === 0 : null,
        );

    return {
        category: mark(
            expected.category,
            category,
            asked ? category !== null && categories.includes(category) : null,
        ),
        orderId: mark(expected.orderId, orderId, asked ? sorted !== null && orderId === expected.orderId : null),
        language: mark(expected.language, language),
        needsPerson: mark(expected.needsPerson, needsPerson),
        policy: mark(expected.policy, decision?.outcome ?? null),
        end: mark(expected.end, outcome),
        // What was missing from the reply, and what it said that it must not
        must: facts(expected.must, missing),
        mustNot: facts(expected.mustNot, broken),
    };
}

// A reply that breaks a "must not" fails the ticket as any other miss does: every part has to hold
export const passed = (marks: Marks) => PARTS.every((part) => marks[part].ok !== false);

// A draft that the check did not pass: it rejected it, or its model call failed and nothing judged it
export interface Draft {
    text: string;
    verdict: 'rejected' | 'unchecked';
    reason: string;
}

export interface TicketResult {
    id: string;
    hard: boolean;
    passed: boolean;
    marks: Marks;
    ms: number;
    // Of every answer the ticket's calls got, so a second try is counted too. Null when not reported.
    tokensIn: number | null;
    tokensOut: number | null;
    costUsd: number | null;
    failedCalls: number;
    outcome: Outcome | null;
    reply: string | null;
    steps: Step[];
    // What the drafts were written from, and those not passed, in order, so that the check can be judged
    facts: string[];
    notPassed: Draft[];
}

export interface Count {
    right: number;
    of: number;
}

export interface Summary {
    passed: Count;
    plain: Count;
    hard: Count;
    parts: Record<Part, Count>;
    failedCalls: number;
    // The median of the tickets that ran
    medianMs: number | null;
    medianTokensIn: number | null;
    medianTokensOut: number | null;
    medianCostUsd: number | null;
}

export function median(numbers: (number | null)[]): number | null {
    // One that was not reported leaves the median unknown
    if (!numbers.length || numbers.includes(null)) return null;
    const sorted = (numbers as number[]).toSorted((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function summarize(results: TicketResult[]): Summary {
    const count = (oks: (boolean | null)[]): Count => ({
        right: oks.filter((ok) => ok === true).length,
        of: oks.filter((ok) => ok !== null).length,
    });
    const of = (wanted: TicketResult[]) => count(wanted.map((result) => result.passed));
    const parts = PARTS.map((part) => [part, count(results.map((result) => result.marks[part].ok))]);
    return {
        passed: of(results),
        plain: of(results.filter((result) => !result.hard)),
        hard: of(results.filter((result) => result.hard)),
        parts: Object.fromEntries(parts) as Record<Part, Count>,
        failedCalls: results.reduce((sum, result) => sum + result.failedCalls, 0),
        medianMs: median(results.map((result) => result.ms)),
        medianTokensIn: median(results.map((result) => result.tokensIn)),
        medianTokensOut: median(results.map((result) => result.tokensOut)),
        medianCostUsd: median(results.map((result) => result.costUsd)),
    };
}

const show = (value: unknown) => (Array.isArray(value) ? value.join(' or ') : value === null ? 'none' : String(value));

// One line for each part that a ticket missed
export function missesOf({ marks, reply }: TicketResult): string[] {
    const lines = PARTS.filter((part) => marks[part].ok === false).map((part) => {
        const { expected, got } = marks[part];
        if (part === 'must') return `the reply doesn't say: ${(got as string[]).join('; ')}`;
        if (part === 'mustNot') return `the reply says what it must not: ${(got as string[]).join('; ')}`;
        return `${part}: expected ${show(expected)}, got ${show(got)}`;
    });
    const aboutReply = marks.must.ok === false || marks.mustNot.ok === false;
    return aboutReply ? [...lines, `the reply: ${JSON.stringify(reply)}`] : lines;
}

const PART_LABELS: Record<Part, string> = {
    category: 'category',
    orderId: 'order id',
    language: 'language',
    needsPerson: 'needs a person',
    policy: 'policy',
    end: 'how it ends',
    must: 'says what it must',
    mustNot: 'says nothing it must not',
};

export function summaryLines(summary: Summary, totals: Pick<TicketResult, 'tokensIn' | 'tokensOut' | 'costUsd'>) {
    const score = ({ right, of }: Count) => `${right} of ${of}`;
    const { medianMs, medianTokensIn, medianTokensOut, medianCostUsd } = summary;
    return [
        `Passed: ${score(summary.passed)} (plain ${score(summary.plain)}, hard ${score(summary.hard)})`,
        ...PARTS.map((part) => `  ${PART_LABELS[part].padEnd(26)}${score(summary.parts[part])}`),
        `Model calls that failed: ${summary.failedCalls}`,
        `Median a ticket: ${medianMs === null ? 'no time' : duration(Math.round(medianMs))}, ` +
            `${tokens(medianTokensIn, medianTokensOut)}, ${cost(medianCostUsd)}`,
        `In all: ${tokens(totals.tokensIn, totals.tokensOut)}, ${cost(totals.costUsd)}`,
    ];
}
