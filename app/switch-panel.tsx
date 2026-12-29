import { cookies } from 'next/headers';
import { logError, needsSetup, openDemo } from '@/lib/demo.ts';
import { readPanel } from '@/lib/panel.ts';
import type { Panel } from '@/lib/panel.ts';
import { cost, SIDE_LABELS, when } from '@/lib/progress.ts';
import { SESSION_COOKIE } from '@/lib/session.ts';
import { NOT_SET_UP } from '@/lib/setup.ts';
import { MODE_LABELS, SIDES } from '@/lib/switch.ts';
import { isOwner } from '@/lib/tickets.ts';
import SwitchControls from './switch-controls';

const MINI_STATES: Record<Panel['mini']['state'], string> = {
    offline: 'offline',
    not_ready: 'online, but not ready',
    busy: 'online and busy',
    free: 'online and ready',
};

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

// Where tickets run, for everyone to see. The owner also gets the controls; the server checks each change.
export default async function SwitchPanel() {
    const { panel, owner, problem } = await read((await cookies()).get(SESSION_COOKIE)?.value);
    return (
        <section aria-labelledby="switch-title">
            <h2 id="switch-title">The switch</h2>
            {problem && <p className="warning">{problem}</p>}
            {panel && (
                <>
                    <p>
                        Set to <strong>{MODE_LABELS[panel.mode]}</strong>. A ticket sent now goes to:{' '}
                        <strong>{SIDE_LABELS[panel.next]}</strong>.
                    </p>
                    {panel.mode === 'mini' && (panel.mini.state === 'offline' || panel.mini.state === 'not_ready') && (
                        <p className="warning">New tickets wait in line until the Mac mini can take them.</p>
                    )}
                    <p>
                        The Mac mini is {MINI_STATES[panel.mini.state]}.{' '}
                        {panel.mini.lastCheckIn
                            ? `It last checked in at ${when(panel.mini.lastCheckIn)}.`
                            : 'It has never checked in.'}
                    </p>
                    <table>
                        <thead>
                            <tr>
                                <th scope="col">Side</th>
                                <th scope="col">Model</th>
                                <th scope="col">In line</th>
                                <th scope="col">Tickets today</th>
                                <th scope="col">Spend today</th>
                            </tr>
                        </thead>
                        <tbody>
                            {SIDES.map((side) => {
                                const { inLine, tickets, costUsd, unpriced } = panel.sides[side];
                                return (
                                    <tr key={side}>
                                        <th scope="row">{SIDE_LABELS[side]}</th>
                                        <td>{panel.models[side].model}</td>
                                        <td>{inLine}</td>
                                        <td>{tickets}</td>
                                        <td>
                                            {unpriced > 0 && 'at least '}
                                            {cost(costUsd)}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    <p className="meta">Today starts at midnight UTC.</p>
                    {owner && <SwitchControls mode={panel.mode} models={panel.models} />}
                </>
            )}
        </section>
    );
}
