'use client';

import { useEffect, useRef, useState } from 'react';
import type * as progress from '@/lib/progress.ts';

const ASK_MS = 1000;
// While a run waits for approval, which may be given from elsewhere, or for the Mac mini
const WAITING_ASK_MS = 10_000;

// How a page that shows runs is asked about. Each function has to be the same from one draw to the next.
export interface Asked<T> {
    // How soon to ask again: not at all once everything is done, and slowly while nothing is being worked on
    pace: (view: T) => 'done' | 'slow' | 'fast';
    // Nothing is left to happen without a person
    settled: (view: T) => boolean;
    // What the screen reader has heard of when the page is opened
    unheard: (view: T) => T;
    news: (before: T, after: T) => progress.Line[];
    // Said when there is no such thing any more
    missing: string;
}

// Asks `url` where things stand until they are done. `said` is what has been read out: lines are added, so
// that none cuts off another. `askAgain` asks at once, as after a decision.
export function useProgress<T>(url: string, initial: T, asked: Asked<T>) {
    const [view, setView] = useState(initial);
    const [trouble, setTrouble] = useState('');
    const [said, setSaid] = useState<progress.Line[]>([]);
    const [round, setRound] = useState(0);
    const told = useRef<T>(asked.unheard(initial));

    useEffect(() => {
        const { pace, settled, news, missing } = asked;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        const tell = (next: T) => {
            const lines = news(told.current, next);
            told.current = next;
            if (lines.length > 0) setSaid((before) => [...before, ...lines]);
        };
        const askLater = (how: ReturnType<typeof pace>) => {
            if (how !== 'done') timer = setTimeout(ask, how === 'slow' ? WAITING_ASK_MS : ASK_MS);
        };

        async function ask() {
            let how: ReturnType<typeof pace> = 'fast';
            try {
                const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
                if (response.status === 404) return setTrouble(missing);
                if (!response.ok) throw new Error();
                const next = (await response.json()) as T;
                setView(next);
                setTrouble('');
                tell(next);
                how = pace(next);
            } catch {
                if (controller.signal.aborted) return;
                setTrouble("Can't get the progress right now. Trying again.");
            }
            askLater(how);
        }

        function first() {
            if (round > 0 || !settled(initial)) return void ask();
            tell(initial);
            askLater(pace(initial));
        }

        // A moment first, so that the page is read before what is added to it
        timer = setTimeout(first, round > 0 ? 0 : ASK_MS / 2);
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [url, initial, asked, round]);

    return { view, trouble, said, askAgain: () => setRound((n) => n + 1) };
}
