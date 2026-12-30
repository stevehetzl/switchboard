'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { LIMIT_MESSAGES, LIMITS } from '@/lib/limits.ts';

// The samples shown at first, one of each kind. A button shows the rest after them.
const SHOWN = ['refund-allowed', 'cancel-order', 'product-question'];

const NOT_SENT = 'Your ticket was not sent. Check your connection and try again.';

export default function TicketForm({
    ready,
    samples,
}: {
    ready: boolean;
    samples: { id: string; title: string; text: string }[];
}) {
    const router = useRouter();
    const [text, setText] = useState('');
    const [error, setError] = useState('');
    const [filled, setFilled] = useState('');
    const [sending, setSending] = useState(false);
    const [allSamples, setAllSamples] = useState(false);
    const length = text.trim().length;
    const shown = samples.filter(({ id }) => SHOWN.includes(id));
    const rest = samples.filter(({ id }) => !SHOWN.includes(id));

    async function send(event: FormEvent) {
        event.preventDefault();
        if (sending || !ready) return;
        if (!length) return setError(LIMIT_MESSAGES.empty);
        if (length > LIMITS.characters) return setError(LIMIT_MESSAGES.characters);
        setSending(true);
        setError('');
        try {
            const response = await fetch('/api/tickets', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text }),
            });
            const body = (await response.json()) as { id?: string; error?: string };
            if (response.ok && body.id) return router.push(`/tickets/${body.id}`);
            setError(body.error ?? NOT_SENT);
        } catch {
            setError(NOT_SENT);
        }
        setSending(false);
    }

    return (
        <form onSubmit={send} noValidate>
            <div className="composer">
                <label htmlFor="ticket" className="sr-only">
                    Your ticket
                </label>
                <textarea
                    id="ticket"
                    rows={4}
                    placeholder="Ask about an order, a refund, a cancellation or a product…"
                    value={text}
                    aria-describedby="ticket-notice ticket-count"
                    aria-invalid={length > LIMITS.characters}
                    onChange={(event) => {
                        setText(event.target.value);
                        setError('');
                        setFilled('');
                    }}
                />
                <div className="submit-row">
                    <p className="notice">
                        <span id="ticket-notice">
                            No email is sent and no money moves. Your ticket is stored and sent to an AI model, so leave
                            out personal details.
                        </span>{' '}
                        <span id="ticket-count" className={length > LIMITS.characters ? 'warning' : undefined}>
                            {length} of {LIMITS.characters} characters.
                        </span>
                    </p>
                    {/* Not disabled while sending, which would take the focus away */}
                    <button type="submit" className="send" disabled={!ready} aria-disabled={sending}>
                        {sending ? 'Sending…' : 'Send'}
                    </button>
                </div>
            </div>
            <p role="alert" className="warning">
                {error}
            </p>
            <fieldset className="samples">
                <legend>Or fill the box with a sample ticket</legend>
                {(allSamples ? [...shown, ...rest] : shown).map((sample) => (
                    <button
                        key={sample.id}
                        type="button"
                        lang={sample.id.startsWith('spanish') ? 'es' : undefined}
                        onClick={() => {
                            setText(sample.text);
                            setError('');
                            setFilled(`The ticket box now holds the sample "${sample.title}".`);
                        }}
                    >
                        {sample.title}
                    </button>
                ))}
                {rest.length > 0 && (
                    <button
                        type="button"
                        className="more"
                        aria-expanded={allSamples}
                        onClick={() => setAllSamples(!allSamples)}
                    >
                        {allSamples ? 'Show fewer' : `${rest.length} more`}
                    </button>
                )}
            </fieldset>
            <p role="status" className="sr-only">
                {filled}
            </p>
        </form>
    );
}
