// The support agent's graph: rules, sort, look up, policy, draft and check, ending in a reply or a
// person. A proposed refund or cancellation pauses it for approval, and the change follows. It knows
// nothing about where it runs: the model client, the shop, the clock and the checkpointer are passed in.
//
// One thread of the checkpointer is one ticket. Each step's change is saved as plain data.
import { Annotation, END, interrupt, START, StateGraph } from '@langchain/langgraph';
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import type { Action, Changes } from '../changes.ts';
import { ModelError } from '../model.ts';
import type { ModelClient, Side } from '../model.ts';
import { decide, dollars } from '../policy.ts';
import type { Ask, Decision } from '../policy.ts';
import type { Clock, Order, Shop } from '../shop.ts';
import { askedRefund, notWholeCancel } from './asked.ts';
import { checkReply } from './check.ts';
import { lookUp, policyFact } from './facts.ts';
import type { Category } from './facts.ts';
import {
    CATEGORIES,
    CHECK_SCHEMA,
    OTHER_SCHEMA,
    SORT_SCHEMA,
    checkMessages,
    draftMessages,
    otherMessages,
    sortMessages,
} from './prompts.ts';
import { approvedReply, declinedReply, doneLine, notAllowedReply, personReply } from './replies.ts';
import { claimsDamage, languageOf, orderIdIn, readTicket } from './rules.ts';

export const DRAFTS = 2;

// Sent when a ticket goes to a person. Code writes it, so it says nothing that wasn't looked up.
export const HOLDING_REPLY = {
    en: 'Thank you for your message. A person from our team will read it and write back to you.',
    es: 'Gracias por su mensaje. Una persona de nuestro equipo lo leerá y le responderá.',
};

export type StepName = 'rules' | 'sort' | 'lookup' | 'policy' | 'draft' | 'check' | 'change' | 'handoff';
// 'failed' is not the graph's: the store gives it to a run that it gives up on
export type Outcome = 'replied' | 'needs_approval' | 'person' | 'failed';

export interface Call {
    side: Side;
    model: string;
    tokensIn: number | null;
    tokensOut: number | null;
    costUsd: number | null;
}

export interface Step {
    name: StepName;
    // One line
    result: string;
    // When the step started, and how long it took
    at: string;
    ms: number;
    // The step's model call, if it made one. One that failed says what it used all the same.
    call: Call | null;
    // What the sort read and what the policy decided, for a comparison of two runs
    sorted?: Pick<Sorted, 'category' | 'orderId'>;
    decided?: Pick<Decision, 'outcome' | 'amountCents'>;
}

type Settled = Pick<Step, 'sorted' | 'decided'>;

export interface Sorted {
    category: Category;
    orderId: string | null;
    language: string;
    needsPerson: boolean;
}

export interface Proposal {
    action: Action;
    orderId: string;
    amountCents: number;
    // Why the policy allows it
    reason: string;
}

// What the person who was asked says. It can't name an amount or an action: those are the proposal's.
export interface Approval {
    decision: 'approve' | 'decline';
    // The reply as they rewrote it
    reply?: string;
}

export interface GraphDependencies {
    model: ModelClient;
    shop: Shop;
    clock: Clock;
    checkpointer?: BaseCheckpointSaver;
    // Where an approved change is written. Without it, none can be made.
    changes?: Changes;
    // Steps that a try which stopped may have asked a model for, with nothing saved. What such a step used
    // is not known, so when it runs again its call is recorded as not reported. A step is removed once it ran.
    uncounted?: Set<string>;
}

function value<T>(initial: T) {
    return Annotation<T>({ reducer: (_, next) => next, default: () => initial });
}

const State = Annotation.Root({
    ticket: Annotation<string>(),
    language: value('en'),
    sorted: value<Sorted | null>(null),
    order: value<Order | null>(null),
    facts: value<string[]>([]),
    decision: value<Decision | null>(null),
    draftText: value(''),
    attempts: value(0),
    // Why the last draft failed the check
    rejected: value<string | null>(null),
    // Why the ticket goes to a person. Setting it sends the ticket there.
    personReason: value<string | null>(null),
    outcome: value<Outcome | null>(null),
    proposal: value<Proposal | null>(null),
    approval: value<Approval | null>(null),
    reply: value<string | null>(null),
    steps: Annotation<Step[]>({ reducer: (steps, more) => steps.concat(more), default: () => [] }),
});

export type TicketState = typeof State.State;

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 200);

const actionFor = (category: Category): Ask['kind'] | null =>
    category === 'refund' || category === 'cancel' ? category : null;

const callOf = ({ side, model, tokensIn, tokensOut, costUsd }: Call): Call => ({
    side,
    model,
    tokensIn,
    tokensOut,
    costUsd,
});

// The mini costs nothing, whether or not its tokens are known
const notReported = ({ side, model }: Call): Call => ({
    side,
    model,
    tokensIn: null,
    tokensOut: null,
    costUsd: side === 'mini' ? 0 : null,
});

// The model is not trusted to have kept to the schema: anything unexpected takes the careful value
function toSorted(ticket: string, answer: unknown): Sorted {
    const said = (answer ?? {}) as Record<string, unknown>;
    const language = typeof said.language === 'string' ? said.language.trim().toLowerCase().split('-')[0] : '';
    return {
        category: CATEGORIES.find((c) => c === said.category) ?? 'other',
        orderId: orderIdIn(ticket, said.orderId),
        language: /^[a-z]{2}$/.test(language) ? language : languageOf(ticket),
        needsPerson: said.needsPerson !== false,
    };
}

export function createSupportGraph({ model, shop, clock, checkpointer, changes, uncounted }: GraphDependencies) {
    function timer(name: StepName) {
        const started = clock();
        return (result: string, call: Call | null = null, settled: Settled = {}): Step[] => {
            // Removed also when there is no call, so that the step's next run keeps its numbers
            const lost = uncounted?.delete(name);
            const ms = clock().getTime() - started.getTime();
            const counted = lost && call ? notReported(call) : call;
            return [{ name, result: oneLine(result), at: started.toISOString(), ms, call: counted, ...settled }];
        };
    }

    // A model that fails leaves the ticket to a person. Any other error stops the run.
    function failed(step: ReturnType<typeof timer>, error: unknown, settled?: Settled) {
        if (!(error instanceof ModelError)) throw error;
        const status = error.status ? ` ${error.status}` : '';
        const personReason = `The ${error.side} model call failed (${error.kind}${status}).`;
        const call = error.spent ? callOf({ side: error.side, ...error.spent }) : null;
        return { personReason, steps: step(personReason, call, settled) };
    }

    function rules({ ticket }: TicketState) {
        const step = timer('rules');
        const { alarm, asked, language } = readTicket(ticket);
        if (alarm) {
            const personReason = `Danger word "${alarm.word}" (${alarm.danger}): a person handles this.`;
            return { language, personReason, steps: step(personReason) };
        }
        if (asked) {
            const what = asked.change === 'address' ? 'the address' : 'the items';
            const personReason = `Asks to change ${what} ("${asked.words}"): a person handles this.`;
            return { language, personReason, steps: step(personReason) };
        }
        // The sort says the language; until then, and if it fails, it is what code reads
        return { language, steps: step('No danger words or order changes') };
    }

    async function sort({ ticket }: TicketState) {
        const step = timer('sort');
        try {
            const result = await model.complete({ messages: sortMessages(ticket), schema: SORT_SCHEMA, maxTokens: 200 });
            const sorted = toSorted(ticket, result.answer);
            const { category, orderId, language, needsPerson } = sorted;
            const person = needsPerson ? ', needs a person' : '';
            const summary = `${category}, ${orderId ? `order ${orderId}` : 'no order'}, language ${language}${person}`;
            return {
                sorted,
                language,
                personReason: needsPerson ? 'The sort says that a person is needed.' : null,
                steps: step(summary, callOf(result), { sorted: { category, orderId } }),
            };
        } catch (error) {
            return failed(step, error);
        }
    }

    async function lookup({ ticket, sorted }: TicketState) {
        const step = timer('lookup');
        const { category, orderId } = sorted!;
        const damaged = claimsDamage(ticket);
        const { order, facts, summary } = await lookUp(shop, clock, { ticket, category, orderId, damaged });
        return { order, facts, steps: step(summary) };
    }

    async function policy({ ticket, sorted, order, facts }: TicketState) {
        const step = timer('policy');
        const kind = actionFor(sorted!.category);
        if (!kind || !order) return { steps: step('Nothing for the policy to decide') };
        const ask: Ask = kind === 'refund' ? { kind, damaged: claimsDamage(ticket) } : { kind };
        const today = clock();
        let decision = decide(order, ask, today);
        // The items that a refund of a part is for
        let part: string | null = null;
        let call: Call | null = null;
        const toPerson = (what: string, reason: string) => ({
            decision: { outcome: 'needs_person' as const, amountCents: 0, reason },
            personReason: reason,
            steps: step(`${what} needs a person. ${reason}`, call, {
                decided: { outcome: 'needs_person', amountCents: 0 },
            }),
        });
        // A refusal holds for any part of an order, so only without one does it matter how much is asked
        if (ask.kind === 'refund' && decision.outcome !== 'refused') {
            const asked = askedRefund(ticket, order, sorted!.language);
            if ('unclear' in asked) {
                return toPerson('Refund', `Code can't tell how much of order ${order.id} to refund. ${asked.unclear}`);
            }
            part = asked.part;
            decision = decide(order, { ...ask, amountCents: asked.amountCents }, today);
            // Code misses some wordings of a further thing ("Same for the lid."), so a model looks for one too.
            // It can only send the ticket to a person, as does a call that fails.
            if (part && decision.outcome === 'allowed') {
                const items = order.lines.map((line) => `${line.quantity} x ${line.name}`);
                try {
                    const result = await model.complete({
                        messages: otherMessages(ticket, items, part),
                        schema: OTHER_SCHEMA,
                        maxTokens: 50,
                    });
                    call = callOf(result);
                    if ((result.answer as { other?: unknown } | null)?.other !== false) {
                        return toPerson('Refund', `The ticket may ask for more than ${part}.`);
                    }
                } catch (error) {
                    const decided = { outcome: 'needs_person' as const, amountCents: 0 };
                    return { decision: { ...decided, reason: 'The model call failed.' }, ...failed(step, error, { decided }) };
                }
            }
        }
        if (ask.kind === 'cancel' && decision.outcome !== 'refused') {
            const why = notWholeCancel(ticket, order, sorted!.language);
            if (why) return toPerson('Cancellation', `Code cancels only the whole of order ${order.id}. ${why}`);
        }
        const { outcome, amountCents, reason } = decision;
        const what = kind === 'refund' ? 'Refund' : 'Cancellation';
        const forPart = part ? ` for ${part}` : '';
        const result =
            outcome === 'allowed'
                ? `${what} allowed, ${dollars(amountCents)} paid back${forPart}. ${reason}`
                : `${what} ${outcome === 'refused' ? 'refused' : 'needs a person'}. ${reason}`;
        const partFacts = part ? [`The refund asked for is for part of the order only: ${part}.`] : [];
        return {
            decision,
            facts: [...facts, ...partFacts, policyFact(kind, decision)],
            personReason: outcome === 'needs_person' ? reason : null,
            steps: step(result, call, { decided: { outcome, amountCents } }),
        };
    }

    async function draft({ ticket, facts, language, attempts, draftText, rejected }: TicketState) {
        const step = timer('draft');
        const before = rejected ? { reply: draftText, problem: rejected } : undefined;
        try {
            const result = await model.complete({
                messages: draftMessages(ticket, facts, language, before),
                maxTokens: 500,
            });
            const text = result.answer.trim();
            const words = text.split(/\s+/).length;
            return {
                draftText: text,
                attempts: attempts + 1,
                steps: step(`Draft ${attempts + 1} of ${words} words`, callOf(result)),
            };
        } catch (error) {
            return failed(step, error);
        }
    }

    async function check({ draftText, facts, language, attempts, sorted, order, decision }: TicketState) {
        const step = timer('check');
        let problem = checkReply(draftText, facts, language);
        let call: Call | null = null;
        if (!problem) {
            try {
                const result = await model.complete({
                    messages: checkMessages(draftText, facts),
                    schema: CHECK_SCHEMA,
                    maxTokens: 300,
                });
                call = callOf(result);
                const said = (result.answer ?? {}) as { ok?: unknown; problem?: unknown };
                if (said.ok !== true) {
                    problem =
                        typeof said.problem === 'string' && said.problem.trim()
                            ? oneLine(said.problem)
                            : 'The reply states something that is not in the facts.';
                }
            } catch (error) {
                return failed(step, error);
            }
        }

        if (problem) {
            const last = attempts >= DRAFTS;
            return {
                rejected: problem,
                personReason: last ? `The reply failed the check ${DRAFTS} times: ${problem}` : null,
                steps: step(`Failed: ${problem}`, call),
            };
        }

        // Only the policy's result can propose an action, and only code set it
        const kind = actionFor(sorted!.category);
        const proposal: Proposal | null =
            kind && order && decision?.outcome === 'allowed'
                ? { action: kind, orderId: order.id, amountCents: decision.amountCents, reason: decision.reason }
                : null;
        const outcome: Outcome = proposal ? 'needs_approval' : 'replied';
        return { rejected: null, outcome, proposal, reply: draftText, steps: step('Passed', call) };
    }

    // The pause. A step runs again from its start when it resumes, so nothing else belongs here.
    function pause({ proposal }: TicketState) {
        return { approval: interrupt<Proposal, Approval>(proposal!) };
    }

    // Why the policy, applied again, no longer allows the proposal, or null when it still does. The order
    // is as the shop has it now, but with the dates the ticket was answered with, so that days that have
    // passed count: the shop's own dates move with today.
    async function disallowed({ ticket, order: seen }: TicketState, { action, orderId, amountCents }: Proposal) {
        const order = await shop.findOrder(orderId);
        if (!order) return { person: false, why: 'There is no such order.' };
        const dated = {
            ...order,
            deliveredOn: order.deliveredOn && (seen?.deliveredOn ?? order.deliveredOn),
            returnedOn: order.returnedOn && (seen?.returnedOn ?? order.returnedOn),
        };
        // The amount is the proposal's, which may be for a part of the order
        const ask: Ask =
            action === 'refund' ? { kind: action, damaged: claimsDamage(ticket), amountCents } : { kind: action };
        const now = decide(dated, ask, clock());
        if (now.outcome !== 'allowed') return { person: now.outcome === 'needs_person', why: now.reason };
        if (now.amountCents !== amountCents) return { person: false, why: 'The amount is no longer the same.' };
        return null;
    }

    // Carries out what was decided. It may run twice, and the second time changes nothing.
    async function change(state: TicketState) {
        const step = timer('change');
        const { proposal, approval, language, facts, reply } = state;
        const { action, orderId, amountCents } = proposal!;
        if (approval!.decision !== 'approve') {
            return {
                outcome: 'replied' as const,
                reply: declinedReply(language, proposal!),
                steps: step('Declined. Nothing was changed.'),
            };
        }
        if (!changes) throw new Error('There is nowhere to write the change');

        // A change that this run has made is not put to the policy again, which would now refuse it
        if (!(await changes.made(action))) {
            let no = await disallowed(state, proposal!);
            if (!no && !(await changes.make({ action, orderId, amountCents }))) {
                no = { person: false, why: 'This order has already been changed.' };
            }
            if (no) {
                const steps = step(`Approved, but not done. ${no.why}`);
                if (no.person) return { personReason: no.why, reply: personReply(language, proposal!), steps };
                return { outcome: 'replied' as const, reply: notAllowedReply(language, proposal!, no.why), steps };
            }
        }

        // The draft says that the change waits for approval, so only an approver's own words are sent on, after
        // the check in code that the draft went through. The draft sent back unchanged is not their words.
        const asTyped = (text: string) => text.replace(/\r\n?/g, '\n').trim();
        const edited = approval!.reply;
        const own = edited !== undefined && asTyped(edited) !== asTyped(reply!) ? edited : null;
        const problem = own === null ? null : checkReply(own, facts, language);
        const sent =
            own === null || problem
                ? approvedReply(language, proposal!)
                : `${own}\n\n${doneLine(language, proposal!)}`;
        const done =
            action === 'refund'
                ? `Refunded ${dollars(amountCents)} for order ${orderId}.`
                : `Cancelled order ${orderId}, with ${dollars(amountCents)} paid back.`;
        const note = problem ? ' The edit failed the check, so it was not sent.' : '';
        return {
            outcome: 'replied' as const,
            reply: sent,
            steps: step(`Approved. ${done}${note}`),
        };
    }

    function handoff({ language, personReason, approval }: TicketState) {
        const step = timer('handoff');
        const steps = step(`Handed to a person. ${personReason}`);
        // After an approval, the change's step has written the reply, and what was proposed stays
        if (approval) return { outcome: 'person' as const, steps };
        return {
            outcome: 'person' as const,
            proposal: null,
            reply: language === 'es' ? HOLDING_REPLY.es : HOLDING_REPLY.en,
            steps,
        };
    }

    const orPerson =
        <T extends string>(next: T) =>
        ({ personReason }: TicketState) =>
            personReason ? 'handoff' : next;

    return new StateGraph(State)
        .addNode('rules', rules)
        .addNode('sort', sort)
        .addNode('lookup', lookup)
        .addNode('policy', policy)
        .addNode('draft', draft)
        .addNode('check', check)
        .addNode('pause', pause)
        .addNode('change', change)
        .addNode('handoff', handoff)
        .addEdge(START, 'rules')
        .addConditionalEdges('rules', orPerson('sort'), ['sort', 'handoff'])
        .addConditionalEdges('sort', orPerson('lookup'), ['lookup', 'handoff'])
        .addEdge('lookup', 'policy')
        .addConditionalEdges('policy', orPerson('draft'), ['draft', 'handoff'])
        .addConditionalEdges('draft', orPerson('check'), ['check', 'handoff'])
        .addConditionalEdges(
            'check',
            ({ personReason, outcome }: TicketState) => {
                if (personReason) return 'handoff';
                if (outcome === 'needs_approval') return 'pause';
                return outcome ? END : 'draft';
            },
            ['draft', 'handoff', 'pause', END],
        )
        .addEdge('pause', 'change')
        .addConditionalEdges('change', ({ personReason }: TicketState) => (personReason ? 'handoff' : END), [
            'handoff',
            END,
        ])
        .addEdge('handoff', END)
        .compile({ checkpointer });
}
