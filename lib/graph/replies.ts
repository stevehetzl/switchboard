// What code writes to the customer once a proposed change was decided. It states only what was done, or
// that nothing was. English, and Spanish for a Spanish ticket.
import type { Action } from '../changes.ts';
import { dollars } from '../policy.ts';

interface Subject {
    action: Action;
    orderId: string;
    amountCents: number;
}

const spanish = (language: string) => language === 'es';

// The reply to an approval of the draft as it was. The draft was written before the change was made and
// says that it waits for approval, so it is not sent.
export function approvedReply(language: string, { action, orderId, amountCents }: Subject): string {
    const amount = dollars(amountCents);
    if (spanish(language)) {
        return action === 'refund'
            ? `Gracias por esperar. Se ha aprobado el reembolso del pedido ${orderId} y hemos reembolsado ${amount}.`
            : `Gracias por esperar. Se ha aprobado la cancelación del pedido ${orderId}: el pedido está cancelado y se devuelven ${amount}.`;
    }
    return action === 'refund'
        ? `Thank you for waiting. The refund for order ${orderId} was approved, and we have refunded ${amount}.`
        : `Thank you for waiting. The cancellation of order ${orderId} was approved: the order is cancelled, and ${amount} is paid back.`;
}

// Put under the words of an approver who rewrote the reply
export function doneLine(language: string, { action, orderId, amountCents }: Subject): string {
    const amount = dollars(amountCents);
    if (spanish(language)) {
        return action === 'refund'
            ? `Actualización: se ha aprobado y hemos reembolsado ${amount} del pedido ${orderId}.`
            : `Actualización: se ha aprobado. El pedido ${orderId} está cancelado y se devuelven ${amount}.`;
    }
    return action === 'refund'
        ? `Update: this was approved, and we have refunded ${amount} for order ${orderId}.`
        : `Update: this was approved. Order ${orderId} is cancelled, and ${amount} is paid back.`;
}

export function declinedReply(language: string, { action, orderId }: Subject): string {
    if (spanish(language)) {
        return action === 'refund'
            ? `Gracias por esperar. No se ha aprobado el reembolso del pedido ${orderId}, así que no se ha reembolsado nada.`
            : `Gracias por esperar. No se ha aprobado la cancelación del pedido ${orderId}, así que el pedido no ha cambiado.`;
    }
    return action === 'refund'
        ? `Thank you for waiting. The refund for order ${orderId} was not approved, so nothing has been refunded.`
        : `Thank you for waiting. The cancellation of order ${orderId} was not approved, so the order has not been changed.`;
}

// Approved, but no longer allowed. `why` is in English, so a Spanish reply leaves it out.
export function notAllowedReply(language: string, { action, orderId }: Subject, why: string): string {
    if (spanish(language)) {
        return action === 'refund'
            ? `Se aprobó el reembolso del pedido ${orderId}, pero nuestra política ya no lo permite, así que no se ha reembolsado nada.`
            : `Se aprobó la cancelación del pedido ${orderId}, pero nuestra política ya no la permite, así que el pedido no ha cambiado.`;
    }
    return action === 'refund'
        ? `The refund for order ${orderId} was approved, but our policy no longer allows it, so nothing has been refunded. ${why}`
        : `The cancellation of order ${orderId} was approved, but our policy no longer allows it, so the order has not been changed. ${why}`;
}

// Approved, but the policy now leaves it to a person
export function personReply(language: string, { action, orderId }: Subject): string {
    if (spanish(language)) {
        const what = action === 'refund' ? 'el reembolso' : 'la cancelación';
        return `Se aprobó ${what} del pedido ${orderId}, pero antes tiene que revisarlo una persona de nuestro equipo. Todavía no ha cambiado nada.`;
    }
    const what = action === 'refund' ? 'refund for' : 'cancellation of';
    return `The ${what} order ${orderId} was approved, but a person from our team has to check it first. Nothing has been changed yet.`;
}
