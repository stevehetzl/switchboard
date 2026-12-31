// The changes to orders that were approved. They belong to one ticket, or to one of its runs when it
// runs on both sides, and lie over the shop's own data, which everyone shares and nothing changes: only
// that ticket's or run's lookups see them.
import type { Order, Shop } from './shop.ts';

export type Action = 'refund' | 'cancel';

export interface Change {
    action: Action;
    orderId: string;
    amountCents: number;
    // When it was made
    at: Date;
}

// Where one run writes its changes
export interface Changes {
    // Whether this run has made its change for the action
    made(action: Action): Promise<boolean>;
    // Writes the change, once: a second time does nothing and is true too. False when the ticket's order
    // was already changed by another run.
    make(change: Omit<Change, 'at'>): Promise<boolean>;
}

// The order as the ticket sees it
export function changedOrder(order: Order, changes: Change[]): Order {
    return changes
        .filter((change) => change.orderId === order.id)
        .reduce<Order>((before, { action, amountCents, at }) => {
            const paidBack = { ...before, refundedCents: before.refundedCents + amountCents };
            if (action === 'refund') return paidBack;
            return { ...paidBack, status: 'cancelled', late: false, cancelledOn: at.toISOString().slice(0, 10) };
        }, order);
}

// The shop as one ticket sees it
export function ticketShop(shop: Shop, changes: () => Promise<Change[]>): Shop {
    return {
        ...shop,
        async findOrder(id) {
            const order = await shop.findOrder(id);
            return order && changedOrder(order, await changes());
        },
        async customerOrders(customerId) {
            const orders = await shop.customerOrders(customerId);
            const made = await changes();
            return orders.map((order) => changedOrder(order, made));
        },
    };
}
