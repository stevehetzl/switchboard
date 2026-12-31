// Tickets and their runs. A run is one try at a ticket by the graph, and the queue of work is the runs
// that are not done. Whoever works on a run holds a lease on it: claiming gives one, it ends unless it
// is renewed, and every write of a worker is refused once it no longer holds it. All times are the
// database's, so that two machines with different clocks agree on when a lease ends. A run that is
// claimed again and again without finishing is given up.
import type { Action, Change } from './changes.ts';
import { transaction } from './db.ts';
import type { Database, Queryable } from './db.ts';
import { HOLDING_REPLY } from './graph/index.ts';
import type { Approval, Outcome, Proposal, Step } from './graph/index.ts';
import { readTicket } from './graph/rules.ts';
import type { Side } from './model.ts';

export interface Ticket {
    id: string;
    text: string;
    visitorId: string;
    status: 'open' | 'closed';
    createdAt: Date;
    // Run on both sides, by the owner
    compared: boolean;
    // Anyone can see it. False for a ticket from before the page said so, and for a comparison.
    public: boolean;
    // Since when the comparison is saved for visitors. Null while it isn't.
    savedAt: Date | null;
}

// A line of the public list of comparisons
export interface SavedComparison {
    id: string;
    text: string;
    createdAt: Date;
    // A run's `review.language`, once one has paused or ended
    language: string | null;
}

// Where one of a ticket's runs stands
export type Standing = Pick<Run, 'side' | 'status' | 'outcome'>;

export interface Run {
    id: string;
    ticketId: string;
    side: Side;
    model: string;
    // 'waiting' is for approval: it holds no lease and no claim takes it
    status: 'queued' | 'running' | 'waiting' | 'done';
    createdAt: Date;
    startedAt: Date | null;
    finishedAt: Date | null;
    tokensIn: number | null;
    tokensOut: number | null;
    costUsd: number | null;
    steps: Step[];
    outcome: Outcome | null;
    reply: string | null;
    proposal: Proposal | null;
    review: Review | null;
    approval: Approval | null;
    pausedAt: Date | null;
    decidedAt: Date | null;
    leaseHolder: string | null;
    leaseUntil: Date | null;
}

export interface Lease {
    runId: string;
    // New for each claim, so that an earlier claim by the same holder can't write
    token: string;
}

export interface Claimed {
    run: Run;
    // The ticket's text
    text: string;
    lease: Lease;
    // An earlier try, since the run was made or last paused, did not end and did not give its claim back
    stopped: boolean;
}

// Either the oldest waiting run of a side, or the one run that is named, and then only if it is of the
// side when one is given. With `models`, only a run on one of
// them, or one that was decided, which asks no model.
export type Claim = { holder: string; leaseSeconds: number; models?: string[] } & (
    | { side: Side; runId?: string }
    | { runId: string; side?: Side }
);

// What a run ended with
export interface Ending {
    steps: Step[];
    outcome: Outcome | null;
    reply: string | null;
    proposal: Proposal | null;
    review: Review;
}

// What an edited reply is checked against. The page marks the ticket and the reply with the language.
export interface Review {
    facts: string[];
    language: string;
}

// A ticket as it was sent, and the side and model of its first run
export interface Sending {
    text: string;
    visitorId: string;
    side: Side;
    model: string;
}

// The switch's row, and the database's time when it was read
export interface SwitchRows {
    stored: unknown;
    now: Date;
}

// What a side has in line and has done today
export interface SideCount {
    side: Side;
    // Tickets with a run that no worker is on
    inLine: number;
    // The tickets and spend of the runs made since midnight UTC
    tickets: number;
    costUsd: number;
    // Today's runs that called a model and don't know the cost, so that the spend is at least `costUsd`
    unpriced: number;
}

// A line of the owner's list: the ticket, and where its latest run stands
export interface Listed {
    id: string;
    text: string;
    createdAt: Date;
    side: Side;
    status: Run['status'];
    outcome: Outcome | null;
    // The run's `review.language`, which it has once it has paused or ended
    language: string | null;
    // Both runs of a ticket that ran on both sides, the cloud's first. Null for any other ticket.
    both: Standing[] | null;
}

// How often a run is carried out before it is given up: the next claim ends it as failed. A pause starts
// the count again, and a claim that is given back doesn't count.
export const MAX_CLAIMS = 5;

export class LeaseLost extends Error {
    constructor(runId: string) {
        super(`The lease on run ${runId} is lost`);
        this.name = 'LeaseLost';
    }
}

const TICKET = `id, text, visitor_id as "visitorId", status, created_at as "createdAt", compared,
    public, saved_at as "savedAt"`;

const RUN = `runs.id, runs.ticket_id as "ticketId", runs.side, runs.model, runs.status,
    runs.created_at as "createdAt", runs.started_at as "startedAt", runs.finished_at as "finishedAt",
    runs.tokens_in as "tokensIn", runs.tokens_out as "tokensOut", runs.cost_usd as "costUsd",
    runs.steps, runs.outcome, runs.reply, runs.proposal, runs.review, runs.approval,
    runs.paused_at as "pausedAt", runs.decided_at as "decidedAt",
    runs.lease_holder as "leaseHolder", runs.lease_until as "leaseUntil"`;

// The lease of $1 and $2 is still held
const HELD = `id = $1 and lease_token = $2 and status = 'running' and lease_until > now()`;

// One statement, so that two workers never take the same run: the second skips the locked row
const CLAIM = `update runs set status = 'running', started_at = coalesce(runs.started_at, now()),
        lease_holder = $1, lease_token = gen_random_uuid(), lease_until = now() + make_interval(secs => $2),
        claims = runs.claims + 1
    from tickets
    where tickets.id = runs.ticket_id and runs.id = (
        select id from runs
        where (status = 'queued' or (status = 'running' and lease_until <= now()))
            and ($3::text is null or side = $3) and ($4::uuid is null or id = $4)
            and ($5::text[] is null or approval is not null or model = any($5))
        order by created_at, id
        limit 1
        for update skip locked
    )
    returning ${RUN}, runs.lease_token as "token", runs.claims, tickets.text`;

// The tickets that visitors sent in the last day, and of those the ones from one address in the last hour
const SENT = `select count(*)::int as "day",
        (count(*) filter (where address_key = $1 and created_at > now() - interval '1 hour'))::int as "hour"
    from tickets where address_key is not null and created_at > now() - interval '1 day'`;

// Each ticket with its latest run, the newest ticket first
const LIST = `select tickets.id, tickets.text, tickets.created_at as "createdAt",
        latest.side, latest.status, latest.outcome, latest.review ->> 'language' as "language",
        case when tickets.compared then (
            select jsonb_agg(jsonb_build_object('side', side, 'status', status, 'outcome', outcome) order by side)
            from runs where ticket_id = tickets.id
        ) end as "both"
    from tickets
    join lateral (
        select side, status, outcome, review from runs
        where ticket_id = tickets.id order by created_at desc, id desc limit 1
    ) latest on true
    where $3::boolean or tickets.public or (tickets.compared and tickets.saved_at is not null)
    order by tickets.created_at desc, tickets.id desc
    limit $1 offset $2`;

// Only a comparison that the owner wrote: a ticket with an address came from a visitor. A second save
// keeps the first one's time.
const SAVE = `update tickets set saved_at = case when $2::boolean then coalesce(saved_at, now()) end
    where id = $1 and compared and address_key is null returning id`;

const SAVED = `select id, text, created_at as "createdAt",
        (select review ->> 'language' from runs where ticket_id = tickets.id and review is not null
            order by side limit 1) as "language"
    from tickets where compared and saved_at is not null
    order by saved_at desc, id desc
    limit $1 offset $2`;

// What the changes of a run are kept under: its ticket, or itself when the ticket runs on both sides
const SCOPE = 'case when tickets.compared then runs.id else tickets.id end';

const CHANGES = `select action, order_id as "orderId", amount_cents as "amountCents", created_at as "at"
    from order_changes where scope = (
        select ${SCOPE} from runs join tickets on tickets.id = runs.ticket_id where runs.id = $1
    ) order by created_at`;

// Nothing on a second time, nor when the order was changed by another run of the same scope
const CHANGE = `insert into order_changes (run_id, action, ticket_id, scope, order_id, amount_cents)
    select runs.id, $2, tickets.id, ${SCOPE}, $3, $4
    from runs join tickets on tickets.id = runs.ticket_id where runs.id = $1
    on conflict do nothing returning run_id`;

const CHANGED = 'select run_id from order_changes where run_id = $1 and action = $2';

const SWITCH = `select now() as "now",
    (select value from settings where key = 'switch') as "stored"`;

const SAVE_SWITCH = `insert into settings (key, value) values ('switch', $1)
    on conflict (key) do update set value = excluded.value, updated_at = now()`;

const TODAY = `date_trunc('day', now(), 'UTC')`;

const SIDES_TODAY = `select side,
        (count(distinct ticket_id) filter (
            where status = 'queued' or (status = 'running' and lease_until <= now())
        ))::int as "inLine",
        (count(distinct ticket_id) filter (where created_at >= ${TODAY}))::int as "tickets",
        coalesce(sum(cost_usd) filter (where created_at >= ${TODAY}), 0)::double precision as "costUsd",
        (count(*) filter (where created_at >= ${TODAY} and cost_usd is null and steps <> '[]'))::int as "unpriced"
    from runs
    where created_at >= ${TODAY} or status in ('queued', 'running')
    group by side`;

const UUID =/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Postgres takes no NUL character, in text or in JSON, and no half of a surrogate pair in JSON. A ticket
// or a model could hold either, and a step's result cut through an emoji ends in such a half.
const clean = (text: string) => text.replaceAll('\0', '').toWellFormed();
const json = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === 'string' ? clean(v) : v));

// The sum over the steps' model calls. Null when a call didn't report the number.
function total(steps: Step[], key: 'tokensIn' | 'tokensOut' | 'costUsd'): number | null {
    let sum: number | null = 0;
    for (const { call } of steps) {
        if (!call) continue;
        const value = call[key];
        sum = sum === null || value === null ? null : sum + value;
    }
    return sum;
}

type Used = Pick<Run, 'tokensIn' | 'tokensOut' | 'costUsd'>;

const usedBy = (steps: Step[]): Used => ({
    tokensIn: total(steps, 'tokensIn'),
    tokensOut: total(steps, 'tokensOut'),
    costUsd: total(steps, 'costUsd'),
});

const progress = (steps: Step[]) => {
    const { tokensIn, tokensOut, costUsd } = usedBy(steps);
    return [json(steps), tokensIn, tokensOut, costUsd];
};

// Keeps the run from being claimed until the transaction ends, so that what it writes is written by
// the worker that holds the run
export async function holdLease(connection: Queryable, lease: Lease): Promise<void> {
    const { rows } = await connection.query(`select id from runs where ${HELD} for share`, [lease.runId, lease.token]);
    if (rows.length === 0) throw new LeaseLost(lease.runId);
}

// The ticket and its first run, in the caller's transaction. Without an address key the limits don't
// count the ticket.
async function addSent(
    connection: Queryable,
    sent: Sending,
    addressKey: string | null,
): Promise<{ ticket: Ticket; run: Run }> {
    const { rows: tickets } = await connection.query<Ticket>(
        `insert into tickets (text, visitor_id, address_key, public) values ($1, $2, $3, true) returning ${TICKET}`,
        [clean(sent.text), sent.visitorId, addressKey],
    );
    const { rows: runs } = await connection.query<Run>(
        `insert into runs (ticket_id, side, model) values ($1, $2, $3) returning ${RUN}`,
        [tickets[0].id, sent.side, sent.model],
    );
    return { ticket: tickets[0], run: runs[0] };
}

// Ends the run and its lease, and closes the ticket if this was its last open run. False, with nothing
// written, when the lease is lost.
async function end(
    db: Database,
    lease: Lease,
    { steps, outcome, reply, proposal, review }: Ending,
    used: Used,
): Promise<boolean> {
    return transaction(db, async (connection) => {
        // Locked first, so that of two runs ending at once the second sees the first as done
        await connection.query('select id from tickets where id = (select ticket_id from runs where id = $1) for update', [
            lease.runId,
        ]);
        const { rows } = await connection.query<{ ticketId: string }>(
            `update runs set status = 'done', finished_at = now(), steps = $3, tokens_in = $4,
                tokens_out = $5, cost_usd = $6, outcome = $7, reply = $8, proposal = $9, review = $10,
                lease_holder = null, lease_token = null, lease_until = null
            where ${HELD} returning ticket_id as "ticketId"`,
            [
                lease.runId,
                lease.token,
                json(steps),
                used.tokensIn,
                used.tokensOut,
                used.costUsd,
                outcome,
                reply === null ? null : clean(reply),
                proposal === null ? null : json(proposal),
                json(review),
            ],
        );
        if (!rows[0]) return false;
        await connection.query(
            `update tickets set status = 'closed'
            where id = $1 and not exists (select 1 from runs where ticket_id = $1 and status <> 'done')`,
            [rows[0].ticketId],
        );
        return true;
    });
}

export function createStore(db: Database) {
    // Ends a run as failed instead of carrying it out once more. The reason is written here and quotes no
    // error, so it can't hold a key or a connection string.
    async function giveUp(lease: Lease, run: Run, text: string): Promise<void> {
        const { side, steps, proposal, approval, review } = run;
        const changed = approval && proposal && (await store.hasChange(run.id, proposal.action));
        const reason =
            `Gave up after ${MAX_CLAIMS} tries that did not finish. A person handles this.` +
            (changed ? ' The approved change to the order was made.' : '');
        const step: Step = { name: 'handoff', result: reason, at: new Date().toISOString(), ms: 0, call: null };
        const language = review?.language ?? readTicket(text).language;
        const reply = language === 'es' ? HOLDING_REPLY.es : HOLDING_REPLY.en;
        // A try that stopped partway may have asked a model and saved nothing of it, so what was used is
        // not known. After a decision no model is asked, and the saved totals stand.
        const used: Used = approval
            ? run
            : { tokensIn: null, tokensOut: null, costUsd: side === 'mini' ? 0 : null };
        const ending: Ending = {
            steps: [...steps, step],
            outcome: 'failed',
            reply,
            proposal,
            review: { facts: review?.facts ?? [], language },
        };
        await end(db, lease, ending, used);
    }

    const store = {
        async createTicket({ text, visitorId }: { text: string; visitorId: string }): Promise<Ticket> {
            const { rows } = await db.query<Ticket>(
                `insert into tickets (text, visitor_id) values ($1, $2) returning ${TICKET}`,
                [clean(text), visitorId],
            );
            return rows[0];
        },

        // A visitor's ticket and its first run, unless a limit is reached. One at a time, so that two
        // tickets sent together can't both take the last place.
        async addVisitorTicket(
            sent: Sending & { addressKey: string },
            limits: { perHour: number; perDay: number },
        ): Promise<{ ticket: Ticket; run: Run } | { limit: 'hour' | 'day' }> {
            return transaction(db, async (connection) => {
                await connection.query("select pg_advisory_xact_lock(hashtext('switchboard:tickets'))");
                const counted = await connection.query<{ day: number; hour: number }>(SENT, [sent.addressKey]);
                // The day first: after it, another try within the hour wouldn't help
                if (counted.rows[0].day >= limits.perDay) return { limit: 'day' as const };
                if (counted.rows[0].hour >= limits.perHour) return { limit: 'hour' as const };
                return addSent(connection, sent, sent.addressKey);
            });
        },

        // The owner's ticket and its first run. No limit holds it back, and it takes no visitor's place.
        async addOwnerTicket(sent: Sending): Promise<{ ticket: Ticket; run: Run }> {
            return transaction(db, (connection) => addSent(connection, sent, null));
        },

        // The owner's ticket with a run for each side, each with a saved state of its own
        async addComparison({
            text,
            visitorId,
            models,
        }: {
            text: string;
            visitorId: string;
            models: Record<Side, string>;
        }): Promise<{ ticket: Ticket; runs: Record<Side, Run> }> {
            return transaction(db, async (connection) => {
                const { rows: tickets } = await connection.query<Ticket>(
                    `insert into tickets (text, visitor_id, compared) values ($1, $2, true) returning ${TICKET}`,
                    [clean(text), visitorId],
                );
                const add = async (side: Side) => {
                    const { rows } = await connection.query<Run>(
                        `insert into runs (ticket_id, side, model) values ($1, $2, $3) returning ${RUN}`,
                        [tickets[0].id, side, models[side]],
                    );
                    return rows[0];
                };
                // One after the other: a connection takes one statement at a time
                const cloud = await add('cloud');
                return { ticket: tickets[0], runs: { cloud, mini: await add('mini') } };
            });
        },

        // Saves a comparison for visitors, or takes it down. False for any ticket that isn't a comparison
        // the owner wrote.
        async saveComparison(ticketId: string, saved: boolean): Promise<boolean> {
            if (!UUID.test(ticketId)) return false;
            return (await db.query(SAVE, [ticketId, saved])).rows.length > 0;
        },

        // The saved comparisons, the last saved first
        async savedComparisons({ limit, offset }: { limit: number; offset: number }): Promise<SavedComparison[]> {
            return (await db.query<SavedComparison>(SAVED, [limit, offset])).rows;
        },

        // The tickets that have a run: with `all` every one, for the owner, and otherwise those that
        // anyone can see
        async listTickets({ limit, offset, all }: { limit: number; offset: number; all: boolean }): Promise<Listed[]> {
            return (await db.query<Listed>(LIST, [limit, offset, all])).rows;
        },

        async readSwitch(): Promise<SwitchRows> {
            return (await db.query<SwitchRows>(SWITCH)).rows[0];
        },

        // Saves what `change` makes of the stored switch, or nothing when it gives undefined. One change at
        // a time, so that two don't write over each other.
        async updateSwitch(change: (stored: unknown) => object | undefined): Promise<void> {
            return transaction(db, async (connection) => {
                await connection.query("select pg_advisory_xact_lock(hashtext('switchboard:switch'))");
                const { rows } = await connection.query<{ value: unknown }>(
                    "select value from settings where key = 'switch'",
                );
                const next = change(rows[0]?.value);
                if (next) await connection.query(SAVE_SWITCH, [json(next)]);
            });
        },

        async sidesToday(): Promise<SideCount[]> {
            return (await db.query<SideCount>(SIDES_TODAY)).rows;
        },

        // A ticket can have more than one run. A new one opens it again.
        async createRun(ticketId: string, { side, model }: { side: Side; model: string }): Promise<Run> {
            const { rows } = await db.query<Run>(
                `with opened as (update tickets set status = 'open' where id = $1 returning id)
                insert into runs (ticket_id, side, model) select id, $2, $3 from opened returning ${RUN}`,
                [ticketId, side, model],
            );
            if (!rows[0]) throw new Error(`There is no ticket ${ticketId}`);
            return rows[0];
        },

        async findTicket(id: string): Promise<Ticket | undefined> {
            if (!UUID.test(id)) return undefined;
            return (await db.query<Ticket>(`select ${TICKET} from tickets where id = $1`, [id])).rows[0];
        },

        async findRun(id: string): Promise<Run | undefined> {
            if (!UUID.test(id)) return undefined;
            return (await db.query<Run>(`select ${RUN} from runs where id = $1`, [id])).rows[0];
        },

        async ticketRuns(ticketId: string): Promise<Run[]> {
            if (!UUID.test(ticketId)) return [];
            const sql = `select ${RUN} from runs where ticket_id = $1 order by created_at, id`;
            return (await db.query<Run>(sql, [ticketId])).rows;
        },

        // Takes a run that is queued, or whose lease ended. Undefined when there is none to take. A run that
        // was claimed too often is ended as failed on the way, and the next one is taken.
        async claim(wanted: Claim): Promise<Claimed | undefined> {
            for (;;) {
                const { rows } = await db.query<Run & { token: string; claims: number; text: string }>(CLAIM, [
                    wanted.holder,
                    wanted.leaseSeconds,
                    wanted.side ?? null,
                    wanted.runId ?? null,
                    wanted.models ?? null,
                ]);
                if (!rows[0]) return undefined;
                const { token, claims, text, ...run } = rows[0];
                const lease = { runId: run.id, token };
                // This claim is counted too, so more than one means that an earlier one is
                if (claims <= MAX_CLAIMS) return { run, text, lease, stopped: claims > 1 };
                await giveUp(lease, run, text);
            }
        },

        // Gives a claim back on purpose, as a worker that is stopping does: the run goes back in the queue
        // and the claim doesn't count. False, with nothing written, when the lease is lost. Only between
        // steps: what a model call that is under way uses would be in no total, and nothing would say so.
        async release(lease: Lease): Promise<boolean> {
            const { rows } = await db.query(
                `update runs set status = 'queued', claims = claims - 1,
                    lease_holder = null, lease_token = null, lease_until = null
                where ${HELD} returning id`,
                [lease.runId, lease.token],
            );
            return rows.length > 0;
        },

        // False when the lease is lost, also when it ended and nobody has claimed the run since
        async renew(lease: Lease, leaseSeconds: number): Promise<boolean> {
            const { rows } = await db.query(
                `update runs set lease_until = now() + make_interval(secs => $3) where ${HELD} returning id`,
                [lease.runId, lease.token, leaseSeconds],
            );
            return rows.length > 0;
        },

        // The steps so far and what they used. False, with nothing written, when the lease is lost.
        async saveSteps(lease: Lease, steps: Step[]): Promise<boolean> {
            const { rows } = await db.query(
                `update runs set steps = $3, tokens_in = $4, tokens_out = $5, cost_usd = $6
                where ${HELD} returning id`,
                [lease.runId, lease.token, ...progress(steps)],
            );
            return rows.length > 0;
        },

        // Ends the lease and leaves the run waiting for approval, with the draft as its reply. False, with
        // nothing written, when the lease is lost.
        async pause(lease: Lease, { steps, outcome, reply, proposal, review }: Ending): Promise<boolean> {
            const { rows } = await db.query(
                `update runs set status = 'waiting', paused_at = now(), steps = $3, tokens_in = $4,
                    tokens_out = $5, cost_usd = $6, outcome = $7, reply = $8, proposal = $9, review = $10,
                    claims = 0, lease_holder = null, lease_token = null, lease_until = null
                where ${HELD} returning id`,
                [
                    lease.runId,
                    lease.token,
                    ...progress(steps),
                    outcome,
                    reply === null ? null : clean(reply),
                    proposal === null ? null : json(proposal),
                    json(review),
                ],
            );
            return rows.length > 0;
        },

        // Puts a waiting run back in the queue with what was decided. One statement, so that only the
        // first of two decisions counts: false for any other.
        async decide(runId: string, approval: Approval): Promise<boolean> {
            const { rows } = await db.query(
                `update runs set status = 'queued', approval = $2, decided_at = now()
                where id = $1 and status = 'waiting' returning id`,
                [runId, json(approval)],
            );
            return rows.length > 0;
        },

        // The approved changes that a run's lookups see
        async runChanges(runId: string): Promise<Change[]> {
            return (await db.query<Change>(CHANGES, [runId])).rows;
        },

        async hasChange(runId: string, action: Action): Promise<boolean> {
            return (await db.query(CHANGED, [runId, action])).rows.length > 0;
        },

        // Writes a run's change to an order, once. False when another run of its scope changed the order.
        // Refused when the lease is lost.
        async makeChange(lease: Lease, { action, orderId, amountCents }: Omit<Change, 'at'>): Promise<boolean> {
            return transaction(db, async (connection) => {
                await holdLease(connection, lease);
                const made = await connection.query(CHANGE, [lease.runId, action, orderId, amountCents]);
                if (made.rows.length > 0) return true;
                return (await connection.query(CHANGED, [lease.runId, action])).rows.length > 0;
            });
        },

        // Ends the run and its lease, and closes the ticket if this was its last open run. False, with
        // nothing written, when the lease is lost.
        async finish(lease: Lease, ending: Ending): Promise<boolean> {
            return end(db, lease, ending, usedBy(ending.steps));
        },
    };
    return store;
}

export type Store = ReturnType<typeof createStore>;
