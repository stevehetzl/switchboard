// A comparison's progress, for the owner, and for anyone once it is saved. Asking also picks up a cloud
// run that was interrupted. The owner also saves it here, or takes it down.
import { after, NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { findComparison, saveComparison } from '@/lib/compare.ts';
import { logError, needsSetup, openDemo } from '@/lib/demo.ts';
import { SESSION_COOKIE } from '@/lib/session.ts';
import { NOT_SET_UP } from '@/lib/setup.ts';
import { pickUp } from '@/lib/tickets.ts';
import { VISITOR_COOKIE } from '@/lib/visitor.ts';

export const maxDuration = 300;

type Context = { params: Promise<{ id: string }> };

const reply = (body: object, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function GET(request: NextRequest, { params }: Context) {
    const { id } = await params;
    try {
        const demo = openDemo();
        if (!demo) return reply({ error: NOT_SET_UP }, 503);
        const visitor = request.cookies.get(VISITOR_COOKIE)?.value;
        const found = await findComparison(demo, visitor, id, request.cookies.get(SESSION_COOKIE)?.value);
        if (!found) return reply({ error: 'There is no such comparison.' }, 404);
        for (const run of found.runs) {
            // As for a ticket: the claim takes nothing while another holds the lease, and a mini run is the worker's
            if ((run.status === 'queued' || run.status === 'running') && run.side === 'cloud') {
                after(() => pickUp(demo.worker, run.id).catch((error) => logError(`Run ${run.id} stopped`, error)));
            }
        }
        return reply(found.view);
    } catch (error) {
        logError('A comparison could not be read', error);
        return reply({ error: "The progress can't be read right now." }, 500);
    }
}

export async function POST(request: NextRequest, { params }: Context) {
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
        return reply({ error: 'Send the change as JSON.' }, 415);
    }
    const { id } = await params;
    try {
        const demo = openDemo();
        if (!demo) return reply({ error: NOT_SET_UP }, 503);
        const body = (await request.json().catch(() => null)) as { saved?: unknown } | null;
        const changed = await saveComparison(demo, {
            headers: request.headers,
            session: request.cookies.get(SESSION_COOKIE)?.value,
            id,
            saved: body?.saved,
        });
        if (changed.status !== 200) return reply({ error: changed.error }, changed.status);
        return reply({ saved: changed.saved });
    } catch (error) {
        logError('A comparison could not be saved or taken down', error);
        if (needsSetup(error)) return reply({ error: NOT_SET_UP }, 503);
        return reply({ error: 'Something went wrong, and nothing was changed. Please try again.' }, 500);
    }
}
