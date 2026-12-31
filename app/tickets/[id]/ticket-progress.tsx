'use client';

import * as progress from '@/lib/progress.ts';
import type { TicketView } from '@/lib/progress.ts';
import { useProgress } from '../../use-progress';
import type { Asked } from '../../use-progress';
import { Log, RunPath, RunResult } from './run-view';

// How one run is asked about, here and on a comparison
export const TICKET_ASKED: Asked<TicketView> = {
    pace: ({ status, miniAway }) => (status === 'done' ? 'done' : status === 'waiting' || miniAway ? 'slow' : 'fast'),
    settled: ({ status }) => status === 'done' || status === 'waiting',
    // At first none of the steps, or all of them but not the reply when the ticket was already done or waiting
    unheard: (view) => (TICKET_ASKED.settled(view) ? { ...view, status: 'running' } : { ...view, steps: [] }),
    news: progress.news,
    missing: 'There is no such ticket any more.',
};

interface Props {
    id: string;
    initial: TicketView;
    // Only for what is shown: the server checks it again for every decision
    mayDecide: boolean;
}

export default function TicketProgress({ id, initial, mayDecide }: Props) {
    const { view, trouble, said, askAgain } = useProgress(`/api/tickets/${id}`, initial, TICKET_ASKED);
    return (
        <>
            <p className="panel said" lang={view.language}>
                {view.text}
            </p>
            <div className="columns ticket">
                <RunPath view={view} trouble={trouble} level={2} />
                <RunResult id={id} view={view} level={2} mayDecide={mayDecide} onSettled={askAgain} />
                <Log lines={said} />
            </div>
        </>
    );
}
