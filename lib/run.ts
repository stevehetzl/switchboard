// Carries out a claimed run: the graph, with the run's id as its thread, while the lease is renewed.
// A run that was claimed before carries on from its last saved step. It ends finished, or waiting for
// approval, and is claimed once more when that was decided.
import { Command } from '@langchain/langgraph';
import type { BaseCheckpointSaver, StateSnapshot } from '@langchain/langgraph';
import { ticketShop } from './changes.ts';
import { createSupportGraph } from './graph/index.ts';
import type { Approval, TicketState } from './graph/index.ts';
import type { ModelClient } from './model.ts';
import type { Clock, Shop } from './shop.ts';
import { LeaseLost } from './store.ts';
import type { Claimed, Store } from './store.ts';

export const LEASE_SECONDS = 60;

// The worker is stopping, and gave the run back
export class Stopped extends Error {
    constructor(runId: string) {
        super(`Run ${runId} was given back`);
        this.name = 'Stopped';
    }
}

export interface RunDependencies {
    store: Store;
    // The model of the run's side and name
    model: ModelClient;
    shop: Shop;
    clock: Clock;
    // For this claim's lease: leasedCheckpointer(db, claimed.lease)
    checkpointer: BaseCheckpointSaver;
    leaseSeconds?: number;
    // Once it is aborted no model is asked any more, and the run is given back if it needs one
    signal?: AbortSignal;
}

// A call that is under way is let finish, so what it uses is counted and its step is saved
const untilStopped = (model: ModelClient, runId: string, signal: AbortSignal): ModelClient => ({
    complete: ((request: Parameters<ModelClient['complete']>[0]) => {
        if (signal.aborted) return Promise.reject(new Stopped(runId));
        return model.complete(request);
    }) as ModelClient['complete'],
});

const isPaused = (saved: StateSnapshot) => saved.tasks.some((task) => task.interrupts.length > 0);

export async function carryOut(claimed: Claimed, dependencies: RunDependencies): Promise<TicketState> {
    const { run, text, lease, stopped } = claimed;
    const { store, shop, leaseSeconds = LEASE_SECONDS, signal, ...graphDependencies } = dependencies;
    // A renewal that fails is tried again at the next one. A lease that is lost stops the run at its
    // next write.
    const renewal = setInterval(() => store.renew(lease, leaseSeconds).catch(() => {}), (leaseSeconds * 1000) / 3);
    try {
        const uncounted = new Set<string>();
        const graph = createSupportGraph({
            ...graphDependencies,
            model: signal ? untilStopped(dependencies.model, run.id, signal) : dependencies.model,
            uncounted,
            shop: ticketShop(shop, () => store.ticketChanges(run.ticketId)),
            changes: {
                made: (action) => store.hasChange(run.id, action),
                make: (change) => store.makeChange(lease, change),
            },
        });
        const config = { configurable: { thread_id: run.id } };
        const saved = await graph.getState(config);
        // Each step is saved before the next one starts, so a try that stopped can only have asked a model
        // and saved nothing of it in a step that is still to be run
        if (stopped) for (const step of saved.next) uncounted.add(step);
        // With an outcome other than the wait for approval, the graph reached its end and only the run
        // is left to finish. An empty `next` doesn't say that: it is also empty when a step's writes
        // were saved and no more.
        const { outcome: reached } = saved.values as Partial<TicketState>;
        const ended = reached && reached !== 'needs_approval';
        // A paused graph goes on only with a decision
        const paused = isPaused(saved);
        if (!ended && (!paused || run.approval)) {
            // Null carries on from the saved state. Each step is saved before the next one starts.
            const begun = saved.createdAt ? null : { ticket: text };
            // A resume names no step to go to
            const resume = new Command<Approval | null, Record<string, unknown>, never>({ resume: run.approval });
            const input = paused ? resume : begun;
            const options = { ...config, streamMode: 'values' as const, durability: 'sync' as const };
            for await (const state of await graph.stream(input, options)) {
                // The pause is told as a chunk of its own, which has no steps
                if (state.steps && !(await store.saveSteps(lease, state.steps))) throw new LeaseLost(run.id);
            }
        }
        const last = await graph.getState(config);
        const state = last.values as TicketState;
        const { steps, outcome, reply, proposal, facts, language } = state;
        const ending = { steps, outcome, reply, proposal, review: { facts, language } };
        const written = isPaused(last) ? await store.pause(lease, ending) : await store.finish(lease, ending);
        if (!written) throw new LeaseLost(run.id);
        return state;
    } catch (error) {
        if (!(error instanceof Stopped)) throw error;
        // The steps are in the graph's saved state, and the next worker carries on from there
        if (!(await store.release(lease))) throw new LeaseLost(run.id);
        throw error;
    } finally {
        clearInterval(renewal);
    }
}
