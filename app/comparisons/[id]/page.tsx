import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { findComparison } from '@/lib/compare.ts';
import { logError, needsSetup, openDemo } from '@/lib/demo.ts';
import { SESSION_COOKIE } from '@/lib/session.ts';
import { NOT_SET_UP } from '@/lib/setup.ts';
import { VISITOR_COOKIE } from '@/lib/visitor.ts';
import Comparison from './comparison';

export const metadata: Metadata = { title: 'Comparison' };

async function read(cookie: string | undefined, id: string, session: string | undefined) {
    try {
        const demo = openDemo();
        if (!demo) return { problem: NOT_SET_UP };
        return { found: await findComparison(demo, cookie, id, session) };
    } catch (error) {
        logError('A comparison could not be read', error);
        const problem = needsSetup(error)
            ? NOT_SET_UP
            : "The comparison can't be read right now. Please try again.";
        return { problem };
    }
}

export default async function ComparisonPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = await params;
    const jar = await cookies();
    const { found, problem } = await read(jar.get(VISITOR_COOKIE)?.value, id, jar.get(SESSION_COOKIE)?.value);
    if (!problem && !found) notFound();
    return (
        <main className="wrap">
            <p className="back">
                <Link href="/comparisons">All comparisons</Link>
            </p>
            <div className="intro">
                <h1>Cloud and Mac mini</h1>
                <p>The same ticket, run on both sides.</p>
            </div>
            {found ? (
                <Comparison
                    id={id}
                    initial={found.view}
                    mayDecide={found.mayDecide}
                    owner={found.owner}
                    saved={found.saved}
                />
            ) : (
                <p className="message warning">{problem}</p>
            )}
        </main>
    );
}
