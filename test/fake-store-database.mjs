// A stand-in for the database that answers the store's statements from memory, with a clock the test
// moves. A condition on a lease is applied only if the statement has it, so that a statement that
// lost one lets through what the test expects to be refused.
import { readCheckIn } from '../lib/switch.ts';

export function fakeStoreDatabase() {
    const tickets = new Map();
    const runs = new Map();
    // The order_changes table
    const changes = [];
    // The settings table: key to { value, updatedAt }
    const settings = new Map();
    const log = [];
    let checkedIn = null;
    let seconds = 0;
    let ids = 0;
    const newId = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;

    const ended = (run) => run.leaseUntil <= seconds;

    // The run that a guarded statement may write to
    function held(sql, [id, token]) {
        const run = runs.get(id);
        if (!run) return undefined;
        if (sql.includes('lease_token = $2') && run.token !== token) return undefined;
        if (sql.includes("status = 'running'") && run.status !== 'running') return undefined;
        if (sql.includes('lease_until > now()') && ended(run)) return undefined;
        return run;
    }

    // As the database gives a run back: a copy, without the token and the count of claims
    const shown = (run) => {
        const copy = structuredClone(run);
        delete copy.token;
        delete copy.claims;
        // The lease's end is a time, as from the database
        if (copy.leaseUntil !== null) copy.leaseUntil = new Date(copy.leaseUntil * 1000);
        return copy;
    };

    function written(run, [steps, tokensIn, tokensOut, costUsd]) {
        Object.assign(run, { steps: JSON.parse(steps), tokensIn, tokensOut, costUsd });
    }

    const now = () => new Date(seconds * 1000);

    function addRun(ticketId, side, model) {
        const run = { id: newId(), ticketId, side, model, status: 'queued', steps: [], createdAt: now() };
        Object.assign(run, { tokensIn: null, tokensOut: null, costUsd: null, outcome: null, reply: null });
        Object.assign(run, { proposal: null, finishedAt: null, leaseHolder: null, leaseUntil: null, token: null });
        Object.assign(run, { review: null, approval: null, pausedAt: null, decidedAt: null, claims: 0 });
        runs.set(run.id, run);
        return shown(run);
    }

    // The tickets that the limits count
    function sent(sql, [addressKey]) {
        const within = (ticket, interval, length) =>
            !sql.includes(`created_at > now() - interval '${interval}'`) || ticket.createdAt > (seconds - length) * 1000;
        const visitors = [...tickets.values()].filter(
            (t) => !sql.includes('where address_key is not null') || t.addressKey !== null,
        );
        const day = visitors.filter((t) => within(t, '1 day', 86_400));
        const hour = day.filter((t) => within(t, '1 hour', 3600));
        const mine = hour.filter((t) => !sql.includes('address_key = $1') || t.addressKey === addressKey);
        return { day: day.length, hour: mine.length };
    }

    const saved = (key, column) => structuredClone(settings.get(key)?.[column] ?? null);

    // What a run's changes are kept under, as the statement says it
    function scopeOf(sql, runId) {
        const { ticketId } = runs.get(runId);
        const own = sql.includes('case when tickets.compared then runs.id else tickets.id end');
        return own && tickets.get(ticketId).compared ? runId : ticketId;
    }

    // What each side has in line and has done since midnight UTC
    function sides(sql) {
        const midnight = Math.floor(seconds / 86_400) * 86_400_000;
        return ['cloud', 'mini'].flatMap((side) => {
            const mine = [...runs.values()].filter((r) => r.side === side);
            const today = mine.filter((r) => r.createdAt >= midnight);
            const inLine = mine.filter(
                (r) => r.status === 'queued' || (r.status === 'running' && sql.includes('lease_until <= now()') && ended(r)),
            );
            if (today.length === 0 && !mine.some((r) => r.status === 'queued' || r.status === 'running')) return [];
            const tickets = (of) => new Set(of.map((r) => r.ticketId)).size;
            const costUsd = today.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
            const unpriced = today.filter((r) => r.costUsd === null && r.steps.length > 0).length;
            return [{ side, inLine: tickets(inLine), tickets: tickets(today), costUsd, unpriced }];
        });
    }

    function answer(text, values) {
        const sql = text.replace(/\s+/g, ' ').trim();
        if (/^(begin|commit|rollback)$/.test(sql)) return [];
        if (sql.startsWith('select pg_advisory_xact_lock')) return [];
        if (sql.startsWith('select count(*)::int as "day"')) return [sent(sql, values)];
        if (sql.startsWith('select now() as "now"')) {
            return [{ now: now(), stored: saved('switch', 'value') }];
        }
        if (sql === "select value from settings where key = 'switch'") {
            return settings.has('switch') ? [{ value: saved('switch', 'value') }] : [];
        }
        if (sql.startsWith("insert into settings (key, value) values ('switch', $1)")) {
            settings.set('switch', { value: JSON.parse(values[0]), updatedAt: now() });
            return [];
        }
        if (sql.startsWith('select side, (count(distinct ticket_id)')) return sides(sql);
        if (sql.startsWith('select tickets.id, tickets.text')) {
            const [limit, offset, all] = values;
            const visible = 'where $3::boolean or tickets.public or (tickets.compared and tickets.saved_at is not null)';
            const seen = (ticket) =>
                !sql.includes(visible) || all || ticket.public || (ticket.compared && ticket.savedAt !== null);
            // In the order they were added, so the newest is last
            const listed = [...tickets.values()].filter(seen).reverse().flatMap(({ id, text, createdAt }) => {
                const latest = [...runs.values()].filter((r) => r.ticketId === id).at(-1);
                if (!latest) return [];
                const { side, status, outcome } = latest;
                const language = sql.includes("review ->> 'language'") ? (latest.review?.language ?? null) : undefined;
                const both = tickets.get(id).compared
                    ? [...runs.values()]
                          .filter((r) => r.ticketId === id)
                          .sort((a, b) => a.side.localeCompare(b.side))
                          .map((r) => ({ side: r.side, status: r.status, outcome: r.outcome }))
                    : null;
                return [{ id, text, createdAt, side, status, outcome, language, both }];
            });
            return listed.slice(offset, offset + limit);
        }
        if (sql.startsWith('insert into tickets')) {
            const compared = sql.includes('(text, visitor_id, compared) values ($1, $2, true)');
            const [body, visitorId, addressKey = null] = values;
            const ticket = { id: newId(), text: body, visitorId, addressKey, status: 'open', createdAt: now() };
            const isPublic = sql.includes('(text, visitor_id, address_key, public) values ($1, $2, $3, true)');
            Object.assign(ticket, { compared, savedAt: null, public: isPublic });
            tickets.set(ticket.id, ticket);
            return [{ ...ticket }];
        }
        if (sql.startsWith('update tickets set saved_at')) {
            const [id, save] = values;
            const ticket = tickets.get(id);
            if (!ticket || (sql.includes('and compared') && !ticket.compared)) return [];
            if (sql.includes('address_key is null') && ticket.addressKey !== null) return [];
            ticket.savedAt = save ? (ticket.savedAt ?? now()) : null;
            return [{ id }];
        }
        if (sql.includes('from tickets where compared and saved_at is not null')) {
            const [limit, offset] = values;
            return [...tickets.values()]
                .filter((t) => t.compared && t.savedAt !== null)
                .sort((a, b) => b.savedAt - a.savedAt || b.id.localeCompare(a.id))
                .slice(offset, offset + limit)
                .map(({ id, text, createdAt }) => {
                    const reviewed = [...runs.values()].find((r) => r.ticketId === id && r.review !== null);
                    return { id, text, createdAt, language: reviewed?.review.language ?? null };
                });
        }
        if (sql.startsWith('with opened as')) {
            const [ticketId, side, model] = values;
            const ticket = tickets.get(ticketId);
            if (!ticket) return [];
            ticket.status = 'open';
            return [addRun(ticketId, side, model)];
        }
        if (sql.startsWith('insert into runs')) return [addRun(...values)];
        if (/^select .* from tickets where id = \$1$/.test(sql)) {
            const ticket = tickets.get(values[0]);
            return ticket ? [{ ...ticket }] : [];
        }
        if (/^select .* from runs where ticket_id = \$1 order by created_at, id$/.test(sql)) {
            return [...runs.values()].filter((r) => r.ticketId === values[0]).map(shown);
        }
        if (sql.startsWith("update runs set status = 'running'")) {
            const [holder, leaseSeconds, side, runId, models] = values;
            // In the order they were added, which is the oldest first
            const run = [...runs.values()].find(
                (r) =>
                    (r.status === 'queued' || (r.status === 'running' && sql.includes('lease_until <= now()') && ended(r))) &&
                    (side === null || r.side === side) &&
                    (runId === null || r.id === runId) &&
                    (models === null || !sql.includes('model = any($5)') || models.includes(r.model) ||
                        (sql.includes('approval is not null') && r.approval !== null)),
            );
            if (!run) return [];
            Object.assign(run, { status: 'running', leaseHolder: holder, token: newId() });
            run.leaseUntil = seconds + leaseSeconds;
            if (sql.includes('claims = runs.claims + 1')) run.claims++;
            return [{ ...shown(run), token: run.token, claims: run.claims, text: tickets.get(run.ticketId).text }];
        }
        if (sql.startsWith('update runs set lease_until')) {
            const run = held(sql, values);
            if (!run) return [];
            run.leaseUntil = seconds + values[2];
            return [{ id: run.id }];
        }
        if (sql.startsWith('update runs set steps')) {
            const run = held(sql, values);
            if (!run) return [];
            written(run, values.slice(2));
            return [{ id: run.id }];
        }
        if (sql.startsWith("update runs set status = 'done'")) {
            const run = held(sql, values);
            if (!run) return [];
            written(run, values.slice(2, 6));
            const [outcome, reply, proposal, review] = values.slice(6);
            Object.assign(run, { status: 'done', outcome, reply, proposal: proposal && JSON.parse(proposal) });
            run.review = JSON.parse(review);
            run.finishedAt = now();
            Object.assign(run, { leaseHolder: null, leaseUntil: null, token: null });
            return [{ ticketId: run.ticketId }];
        }
        if (sql.startsWith("update runs set status = 'waiting'")) {
            const run = held(sql, values);
            if (!run) return [];
            written(run, values.slice(2, 6));
            const [outcome, reply, proposal, review] = values.slice(6);
            Object.assign(run, { status: 'waiting', outcome, reply, pausedAt: now() });
            Object.assign(run, { proposal: proposal && JSON.parse(proposal), review: JSON.parse(review) });
            if (sql.includes('claims = 0')) run.claims = 0;
            Object.assign(run, { leaseHolder: null, leaseUntil: null, token: null });
            return [{ id: run.id }];
        }
        if (sql.startsWith("update runs set status = 'queued', claims = claims - 1")) {
            const run = held(sql, values);
            if (!run) return [];
            run.claims--;
            Object.assign(run, { status: 'queued', leaseHolder: null, leaseUntil: null, token: null });
            return [{ id: run.id }];
        }
        if (sql.startsWith("update runs set status = 'queued'")) {
            const [runId, approval] = values;
            const run = runs.get(runId);
            if (!run || (sql.includes("status = 'waiting'") && run.status !== 'waiting')) return [];
            Object.assign(run, { status: 'queued', approval: JSON.parse(approval), decidedAt: now() });
            return [{ id: run.id }];
        }
        if (sql.startsWith('select action, order_id')) {
            const scope = scopeOf(sql, values[0]);
            return changes
                .filter((change) => change.scope === scope)
                .map(({ action, orderId, amountCents, at }) => ({ action, orderId, amountCents, at }));
        }
        if (sql.startsWith('insert into order_changes')) {
            const [runId, action, orderId, amountCents] = values;
            const { ticketId } = runs.get(runId);
            const scope = scopeOf(sql, runId);
            // The primary key and the unique index
            const taken = changes.some(
                (c) => (c.runId === runId && c.action === action) || (c.scope === scope && c.orderId === orderId),
            );
            if (taken && sql.includes('on conflict do nothing')) return [];
            changes.push({ runId, action, ticketId, scope, orderId, amountCents, at: now() });
            return [{ run_id: runId }];
        }
        if (sql.startsWith('select run_id from order_changes')) {
            const [runId, action] = values;
            return changes.filter((c) => c.runId === runId && c.action === action).map(() => ({ run_id: runId }));
        }
        if (sql.startsWith('select id from runs where id = $1')) {
            const run = held(sql, values);
            return run ? [{ id: run.id }] : [];
        }
        if (sql.startsWith('select id from tickets')) return [];
        if (sql.startsWith("update tickets set status = 'closed'")) {
            const open = [...runs.values()].some((r) => r.ticketId === values[0] && r.status !== 'done');
            if (!open) tickets.get(values[0]).status = 'closed';
            return [];
        }
        if (/^select .* from runs where id = \$1$/.test(sql)) {
            const run = runs.get(values[0]);
            return run ? [shown(run)] : [];
        }
        // The checkpointer's writes, which are only logged
        if (/checkpoint/.test(sql)) return [];
        throw new Error(`The fake database does not know this statement: ${sql}`);
    }

    async function query(text, values) {
        log.push(text.replace(/\s+/g, ' ').trim());
        return { rows: answer(text, values) };
    }

    return {
        tickets,
        runs,
        changes,
        settings,
        log,
        query,
        // The mini's worker checks in, or did `ago` seconds ago
        checkIn(value, ago = 0) {
            checkedIn = readCheckIn(value, new Date((seconds - ago) * 1000));
        },
        // What the web side is given for the mini
        mini: { checkIn: async () => checkedIn, ring: async () => void log.push('ring') },
        connect: async () => ({ query, release: () => log.push('release') }),
        end: async () => {},
        pass(more) {
            seconds += more;
        },
    };
}
