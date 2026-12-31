'use client';

// One run as it is drawn, on a ticket's page and next to another on a comparison's
import type { Side } from '@/lib/model.ts';
import * as progress from '@/lib/progress.ts';
import type { PathNode, TicketView } from '@/lib/progress.ts';
import Decision from './decision';

// The level of the headings: 2 on a ticket's page, 3 under a side's name
export type Level = 2 | 3;

const STATE_WORDS = { done: 'done', active: 'running', waiting: 'waiting', skipped: 'not needed' };

// A run that failed stopped before its end, so the steps it didn't get to may have been needed
function Node({ node: { name, state, step }, failed, level }: { node: PathNode; failed: boolean; level: Level }) {
    const Heading = level === 2 ? 'h3' : 'h4';
    const call = step?.call;
    return (
        <li className={name === 'handoff' ? `${state} branch` : state}>
            <Heading>
                {progress.STEP_LABELS[name]}{' '}
                <span className="state">{failed && state === 'skipped' ? 'not run' : STATE_WORDS[state]}</span>
            </Heading>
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

// Where the run stands, and its steps
export function RunPath({ view, trouble, level }: { view: TicketView; trouble?: string; level: Level }) {
    const Heading = `h${level}` as const;
    return (
        <div>
            <Heading>Path</Heading>
            <p className="muted">
                {view.status === 'done' && view.outcome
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
                    <Node key={index} node={node} failed={view.outcome === 'failed'} level={level} />
                ))}
            </ol>
        </div>
    );
}

interface Result {
    // The ticket's
    id: string;
    view: TicketView;
    level: Level;
    // Which run a decision is for, on a comparison
    side?: Side;
    // False for someone who is only shown the run
    mayDecide?: boolean;
    onSettled: () => void;
}

// The run's reply and totals, or what it waits for
export function RunResult({ id, view, level, side, mayDecide = true, onSettled }: Result) {
    const Heading = `h${level}` as const;
    if (view.status === 'waiting') {
        const props = { id, view, level, side, mayDecide, onSettled };
        return <Decision {...props} />;
    }
    if (view.status !== 'done') {
        return (
            <div className="result">
                <Heading>Reply</Heading>
                <p className="notice">It shows here once the agent is done.</p>
            </div>
        );
    }
    // What became of the proposal
    const decided = view.steps.find((step) => step.name === 'change');
    return (
        <div className="result">
            <Heading>Reply</Heading>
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
    );
}

// What is read out to a screen reader as it happens
export function Log({ lines }: { lines: progress.Line[] }) {
    return (
        <ul role="log" aria-label="Progress" className="sr-only">
            {lines.map(({ text, reply, lang }, index) => (
                <li key={index}>
                    {text}
                    {reply !== undefined && <span lang={lang}> {reply}</span>}
                </li>
            ))}
        </ul>
    );
}
