// Takes a ticket from a visitor or the owner, answers at once and works on its cloud run, or rings for the mini, after the answer
import { after, NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { logError, needsSetup, openDemo } from '@/lib/demo.ts';
import { SESSION_COOKIE } from '@/lib/session.ts';
import { NOT_SET_UP } from '@/lib/setup.ts';
import { sendTicket, startRun } from '@/lib/tickets.ts';
import { addressOf, cookieOptions, VISITOR_COOKIE } from '@/lib/visitor.ts';

// The most the work after the answer may take. A run that needs more is picked up again.
export const maxDuration = 300;

const refuse = (status: number, error: string) => NextResponse.json({ error }, { status });

export async function POST(request: NextRequest) {
    // A page on another site can't send JSON here without the browser asking first, which gets no yes
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
        return refuse(415, 'Send the ticket as JSON.');
    }
    try {
        const demo = openDemo();
        if (!demo) return refuse(503, NOT_SET_UP);
        const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
        const sent = await sendTicket(demo, {
            cookie: request.cookies.get(VISITOR_COOKIE)?.value,
            session: request.cookies.get(SESSION_COOKIE)?.value,
            address: addressOf(request.headers),
            text: body?.text,
        });
        if (sent.status !== 201) return refuse(sent.status, sent.error);
        after(() => startRun(demo, sent.runId, sent.side).catch((error) => logError(`Run ${sent.runId} stopped`, error)));
        const response = NextResponse.json({ id: sent.id }, { status: 201 });
        if (sent.cookie) {
            const options = cookieOptions(process.env.NODE_ENV === 'production');
            response.cookies.set(VISITOR_COOKIE, sent.cookie, options);
        }
        return response;
    } catch (error) {
        logError('A ticket could not be taken', error);
        if (needsSetup(error)) return refuse(503, NOT_SET_UP);
        return refuse(500, 'Something went wrong, and your ticket was not sent. Please try again.');
    }
}
