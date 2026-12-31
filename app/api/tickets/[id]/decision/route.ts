// Takes the decision on a proposed action from the visitor who sent the ticket or from the owner, answers
// at once and carries on with a cloud run, or rings for the mini, after the answer
import { after, NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { logError, needsSetup, openDemo } from '@/lib/demo.ts';
import { DECISION_MESSAGES } from '@/lib/limits.ts';
import { SESSION_COOKIE } from '@/lib/session.ts';
import { NOT_SET_UP } from '@/lib/setup.ts';
import { decideTicket, startRun } from '@/lib/tickets.ts';
import { sameOrigin, VISITOR_COOKIE } from '@/lib/visitor.ts';

export const maxDuration = 300;

const refuse = (status: number, error: string) => NextResponse.json({ error }, { status });

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    if (!sameOrigin(request.headers)) return refuse(403, DECISION_MESSAGES.origin);
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
        return refuse(415, 'Send the decision as JSON.');
    }
    const { id } = await params;
    try {
        const demo = openDemo();
        if (!demo) return refuse(503, NOT_SET_UP);
        const body = (await request.json().catch(() => null)) as {
            decision?: unknown;
            reply?: unknown;
            side?: unknown;
        } | null;
        const decided = await decideTicket(demo, {
            cookie: request.cookies.get(VISITOR_COOKIE)?.value,
            session: request.cookies.get(SESSION_COOKIE)?.value,
            id,
            decision: body?.decision,
            reply: body?.reply,
            side: body?.side,
        });
        if (decided.status !== 202) return refuse(decided.status, decided.error);
        const { runId, side } = decided;
        after(() => startRun(demo, runId, side).catch((error) => logError(`Run ${runId} stopped`, error)));
        return NextResponse.json({}, { status: 202 });
    } catch (error) {
        logError('A decision could not be taken', error);
        if (needsSetup(error)) return refuse(503, NOT_SET_UP);
        return refuse(500, 'Something went wrong, and your decision was not saved. Please try again.');
    }
}
