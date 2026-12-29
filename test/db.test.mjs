import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { DatabaseError, openDatabase, safeDatabase, transaction } from '../lib/db.ts';

const URL_WITH_SECRET = 'postgresql://owner:s3cret@db.example.invalid/shop';

// Fails as node-postgres can: with the connection string on the error
function leak(code) {
    const error = new Error(`could not connect to ${URL_WITH_SECRET}`);
    return Object.assign(error, { code, input: URL_WITH_SECRET });
}

const clean = (code) => (error) => {
    assert.ok(error instanceof DatabaseError);
    assert.equal(error.code, code);
    assert.doesNotMatch(inspect(error, { depth: 5 }), /s3cret|owner|db\.example/);
    return true;
};

test('no error from the database holds the connection string, only its code', async () => {
    const failing = async () => {
        throw leak('42P01');
    };
    const db = safeDatabase({ query: failing, connect: failing, end: failing });
    await assert.rejects(db.query('select 1'), clean('42P01'));
    await assert.rejects(db.connect(), clean('42P01'));
    await assert.rejects(db.end(), clean('42P01'));

    const connected = safeDatabase({ connect: async () => ({ query: failing, release: () => {} }) });
    await assert.rejects((await connected.connect()).query('select 1'), clean('42P01'));

    // A code that is not one could be anything
    const odd = safeDatabase({
        query: async () => {
            throw leak(URL_WITH_SECRET);
        },
    });
    await assert.rejects(odd.query('select 1'), clean(undefined));
});

test('an invalid connection string is not quoted', async () => {
    const db = openDatabase({ DATABASE_URL: 'postgresql://owner:s3cret@[db.example' });
    await assert.rejects(db.query('select 1'), clean('ERR_INVALID_URL'));
    await db.end();
    assert.throws(() => openDatabase({}), /DATABASE_URL is not set/);
});

function connection(failOn = []) {
    const log = [];
    return {
        log,
        connect: async () => ({
            async query(sql) {
                log.push(sql);
                if (failOn.includes(sql)) throw new Error(`${sql} failed`);
                return { rows: [] };
            },
            release: (destroy) => log.push(destroy ? 'destroy' : 'release'),
        }),
    };
}

test('a transaction commits its work, or rolls all of it back', async () => {
    const good = connection();
    assert.equal(await transaction(good, async (c) => (await c.query('work'), 7)), 7);
    assert.deepEqual(good.log, ['begin', 'work', 'commit', 'release']);

    const bad = connection(['work']);
    await assert.rejects(
        transaction(bad, (c) => c.query('work')),
        /work failed/,
    );
    assert.deepEqual(bad.log, ['begin', 'work', 'rollback', 'release']);

    // A connection that can't roll back is not used again
    const broken = connection(['work', 'rollback']);
    await assert.rejects(
        transaction(broken, (c) => c.query('work')),
        /work failed/,
    );
    assert.deepEqual(broken.log, ['begin', 'work', 'rollback', 'destroy']);
});
