// What the web side does with tickets: take one, show one to the visitor who sent it, and work on its
// run. It knows nothing of Next.js or Vercel: the routes call it.
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import { LIMIT_MESSAGES, LIMITS } from './limits.ts';
import type { ModelClient } from './model.ts';
import type { TicketView } from './progress.ts';
import { carryOut, LEASE_SECONDS } from './run.ts';
import type { Clock, Shop } from './shop.ts';
import type { Lease, Run, Store, Ticket } from './store.ts';
import { addressKey, newVisitor, readVisitor } from './visitor.ts';

export interface Tickets {
    store: Store;
    // VISITOR_SECRET
    secret: string;
    // The cloud model's name
    model: string;
}

export type Sent =
    // `cookie` is set for a visitor who had none that holds
    { status: 201; id: string; runId: string; cookie: string | undefined } | { status: 400 | 429; error: string };

export async function sendTicket(
    { store, secret, model }: Tickets,
    { cookie, address, text }: { cookie: string | undefined; address: string; text: unknown },
): Promise<Sent> {
    const written = typeof text === 'string' ? text.replaceAll('\0', '').trim() : '';
    if (!written) return { status: 400, error: LIMIT_MESSAGES.empty };
    if (written.length > LIMITS.characters) return { status: 400, error: LIMIT_MESSAGES.characters };

    const known = readVisitor(cookie, secret);
    const made = known ? undefined : newVisitor(secret);
    const added = await store.addVisitorTicket(
        {
            text: written,
            visitorId: known ?? made!.id,
            addressKey: addressKey(address, secret),
            side: 'cloud',
            model,
        },
        LIMITS,
    );
    if ('limit' in added) return { status: 429, error: LIMIT_MESSAGES[added.limit] };
    return { status: 201, id: added.ticket.id, runId: added.run.id, cookie: made?.cookie };
}

// Only the fields that are named here reach the browser
function viewOf(ticket: Ticket, run: Run): TicketView {
    const { side, status, steps, outcome, reply, proposal, createdAt, finishedAt } = run;
    return {
        text: ticket.text,
        side,
        status,
        steps: steps.map(({ name, result, ms, call }) => ({ name, result, ms, call })),
        outcome,
        reply,
        proposal,
        // From Send to the end
        totalMs: finishedAt ? finishedAt.getTime() - createdAt.getTime() : null,
        tokensIn: run.tokensIn,
        tokensOut: run.tokensOut,
        costUsd: run.costUsd,
    };
}

// The visitor's own ticket with its latest run. Undefined when there is no such ticket, and the same
// when it is someone else's.
export async function findTicket(
    { store, secret }: Pick<Tickets, 'store' | 'secret'>,
    cookie: string | undefined,
    id: string,
): Promise<{ view: TicketView; run: Run } | undefined> {
    const visitor = readVisitor(cookie, secret);
    if (!visitor) return undefined;
    const ticket = await store.findTicket(id);
    if (!ticket || ticket.visitorId !== visitor) return undefined;
    const run = (await store.ticketRuns(ticket.id)).at(-1);
    return run && { view: viewOf(ticket, run), run };
}

export interface Worker {
    store: Store;
    shop: Shop;
    clock: Clock;
    model: (run: Run) => ModelClient;
    checkpointer: (lease: Lease) => BaseCheckpointSaver;
}

// Claims the run, as any worker does, and carries it out. Nothing happens when the run is done or
// another holds its lease, so it is safe to call for a run at any time.
export async function pickUp(worker: Worker, runId: string): Promise<void> {
    const claimed = await worker.store.claim({ runId, holder: 'web', leaseSeconds: LEASE_SECONDS });
    if (!claimed) return;
    const { store, shop, clock } = worker;
    await carryOut(claimed, {
        store,
        shop,
        clock,
        model: worker.model(claimed.run),
        checkpointer: worker.checkpointer(claimed.lease),
    });
}
