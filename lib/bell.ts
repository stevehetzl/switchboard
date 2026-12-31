// How the web side and the mini's worker reach each other without keeping the database awake: a small
// table in InvokeDB with two rows. The web side rings when there is work for the mini, and the worker
// writes its check-in. It holds nothing of a ticket. The work itself is only ever in the database, so a
// ring that is lost delays a ticket and loses nothing.
import { readCheckIn } from './switch.ts';
import type { CheckIn } from './switch.ts';

export const BELL_TABLE = 'switchboard_mini';
const RING = 'ring';
const CHECK_IN = 'check_in';

export interface BellRows {
    // New for each ring. Null before the first.
    ring: string | null;
    checkIn: CheckIn | null;
}

export interface Bell {
    read(): Promise<BellRows>;
    ring(): Promise<void>;
    checkIn(state: { ready: boolean; busy: boolean; models: string[] }): Promise<void>;
}

// It quotes nothing of the request or the answer, so it can't hold the key
export class BellError extends Error {
    constructor(what: string, problem: string) {
        super(`InvokeDB did not ${what} (${problem})`);
        this.name = 'BellError';
    }
}

export interface BellOptions {
    baseUrl?: string;
    apiKey: string;
    fetch: typeof fetch;
    clock: () => Date;
    timeoutMs?: number;
}

interface Row {
    _id: string;
    name?: unknown;
    value?: unknown;
    at?: unknown;
}

const DEFAULT_URL = 'https://api.invokedb.com';

export function createBell({ baseUrl = DEFAULT_URL, apiKey, fetch, clock, timeoutMs = 5000 }: BellOptions): Bell {
    const base = baseUrl.replace(/\/+$/, '');
    // The rows' ids, which stay the same once the rows are there
    const ids = new Map<string, string>();

    async function call(what: string, method: string, action: string, body: unknown): Promise<unknown> {
        let response: Response;
        try {
            response = await fetch(`${base}/api/v1/${action}?table=${BELL_TABLE}`, {
                method,
                headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (response.ok) {
                const text = await response.text();
                return text ? JSON.parse(text) : null;
            }
        } catch {
            throw new BellError(what, 'no usable answer');
        }
        throw new BellError(what, `HTTP ${response.status}`);
    }

    async function rows(): Promise<Row[]> {
        const answer = (await call('read the bell', 'POST', 'query', { limit: 100 })) as { data?: unknown } | null;
        if (!Array.isArray(answer?.data)) throw new BellError('read the bell', 'no rows in the answer');
        const found = answer.data as Row[];
        ids.clear();
        for (const { _id, name } of found) if (typeof name === 'string') ids.set(name, _id);
        return found;
    }

    async function write(what: string, name: string, value: string): Promise<void> {
        const row = { name, value, at: clock().toISOString() };
        if (!ids.has(name)) await rows();
        const id = ids.get(name);
        if (!id) return void (await call(what, 'POST', 'create', [row]));
        try {
            await call(what, 'PUT', 'update', [{ _id: id, ...row }]);
        } catch (error) {
            // The row may have been deleted by hand: the next write looks for it again
            ids.delete(name);
            throw error;
        }
    }

    return {
        async read() {
            const found = await rows();
            // The last of a name, as `write` takes, should there ever be two
            const last = (name: string) => found.findLast((row) => row.name === name);
            const ring = last(RING)?.value;
            const checkIn = last(CHECK_IN);
            return {
                ring: typeof ring === 'string' ? ring : null,
                checkIn: checkIn ? checkInOf(checkIn) : null,
            };
        },
        ring: () => write('ring', RING, crypto.randomUUID()),
        checkIn: ({ ready, busy, models }) =>
            write('take the check-in', CHECK_IN, JSON.stringify({ ready, busy, models })),
    };
}

function checkInOf({ value, at }: Row): CheckIn | null {
    const time = new Date(typeof at === 'string' ? at : NaN);
    if (Number.isNaN(time.getTime())) return null;
    try {
        return readCheckIn(JSON.parse(String(value)), time);
    } catch {
        return readCheckIn(null, time);
    }
}

// Undefined without a key: the mini is then offline for the web side
export function openBell(env: Record<string, string | undefined>): Bell | undefined {
    const apiKey = env.INVOKEDB_API_KEY?.trim();
    if (!apiKey) return undefined;
    return createBell({ baseUrl: env.INVOKEDB_BASE?.trim() || undefined, apiKey, fetch, clock: () => new Date() });
}

// What the web side does with the bell. Neither fails: a ticket is safe in the database, and a page is
// still worth showing.
export interface Mini {
    checkIn(): Promise<CheckIn | null>;
    ring(): Promise<void>;
}

// A page that is open asks every second, so the check-in is kept for a while
const KEEP_MS = 10_000;

export function miniOver(bell: Bell, log: (what: string, error: unknown) => void, now = Date.now): Mini {
    let kept: { until: number; checkIn: Promise<CheckIn | null> } | undefined;
    return {
        checkIn() {
            if (!kept || now() >= kept.until) {
                const checkIn = bell.read().then(
                    (rows) => rows.checkIn,
                    (error) => {
                        log("The mini's check-in could not be read", error);
                        return null;
                    },
                );
                kept = { until: now() + KEEP_MS, checkIn };
            }
            return kept.checkIn;
        },
        async ring() {
            try {
                await bell.ring();
            } catch (error) {
                log('The mini could not be told of its work', error);
            }
        },
    };
}
