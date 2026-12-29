// The shop over Postgres, and loading it from data/
import { transaction } from './db.ts';
import type { Database, Queryable } from './db.ts';
import { createShop } from './shop.ts';
import type { Clock, Customer, HelpPage, OrderRow, Product, Shop, ShopData } from './shop.ts';

const ORDER = `select id, customer_id as "customerId", lines, placed_days_ago as "placedDaysAgo",
    due_days_ago as "dueDaysAgo", shipped_days_ago as "shippedDaysAgo",
    delivered_days_ago as "deliveredDaysAgo", cancelled_days_ago as "cancelledDaysAgo",
    returned_days_ago as "returnedDaysAgo", refunded_cents as "refundedCents"
    from shop_orders`;

const PRODUCTS = `select id, name, category, price_cents as "priceCents", materials, size, voltage, description
    from shop_products order by position`;

// The shop reads a date that did not happen as a missing field, not as null
function orderRow(row: Record<string, unknown>): OrderRow {
    return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as unknown as OrderRow;
}

export function createPostgresShop(db: Queryable, clock: Clock): Shop {
    const orders = async (where: string, value: string) =>
        (await db.query(`${ORDER} where ${where}`, [value])).rows.map(orderRow);
    return createShop(
        {
            order: async (id) => (await orders('id = $1', id))[0],
            customerOrders: (customerId) => orders('customer_id = $1 order by id', customerId),
            customer: async (id) =>
                (await db.query<Customer>('select id, name, email from shop_customers where id = $1', [id])).rows[0],
            products: async () => (await db.query<Product>(PRODUCTS)).rows,
            helpPages: async () =>
                (await db.query<HelpPage>('select id, title, body from shop_help_pages order by position')).rows,
        },
        clock,
    );
}

// Replaces the shop with what data/ says, all at once, so that a second run changes nothing
export async function loadShop(db: Database, { customers, orders, products, helpPages }: ShopData): Promise<void> {
    await transaction(db, async (connection) => {
        // Orders first: they point at customers
        for (const table of ['shop_orders', 'shop_customers', 'shop_products', 'shop_help_pages']) {
            await connection.query(`delete from ${table}`);
        }
        for (const c of customers) {
            await connection.query('insert into shop_customers (id, name, email) values ($1, $2, $3)', [
                c.id,
                c.name,
                c.email,
            ]);
        }
        for (const [position, p] of products.entries()) {
            await connection.query(
                `insert into shop_products
                    (id, position, name, category, price_cents, materials, size, voltage, description)
                    values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
                [p.id, position, p.name, p.category, p.priceCents, p.materials, p.size, p.voltage, p.description],
            );
        }
        for (const o of orders) {
            await connection.query(
                `insert into shop_orders
                    (id, customer_id, lines, placed_days_ago, due_days_ago, shipped_days_ago,
                    delivered_days_ago, cancelled_days_ago, returned_days_ago, refunded_cents)
                    values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
                [
                    o.id,
                    o.customerId,
                    // As text: node-postgres would send an array as a Postgres array, not as JSON
                    JSON.stringify(o.lines),
                    o.placedDaysAgo,
                    o.dueDaysAgo ?? null,
                    o.shippedDaysAgo ?? null,
                    o.deliveredDaysAgo ?? null,
                    o.cancelledDaysAgo ?? null,
                    o.returnedDaysAgo ?? null,
                    o.refundedCents ?? null,
                ],
            );
        }
        for (const [position, page] of helpPages.entries()) {
            await connection.query('insert into shop_help_pages (id, position, title, body) values ($1, $2, $3, $4)', [
                page.id,
                position,
                page.title,
                page.body,
            ]);
        }
    });
}
