import { cookies } from 'next/headers';
import { logError, needsSetup, openDemo } from '@/lib/demo.ts';
import type { Side } from '@/lib/model.ts';
import { readPanel } from '@/lib/panel.ts';
import type { Panel } from '@/lib/panel.ts';
import { cost, SIDE_LABELS, when } from '@/lib/progress.ts';
import { SESSION_COOKIE } from '@/lib/session.ts';
import { NOT_SET_UP } from '@/lib/setup.ts';
import { MODE_LABELS, SIDES } from '@/lib/switch.ts';
import { isOwner } from '@/lib/tickets.ts';
import SwitchControls from './switch-controls';

const MINI_STATES: Record<Panel['mini']['state'], string> = {
    offline: 'Offline',
    not_ready: 'Online, but not ready',
    busy: 'Online and busy',
    free: 'Online and ready',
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
            <h2 id="switch-title">Where it runs</h2>
            <p className="notice">
                The same agent runs on a cloud model or on a Mac mini at the owner&rsquo;s home. Only the owner can flip
                the switch; your ticket goes to the side that is lit.
            </p>
            {problem && <p className="warning">{problem}</p>}
            {panel && (
                <>
                    <ul className="sides">
                        {SIDES.map((side) => (
                            <SideCard key={side} side={side} panel={panel} />
                        ))}
                    </ul>
                    {panel.mode === 'mini' && (panel.mini.state === 'offline' || panel.mini.state === 'not_ready') && (
                        <p className="warning">New tickets wait in line until the Mac mini can take them.</p>
                    )}
                    {owner && (
                        <>
                            <p className="notice">
                                Set to <strong>{MODE_LABELS[panel.mode]}</strong>. Today starts at midnight UTC.
                            </p>
                            <SwitchControls mode={panel.mode} models={panel.models} />
                        </>
                    )}
                </>
            )}
        </section>
    );
}

function SideCard({ side, panel }: { side: Side; panel: Panel }) {
    const { inLine, tickets, costUsd, unpriced } = panel.sides[side];
    const next = panel.next === side;
    return (
        <li className={next ? 'side on' : 'side'}>
            <h3>
                {SIDE_LABELS[side]} {next && <span>Next ticket goes here</span>}
            </h3>
            <p>{panel.models[side].model}</p>
            {side === 'mini' && (
                <p>
                    {MINI_STATES[panel.mini.state]}.
                    {panel.mini.lastCheckIn && ` Last checked in at ${when(panel.mini.lastCheckIn)}.`}
                </p>
            )}
            <dl>
                <div>
                    <dt>In line</dt>
                    <dd>{inLine}</dd>
                </div>
                <div>
                    <dt>Tickets today</dt>
                    <dd>{tickets}</dd>
                </div>
                <div>
                    <dt>Spend today</dt>
                    <dd>
                        {unpriced > 0 && 'at least '}
                        {cost(costUsd)}
                    </dd>
                </div>
            </dl>
        </li>
    );
}
