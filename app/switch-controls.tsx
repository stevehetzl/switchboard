'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import type { FormEvent } from 'react';
import type { Side } from '@/lib/model.ts';
import type { Panel } from '@/lib/panel.ts';
import { cost, SIDE_LABELS, when } from '@/lib/progress.ts';
import { SIDES } from '@/lib/switch.ts';
import type { SwitchChange } from '@/lib/switch.ts';

const NOT_CHANGED = 'The switch was not changed. Check your connection and try again.';

const MINI_STATES: Record<Panel['mini']['state'], string> = {
    offline: 'Offline',
    not_ready: 'Online, but not ready',
    busy: 'Online and busy',
    free: 'Online and ready',
};

// The two sides, to click on, and the models of each. Everyone sees them, but they work only for the owner.
// After a change the page is read again, so that it shows what was saved.
export default function SwitchControls({ panel, owner }: { panel: Panel; owner: boolean }) {
    const { mode, models, mini } = panel;
    const router = useRouter();
    // Shown by the control that failed: the switch, or one side's models
    const [error, setError] = useState<{ at: 'mode' | Side; text: string }>();
    const [sending, setSending] = useState(false);
    const [refreshing, startRefresh] = useTransition();
    const [names, setNames] = useState<Record<Side, string>>({ cloud: '', mini: '' });
    const busy = sending || refreshing;

    async function send(change: SwitchChange): Promise<boolean> {
        if (busy || !owner) return false;
        const at = change.action === 'mode' ? 'mode' : change.side;
        setSending(true);
        setError(undefined);
        let saved = false;
        try {
            const response = await fetch('/api/switch', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(change),
            });
            saved = response.ok;
            if (saved) startRefresh(() => router.refresh());
            else setError({ at, text: ((await response.json()) as { error?: string }).error ?? NOT_CHANGED });
        } catch {
            setError({ at, text: NOT_CHANGED });
        }
        setSending(false);
        return saved;
    }

    async function add(event: FormEvent, side: Side) {
        event.preventDefault();
        if (await send({ action: 'add', side, model: names[side] })) setNames((now) => ({ ...now, [side]: '' }));
    }

    const modelsLocked = owner ? undefined : 'models-locked';

    // Never `disabled`: while a change is sent that would take the focus away, and a visitor's keyboard has
    // to get to a control for the reason to show
    return (
        <>
            <div className={owner ? undefined : 'locked'}>
                <ul className="sides">
                    {SIDES.map((side) => (
                        <li key={side} className={mode === side ? 'side on' : 'side'}>
                            <h2>
                                {/* It covers the whole box */}
                                <button
                                    type="button"
                                    aria-pressed={mode === side}
                                    aria-disabled={!owner || busy}
                                    aria-describedby={owner ? undefined : 'sides-locked'}
                                    onClick={() => mode !== side && send({ action: 'mode', mode: side })}
                                >
                                    {SIDE_LABELS[side]}
                                </button>{' '}
                                {mode === side && <span>Next ticket goes here</span>}
                            </h2>
                            <SideFacts side={side} panel={panel} />
                        </li>
                    ))}
                </ul>
                {!owner && <Locked id="sides-locked" />}
            </div>
            <p role="alert" className="warning">
                {error?.at === 'mode' && error.text}
            </p>
            {mode === 'mini' && (mini.state === 'offline' || mini.state === 'not_ready') && (
                <p className="warning">New tickets wait in line until the Mac mini can take them.</p>
            )}
            <div className={owner ? 'models' : 'models locked'}>
                {SIDES.map((side) => (
                    <form key={side} onSubmit={(event) => add(event, side)}>
                        <h2>{SIDE_LABELS[side]} models</h2>
                        <ul>
                            {models[side].models.map((model) => (
                                <li key={model}>
                                    <span>{model}</span>
                                    {model === models[side].model ? (
                                        <span className="meta">in use</span>
                                    ) : (
                                        <>
                                            <button
                                                type="button"
                                                aria-disabled={!owner || busy}
                                                aria-describedby={modelsLocked}
                                                aria-label={`Use ${model}`}
                                                onClick={() => send({ action: 'choose', side, model })}
                                            >
                                                Use
                                            </button>
                                            <button
                                                type="button"
                                                aria-disabled={!owner || busy}
                                                aria-describedby={modelsLocked}
                                                aria-label={`Remove ${model}`}
                                                onClick={() => send({ action: 'remove', side, model })}
                                            >
                                                Remove
                                            </button>
                                        </>
                                    )}
                                </li>
                            ))}
                        </ul>
                        <p className="add">
                            <input
                                aria-label={`Model to add for ${SIDE_LABELS[side]}`}
                                placeholder={side === 'cloud' ? 'maker/model' : 'model:tag'}
                                autoCapitalize="none"
                                autoComplete="off"
                                spellCheck={false}
                                readOnly={!owner}
                                aria-disabled={!owner}
                                aria-describedby={modelsLocked}
                                value={names[side]}
                                onChange={(event) => setNames((now) => ({ ...now, [side]: event.target.value }))}
                            />
                            <button type="submit" aria-disabled={!owner || busy} aria-describedby={modelsLocked}>
                                Add
                            </button>
                        </p>
                        <p role="alert" className="warning">
                            {error?.at === side && error.text}
                        </p>
                    </form>
                ))}
                {!owner && <Locked id="models-locked" />}
            </div>
        </>
    );
}

// Shown over a part that is disabled, while the pointer or the focus is on it
function Locked({ id }: { id: string }) {
    return (
        <p role="tooltip" id={id} className="tooltip">
            Only the site&rsquo;s owner can change this
        </p>
    );
}

function SideFacts({ side, panel: { models, mini, sides } }: { side: Side; panel: Panel }) {
    const { inLine, tickets, costUsd, unpriced } = sides[side];
    return (
        <>
            <p>{models[side].model}</p>
            {side === 'mini' && (
                <p>
                    {MINI_STATES[mini.state]}.
                    {mini.lastCheckIn && ` Last checked in at ${when(mini.lastCheckIn)}.`}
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
        </>
    );
}
