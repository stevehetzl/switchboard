// The refund policy. Its words for customers are the "refund-policy" page in data/help.json.
import type { Order } from './shop.ts';

export const REFUND_DAYS = 30;
export const DAMAGED_REFUND_DAYS = 60;
export const PERSON_OVER_CENTS = 20_000;

// Without an amount, a refund is for everything that was paid. A cancellation always is.
export type Ask = { kind: 'refund'; damaged?: boolean; amountCents?: number } | { kind: 'cancel' };

export interface Decision {
    outcome: 'allowed' | 'refused' | 'needs_person';
    // What would be paid back. 0 when refused.
    amountCents: number;
    reason: string;
}

export function dollars(cents: number): string {
    return `$${cents % 100 === 0 ? cents / 100 : (cents / 100).toFixed(2)}`;
}

function daysBetween(from: string, to: Date): number {
    const day = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
    return Math.round((day - Date.parse(from)) / 86_400_000);
}

function refused(reason: string): Decision {
    return { outcome: 'refused', amountCents: 0, reason };
}

function payBack(amountCents: number, reason: string): Decision {
    if (amountCents > PERSON_OVER_CENTS) {
        return {
            outcome: 'needs_person',
            amountCents,
            reason: `A refund of ${dollars(amountCents)} is more than ${dollars(PERSON_OVER_CENTS)}, so a person has to check it.`
        };
    }
    return { outcome: 'allowed', amountCents, reason };
}

export function decide(order: Order, ask: Ask, today: Date): Decision {
    if (ask.kind === 'cancel') {
        if (order.status === 'cancelled') return refused('This order is already cancelled.');
        if (order.status !== 'not_shipped') {
            return refused('This order has shipped, and only an order that has not shipped can be cancelled.');
        }
        if (order.refundedCents > 0) return refused('This order has already been refunded.');
        return payBack(order.paidCents, 'The order has not shipped, so it can be cancelled.');
    }

    if (order.refundedCents > 0) return refused('This order has already been refunded.');
    if (!order.deliveredOn) {
        return refused('This order has not been delivered, and the time for a refund starts at delivery.');
    }
    const asked = ask.amountCents ?? order.paidCents;
    if (!Number.isSafeInteger(asked) || asked <= 0) return refused('The amount asked for is not a valid amount.');
    const amount = Math.min(asked, order.paidCents);

    const limit = ask.damaged ? DAMAGED_REFUND_DAYS : REFUND_DAYS;
    const item = ask.damaged ? 'damaged items' : 'items';
    const days = daysBetween(order.deliveredOn, today);
    const age = `The order was delivered ${days} ${days === 1 ? 'day' : 'days'} ago`;
    if (days <= limit) return payBack(amount, `${age}, within the ${limit} days for refunding ${item}.`);

    // A return that arrived in time is not refused only because the refund was slow.
    if (order.returnedOn && daysBetween(order.deliveredOn, new Date(order.returnedOn)) <= limit) {
        return {
            outcome: 'needs_person',
            amountCents: amount,
            reason: `The return arrived within the ${limit} days but has not been refunded, so a person has to check it.`
        };
    }
    return refused(`${age}, and ${item} can be refunded only within ${limit} days of delivery.`);
}
