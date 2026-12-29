// What the browser is told about a ticket, and how the page draws and reads it out. Pure, and it
// imports only types from the server's side, so that nothing of the server reaches the browser.
import type { Call, Outcome, Proposal, StepName } from './graph/index.ts';
import type { Side } from './model.ts';
import { dollars } from './policy.ts';
import type { MiniState } from './switch.ts';

export interface StepView {
    name: StepName;
    result: string;
    ms: number;
    call: Call | null;
}

export interface TicketView {
    text: string;
    // The ticket's, as a two-letter code
    language: string;
    side: Side;
    status: 'queued' | 'running' | 'waiting' | 'done';
    // Set while the ticket waits for a mini that can't take it
    miniAway: Extract<MiniState, 'offline' | 'not_ready'> | null;
    steps: StepView[];
    outcome: Outcome | null;
    reply: string | null;
    proposal: Proposal | null;
    totalMs: number | null;
    tokensIn: number | null;
    tokensOut: number | null;
    costUsd: number | null;
}

export const STEP_LABELS: Record<StepName, string> = {
    rules: 'Rules',
    sort: 'Sort',
    lookup: 'Look up',
    policy: 'Policy',
    draft: 'Draft',
    check: 'Check',
    change: 'Approval',
    handoff: 'A person',
};

export const SIDE_LABELS: Record<Side, string> = { cloud: 'Cloud', mini: 'Mac mini' };

export const MINI_AWAY_LABELS: Record<NonNullable<TicketView['miniAway']>, string> = {
    offline: 'The Mac mini is offline. The ticket waits in line until it is back.',
    not_ready: "The Mac mini isn't ready. The ticket waits in line until it is.",
};

export const OUTCOME_LABELS: Record<Outcome, string> = {
    replied: 'Replied',
    needs_approval: 'Waits for approval',
    person: 'Passed to a person',
    failed: 'Failed, passed to a person',
};

const MAIN: StepName[] = ['rules', 'sort', 'lookup', 'policy', 'draft', 'check'];
// As in graph/index.ts, which the browser can't import
const DRAFTS = 2;

export interface PathNode {
    name: StepName;
    state: 'done' | 'active' | 'waiting' | 'skipped';
    step?: StepView;
}

// The step that a running ticket is most likely on. A step that sends the ticket to a person is only
// known by the handoff that follows at once.
function nextStep(steps: StepView[], main: StepName[]): StepName | undefined {
    const last = steps.at(-1);
    if (!last) return 'rules';
    if (last.name === 'handoff') return undefined;
    if (last.name !== 'check') return main[main.indexOf(last.name) + 1];
    if (last.result === 'Passed') return main.includes('change') ? 'change' : undefined;
    return steps.filter((step) => step.name === 'draft').length < DRAFTS ? 'draft' : 'handoff';
}

// The path as it is drawn: the steps that ran, then the ones still to come or passed by. The handoff
// is last, whether it was taken or not.
export function pathOf({
    steps,
    status,
    proposal,
}: Pick<TicketView, 'steps' | 'status'> & { proposal?: TicketView['proposal'] }): PathNode[] {
    // Only a ticket with a proposed action has the approval on its path
    const main: StepName[] = proposal || steps.some((step) => step.name === 'change') ? [...MAIN, 'change'] : MAIN;
    const ran: PathNode[] = steps.map((step) => ({ name: step.name, state: 'done', step }));
    const path = ran.filter((node) => node.name !== 'handoff');
    // A run that was given up after its handoff has two, and the later one says how it ended
    const handoff = ran.findLast((node) => node.name === 'handoff');
    const next = nextStep(steps, main);
    const active = status === 'running' ? next : undefined;

    let rest: StepName[] = [];
    if (status === 'done') rest = main.filter((name) => !steps.some((step) => step.name === name));
    else if (next && next !== 'handoff') rest = main.slice(main.indexOf(next));
    for (const name of rest) {
        path.push({ name, state: status === 'done' ? 'skipped' : name === active ? 'active' : 'waiting' });
    }
    const notTaken = status === 'done' ? 'skipped' : active === 'handoff' ? 'active' : 'waiting';
    path.push(handoff ?? { name: 'handoff', state: notTaken });
    return path;
}

export const duration = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

export const cost = (usd: number | null) =>
    usd === null ? 'cost not reported' : usd === 0 ? '$0' : `$${usd.toFixed(6)}`;

export const when = (date: Date) => `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

export const tokens =(tokensIn: number | null, tokensOut: number | null) =>
    `${tokensIn ?? '?'} tokens in, ${tokensOut ?? '?'} out`;

export function proposalLine({ action, orderId, amountCents }: Proposal): string {
    const what =
        action === 'refund'
            ? `a refund of ${dollars(amountCents)} for order ${orderId}`
            : `to cancel order ${orderId}, with ${dollars(amountCents)} paid back`;
    return `Proposed: ${what}. It waits for approval; nothing has changed yet.`;
}

// The `lang` of a reply, where it isn't the page's. Code writes its own replies in Spanish or in
// English, whatever a ticket's third language, so only a Spanish ticket's reply is known by the ticket.
export const replyLang = ({ language }: Pick<TicketView, 'language'>) => (language === 'es' ? 'es' : undefined);

// A line to read out. A reply is kept apart from the words about it, to be marked with its language.
export interface Line {
    text: string;
    reply?: string | null;
    lang?: string;
}

// What a screen reader is told when the ticket goes from one view to the next
export function news(before: TicketView, after: TicketView): Line[] {
    const lines: Line[] = after.steps
        .slice(before.steps.length)
        .map(({ name, result }) => ({ text: `${STEP_LABELS[name]} finished: ${result}` }));
    const say = (text: string) => lines.push({ text, reply: after.reply, lang: replyLang(after) });
    if (after.status === 'waiting' && before.status !== 'waiting') say('The ticket waits for approval. The draft reply:');
    if (after.status === 'done' && before.status !== 'done' && after.reply !== null) say('The reply has arrived:');
    return lines;
}
