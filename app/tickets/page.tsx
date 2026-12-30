import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { readAuthConfig } from '@/lib/auth.ts';
import { logError, needsSetup, openDemo } from '@/lib/demo.ts';
import { OUTCOME_LABELS, SIDE_LABELS, when } from '@/lib/progress.ts';
import { readSession, SESSION_COOKIE } from '@/lib/session.ts';
import { NOT_SET_UP } from '@/lib/setup.ts';
import type { Listed } from '@/lib/store.ts';
import { listTickets } from '@/lib/tickets.ts';

export const metadata: Metadata = { title: 'All tickets' };

const SHOWN_CHARACTERS = 120;

// Cut between characters, not through one
function start(text: string) {
    const characters = Array.from(text);
    return characters.length > SHOWN_CHARACTERS ? `${characters.slice(0, SHOWN_CHARACTERS).join('')}…` : text;
}

function standing({ status, outcome }: Listed) {
    if (status === 'done' && outcome) return OUTCOME_LABELS[outcome];
    if (status === 'waiting') return OUTCOME_LABELS.needs_approval;
    return status === 'queued' ? 'Waiting to start' : 'Working on it';
}

async function read(session: string, page: number) {
    try {
        const demo = openDemo();
        if (!demo) return { problem: NOT_SET_UP };
        return { listed: await listTickets(demo, session, page) };
    } catch (error) {
        logError('The tickets could not be read', error);
        const problem = needsSetup(error) ? NOT_SET_UP : "The tickets can't be read right now. Please try again.";
        return { problem };
    }
}

export default async function TicketsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
    const session = (await cookies()).get(SESSION_COOKIE)?.value;
    // As if there were no such page, for anyone but the owner
    if (!session || !readSession(session, readAuthConfig(process.env))) notFound();
    const { listed, problem } = await read(session, Number((await searchParams).page ?? 1));
    return (
        <main className="wrap">
            <div className="intro">
                <h1>All tickets</h1>
            </div>
            {problem && <p className="message warning">{problem}</p>}
            {listed && (
                <>
                    {listed.tickets.length === 0 && <p className="muted">There are no tickets here.</p>}
                    <ul className="tickets">
                        {listed.tickets.map((ticket) => (
                            <li key={ticket.id}>
                                <Link href={`/tickets/${ticket.id}`} lang={ticket.language}>
                                    {start(ticket.text)}
                                </Link>
                                <p className="meta">
                                    {when(ticket.createdAt)} · {SIDE_LABELS[ticket.side]} · {standing(ticket)}
                                </p>
                            </li>
                        ))}
                    </ul>
                    <p className="pages">
                        {listed.page > 1 && <Link href={`/tickets?page=${listed.page - 1}`}>Newer tickets</Link>}
                        {listed.more && <Link href={`/tickets?page=${listed.page + 1}`}>Older tickets</Link>}
                    </p>
                </>
            )}
        </main>
    );
}
