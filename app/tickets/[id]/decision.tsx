'use client';

import { useId, useRef, useState } from 'react';
import { LIMITS } from '@/lib/limits.ts';
import type { Side } from '@/lib/model.ts';
import * as progress from '@/lib/progress.ts';
import type { TicketView } from '@/lib/progress.ts';

interface Props {
    id: string;
    view: TicketView;
    level: 2 | 3;
    // Which run it is, on a comparison
    side?: Side;
    mayDecide: boolean;
    // Called when the run is no longer waiting, so that the page asks where it stands
    onSettled: () => void;
}

// The proposed action, why the policy allows it and the draft reply, to approve, edit or decline
export default function Decision({ id, view, level, side, mayDecide, onSettled }: Props) {
    // The reply as it is being rewritten, or null while the draft is kept
    const [edit, setEdit] = useState<string | null>(null);
    const [sending, setSending] = useState(false);
    const [problem, setProblem] = useState('');
    // Set before the next draw, so that a double click sends once
    const busy = useRef(false);
    // There can be two of these on a page
    const ids = useId();
    const Heading = `h${level}` as const;
    const Under = level === 2 ? 'h3' : 'h4';
    // Which side a button is for, where its words alone don't say
    const named = (words: string) => (side ? `${words}, ${progress.SIDE_LABELS[side]}` : undefined);

    async function send(decision: 'approve' | 'decline') {
        if (busy.current) return;
        busy.current = true;
        setSending(true);
        setProblem('');
        try {
            const response = await fetch(`/api/tickets/${id}/decision`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ decision, side, reply: decision === 'approve' ? (edit ?? undefined) : undefined }),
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
        <section className="result" aria-labelledby={`${ids}approval`}>
            <Heading id={`${ids}approval`}>Waiting for approval</Heading>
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
                    <Under>Draft reply</Under>
                    <p className="panel said" lang={progress.replyLang(view)}>
                        {view.reply}
                    </p>
                    {mayDecide && (
                        <p className="notice">
                            This draft is from before the approval. If you approve it as it is, the reply that is sent
                            says what was done instead.
                        </p>
                    )}
                </>
            ) : (
                <>
                    <Under>
                        <label htmlFor={`${ids}reply`}>Your reply</label>
                    </Under>
                    <div className="composer reply">
                        <textarea
                            id={`${ids}reply`}
                            lang={progress.replyLang(view)}
                            rows={8}
                            maxLength={LIMITS.replyCharacters}
                            value={edit}
                            onChange={(event) => setEdit(event.target.value)}
                            aria-describedby={`${ids}hint`}
                            autoFocus
                        />
                    </div>
                    <p id={`${ids}hint`} className="notice">
                        Your words are sent as you write them, with a line under them that says what was done. Take out
                        anything about waiting for approval.
                    </p>
                </>
            )}
            {mayDecide && (
                <>
                    <p role="alert" className="warning">
                        {problem}
                    </p>
                    <div className="choices">
                        <button
                            type="button"
                            className="send"
                            aria-disabled={sending}
                            aria-label={named(edit === null ? 'Approve' : 'Approve with this reply')}
                            onClick={() => send('approve')}
                        >
                            {edit === null ? 'Approve' : 'Approve with this reply'}
                        </button>
                        <button
                            type="button"
                            aria-disabled={sending}
                            aria-label={named(edit === null ? 'Edit the reply' : 'Keep the draft')}
                            onClick={() => {
                                setEdit(edit === null ? (view.reply ?? '') : null);
                                setProblem('');
                            }}
                        >
                            {edit === null ? 'Edit the reply' : 'Keep the draft'}
                        </button>
                        <button
                            type="button"
                            aria-disabled={sending}
                            aria-label={named('Decline')}
                            onClick={() => send('decline')}
                        >
                            Decline
                        </button>
                    </div>
                </>
            )}
        </section>
    );
}
