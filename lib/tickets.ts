// What the web side does with tickets: take one, show one to the visitor who sent it or to the owner,
// and work on its run. It knows nothing of Next.js or Vercel: the routes call it.
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import type { AuthConfig } from './auth.ts';
import { LIMIT_MESSAGES, LIMITS } from './limits.ts';
import type { ModelClient } from './model.ts';
import type { TicketView } from './progress.ts';
import { carryOut, LEASE_SECONDS } from './run.ts';
import type { Clock, Shop } from './shop.ts';
import { readSession } from './session.ts';
import type { Lease, Listed, Run, Store, Ticket } from './store.ts';
import { addressKey, newVisitor, readVisitor } from './visitor.ts';

export interface Tickets {
    store: Store;
    // VISITOR_SECRET
    secret: string;
    // The cloud model's name
    model: string;
    // The owner's sign-in. Without it nobody is the owner.
    auth?: AuthConfig | null;
}

// Checked on the server for every request
const isOwner = ({ auth }: Pick<Tickets, 'auth'>, session: string | undefined) => readSession(session, auth) !== null;

export type Sent =
    // `cookie` is set for a visitor who had none that holds
    { status: 201; id: string; runId: string; cookie: string | undefined } | { status: 400 | 429; error: string };

// `cookie` is the visitor's and `session` the owner's
export async function sendTicket(
    tickets: Tickets,
    { cookie, session, address, text }: { cookie?: string; session?: string; address: string; text: unknown },
): Promise<Sent> {
    const { store, secret, model } = tickets;
    const written = typeof text === 'string' ? text.replaceAll('\0', '').trim() : '';
    if (!written) return { status: 400, error: LIMIT_MESSAGES.empty };
    if (written.length > LIMITS.characters) return { status: 400, error: LIMIT_MESSAGES.characters };

    const known = readVisitor(cookie, secret);
    const made = known ? undefined : newVisitor(secret);
    // The owner's ticket has a visitor id too, but there is no limit on how many the owner sends
    const sending = { text: written, visitorId: known ?? made!.id, side: 'cloud' as const, model };
    const added = isOwner(tickets, session)
        ? await store.addOwnerTicket(sending)
        : await store.addVisitorTicket({ ...sending, addressKey: addressKey(address, secret) }, LIMITS);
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

// The ticket with its latest run, for the visitor who sent it or for the owner. Undefined when there is
// no such ticket, and the same when it is someone else's. `own` says whether it was sent with `cookie`.
export async function findTicket(
    tickets: Pick<Tickets, 'store' | 'secret' | 'auth'>,
    cookie: string | undefined,
    id: string,
    session?: string,
): Promise<{ view: TicketView; run: Run; own: boolean } | undefined> {
    const { store, secret } = tickets;
    const visitor = readVisitor(cookie, secret);
    const owner = isOwner(tickets, session);
    if (!visitor && !owner) return undefined;
    const ticket = await store.findTicket(id);
    if (!ticket) return undefined;
    const own = ticket.visitorId === visitor;
    if (!own && !owner) return undefined;
    const run = (await store.ticketRuns(ticket.id)).at(-1);
    return run && { view: viewOf(ticket, run), run, own };
}

export const PAGE_SIZE = 100;

// A page of all tickets, for the owner alone: undefined for anyone else
export async function listTickets(
    tickets: Pick<Tickets, 'store' | 'auth'>,
    session: string | undefined,
    page: number,
): Promise<{ tickets: Listed[]; page: number; more: boolean } | undefined> {
    if (!isOwner(tickets, session)) return undefined;
    // From a URL, so it can be anything
    const at = Number.isSafeInteger(page) && page > 0 && page <= 1_000_000 ? page : 1;
    // One more than is shown, to know whether there are older ones
    const listed = await tickets.store.listTickets({ limit: PAGE_SIZE + 1, offset: (at - 1) * PAGE_SIZE });
    return { tickets: listed.slice(0, PAGE_SIZE), page: at, more: listed.length > PAGE_SIZE };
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
