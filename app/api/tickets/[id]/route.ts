// A ticket's progress, for the visitor who sent it. Asking also picks up a run that was interrupted.
import { after, NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { logError, openDemo } from '@/lib/demo.ts';
import { NOT_SET_UP } from '@/lib/setup.ts';
import { findTicket, pickUp } from '@/lib/tickets.ts';
import { VISITOR_COOKIE } from '@/lib/visitor.ts';

export const maxDuration = 300;

const reply = (body: object, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    try {
        const demo = openDemo();
        if (!demo) return reply({ error: NOT_SET_UP }, 503);
        const found = await findTicket(demo, request.cookies.get(VISITOR_COOKIE)?.value, id);
        if (!found) return reply({ error: 'There is no such ticket.' }, 404);
        const { run, view } = found;
        // The claim takes nothing while another holds the run's lease. A mini run is the worker's.
        if (run.status !== 'done' && run.side === 'cloud') {
            after(() => pickUp(demo.worker, run.id).catch((error) => logError(`Run ${run.id} stopped`, error)));
        }
        return reply(view);
    } catch (error) {
        logError('The progress could not be read', error);
        return reply({ error: "The progress can't be read right now." }, 500);
    }
}
