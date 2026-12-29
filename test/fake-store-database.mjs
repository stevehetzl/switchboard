// A stand-in for the database that answers the store's statements from memory, with a clock the test
// moves. A condition on a lease is applied only if the statement has it, so that a statement that
// lost one lets through what the test expects to be refused.
export function fakeStoreDatabase() {
    const tickets = new Map();
    const runs = new Map();
    const log = [];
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

    // As the database gives a run back: a copy, without the token
    const shown = (run) => {
        const copy = structuredClone(run);
        delete copy.token;
        return copy;
    };

    function written(run, [steps, tokensIn, tokensOut, costUsd]) {
        Object.assign(run, { steps: JSON.parse(steps), tokensIn, tokensOut, costUsd });
    }

    function answer(text, values) {
        const sql = text.replace(/\s+/g, ' ').trim();
        if (/^(begin|commit|rollback)$/.test(sql)) return [];
        if (sql.startsWith('insert into tickets')) {
            const [body, visitorId] = values;
            const ticket = { id: newId(), text: body, visitorId, status: 'open' };
            tickets.set(ticket.id, ticket);
            return [{ ...ticket }];
        }
        if (sql.startsWith('with opened as')) {
            const [ticketId, side, model] = values;
            const ticket = tickets.get(ticketId);
            if (!ticket) return [];
            ticket.status = 'open';
            const run = { id: newId(), ticketId, side, model, status: 'queued', steps: [] };
            Object.assign(run, { tokensIn: null, tokensOut: null, costUsd: null, outcome: null, reply: null });
            Object.assign(run, { proposal: null, leaseHolder: null, leaseUntil: null, token: null });
            runs.set(run.id, run);
            return [shown(run)];
        }
        if (sql.startsWith("update runs set status = 'running'")) {
            const [holder, leaseSeconds, side, runId] = values;
            // In the order they were added, which is the oldest first
            const run = [...runs.values()].find(
                (r) =>
                    (r.status === 'queued' || (r.status === 'running' && sql.includes('lease_until <= now()') && ended(r))) &&
                    (side === null || r.side === side) &&
                    (runId === null || r.id === runId),
            );
            if (!run) return [];
            Object.assign(run, { status: 'running', leaseHolder: holder, token: newId() });
            run.leaseUntil = seconds + leaseSeconds;
            return [{ ...shown(run), token: run.token, text: tickets.get(run.ticketId).text }];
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
            const [outcome, reply, proposal] = values.slice(6);
            Object.assign(run, { status: 'done', outcome, reply, proposal: proposal && JSON.parse(proposal) });
            Object.assign(run, { leaseHolder: null, leaseUntil: null, token: null });
            return [{ ticketId: run.ticketId }];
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
        log,
        query,
        connect: async () => ({ query, release: () => log.push('release') }),
        end: async () => {},
        pass(more) {
            seconds += more;
        },
    };
}
