// What the web side does with a comparison, one ticket run on both sides: take one from the owner, show
// it, and save it for visitors or take it down. The routes call it.
import { differences } from './differences.ts';
import type { ComparisonView, SideView } from './differences.ts';
import { COMPARISON_MESSAGES } from './limits.ts';
import type { Side } from './model.ts';
import type { Run, SavedComparison, Ticket } from './store.ts';
import { currentSwitch, isOwner, languageFor, miniAwayFrom, viewOf, writtenTicket } from './tickets.ts';
import type { Tickets } from './tickets.ts';
import { newVisitor, readVisitor, sameOrigin } from './visitor.ts';

export type Started =
    // `cookie` is set for an owner who had no visitor's cookie that holds
    | { status: 201; id: string; runIds: Record<Side, string>; cookie: string | undefined }
    | { status: 400 | 403; error: string };

// The owner's ticket with a run on each side, with the model that each side is on. Where the switch
// points doesn't matter, and no limit holds it back.
export async function sendComparison(
    tickets: Tickets,
    { cookie, session, text }: { cookie?: string; session?: string; text: unknown },
): Promise<Started> {
    if (!isOwner(tickets, session)) return { status: 403, error: COMPARISON_MESSAGES.owner };
    const read = writtenTicket(text);
    if ('error' in read) return read;
    const known = readVisitor(cookie, tickets.secret);
    const made = known ? undefined : newVisitor(tickets.secret);
    const { settings } = await currentSwitch(tickets);
    const { ticket, runs } = await tickets.store.addComparison({
        text: read.written,
        visitorId: known ?? made!.id,
        models: { cloud: settings.cloud.model, mini: settings.mini.model },
    });
    const runIds = { cloud: runs.cloud.id, mini: runs.mini.id };
    return { status: 201, id: ticket.id, runIds, cookie: made?.cookie };
}

export interface Comparison {
    view: ComparisonView;
    // For the server: which runs there are to work on
    runs: Run[];
    // Whether this viewer may approve or decline, and whether they may save it
    mayDecide: boolean;
    owner: boolean;
    saved: boolean;
}

// The comparison for the owner or for who sent it, and for anyone once it is saved. Undefined for anyone
// else, the same as when there is none.
export async function findComparison(
    tickets: Pick<Tickets, 'store' | 'secret' | 'auth' | 'mini'>,
    cookie: string | undefined,
    id: string,
    session?: string,
): Promise<Comparison | undefined> {
    const ticket = await tickets.store.findTicket(id);
    if (!ticket?.compared) return undefined;
    const owner = isOwner(tickets, session);
    const mayDecide = owner || ticket.visitorId === readVisitor(cookie, tickets.secret);
    const saved = ticket.savedAt !== null;
    if (!mayDecide && !saved) return undefined;
    const runs = await tickets.store.ticketRuns(ticket.id);
    const cloud = runs.findLast((run) => run.side === 'cloud');
    const mini = runs.findLast((run) => run.side === 'mini');
    if (!cloud || !mini) return undefined;
    const view: ComparisonView = {
        text: ticket.text,
        language: languageFor(cloud.review?.language ?? mini.review?.language, ticket.text),
        sides: { cloud: await sideView(tickets, ticket, cloud), mini: await sideView(tickets, ticket, mini) },
        differences: differences(cloud, mini),
    };
    return { view, runs: [cloud, mini], mayDecide, owner, saved };
}

async function sideView(tickets: Pick<Tickets, 'store' | 'mini'>, ticket: Ticket, run: Run): Promise<SideView> {
    return { ...viewOf(ticket, run, await miniAwayFrom(tickets, run)), model: run.model };
}

export type Saved = { status: 200; saved: boolean } | { status: 400 | 403 | 404; error: string };

// Saves a comparison for visitors, or takes it down. `headers` are the request's, `session` the owner's
// cookie and `saved` whatever the request held. Only a comparison of a ticket the owner wrote is taken.
export async function saveComparison(
    tickets: Pick<Tickets, 'store' | 'auth'>,
    { headers, session, id, saved }: { headers: Headers; session?: string; id: string; saved: unknown },
): Promise<Saved> {
    if (!sameOrigin(headers)) return { status: 403, error: COMPARISON_MESSAGES.origin };
    if (!isOwner(tickets, session)) return { status: 403, error: COMPARISON_MESSAGES.owner };
    if (typeof saved !== 'boolean') return { status: 400, error: COMPARISON_MESSAGES.change };
    if (!(await tickets.store.saveComparison(id, saved))) return { status: 404, error: COMPARISON_MESSAGES.none };
    return { status: 200, saved };
}

export const SAVED_PAGE_SIZE = 50;

// A page of the saved comparisons, for anyone
export async function listComparisons(
    tickets: Pick<Tickets, 'store'>,
    page: number,
): Promise<{ comparisons: (SavedComparison & { language: string })[]; page: number; more: boolean }> {
    // From a URL, so it can be anything
    const at = Number.isSafeInteger(page) && page > 0 && page <= 1_000_000 ? page : 1;
    // One more than is shown, to know whether there are older ones
    const listed = await tickets.store.savedComparisons({
        limit: SAVED_PAGE_SIZE + 1,
        offset: (at - 1) * SAVED_PAGE_SIZE,
    });
    const comparisons = listed
        .slice(0, SAVED_PAGE_SIZE)
        .map((line) => ({ ...line, language: languageFor(line.language, line.text) }));
    return { comparisons, page: at, more: listed.length > SAVED_PAGE_SIZE };
}
