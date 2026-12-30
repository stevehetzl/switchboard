import { cookies } from 'next/headers';
import { logError, needsSetup, openDemo } from '@/lib/demo.ts';
import { readPanel } from '@/lib/panel.ts';
import { SESSION_COOKIE } from '@/lib/session.ts';
import { NOT_SET_UP } from '@/lib/setup.ts';
import { isOwner } from '@/lib/tickets.ts';
import SwitchControls from './switch-controls';

async function read(session: string | undefined) {
    try {
        const demo = openDemo();
        if (!demo) return { problem: NOT_SET_UP };
        return { panel: await readPanel(demo), owner: isOwner(demo, session) };
    } catch (error) {
        logError('The switch could not be read', error);
        return { problem: needsSetup(error) ? NOT_SET_UP : "The switch can't be read right now." };
    }
}

// Where tickets run, for everyone to see. Only the owner can use the controls; the server checks each change.
export default async function SwitchPanel() {
    const { panel, owner, problem } = await read((await cookies()).get(SESSION_COOKIE)?.value);
    return (
        <section className="switch" aria-label="Where tickets run">
            {problem && <p className="warning">{problem}</p>}
            {panel && <SwitchControls panel={panel} owner={owner} />}
        </section>
    );
}
