'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { Side } from '@/lib/model.ts';
import { SIDE_LABELS } from '@/lib/progress.ts';
import { MODE_LABELS, MODES, SIDES } from '@/lib/switch.ts';
import type { Mode, SideModels, SwitchChange } from '@/lib/switch.ts';

const NOT_CHANGED = 'The switch was not changed. Check your connection and try again.';

// The owner's controls, with the two sides (`children`) between the switch and the models. After a change the page is read again, so that it shows what was saved.
export default function SwitchControls({
    mode,
    models,
    children,
}: {
    mode: Mode;
    models: Record<Side, SideModels>;
    children: ReactNode;
}) {
    const router = useRouter();
    // Shown by the control that failed: the switch, or one side's models
    const [error, setError] = useState<{ at: 'mode' | Side; text: string }>();
    const [sending, setSending] = useState(false);
    const [refreshing, startRefresh] = useTransition();
    const [names, setNames] = useState<Record<Side, string>>({ cloud: '', mini: '' });
    const busy = sending || refreshing;

    async function send(change: SwitchChange): Promise<boolean> {
        if (busy) return false;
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

    // Buttons are not disabled while a change is sent, which would take the focus away
    return (
        <div className="controls">
            <fieldset className="positions">
                <legend className="sr-only">Run new tickets on</legend>
                {MODES.map((one) => (
                    <button
                        key={one}
                        type="button"
                        aria-pressed={mode === one}
                        aria-disabled={busy}
                        onClick={() => send({ action: 'mode', mode: one })}
                    >
                        {MODE_LABELS[one]}
                    </button>
                ))}
            </fieldset>
            <p role="alert" className="warning">
                {error?.at === 'mode' && error.text}
            </p>
            {children}
            <details>
                <summary>Change models</summary>
                {SIDES.map((side) => (
                    <form key={side} onSubmit={(event) => add(event, side)}>
                        <h3>{SIDE_LABELS[side]} models</h3>
                        <ul className="models">
                            {models[side].models.map((model) => (
                                <li key={model}>
                                    <span>{model}</span>
                                    {model === models[side].model ? (
                                        <span className="meta">in use</span>
                                    ) : (
                                        <>
                                            <button
                                                type="button"
                                                aria-disabled={busy}
                                                aria-label={`Use ${model}`}
                                                onClick={() => send({ action: 'choose', side, model })}
                                            >
                                                Use
                                            </button>
                                            <button
                                                type="button"
                                                aria-disabled={busy}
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
                                value={names[side]}
                                onChange={(event) => setNames((now) => ({ ...now, [side]: event.target.value }))}
                            />
                            <button type="submit" aria-disabled={busy}>
                                Add
                            </button>
                        </p>
                        <p role="alert" className="warning">
                            {error?.at === side && error.text}
                        </p>
                    </form>
                ))}
            </details>
        </div>
    );
}
