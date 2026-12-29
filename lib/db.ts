// The database client the rest of the code is given. It is node-postgres behind a wrapper: what that
// library throws can quote the connection string (an invalid one is on the error itself), so only an
// error's code is passed on.
import pg from 'pg';

export interface Result<Row> {
    rows: Row[];
}

export interface Queryable {
    query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<Result<Row>>;
}

export interface Connection extends Queryable {
    release(destroy?: boolean): void;
}

export interface Database extends Queryable {
    connect(): Promise<Connection>;
    end(): Promise<void>;
}

export class DatabaseError extends Error {
    // Postgres's SQLSTATE, or Node's code for a network error
    code: string | undefined;

    constructor(code: unknown) {
        const known = typeof code === 'string' && /^[A-Z_0-9]+$/.test(code) ? code : undefined;
        super(`The database request failed${known ? ` (${known})` : ''}`);
        this.name = 'DatabaseError';
        this.code = known;
    }
}

async function safely<T>(work: () => Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (error) {
        // No cause: it would be printed with the error
        throw new DatabaseError((error as { code?: unknown } | null)?.code);
    }
}

// Arguments are passed through as they are: the checkpointer also calls query with an object
type Query = (...args: unknown[]) => Promise<unknown>;

export function safeDatabase(pool: Database): Database {
    const queryOf = (target: Queryable) =>
        ((...args: unknown[]) => safely(() => (target.query as Query).apply(target, args))) as Queryable['query'];
    return {
        query: queryOf(pool),
        async connect() {
            const connection = await safely(() => pool.connect());
            return { query: queryOf(connection), release: (destroy) => connection.release(destroy) };
        },
        end: () => safely(() => pool.end()),
    };
}

export function openDatabase(env: Record<string, string | undefined>): Database {
    const connectionString = env.DATABASE_URL?.trim();
    if (!connectionString) throw new Error('DATABASE_URL is not set');
    const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 15_000 });
    // A connection that drops emits an error, which would end the process and print it. The next
    // query on it fails anyway.
    pool.on('error', () => {});
    pool.on('connect', (client) => client.on('error', () => {}));
    return safeDatabase(pool as unknown as Database);
}

// All of the work or none of it
export async function transaction<T>(db: Database, work: (connection: Connection) => Promise<T>): Promise<T> {
    const connection = await db.connect();
    let broken = false;
    try {
        await connection.query('begin');
        const result = await work(connection);
        await connection.query('commit');
        return result;
    } catch (error) {
        try {
            await connection.query('rollback');
        } catch {
            broken = true;
        }
        throw error;
    } finally {
        connection.release(broken);
    }
}
