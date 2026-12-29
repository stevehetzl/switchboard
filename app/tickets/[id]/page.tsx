import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { logError, needsSetup, openDemo } from '@/lib/demo.ts';
import { NOT_SET_UP } from '@/lib/setup.ts';
import { findTicket } from '@/lib/tickets.ts';
import { VISITOR_COOKIE } from '@/lib/visitor.ts';
import TicketProgress from './ticket-progress';

export const metadata: Metadata = { title: 'Ticket' };

async function read(cookie: string | undefined, id: string) {
    try {
        const demo = openDemo();
        if (!demo) return { problem: NOT_SET_UP };
        return { found: await findTicket(demo, cookie, id) };
    } catch (error) {
        logError('A ticket could not be read', error);
        return { problem: needsSetup(error) ? NOT_SET_UP : "The ticket can't be read right now. Please try again." };
    }
}

export default async function TicketPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const cookie = (await cookies()).get(VISITOR_COOKIE)?.value;
    const { found, problem } = await read(cookie, id);
    if (!problem && !found) notFound();
    return (
        <main>
            <p>
                <Link href="/">Send another ticket</Link>
            </p>
            <h1>Your ticket</h1>
            {found ? <TicketProgress id={id} initial={found.view} /> : <p className="warning">{problem}</p>}
        </main>
    );
}
