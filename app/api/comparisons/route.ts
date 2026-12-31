// Takes the owner's ticket to run on both sides, answers at once, and after the answer works on the
// cloud's run and rings for the mini's
import { after, NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { sendComparison } from '@/lib/compare.ts';
import { logError, needsSetup, openDemo } from '@/lib/demo.ts';
import { COMPARISON_MESSAGES } from '@/lib/limits.ts';
import { SESSION_COOKIE } from '@/lib/session.ts';
import { NOT_SET_UP } from '@/lib/setup.ts';
import { startRun } from '@/lib/tickets.ts';
import { cookieOptions, sameOrigin, VISITOR_COOKIE } from '@/lib/visitor.ts';

export const maxDuration = 300;

const refuse = (status: number, error: string) => NextResponse.json({ error }, { status });

export async function POST(request: NextRequest) {
    if (!sameOrigin(request.headers)) return refuse(403, COMPARISON_MESSAGES.origin);
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
        return refuse(415, 'Send the ticket as JSON.');
    }
    try {
        const demo = openDemo();
        if (!demo) return refuse(503, NOT_SET_UP);
        const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
        const sent = await sendComparison(demo, {
            cookie: request.cookies.get(VISITOR_COOKIE)?.value,
            session: request.cookies.get(SESSION_COOKIE)?.value,
            text: body?.text,
        });
        if (sent.status !== 201) return refuse(sent.status, sent.error);
        // Each on its own, so that neither holds the other back
        for (const side of ['cloud', 'mini'] as const) {
            const runId = sent.runIds[side];
            after(() => startRun(demo, runId, side).catch((error) => logError(`Run ${runId} stopped`, error)));
        }
        const response = NextResponse.json({ id: sent.id }, { status: 201 });
        if (sent.cookie) {
            const options = cookieOptions(process.env.NODE_ENV === 'production');
            response.cookies.set(VISITOR_COOKIE, sent.cookie, options);
        }
        return response;
    } catch (error) {
        logError('A comparison could not be started', error);
        if (needsSetup(error)) return refuse(503, NOT_SET_UP);
        return refuse(500, 'Something went wrong, and your ticket was not sent. Please try again.');
    }
}
