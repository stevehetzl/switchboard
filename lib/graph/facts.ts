// The lines a reply is written from, all of them looked up or worked out by code. Nothing in them is
// taken from the ticket but the order numbers it names.
import { dollars } from '../policy.ts';
import type { Ask, Decision } from '../policy.ts';
import { dateDaysAgo } from '../shop.ts';
import type { Clock, HelpPage, Order, Product, Shop } from '../shop.ts';
import { speaksOfAddress, writtenOrderIds } from './rules.ts';

export type Category = 'shipping' | 'refund' | 'cancel' | 'account' | 'product_question' | 'other';

// The help pages a category is about, in the shop's English, whatever the ticket is written in
const HELP_WORDS: Record<Category, string> = {
    shipping: 'shipping delivery',
    refund: 'refund policy returning',
    cancel: 'cancelling an order',
    account: 'account',
    product_question: '',
    other: '',
};

const STATUS: Record<Order['status'], string> = {
    not_shipped: 'not shipped yet',
    in_transit: 'shipped, and not delivered yet',
    delivered: 'delivered',
    cancelled: 'cancelled',
    returned: 'returned to us',
};

function orderFacts(order: Order): string[] {
    const dates = (
        [
            ['placed on', order.placedOn],
            ['expected on', order.dueOn],
            ['shipped on', order.shippedOn],
            ['delivered on', order.deliveredOn],
            ['cancelled on', order.cancelledOn],
            ['return received on', order.returnedOn],
        ] as const
    ).flatMap(([label, date]) => (date ? [`${label} ${date}`] : []));
    const lines = order.lines.map((l) => `${l.quantity} x ${l.name} at ${dollars(l.unitPriceCents)} each`);
    return [
        `Order ${order.id}: ${STATUS[order.status]}${order.late ? ', and late' : ''}.`,
        `Its dates: ${dates.join(', ')}.`,
        `Bought: ${lines.join('; ')}.`,
        `Paid: ${dollars(order.paidCents)}. Paid back so far: ${dollars(order.refundedCents)}.`,
    ];
}

function productFact(p: Product): string {
    const power = p.voltage ? `voltage ${p.voltage}` : 'not electrical';
    return `Product ${p.name}: ${dollars(p.priceCents)}, ${p.materials.join(' and ')}, ${p.size}, ${power}. ${p.description}`;
}

export interface Subject {
    ticket: string;
    category: Category;
    orderId: string | null;
    damaged: boolean;
}

export async function lookUp(shop: Shop, clock: Clock, subject: Subject) {
    const { ticket, category, orderId, damaged } = subject;
    const order = (orderId && (await shop.findOrder(orderId))) || null;
    const facts = [`Today is ${dateDaysAgo(0, clock)}.`];
    const found: string[] = [];
    const products = new Map<string, Product>();

    if (order) {
        found.push(`order ${order.id}`);
        facts.push(...orderFacts(order));
        const customer = await shop.findCustomer(order.customerId);
        if (customer) {
            found.push('its customer');
            facts.push(`The customer on the order is ${customer.name}.`);
        }
        for (const line of order.lines) {
            const product = (await shop.findProducts(line.name)).find((p) => p.id === line.productId);
            if (product) products.set(product.id, product);
        }
    } else if (orderId) {
        found.push(`no order ${orderId}`);
        facts.push(`There is no order with the order number ${orderId}.`);
    } else {
        // No order was picked, which does not mean that the ticket names none
        const named = writtenOrderIds(ticket);
        facts.push(
            named.length > 1
                ? `The ticket names several order numbers (${named.join(', ')}), and none of them was looked up.`
                : 'No order was looked up: we found no order number of ours in the ticket.',
        );
    }
    // In a ticket about something else, a damage word is often a question: "will the shade crack?"
    if (damaged && category === 'refund') facts.push('The customer says that an item arrived damaged.');

    // Without an order, or for a question about a product, the ticket's words find the products
    if (!order || category === 'product_question') {
        for (const product of (await shop.findProducts(ticket)).slice(0, 3)) products.set(product.id, product);
    }
    facts.push(...[...products.values()].map(productFact));

    const pages = new Map<string, HelpPage>();
    // The address page's title has "delivery", so a search also finds it for a ticket that doesn't ask
    // about the address. Left out, its place isn't given to the next page, which matches less well.
    const address = speaksOfAddress(ticket);
    for (const words of [ticket, HELP_WORDS[category]]) {
        for (const page of (await shop.findHelpPages(words)).slice(0, 2)) {
            if (page.id !== 'change-address' || address) pages.set(page.id, page);
        }
    }
    facts.push(...[...pages.values()].map((p) => `Help page "${p.title}": ${p.body}`));

    if (products.size) found.push(`${products.size} ${products.size === 1 ? 'product' : 'products'}`);
    if (pages.size) found.push(`${pages.size} help ${pages.size === 1 ? 'page' : 'pages'}`);
    return { order, facts, summary: found.length ? `Found ${found.join(', ')}` : 'Found nothing' };
}

// The policy's result, said so that a reply can't take it for something already done
export function policyFact(kind: Ask['kind'], decision: Decision): string {
    const { outcome, amountCents, reason } = decision;
    if (outcome === 'refused') {
        const no = kind === 'refund' ? 'no refund is allowed' : 'the order cannot be cancelled';
        return `Policy: ${no}. ${reason}`;
    }
    const yes =
        kind === 'refund'
            ? `a refund of ${dollars(amountCents)} is allowed`
            : `the order can be cancelled and ${dollars(amountCents)} paid back`;
    const not = kind === 'refund' ? 'refunded' : 'cancelled or paid back';
    return `Policy: ${yes}. ${reason} Nothing has been ${not} yet: it waits for approval.`;
}
