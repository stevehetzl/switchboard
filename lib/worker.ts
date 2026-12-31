// The mini's worker. It listens for the bell, and looks in the database only when it rings, when it
// starts, after something went wrong and once an hour: the database sleeps when nobody asks it anything,
// and its free hours don't allow for more. It claims the mini's runs one at a time, and only while
// Ollama runs and has the model.
import type { Bell } from './bell.ts';
import type { ModelClient, Side } from './model.ts';
import { carryOut, LEASE_SECONDS, Stopped } from './run.ts';
import { readSettings } from './switch.ts';
import type { Worker } from './tickets.ts';

// Between two looks at the bell, by the side that the switch is on. On the cloud there is only a flip of
// the switch or a decision on an earlier ticket to hear. With the check-ins, that keeps InvokeDB's calls
// well under the 250,000 a month of its Starter plan on either side.
export const LISTEN_MS: Record<Side, number> = { cloud: 60_000, mini: 30_000 };
// Under ONLINE_SECONDS in switch.ts
export const CHECK_IN_MS = 60_000;
// In case a ring was lost
export const SWEEP_MS = 3_600_000;
// After a start or an error, a run may still be under an earlier lease, which has to end first
export const RECHECK_MS = (LEASE_SECONDS + 10) * 1000;

export interface MiniWorker extends Worker {
    bell: Bell;
    holder: string;
    // Each side's model until the owner picks one
    models: Record<Side, string>;
    // The names of the models that Ollama has. Undefined when it doesn't answer.
    installed: () => Promise<string[] | undefined>;
    log: (what: string, error?: unknown) => void;
    // Milliseconds that only go up
    now?: () => number;
}

export function createMiniWorker(worker: MiniWorker) {
    const { store, shop, clock, bell, holder, installed, log, now = () => performance.now() } = worker;
    const stopping = new AbortController();
    const { signal } = stopping;

    let heard: string | null | undefined;
    // When to look in the database next
    let due = 0;
    // When a run may have come free of an earlier lease. A look before then, for a ring, leaves it standing.
    let recheck = now() + RECHECK_MS;
    let models: string[] | undefined;
    // What was last logged of Ollama
    let told: string | undefined;
    // The model that the switch is on, as last read
    let model: string | undefined;
    // The side that the switch is on, as last read
    let mode: Side = 'cloud';
    // There may be a run to claim
    let waiting = false;
    let ready = false;
    let busy = false;
    // The problem that was last logged, so that one that stays is logged once
    let deaf = false;
    let unsaid = false;

    // One after the other, so that the last to arrive is the last to be sent
    let sending = Promise.resolve();
    function checkIn(): Promise<void> {
        sending = sending.then(async () => {
            try {
                await bell.checkIn({ ready, busy, models: models ?? [] });
                unsaid = false;
            } catch (error) {
                if (!unsaid) log('The check-in could not be sent', error);
                unsaid = true;
            }
        });
        return sending;
    }

    async function listen() {
        try {
            const { ring } = await bell.read();
            if (heard !== undefined && ring !== heard) due = now();
            heard = ring;
            deaf = false;
        } catch (error) {
            if (!deaf) log('The bell could not be read', error);
            deaf = true;
        }
    }

    // Reads which model the switch is on, which also says that the database can be asked for runs
    async function look() {
        if (now() >= recheck) recheck = Infinity;
        try {
            const { stored } = await store.readSwitch();
            const settings = readSettings(stored, worker.models);
            model = settings.mini.model;
            mode = settings.mode;
            waiting = true;
            due = Math.min(now() + SWEEP_MS, recheck);
        } catch (error) {
            log('The database could not be read', error);
            due = recheck = now() + RECHECK_MS;
        }
    }

    // Asks Ollama, and checks in when what it says is new
    async function askOllama() {
        const before = models?.join();
        models = await installed();
        const able = model !== undefined && models !== undefined && models.includes(model);
        const state = able
            ? `Ready, with ${model}`
            : `Not ready: ${models ? `Ollama lacks ${model}` : "Ollama doesn't answer"}`;
        // Until the switch was read, no model is known to be missing
        if (state !== told && (model !== undefined || !models)) {
            log(state);
            told = state;
        }
        if (able !== ready || models?.join() !== before) {
            ready = able;
            void checkIn();
        }
    }

    // Carries out the runs in line, the oldest first, until there is none
    async function work() {
        while (!signal.aborted) {
            // Before each run: without a model, every ticket in line would end with a person
            await askOllama();
            if (!ready || signal.aborted) return;
            let claimed;
            try {
                claimed = await store.claim({ side: 'mini', holder, leaseSeconds: LEASE_SECONDS, models });
                if (!claimed) {
                    waiting = false;
                    return;
                }
                const { run, lease } = claimed;
                busy = true;
                void checkIn();
                log(`Run ${run.id} started on ${run.model}`);
                const client: ModelClient = worker.model(run);
                const checkpointer = worker.checkpointer(lease);
                await carryOut(claimed, { store, shop, clock, model: client, checkpointer, signal });
                log(`Run ${run.id} ended`);
            } catch (error) {
                if (error instanceof Stopped) {
                    log(`Run ${claimed?.run.id} was given back`);
                    return;
                }
                log(claimed ? `Run ${claimed.run.id} stopped` : 'No run could be claimed', error);
                // Its lease, if it still holds one, has to end first
                waiting = false;
                recheck = now() + RECHECK_MS;
                due = Math.min(due, recheck);
                return;
            } finally {
                if (busy) {
                    busy = false;
                    if (!signal.aborted) void checkIn();
                }
            }
        }
    }

    async function round() {
        await listen();
        if (signal.aborted) return;
        if (now() >= due) await look();
        if (waiting) await work();
        else await askOllama();
    }

    // How long until the next round
    const wait = () => LISTEN_MS[mode];

    return {
        round,
        wait,
        // Until stop() is called
        async run() {
            await checkIn();
            const timer = setInterval(() => void checkIn(), CHECK_IN_MS);
            try {
                while (!signal.aborted) {
                    await round();
                    await pause(wait(), signal);
                }
            } finally {
                clearInterval(timer);
                // So that the site says at once that tickets wait
                ready = false;
                busy = false;
                await checkIn();
            }
        },
        // The run under way is given back before its next model call, or ended if it needs none
        stop: () => stopping.abort(),
    };
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        if (signal.aborted) return resolve();
        const end = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', end);
            resolve();
        };
        const timer = setTimeout(end, ms);
        signal.addEventListener('abort', end);
    });
}

// Ollama's own list, from its OpenAI-compatible address. A model tagged "latest" also goes by its bare name.
export async function installedModels(baseUrl: string, fetch: typeof globalThis.fetch): Promise<string[] | undefined> {
    try {
        const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, { signal: AbortSignal.timeout(5000) });
        if (!response.ok) return undefined;
        const { data } = (await response.json()) as { data?: { id?: unknown }[] | null };
        const names = (data ?? []).map(({ id }) => id).filter((id): id is string => typeof id === 'string');
        return names.flatMap((name) => (name.endsWith(':latest') ? [name, name.slice(0, -':latest'.length)] : [name]));
    } catch {
        return undefined;
    }
}
