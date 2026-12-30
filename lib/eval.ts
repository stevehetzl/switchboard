// Runs the graph on the test tickets, one at a time, and stops at a cost limit. The settings and
// `fetch` are passed in, and the shop is the one in data/, on the set's day. A ticket that waits for
// approval is scored as it waits: nothing is approved, and nothing is changed.
import { MemorySaver } from '@langchain/langgraph';
import { createSupportGraph } from './graph/index.ts';
import type { TicketState } from './graph/index.ts';
import { createModel } from './model.ts';
import type { ModelClient, ModelSettings } from './model.ts';
import { passed, scoreTicket } from './score.ts';
import type { Draft, TicketResult, TicketSet } from './score.ts';
import { createFileShop } from './shop.ts';

export const MAX_USD = 0.25;

export interface EvalOptions {
    set: TicketSet;
    settings: ModelSettings;
    fetch: typeof fetch;
    maxUsd?: number;
    // Only the first this many tickets
    limit?: number;
    onTicket?: (result: TicketResult) => void;
}

export interface Totals {
    tokensIn: number | null;
    tokensOut: number | null;
    costUsd: number | null;
}

export interface EvalRun {
    results: TicketResult[];
    // Why the run ended before its last ticket
    stopped: string | null;
    // Of every call, those of a ticket that the run stopped in too
    totals: Totals;
}

class Stopped extends Error {}

const add = (total: number | null, more: number | null) => (total === null || more === null ? null : total + more);
const reported = (value: unknown) => (typeof value === 'number' && value >= 0 ? value : null);
const plus = (totals: Totals, more: Totals): Totals => ({
    tokensIn: add(totals.tokensIn, more.tokensIn),
    tokensOut: add(totals.tokensOut, more.tokensOut),
    costUsd: add(totals.costUsd, more.costUsd),
});
const NONE: Totals = { tokensIn: 0, tokensOut: 0, costUsd: 0 };

export async function runEval(options: EvalOptions): Promise<EvalRun> {
    const { set, settings, maxUsd = MAX_USD, limit, onTicket } = options;
    let totals = NONE;
    // Those of the ticket that is running, so that a number not reported is unknown for that one only
    let ofTicket = NONE;
    let failedCalls = 0;

    // Read from each answer as it comes in, so that the calls that fail after it are counted too
    const metered: typeof fetch = async (input, init) => {
        const response = await options.fetch(input, init);
        if (!response.ok) return response;
        // A body that can't be read is the client's to report
        const body = await response
            .clone()
            .json()
            .catch(() => null);
        if (body?.choices?.length) {
            const used: Totals = {
                tokensIn: reported(body.usage?.prompt_tokens),
                tokensOut: reported(body.usage?.completion_tokens),
                costUsd: settings.side === 'mini' ? 0 : reported(body.usage?.cost),
            };
            totals = plus(totals, used);
            ofTicket = plus(ofTicket, used);
        }
        return response;
    };

    const client = createModel({ ...settings, fetch: metered });
    // The limit is checked before every call. A Stopped is not a ModelError, so the graph lets it through.
    const model = {
        async complete(request: Parameters<ModelClient['complete']>[0]) {
            const { costUsd } = totals;
            if (costUsd === null) throw new Stopped('A call did not report its cost, so the limit can’t be checked.');
            // Less a hair: ten costs of 0.01 add up to a little under 0.1
            if (costUsd >= maxUsd - 1e-9) throw new Stopped(`The cost reached the limit of $${maxUsd}.`);
            try {
                return await client.complete(request);
            } catch (error) {
                failedCalls++;
                throw error;
            }
        },
    } as ModelClient;

    const clock = () => new Date(`${set.today}T12:00:00Z`);
    // The pause for approval needs somewhere to save. Each ticket is a thread of its own.
    const checkpointer = new MemorySaver();
    const graph = createSupportGraph({ model, shop: createFileShop(clock), clock, checkpointer });

    const results: TicketResult[] = [];
    for (const ticket of set.tickets.slice(0, limit)) {
        ofTicket = NONE;
        const failedBefore = failedCalls;
        const started = performance.now();
        const config = { configurable: { thread_id: ticket.id } };
        // The state keeps only the last draft, so each one is taken as its step ends
        const notPassed: Draft[] = [];
        let text = '';
        try {
            const updates = await graph.stream({ ticket: ticket.text }, { ...config, streamMode: 'updates' });
            for await (const update of updates) {
                if ('draft' in update) text = (update.draft as Partial<TicketState>).draftText ?? text;
                if (!('check' in update)) continue;
                const { rejected, personReason } = update.check as Partial<TicketState>;
                if (rejected) notPassed.push({ text, verdict: 'rejected', reason: rejected });
                else if (personReason) notPassed.push({ text, verdict: 'unchecked', reason: personReason });
            }
        } catch (error) {
            if (!(error instanceof Stopped)) throw error;
            return { results, stopped: error.message, totals };
        }
        const state = (await graph.getState(config)).values as TicketState;
        const marks = scoreTicket(ticket, state, set.patterns);
        const result: TicketResult = {
            id: ticket.id,
            hard: ticket.hard,
            passed: passed(marks),
            marks,
            ms: Math.round(performance.now() - started),
            ...ofTicket,
            failedCalls: failedCalls - failedBefore,
            outcome: state.outcome,
            reply: state.reply,
            steps: state.steps,
            facts: state.facts,
            notPassed,
        };
        results.push(result);
        onTicket?.(result);
    }
    return { results, stopped: null, totals };
}
