'use client';

import { useEffect, useState } from 'react';
import * as progress from '@/lib/progress.ts';
import type { PathNode, TicketView } from '@/lib/progress.ts';

const ASK_MS = 1000;
const STATE_WORDS = { done: 'done', active: 'running', waiting: 'waiting', skipped: 'not needed' };

function Node({ node: { name, state, step } }: { node: PathNode }) {
    const call = step?.call;
    return (
        <li className={name === 'handoff' ? `${state} branch` : state}>
            <h3>
                {progress.STEP_LABELS[name]} <span className="state">{STATE_WORDS[state]}</span>
            </h3>
            {step && (
                <>
                    <p>{step.result}</p>
                    <p className="meta">
                        {progress.duration(step.ms)}
                        {call
                            ? ` · ${progress.SIDE_LABELS[call.side]} ${call.model} · ` +
                              `${progress.tokens(call.tokensIn, call.tokensOut)} · ${progress.cost(call.costUsd)}`
                            : ' · no model'}
                    </p>
                </>
            )}
        </li>
    );
}

export default function TicketProgress({ id, initial }: { id: string; initial: TicketView }) {
    const [view, setView] = useState(initial);
    const [trouble, setTrouble] = useState('');
    // What has been read out. Lines are added, so that none cuts off another.
    const [said, setSaid] = useState<string[]>([]);

    useEffect(() => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        // What the screen reader has heard of: at first none of the steps, or all of them but not the
        // reply when the ticket was already done
        let told: TicketView =
            initial.status === 'done' ? { ...initial, status: 'running' } : { ...initial, steps: [] };
        const tell = (next: TicketView) => {
            const lines = progress.news(told, next);
            told = next;
            if (lines.length > 0) setSaid((before) => [...before, ...lines]);
        };

        async function ask() {
            try {
                const response = await fetch(`/api/tickets/${id}`, { cache: 'no-store', signal: controller.signal });
                if (response.status === 404) return setTrouble('There is no such ticket any more.');
                if (!response.ok) throw new Error();
                const next = (await response.json()) as TicketView;
                setView(next);
                setTrouble('');
                tell(next);
                if (next.status === 'done') return;
            } catch {
                if (controller.signal.aborted) return;
                setTrouble("Can't get the progress right now. Trying again.");
            }
            timer = setTimeout(ask, ASK_MS);
        }

        // A moment first, so that the page is read before what is added to it
        timer = setTimeout(() => (initial.status === 'done' ? tell(initial) : ask()), ASK_MS / 2);
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [id, initial]);

    const done = view.status === 'done';
    return (
        <>
            <p className="plain ticket">{view.text}</p>
            <h2>Path</h2>
            <p className="muted">
                {done && view.outcome
                    ? progress.OUTCOME_LABELS[view.outcome]
                    : view.status === 'queued'
                      ? 'Waiting to start…'
                      : 'Working on it…'}
            </p>
            <p role="status" className="warning">
                {trouble}
            </p>
            <ol className="path">
                {progress.pathOf(view).map((node, index) => (
                    <Node key={index} node={node} />
                ))}
            </ol>
            {done && (
                <>
                    <h2>Reply</h2>
                    <p className="plain reply">{view.reply}</p>
                    {view.proposal && <p className="notice">{progress.proposalLine(view.proposal)}</p>}
                    <dl>
                        <dt>Ran on</dt>
                        <dd>{progress.SIDE_LABELS[view.side]}</dd>
                        <dt>Total time</dt>
                        <dd>{view.totalMs === null ? 'not known' : progress.duration(view.totalMs)}</dd>
                        <dt>Total cost</dt>
                        <dd>{progress.cost(view.costUsd)}</dd>
                        <dt>Tokens</dt>
                        <dd>{progress.tokens(view.tokensIn, view.tokensOut)}</dd>
                    </dl>
                </>
            )}
            <ul role="log" aria-label="Progress" className="sr-only">
                {said.map((line, index) => (
                    <li key={index}>{line}</li>
                ))}
            </ul>
        </>
    );
}
