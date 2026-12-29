// Carries out a claimed run: the graph, with the run's id as its thread, while the lease is renewed.
// A run that was claimed before carries on from its last saved step.
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import { createSupportGraph } from './graph/index.ts';
import type { TicketState } from './graph/index.ts';
import type { ModelClient } from './model.ts';
import type { Clock, Shop } from './shop.ts';
import { LeaseLost } from './store.ts';
import type { Claimed, Store } from './store.ts';

export const LEASE_SECONDS = 60;

export interface RunDependencies {
    store: Store;
    // The model of the run's side and name
    model: ModelClient;
    shop: Shop;
    clock: Clock;
    // For this claim's lease: leasedCheckpointer(db, claimed.lease)
    checkpointer: BaseCheckpointSaver;
    leaseSeconds?: number;
}

export async function carryOut({ run, text, lease }: Claimed, dependencies: RunDependencies): Promise<TicketState> {
    const { store, leaseSeconds = LEASE_SECONDS, ...graphDependencies } = dependencies;
    // A renewal that fails is tried again at the next one. A lease that is lost stops the run at its
    // next write.
    const renewal = setInterval(() => store.renew(lease, leaseSeconds).catch(() => {}), (leaseSeconds * 1000) / 3);
    try {
        const graph = createSupportGraph(graphDependencies);
        const config = { configurable: { thread_id: run.id } };
        const saved = await graph.getState(config);
        // With an outcome, the graph reached its end and only the run is left to finish. An empty
        // `next` doesn't say that: it is also empty when a step's writes were saved and no more.
        if (!(saved.values as Partial<TicketState>).outcome) {
            // Null carries on from the saved state. Each step is saved before the next one starts.
            const input = saved.createdAt ? null : { ticket: text };
            const options = { ...config, streamMode: 'values' as const, durability: 'sync' as const };
            for await (const state of await graph.stream(input, options)) {
                if (!(await store.saveSteps(lease, state.steps ?? []))) throw new LeaseLost(run.id);
            }
        }
        const state = (await graph.getState(config)).values as TicketState;
        const { steps, outcome, reply, proposal } = state;
        if (!(await store.finish(lease, { steps, outcome, reply, proposal }))) throw new LeaseLost(run.id);
        return state;
    } finally {
        clearInterval(renewal);
    }
}
