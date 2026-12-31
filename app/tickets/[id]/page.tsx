import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { logError, needsSetup, openDemo } from '@/lib/demo.ts';
import { SESSION_COOKIE } from '@/lib/session.ts';
import { NOT_SET_UP } from '@/lib/setup.ts';
import { findTicket } from '@/lib/tickets.ts';
import { VISITOR_COOKIE } from '@/lib/visitor.ts';
import TicketProgress from './ticket-progress';

// Strangers write the tickets, so search engines are kept off them
export const metadata: Metadata = { title: 'Ticket', robots: { index: false } };

async function read(cookie: string | undefined, id: string, session: string | undefined) {
    try {
        const demo = openDemo();
        if (!demo) return { problem: NOT_SET_UP };
        return { found: await findTicket(demo, cookie, id, session) };
    } catch (error) {
        logError('A ticket could not be read', error);
        return { problem: needsSetup(error) ? NOT_SET_UP : "The ticket can't be read right now. Please try again." };
    }
}

export default async function TicketPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const jar = await cookies();
    const { found, problem } = await read(jar.get(VISITOR_COOKIE)?.value, id, jar.get(SESSION_COOKIE)?.value);
    if (!problem && !found) notFound();
    // A ticket that ran on both sides is shown with its two runs
    if (found?.compared) redirect(`/comparisons/${id}`);
    return (
        <main className="wrap">
            <p className="back">
                <Link href="/">Send another ticket</Link>
            </p>
            <div className="intro">
                <h1>{found && !found.own ? 'Ticket' : 'Your ticket'}</h1>
            </div>
            {found ? (
                <TicketProgress id={id} initial={found.view} mayDecide={found.mayDecide} />
            ) : (
                <p className="message warning">{problem}</p>
            )}
        </main>
    );
}
