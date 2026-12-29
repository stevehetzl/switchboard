// LangGraph's saved state in Postgres. A run's id is its thread id.
import { PostgresSaver } from '@langchain/langgraph-checkpoint-postgres';
import { transaction } from './db.ts';
import type { Connection, Database } from './db.ts';
import { holdLease } from './store.ts';
import type { Lease } from './store.ts';

// PostgresSaver asks for a node-postgres pool, and uses only what Database has
type Pool = ConstructorParameters<typeof PostgresSaver>[0];
const asPool = (db: Database) => db as unknown as Pool;

// One connection as a pool, for writing inside a transaction that is already open. The saver's own
// begin and commit would end that transaction early, so they do nothing.
function inside(connection: Connection): Database {
    const query = ((text: string, values?: unknown[]) =>
        /^(begin|commit|rollback)$/i.test(text)
            ? Promise.resolve({ rows: [] })
            : connection.query(text, values)) as Connection['query'];
    return {
        query,
        connect: async () => ({ query, release: () => {} }),
        end: async () => {},
    };
}

// The saver of a worker that holds a lease: what it saves, it saves only while it still holds it
class LeasedSaver extends PostgresSaver {
    readonly db: Database;
    readonly lease: Lease;

    constructor(db: Database, lease: Lease) {
        super(asPool(db));
        this.db = db;
        this.lease = lease;
    }

    whileHeld<T>(write: (saver: PostgresSaver) => Promise<T>): Promise<T> {
        return transaction(this.db, async (connection) => {
            await holdLease(connection, this.lease);
            return write(new PostgresSaver(asPool(inside(connection))));
        });
    }

    put(...args: Parameters<PostgresSaver['put']>) {
        return this.whileHeld((saver) => saver.put(...args));
    }

    putWrites(...args: Parameters<PostgresSaver['putWrites']>) {
        return this.whileHeld((saver) => saver.putWrites(...args));
    }
}

export function leasedCheckpointer(db: Database, lease: Lease): PostgresSaver {
    return new LeasedSaver(db, lease);
}

// For setup(), reading and deleting. A run is carried out with leasedCheckpointer.
export function createCheckpointer(db: Database): PostgresSaver {
    return new PostgresSaver(asPool(db));
}
