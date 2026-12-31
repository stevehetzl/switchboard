import { cookies } from 'next/headers';
import Link from 'next/link';
import type { ReactNode } from 'react';
import samples from '@/data/sample-tickets.json';
import { readAuthConfig } from '@/lib/auth.ts';
import { readSession, SESSION_COOKIE } from '@/lib/session.ts';
import { isSetUp, NOT_SET_UP } from '@/lib/setup.ts';
import SwitchPanel from './switch-panel';
import TicketForm from './ticket-form';

export default async function Home() {
    // Asked first, so that the settings are read for each request, not when the site is built
    const session = (await cookies()).get(SESSION_COOKIE)?.value;
    const ready = isSetUp(process.env);
    // Only for what is shown: the server checks the owner again for every change
    const owner = readSession(session, readAuthConfig(process.env)) !== null;
    return (
        <main className="wrap">
            <div className="intro">
                <h1>Send a support ticket</h1>
                <p>
                    An AI agent answers for a made-up shop, in the cloud or on a Mac mini at the flip of a switch. You
                    can watch each step it takes.
                </p>
                <p>
                    <Link href="/comparisons">See the same ticket on both sides, next to each other</Link>
                </p>
            </div>
            {!ready && <p className="message warning">{NOT_SET_UP}</p>}
            <div className="columns home">
                <TicketForm
                    ready={ready}
                    owner={owner}
                    samples={samples.map(({ id, title, text }) => ({ id, title, text }))}
                />
                {ready && <SwitchPanel />}
                <section className="about" aria-labelledby="about">
                    <h2 id="about">How it works</h2>
                    <ol className="steps">
                        <Step title="Sort">The model reads what the ticket is about, and code looks up the order.</Step>
                        <Step title="Decide">
                            Code, not the model, applies the refund policy. Danger words go straight to a person.
                        </Step>
                        <Step title="Draft and check">
                            The model writes a reply from the facts. A second pass rejects one that makes something up.
                        </Step>
                        <Step title="Approve">A refund or cancellation waits until someone approves it.</Step>
                    </ol>
                </section>
            </div>
        </main>
    );
}

function Step({ title, children }: { title: string; children: ReactNode }) {
    return (
        <li>
            <h3>{title}</h3>
            <p>{children}</p>
        </li>
    );
}
