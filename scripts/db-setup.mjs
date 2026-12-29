// Makes the database ready: the schema, LangGraph's checkpoint tables and the shop from data/.
// Safe to run again.
//   npm run db:setup
import { readFile } from 'node:fs/promises';
import { createCheckpointer } from '../lib/checkpointer.ts';
import { openDatabase } from '../lib/db.ts';
import { loadShop } from '../lib/postgres-shop.ts';
import { SHOP_DATA } from '../lib/shop.ts';

let db;
try {
    db = openDatabase(process.env);
    await db.query(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
    console.log('Schema applied');
    await createCheckpointer(db).setup();
    console.log('Checkpoint tables ready');
    await loadShop(db, SHOP_DATA);
    console.log(`Shop loaded: ${SHOP_DATA.products.length} products, ${SHOP_DATA.orders.length} orders`);
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
} finally {
    await db?.end();
}
