'use client';

import { useEffect, useRef, useState } from 'react';
import * as progress from '@/lib/progress.ts';
import type { PathNode, TicketView } from '@/lib/progress.ts';
import Decision from './decision';

const ASK_MS = 1000;
// While a ticket waits for approval, which the owner may give from elsewhere, or for the Mac mini
const WAITING_ASK_MS = 10_000;
const STATE_WORDS = { done: 'done', active: 'running', waiting: 'waiting', skipped: 'not needed' };

// A run that failed stopped before its end, so the steps it didn't get to may have been needed
function Node({ node: { name, state, step }, failed }: { node: PathNode; failed: boolean }) {
    const call = step?.call;
    return (
        <li className={name === 'handoff' ? `${state} branch` : state}>
            <h3>
                {progress.STEP_LABELS[name]}{' '}
                <span className="state">{failed && state === 'skipped' ? 'not run' : STATE_WORDS[state]}</span>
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
    const [said, setSaid] = useState<progress.Line[]>([]);

    // Goes up after a decision, to ask again at once
    const [round, setRound] = useState(0);
    // What the screen reader has heard of: at first none of the steps, or all of them but not the reply
    // when the ticket was already done or waiting
    const told = useRef<TicketView>(
        initial.status === 'done' || initial.status === 'waiting'
            ? { ...initial, status: 'running' }
            : { ...initial, steps: [] },
    );

    useEffect(() => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        const tell = (next: TicketView) => {
            const lines = progress.news(told.current, next);
            told.current = next;
            if (lines.length > 0) setSaid((before) => [...before, ...lines]);
        };
        const askLater = (status: TicketView['status'], slowly = status === 'waiting') => {
            if (status !== 'done') timer = setTimeout(ask, slowly ? WAITING_ASK_MS : ASK_MS);
        };

        async function ask() {
            let status: TicketView['status'] = 'running';
            let slowly = false;
            try {
                const response = await fetch(`/api/tickets/${id}`, { cache: 'no-store', signal: controller.signal });
                if (response.status === 404) return setTrouble('There is no such ticket any more.');
                if (!response.ok) throw new Error();
                const next = (await response.json()) as TicketView;
                setView(next);
                setTrouble('');
                tell(next);
                status = next.status;
                slowly = status === 'waiting' || next.miniAway !== null;
            } catch {
                if (controller.signal.aborted) return;
                setTrouble("Can't get the progress right now. Trying again.");
            }
            askLater(status, slowly);
        }

        function first() {
            if (round > 0 || (initial.status !== 'done' && initial.status !== 'waiting')) return void ask();
            tell(initial);
            askLater(initial.status);
        }

        // A moment first, so that the page is read before what is added to it
        timer = setTimeout(first, round > 0 ? 0 : ASK_MS / 2);
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [id, initial, round]);

    const done = view.status === 'done';
    // What became of the proposal
    const decided = view.steps.find((step) => step.name === 'change');
    return (
        <>
            <p className="panel said" lang={view.language}>
                {view.text}
            </p>
            <div className="columns ticket">
                <div>
                    <h2>Path</h2>
                    <p className="muted">
                        {done && view.outcome
                            ? progress.OUTCOME_LABELS[view.outcome]
                            : view.status === 'waiting'
                              ? progress.OUTCOME_LABELS.needs_approval
                              : view.status === 'queued'
                                ? 'Waiting to start…'
                                : view.miniAway
                                  ? 'Waiting for the Mac mini…'
                                  : 'Working on it…'}
                    </p>
                    <p role="status" className="warning">
                        {trouble}
                    </p>
                    <p role="status" className="warning">
                        {view.miniAway && progress.MINI_AWAY_LABELS[view.miniAway]}
                    </p>
                    <ol className="path">
                        {progress.pathOf(view).map((node, index) => (
                            <Node key={index} node={node} failed={view.outcome === 'failed'} />
                        ))}
                    </ol>
                </div>
                {view.status === 'waiting' && <Decision id={id} view={view} onSettled={() => setRound((n) => n + 1)} />}
                {!done && view.status !== 'waiting' && (
                    <div className="result">
                        <h2>Reply</h2>
                        <p className="notice">It shows here once the agent is done.</p>
                    </div>
                )}
                {done && (
                    <div className="result">
                        <h2>Reply</h2>
                        <p className="panel said" lang={progress.replyLang(view)}>
                            {view.reply}
                        </p>
                        {decided && <p>{decided.result}</p>}
                        {view.outcome === 'needs_approval' && (
                            <p>This ticket ran before approvals could be given. Nothing was changed.</p>
                        )}
                        <dl className="totals">
                            <div>
                                <dt>Ran on</dt>
                                <dd>{progress.SIDE_LABELS[view.side]}</dd>
                            </div>
                            <div>
                                <dt>Total time</dt>
                                <dd>{view.totalMs === null ? 'not known' : progress.duration(view.totalMs)}</dd>
                            </div>
                            <div>
                                <dt>Total cost</dt>
                                <dd>{progress.cost(view.costUsd)}</dd>
                            </div>
                            <div>
                                <dt>Tokens</dt>
                                <dd>{progress.tokens(view.tokensIn, view.tokensOut)}</dd>
                            </div>
                        </dl>
                    </div>
                )}
                <ul role="log" aria-label="Progress" className="sr-only">
                    {said.map(({ text, reply, lang }, index) => (
                        <li key={index}>
                            {text}
                            {reply !== undefined && <span lang={lang}> {reply}</span>}
                        </li>
                    ))}
                </ul>
            </div>
        </>
    );
}
