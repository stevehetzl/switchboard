'use client';

import { useState } from 'react';
import type { ComparisonView, Difference } from '@/lib/differences.ts';
import * as progress from '@/lib/progress.ts';
import { SIDES } from '@/lib/switch.ts';
import { Log, RunPath, RunResult } from '../../tickets/[id]/run-view';
import { TICKET_ASKED } from '../../tickets/[id]/ticket-progress';
import { useProgress } from '../../use-progress';
import type { Asked } from '../../use-progress';

const NOT_CHANGED = 'Nothing was changed. Check your connection and try again.';

// Both runs, each asked about as a ticket's is
const ASKED: Asked<ComparisonView> = {
    pace: ({ sides }) => {
        const paces = SIDES.map((side) => TICKET_ASKED.pace(sides[side]));
        if (paces.every((pace) => pace === 'done')) return 'done';
        return paces.includes('fast') ? 'fast' : 'slow';
    },
    settled: ({ sides }) => SIDES.every((side) => TICKET_ASKED.settled(sides[side])),
    unheard: (view) => ({
        ...view,
        sides: {
            cloud: { ...view.sides.cloud, ...TICKET_ASKED.unheard(view.sides.cloud) },
            mini: { ...view.sides.mini, ...TICKET_ASKED.unheard(view.sides.mini) },
        },
    }),
    news: (before, after) =>
        SIDES.flatMap((side) =>
            progress
                .news(before.sides[side], after.sides[side])
                .map((line) => ({ ...line, text: `${progress.SIDE_LABELS[side]}: ${line.text}` })),
        ),
    missing: "This comparison isn't here any more.",
};

interface Props {
    id: string;
    initial: ComparisonView;
    mayDecide: boolean;
    owner: boolean;
    saved: boolean;
}

export default function Comparison({ id, initial, mayDecide, owner, saved }: Props) {
    const { view, trouble, said, askAgain } = useProgress(`/api/comparisons/${id}`, initial, ASKED);
    return (
        <>
            <p className="panel said" lang={view.language}>
                {view.text}
            </p>
            {owner && <Saving id={id} initial={saved} />}
            <Differences rows={view.differences} />
            <p role="status" className="warning">
                {trouble}
            </p>
            <div className="compare">
                {SIDES.map((side) => (
                    <section key={side} aria-labelledby={side}>
                        <h2 id={side}>{progress.SIDE_LABELS[side]}</h2>
                        <p className="meta">{view.sides[side].model}</p>
                        <RunPath view={view.sides[side]} level={3} />
                        <RunResult
                            id={id}
                            view={view.sides[side]}
                            level={3}
                            side={side}
                            mayDecide={mayDecide}
                            onSettled={askAgain}
                        />
                    </section>
                ))}
            </div>
            <Log lines={said} />
        </>
    );
}

function Differences({ rows }: { rows: Difference[] }) {
    const same = rows.every(({ cloud, mini, differs }) => cloud !== null && mini !== null && !differs);
    return (
        <>
            <table className="differences">
                <caption>What differed</caption>
                <thead>
                    <tr>
                        <td />
                        {SIDES.map((side) => (
                            <th key={side} scope="col">
                                {progress.SIDE_LABELS[side]}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {rows.map((row) => (
                        <tr key={row.what} className={row.differs ? 'differs' : undefined}>
                            <th scope="row">
                                {row.what}
                                {row.differs && <span>differs</span>}
                            </th>
                            {SIDES.map((side) => (
                                <td key={side}>{row[side] ?? <span className="muted">not yet</span>}</td>
                            ))}
                        </tr>
                    ))}
                </tbody>
            </table>
            {same && <p className="notice">Nothing differed in these.</p>}
        </>
    );
}

// The owner saves the comparison for visitors, or takes it down
function Saving({ id, initial }: { id: string; initial: boolean }) {
    const [saved, setSaved] = useState(initial);
    const [sending, setSending] = useState(false);
    const [problem, setProblem] = useState('');

    async function change() {
        if (sending) return;
        setSending(true);
        setProblem('');
        try {
            const response = await fetch(`/api/comparisons/${id}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ saved: !saved }),
            });
            if (response.ok) setSaved(!saved);
            else setProblem(((await response.json()) as { error?: string }).error ?? NOT_CHANGED);
        } catch {
            setProblem(NOT_CHANGED);
        }
        setSending(false);
    }

    return (
        <>
            <div className="saving">
                <button type="button" aria-disabled={sending} onClick={change}>
                    {saved ? 'Take it down' : 'Save for visitors'}
                </button>
                <p role="status" className="notice">
                    {saved ? 'Saved: anyone can see this comparison.' : 'Only you can see this comparison.'}
                </p>
            </div>
            <p role="alert" className="warning">
                {problem}
            </p>
        </>
    );
}
