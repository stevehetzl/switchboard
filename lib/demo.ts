// What the web side is given, made from the environment: the store, the secret and
// a worker over the real database and models.
import { readAuthConfig } from './auth.ts';
import { BellError, miniOver, openBell } from './bell.ts';
import { leasedCheckpointer } from './checkpointer.ts';
import { DatabaseError, openDatabase } from './db.ts';
import { createModel, sideSettings } from './model.ts';
import { createPostgresShop } from './postgres-shop.ts';
import { isSetUp } from './setup.ts';
import { createStore } from './store.ts';
import type { Tickets, Worker } from './tickets.ts';

type Env = Record<string, string | undefined>;

export type Demo = Tickets & { worker: Worker };

function create(env: Env): Demo {
    const db = openDatabase(env);
    const store = createStore(db);
    const settings = sideSettings('cloud', env);
    const clock = () => new Date();
    const bell = openBell(env);
    return {
        store,
        secret: env.VISITOR_SECRET!.trim(),
        models: { cloud: settings.model, mini: sideSettings('mini', env).model },
        auth: readAuthConfig(env),
        mini: bell && miniOver(bell, logError),
        worker: {
            store,
            clock,
            shop: createPostgresShop(db, clock),
            // A run keeps the model it started with
            model: (run) => createModel({ ...settings, model: run.model, fetch }),
            checkpointer: (lease) => leasedCheckpointer(db, lease),
        },
    };
}

// One for the process, so that its requests share the pool of connections
let opened: Demo | undefined;

export function openDemo(env: Env = process.env): Demo | undefined {
    return isSetUp(env) ? (opened ??= create(env)) : undefined;
}

// A table or a column is not there: `npm run db:setup` was not run for this version
export const needsSetup = (error: unknown) =>
    error instanceof DatabaseError && (error.code === '42P01' || error.code === '42703');

// For the log. Only these errors' messages are known to hold no key or connection string.
export function logError(what: string, error: unknown): void {
    const said =
        error instanceof DatabaseError || error instanceof BellError
            ? error.message
            : error instanceof Error
              ? error.name
              : 'an unknown error';
    console.error(`${what}: ${said}`);
}
