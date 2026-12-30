'use client';

import { useRef, useState } from 'react';
import { LIMITS } from '@/lib/limits.ts';
import * as progress from '@/lib/progress.ts';
import type { TicketView } from '@/lib/progress.ts';

// The proposed action, why the policy allows it and the draft reply, to approve, edit or decline.
// `onSettled` is called when the ticket is no longer waiting, so that the page asks where it stands.
export default function Decision({ id, view, onSettled }: { id: string; view: TicketView; onSettled: () => void }) {
    // The reply as it is being rewritten, or null while the draft is kept
    const [edit, setEdit] = useState<string | null>(null);
    const [sending, setSending] = useState(false);
    const [problem, setProblem] = useState('');
    // Set before the next draw, so that a double click sends once
    const busy = useRef(false);

    async function send(decision: 'approve' | 'decline') {
        if (busy.current) return;
        busy.current = true;
        setSending(true);
        setProblem('');
        try {
            const response = await fetch(`/api/tickets/${id}/decision`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ decision, reply: decision === 'approve' ? (edit ?? undefined) : undefined }),
            });
            // Taken, or someone else's was first: either way the buttons stay off until the page has asked
            if (response.ok || response.status === 409) {
                if (!response.ok) setProblem((await response.json()).error);
                return onSettled();
            }
            setProblem((await response.json()).error);
        } catch {
            setProblem("Your decision couldn't be sent. Please try again.");
        }
        busy.current = false;
        setSending(false);
    }

    return (
        <section className="result" aria-labelledby="approval">
            <h2 id="approval">Waiting for approval</h2>
            {view.proposal && (
                <>
                    <p className="panel proposal">{progress.proposalLine(view.proposal)}</p>
                    <p>
                        <span className="muted">The policy: </span>
                        {view.proposal.reason}
                    </p>
                </>
            )}
            {edit === null ? (
                <>
                    <h3>Draft reply</h3>
                    <p className="panel said" lang={progress.replyLang(view)}>
                        {view.reply}
                    </p>
                    <p className="notice">
                        This draft is from before the approval. If you approve it as it is, the reply that is sent says
                        what was done instead.
                    </p>
                </>
            ) : (
                <>
                    <h3>
                        <label htmlFor="reply">Your reply</label>
                    </h3>
                    <div className="composer reply">
                        <textarea
                            id="reply"
                            lang={progress.replyLang(view)}
                            rows={8}
                            maxLength={LIMITS.replyCharacters}
                            value={edit}
                            onChange={(event) => setEdit(event.target.value)}
                            aria-describedby="reply-hint"
                            autoFocus
                        />
                    </div>
                    <p id="reply-hint" className="notice">
                        Your words are sent as you write them, with a line under them that says what was done. Take out
                        anything about waiting for approval.
                    </p>
                </>
            )}
            <p role="alert" className="warning">
                {problem}
            </p>
            <div className="choices">
                <button type="button" className="send" aria-disabled={sending} onClick={() => send('approve')}>
                    {edit === null ? 'Approve' : 'Approve with this reply'}
                </button>
                <button
                    type="button"
                    aria-disabled={sending}
                    onClick={() => {
                        setEdit(edit === null ? (view.reply ?? '') : null);
                        setProblem('');
                    }}
                >
                    {edit === null ? 'Edit the reply' : 'Keep the draft'}
                </button>
                <button type="button" aria-disabled={sending} onClick={() => send('decline')}>
                    Decline
                </button>
            </div>
        </section>
    );
}
