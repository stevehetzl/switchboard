import customerRows from '../data/customers.json' with { type: 'json' };
import helpRows from '../data/help.json' with { type: 'json' };
import orderRows from '../data/orders.json' with { type: 'json' };
import productRows from '../data/products.json' with { type: 'json' };

export type Clock = () => Date;

export type OrderStatus = 'not_shipped' | 'in_transit' | 'delivered' | 'cancelled' | 'returned';

export interface OrderLine {
    productId: string;
    name: string;
    quantity: number;
    unitPriceCents: number;
}

// Dates are calendar days in UTC, as YYYY-MM-DD.
export interface Order {
    id: string;
    customerId: string;
    status: OrderStatus;
    late: boolean;
    lines: OrderLine[];
    paidCents: number;
    refundedCents: number;
    placedOn: string;
    dueOn: string | null;
    shippedOn: string | null;
    deliveredOn: string | null;
    cancelledOn: string | null;
    returnedOn: string | null;
}

export interface Product {
    id: string;
    name: string;
    category: string;
    priceCents: number;
    materials: string[];
    size: string;
    voltage: string | null;
    description: string;
}

export interface Customer {
    id: string;
    name: string;
    email: string;
}

export interface HelpPage {
    id: string;
    title: string;
    body: string;
}

export interface Shop {
    findOrder(id: string): Promise<Order | undefined>;
    findCustomer(id: string): Promise<Customer | undefined>;
    customerOrders(customerId: string): Promise<Order[]>;
    findProducts(words: string): Promise<Product[]>;
    findHelpPages(words: string): Promise<HelpPage[]>;
}

// An order as it is stored: its dates are days before today (negative is in the future).
export interface OrderRow {
    id: string;
    customerId: string;
    lines: { productId: string; quantity: number }[];
    placedDaysAgo: number;
    dueDaysAgo?: number;
    shippedDaysAgo?: number;
    deliveredDaysAgo?: number;
    cancelledDaysAgo?: number;
    returnedDaysAgo?: number;
    refundedCents?: number;
}

export interface ShopData {
    customers: Customer[];
    orders: OrderRow[];
    products: Product[];
    helpPages: HelpPage[];
}

export const SHOP_DATA: ShopData = {
    customers: customerRows,
    orders: orderRows,
    products: productRows,
    helpPages: helpRows
};

// Where a shop's rows come from: the files in data/, or the database. A customer's orders come in the
// order of their ids, and the products and help pages in the order data/ has them.
export interface ShopRows {
    order(id: string): Promise<OrderRow | undefined>;
    customerOrders(customerId: string): Promise<OrderRow[]>;
    customer(id: string): Promise<Customer | undefined>;
    products(): Promise<Product[]>;
    helpPages(): Promise<HelpPage[]>;
}

export function dateDaysAgo(days: number, clock: Clock): string {
    const now = clock();
    const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days);
    return new Date(day).toISOString().slice(0, 10);
}

function statusOf(row: OrderRow): OrderStatus {
    if (row.cancelledDaysAgo !== undefined) return 'cancelled';
    if (row.returnedDaysAgo !== undefined) return 'returned';
    if (row.deliveredDaysAgo !== undefined) return 'delivered';
    if (row.shippedDaysAgo !== undefined) return 'in_transit';
    return 'not_shipped';
}

function toOrder(row: OrderRow, products: Product[], clock: Clock): Order {
    // Read the clock once, so that one order's dates agree across midnight.
    const now = clock();
    const date = (days: number | undefined) => (days === undefined ? null : dateDaysAgo(days, () => now));
    const status = statusOf(row);
    const lines = row.lines.map(({ productId, quantity }) => {
        const product = products.find((p) => p.id === productId);
        if (!product) throw new Error(`Order ${row.id} has an unknown product: ${productId}`);
        return { productId, name: product.name, quantity, unitPriceCents: product.priceCents };
    });
    const waiting = status === 'not_shipped' || status === 'in_transit';
    return {
        id: row.id,
        customerId: row.customerId,
        status,
        late: waiting && (row.dueDaysAgo ?? 0) > 0,
        lines,
        paidCents: lines.reduce((sum, line) => sum + line.quantity * line.unitPriceCents, 0),
        refundedCents: row.refundedCents ?? 0,
        placedOn: dateDaysAgo(row.placedDaysAgo, () => now),
        dueOn: date(row.dueDaysAgo),
        shippedOn: date(row.shippedDaysAgo),
        deliveredOn: date(row.deliveredDaysAgo),
        cancelledOn: date(row.cancelledDaysAgo),
        returnedOn: date(row.returnedDaysAgo)
    };
}

const STOP_WORDS = new Set(
    'a am an and any are at be can do does for from get have how i in is it me my of on or our please that the this to was we what when where will with you your'.split(' ')
);

function singular(word: string): string {
    if (word.length <= 3 || word.endsWith('ss')) return word;
    if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
    // Only "-elves", so that verbs such as "arrives" and "solves" keep their "ve".
    if (word.endsWith('elves')) return `${word.slice(0, -3)}f`;
    if (/(ch|sh|x|ss)es$/.test(word)) return word.slice(0, -2);
    return word.endsWith('s') ? word.slice(0, -1) : word;
}

function wordsOf(text: string): Set<string> {
    const plain = text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    return new Set(plain.split(/[^a-z0-9]+/).filter((w) => w && !STOP_WORDS.has(w)).map(singular));
}

// The best matches first. A word found in the heading counts for more than one in the text.
function search<T>(items: T[], words: string, heading: (item: T) => string, text: (item: T) => string): T[] {
    const wanted = [...wordsOf(words)];
    return items
        .map((item) => {
            const inHeading = wordsOf(heading(item));
            const inText = wordsOf(text(item));
            const score = wanted.reduce((sum, w) => sum + (inHeading.has(w) ? 3 : inText.has(w) ? 1 : 0), 0);
            return { item, score };
        })
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5)
        .map(({ item }) => structuredClone(item));
}

// What the agent asks a shop, answered the same way whatever holds the rows
export function createShop(rows: ShopRows, clock: Clock): Shop {
    return {
        async findOrder(id) {
            const row = await rows.order(id.trim().toUpperCase());
            return row && toOrder(row, await rows.products(), clock);
        },
        async findCustomer(id) {
            const customer = await rows.customer(id);
            return customer && structuredClone(customer);
        },
        async customerOrders(customerId) {
            const orders = await rows.customerOrders(customerId);
            const products = await rows.products();
            return orders.map((row) => toOrder(row, products, clock));
        },
        async findProducts(words) {
            return search(
                await rows.products(),
                words,
                (p) => `${p.name} ${p.category}`,
                (p) => `${p.materials.join(' ')} ${p.description}`
            );
        },
        async findHelpPages(words) {
            return search(await rows.helpPages(), words, (p) => p.title, (p) => p.body);
        }
    };
}

export function createFileShop(clock: Clock): Shop {
    const { customers, orders, products, helpPages } = SHOP_DATA;
    return createShop(
        {
            order: async (id) => orders.find((o) => o.id === id),
            customerOrders: async (customerId) => orders.filter((o) => o.customerId === customerId),
            customer: async (id) => customers.find((c) => c.id === id),
            products: async () => products,
            helpPages: async () => helpPages
        },
        clock
    );
}
