// What the web side does with tickets: take one, show one, take the decision on it from the visitor who
// sent it or from the owner, and work on its run. It knows nothing of Next.js or Vercel: the routes call it.
import type { BaseCheckpointSaver } from '@langchain/langgraph';
import type { AuthConfig } from './auth.ts';
import type { Mini } from './bell.ts';
import { checkReply } from './graph/check.ts';
import type { Approval } from './graph/index.ts';
import { readTicket } from './graph/rules.ts';
import { DECISION_MESSAGES, LIMIT_MESSAGES, LIMITS } from './limits.ts';
import type { ModelClient, Side } from './model.ts';
import type { TicketView } from './progress.ts';
import { carryOut, LEASE_SECONDS } from './run.ts';
import type { Clock, Shop } from './shop.ts';
import { readSession } from './session.ts';
import type { Lease, Listed, Run, Store, Ticket } from './store.ts';
import { miniState, readSettings } from './switch.ts';
import { addressKey, newVisitor, readVisitor } from './visitor.ts';

export interface Tickets {
    store: Store;
    // VISITOR_SECRET
    secret: string;
    // Each side's model until the owner picks one
    models: Record<Side, string>;
    // The owner's sign-in. Without it nobody is the owner.
    auth?: AuthConfig | null;
    // The way to the mini's worker. Without it the mini is offline.
    mini?: Mini;
}

// Checked on the server for every request
export const isOwner = ({ auth }: Pick<Tickets, 'auth'>, session: string | undefined) => readSession(session, auth) !== null;

export type Sent =
    // `cookie` is set for a visitor who had none that holds
    { status: 201; id: string; runId: string; side: Side; cookie: string | undefined } | { status: 400 | 429; error: string };

// The switch as it stands, with the database's time as its clock
export async function currentSwitch({ store, models }: Pick<Tickets, 'store' | 'models'>) {
    const { stored, now } = await store.readSwitch();
    return { settings: readSettings(stored, models), clock: () => now };
}

// A ticket's text from a request, which can be anything, or why it is not taken
export function writtenTicket(text: unknown): { written: string } | { status: 400; error: string } {
    const written = typeof text === 'string' ? text.replaceAll('\0', '').trim() : '';
    if (!written) return { status: 400, error: LIMIT_MESSAGES.empty };
    if (written.length > LIMITS.characters) return { status: 400, error: LIMIT_MESSAGES.characters };
    return { written };
}

// `cookie` is the visitor's and `session` the owner's
export async function sendTicket(
    tickets: Tickets,
    { cookie, session, address, text }: { cookie?: string; session?: string; address: string; text: unknown },
): Promise<Sent> {
    const { store, secret } = tickets;
    const read = writtenTicket(text);
    if ('error' in read) return read;
    const { written } = read;

    const known = readVisitor(cookie, secret);
    const made = known ? undefined : newVisitor(secret);
    // The side and the model are settled here, and the run keeps them
    const { settings } = await currentSwitch(tickets);
    const side = settings.mode;
    // The owner's ticket has a visitor id too, but there is no limit on how many the owner sends
    const sending = { text: written, visitorId: known ?? made!.id, side, model: settings[side].model };
    const added = isOwner(tickets, session)
        ? await store.addOwnerTicket(sending)
        : await store.addVisitorTicket({ ...sending, addressKey: addressKey(address, secret) }, LIMITS);
    if ('limit' in added) return { status: 429, error: LIMIT_MESSAGES[added.limit] };
    return { status: 201, id: added.ticket.id, runId: added.run.id, side, cookie: made?.cookie };
}

// The run's, once it has paused or ended. Until then, what code reads, as the graph starts with.
export const languageFor = (reviewed: string | null | undefined, text: string) => reviewed ?? readTicket(text).language;

// Only the fields that are named here reach the browser
export function viewOf(ticket: Ticket, run: Run, miniAway: TicketView['miniAway']): TicketView {
    const { side, status, steps, outcome, reply, proposal, createdAt, finishedAt, pausedAt, decidedAt } = run;
    // The wait for a person is not the ticket's own time
    const waited = pausedAt && decidedAt ? decidedAt.getTime() - pausedAt.getTime() : 0;
    return {
        text: ticket.text,
        language: languageFor(run.review?.language, ticket.text),
        side,
        status,
        miniAway,
        // Not what the step settled, which only a comparison shows, in its own words
        steps: steps.map(({ name, result, ms, call }) => ({ name, result, ms, call })),
        outcome,
        reply,
        proposal: proposal && {
            action: proposal.action,
            orderId: proposal.orderId,
            amountCents: proposal.amountCents,
            reason: proposal.reason,
        },
        // From Send to the end, without the wait for approval
        totalMs: finishedAt ? finishedAt.getTime() - createdAt.getTime() - waited : null,
        tokensIn: run.tokensIn,
        tokensOut: run.tokensOut,
        costUsd: run.costUsd,
    };
}

// Why a run waits for the mini, if it does: offline, or not ready to start on it
export async function miniAwayFrom({ store, mini }: Pick<Tickets, 'store' | 'mini'>, run: Run): Promise<TicketView['miniAway']> {
    if (run.side !== 'mini' || (run.status !== 'queued' && run.status !== 'running')) return null;
    const [{ now }, checkIn] = await Promise.all([store.readSwitch(), mini?.checkIn() ?? null]);
    const state = miniState(checkIn, () => now);
    // A run that a worker is on doesn't wait for the worker to be ready. Once its lease has ended, none is.
    const onIt = run.status === 'running' && run.leaseUntil !== null && run.leaseUntil > now;
    if (state === 'offline') return state;
    // The worker leaves a run in line whose model is gone, unless it was decided: then it needs none
    const lacking = !run.approval && !checkIn!.models.includes(run.model);
    return !onIt && (state === 'not_ready' || lacking) ? 'not_ready' : null;
}

// The ticket, for whoever may see it: anyone when it is public, and otherwise the visitor who sent it and
// the owner. Undefined when there is no such ticket, and the same when it isn't theirs to see. `own` says
// whether it was sent with `cookie`. `mayDecide` is for the visitor who sent it and the owner alone.
async function seenBy(
    tickets: Pick<Tickets, 'store' | 'secret' | 'auth'>,
    cookie: string | undefined,
    id: string,
    session: string | undefined,
): Promise<{ ticket: Ticket; own: boolean; mayDecide: boolean } | undefined> {
    const visitor = readVisitor(cookie, tickets.secret);
    const ticket = await tickets.store.findTicket(id);
    if (!ticket) return undefined;
    const own = ticket.visitorId === visitor;
    const mayDecide = own || isOwner(tickets, session);
    return mayDecide || ticket.public ? { ticket, own, mayDecide } : undefined;
}

// The ticket with its latest run, for whoever may see it. `compared` says that it ran on both sides,
// which has a page of its own.
export async function findTicket(
    tickets: Pick<Tickets, 'store' | 'secret' | 'auth' | 'mini'>,
    cookie: string | undefined,
    id: string,
    session?: string,
): Promise<{ view: TicketView; run: Run; own: boolean; mayDecide: boolean; compared: boolean } | undefined> {
    const found = await seenBy(tickets, cookie, id, session);
    if (!found) return undefined;
    const { ticket, own, mayDecide } = found;
    const run = (await tickets.store.ticketRuns(ticket.id)).at(-1);
    if (!run) return undefined;
    const view = viewOf(ticket, run, await miniAwayFrom(tickets, run));
    return { view, run, own, mayDecide, compared: ticket.compared };
}

export type Decided = { status: 202; runId: string; side: Side } | { status: 400 | 403 | 404 | 409; error: string };

export interface Deciding {
    // The visitor's cookie, and the owner's
    cookie?: string;
    session?: string;
    id: string;
    decision: unknown;
    reply?: unknown;
    // Which run, of a ticket that ran on both sides
    side?: unknown;
}

// Approves or declines what a ticket's run proposes, for the visitor who sent it or for the owner, and
// puts the run back in the queue. Only the decision and an edited reply are taken: the action and the
// amount are the ones the run saved. Each run of a ticket on both sides is decided on its own.
export async function decideTicket(
    tickets: Pick<Tickets, 'store' | 'secret' | 'auth' | 'mini'>,
    { cookie, session, id, decision, reply, side }: Deciding,
): Promise<Decided> {
    const found = await seenBy(tickets, cookie, id, session);
    // Anyone can see a public ticket, and that doesn't let them decide it
    if (found && !found.mayDecide) return { status: 403, error: DECISION_MESSAGES.notYours };
    const runs = found ? await tickets.store.ticketRuns(found.ticket.id) : [];
    if (runs.length === 0) return { status: 404, error: DECISION_MESSAGES.ticket };
    const run = found!.ticket.compared ? runs.find((one) => one.side === side) : runs.at(-1)!;
    if (!run) return { status: 400, error: DECISION_MESSAGES.side };
    if (run.status !== 'waiting') {
        return { status: 409, error: run.approval ? DECISION_MESSAGES.decided : DECISION_MESSAGES.nothing };
    }
    if (decision !== 'approve' && decision !== 'decline') return { status: 400, error: DECISION_MESSAGES.decision };

    const approval: Approval = { decision };
    // A decline has a reply of its own, so an edit goes with an approval only
    if (decision === 'approve' && reply !== undefined) {
        // A form can send a line's end as two characters
        const edited = typeof reply === 'string' ? reply.replaceAll('\0', '').replaceAll('\r\n', '\n').trim() : '';
        if (!edited) return { status: 400, error: DECISION_MESSAGES.emptyReply };
        if (edited.length > LIMITS.replyCharacters) return { status: 400, error: DECISION_MESSAGES.longReply };
        const problem = checkReply(edited, run.review!.facts, run.review!.language);
        if (problem) return { status: 400, error: problem };
        approval.reply = edited;
    }
    // Another decision may have come since the run was read
    if (!(await tickets.store.decide(run.id, approval))) return { status: 409, error: DECISION_MESSAGES.decided };
    return { status: 202, runId: run.id, side: run.side };
}

export const PAGE_SIZE = 100;

// A page of the tickets: every one for the owner, and for anyone else those that anyone can see
export async function listTickets(
    tickets: Pick<Tickets, 'store' | 'auth'>,
    session: string | undefined,
    page: number,
): Promise<{ tickets: (Listed & { language: string })[]; page: number; more: boolean }> {
    // From a URL, so it can be anything
    const at = Number.isSafeInteger(page) && page > 0 && page <= 1_000_000 ? page : 1;
    // One more than is shown, to know whether there are older ones
    const listed = await tickets.store.listTickets({
        limit: PAGE_SIZE + 1,
        offset: (at - 1) * PAGE_SIZE,
        all: isOwner(tickets, session),
    });
    const shown = listed
        .slice(0, PAGE_SIZE)
        .map((line) => ({ ...line, language: languageFor(line.language, line.text) }));
    return { tickets: shown, page: at, more: listed.length > PAGE_SIZE };
}

export interface Worker {
    store: Store;
    shop: Shop;
    clock: Clock;
    model: (run: Run) => ModelClient;
    checkpointer: (lease: Lease) => BaseCheckpointSaver;
}

// Claims the run, as any worker does, and carries it out. Nothing happens when the run is done, another
// holds its lease or it is the mini's, so it is safe to call for a run at any time.
export async function pickUp(worker: Worker, runId: string): Promise<void> {
    const wanted = { runId, side: 'cloud' as const, holder: 'web', leaseSeconds: LEASE_SECONDS };
    const claimed = await worker.store.claim(wanted);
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

// Sees to a run that was just put in the queue: the web side works on a cloud run itself, and rings for
// the mini's worker
export async function startRun({ worker, mini }: { worker: Worker; mini?: Mini }, runId: string, side: Side): Promise<void> {
    if (side === 'cloud') await pickUp(worker, runId);
    else await mini?.ring();
}
