// The worker on the Mac mini: runs the tickets that wait for the mini, with Ollama. It only calls out.
// It runs under pm2 (ecosystem.config.cjs); docs/setup.md says how to start, stop and read it. By hand:
//   npm run worker
import { hostname } from 'node:os';
import { BellError, openBell } from '../lib/bell.ts';
import { leasedCheckpointer } from '../lib/checkpointer.ts';
import { DatabaseError, openDatabase } from '../lib/db.ts';
import { createModel, sideSettings } from '../lib/model.ts';
import { createPostgresShop } from '../lib/postgres-shop.ts';
import { createStore } from '../lib/store.ts';
import { createMiniWorker, installedModels } from '../lib/worker.ts';

// Only these errors' messages are known to hold no key or connection string
function log(what, error) {
    const known = error instanceof DatabaseError || error instanceof BellError;
    const said = error ? `: ${known ? error.message : (error.name ?? 'an unknown error')}` : '';
    console.log(`${new Date().toISOString()} ${what}${said}`);
}

const bell = openBell(process.env);
if (!bell || !process.env.DATABASE_URL?.trim()) {
    console.error('The worker needs DATABASE_URL and INVOKEDB_API_KEY, in .env.local');
    process.exit(1);
}

const db = openDatabase(process.env);
const clock = () => new Date();
const settings = sideSettings('mini', process.env);
const worker = createMiniWorker({
    store: createStore(db),
    clock,
    shop: createPostgresShop(db, clock),
    model: (run) => createModel({ ...settings, model: run.model, fetch }),
    checkpointer: (lease) => leasedCheckpointer(db, lease),
    bell,
    holder: `mini ${hostname()} ${process.pid}`,
    // The cloud's is never used here
    models: { cloud: '', mini: settings.model },
    installed: () => installedModels(settings.baseUrl, fetch),
    log,
});

for (const name of ['SIGINT', 'SIGTERM']) {
    process.on(name, () => {
        log('Stopping');
        worker.stop();
    });
}

log('Started');
await worker.run();
await db.end();
log('Stopped');
