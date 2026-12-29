import { connection } from 'next/server';
import samples from '@/data/sample-tickets.json';
import { isSetUp, NOT_SET_UP } from '@/lib/setup.ts';
import site from '@/site.json';
import SwitchPanel from './switch-panel';
import TicketForm from './ticket-form';

export default async function Home() {
    // The settings are read for each request, not when the site is built
    await connection();
    const ready = isSetUp(process.env);
    return (
        <main>
            <h1>{site.name}</h1>
            <p className="muted">{site.description}</p>
            <p id="ticket-notice" className="notice">
                The shop and its orders are made up. No email is sent and no money moves. What you write is stored and
                sent to an AI model, so don&apos;t type personal details.
            </p>
            {!ready && <p className="warning">{NOT_SET_UP}</p>}
            <TicketForm ready={ready} samples={samples.map(({ id, title, text }) => ({ id, title, text }))} />
            {ready && <SwitchPanel />}
        </main>
    );
}
