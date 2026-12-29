import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresShop, loadShop } from '../lib/postgres-shop.ts';
import { createFileShop, SHOP_DATA } from '../lib/shop.ts';

const clock = () => new Date('2030-01-03T12:00:00Z');

// Keeps what loadShop inserts and gives it back to the shop's queries
function fakeShopDatabase() {
    const tables = {};
    async function query(text, values = []) {
        const sql = text.replace(/\s+/g, ' ').trim();
        if (/^(begin|commit|rollback)$/.test(sql)) return { rows: [] };
        const [, verb, table] = sql.match(/^(delete from|insert into) (\w+)/) ?? [];
        if (verb === 'delete from') tables[table] = [];
        if (verb === 'insert into') {
            const columns = sql.match(/\(([^)]*)\) values/)[1].split(', ');
            const row = Object.fromEntries(columns.map((column, i) => [column, values[i]]));
            // As jsonb reads back
            if (row.lines) row.lines = JSON.parse(row.lines);
            tables[table].push(row);
        }
        if (verb) return { rows: [] };

        const [, list, from] = sql.match(/^select (.*?) from (\w+)/);
        const where = sql.match(/where (\w+) = \$1/)?.[1];
        const order = sql.match(/order by (\w+)/)?.[1];
        const rows = tables[from]
            .filter((row) => !where || row[where] === values[0])
            .sort((a, b) => (!order ? 0 : a[order] > b[order] ? 1 : -1));
        const columns = list.split(', ').map((column) => column.match(/^(\w+)(?: as "(\w+)")?$/));
        return {
            rows: rows.map((row) =>
                structuredClone(Object.fromEntries(columns.map(([, name, alias]) => [alias ?? name, row[name]]))),
            ),
        };
    }
    return { tables, query, connect: async () => ({ query, release: () => {} }) };
}

test('the shop over Postgres answers as the shop of the files does', async () => {
    const db = fakeShopDatabase();
    await loadShop(db, SHOP_DATA);
    const postgres = createPostgresShop(db, clock);
    const files = createFileShop(clock);

    for (const { id } of SHOP_DATA.orders) {
        assert.deepEqual(await postgres.findOrder(` ${id.toLowerCase()} `), await files.findOrder(id), id);
    }
    assert.equal(await postgres.findOrder('A0000'), undefined);
    for (const { id } of SHOP_DATA.customers) {
        assert.deepEqual(await postgres.findCustomer(id), await files.findCustomer(id), id);
        assert.deepEqual(await postgres.customerOrders(id), await files.customerOrders(id), id);
    }
    for (const words of ['the brass desk lamps', 'oak shelf', 'arrive', 'cancel my order', '']) {
        assert.deepEqual(await postgres.findProducts(words), await files.findProducts(words), words);
        assert.deepEqual(await postgres.findHelpPages(words), await files.findHelpPages(words), words);
    }
});

test('loading the shop a second time changes nothing', async () => {
    const db = fakeShopDatabase();
    await loadShop(db, SHOP_DATA);
    const first = structuredClone(db.tables);
    await loadShop(db, SHOP_DATA);
    assert.deepEqual(db.tables, first);
});
