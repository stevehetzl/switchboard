import type { Metadata } from 'next';
import Link from 'next/link';
import { listComparisons } from '@/lib/compare.ts';
import { logError, needsSetup, openDemo } from '@/lib/demo.ts';
import { when } from '@/lib/progress.ts';
import { NOT_SET_UP } from '@/lib/setup.ts';
import { start } from '../start';

export const metadata: Metadata = { title: 'Comparisons' };

async function read(page: number) {
    try {
        const demo = openDemo();
        if (!demo) return { problem: NOT_SET_UP };
        return { listed: await listComparisons(demo, page) };
    } catch (error) {
        logError('The comparisons could not be read', error);
        const problem = needsSetup(error)
            ? NOT_SET_UP
            : "The comparisons can't be read right now. Please try again.";
        return { problem };
    }
}

// The saved comparisons, for everyone
export default async function ComparisonsPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
    // Waited for first, so that the list is read for each request, not when the site is built
    const { page } = await searchParams;
    const { listed, problem } = await read(Number(page ?? 1));
    return (
        <main className="wrap">
            <p className="back">
                <Link href="/">Send a ticket</Link>
            </p>
            <div className="intro">
                <h1>Comparisons</h1>
                <p>The same ticket, run in the cloud and on the Mac mini, side by side.</p>
            </div>
            {problem && <p className="message warning">{problem}</p>}
            {listed && (
                <>
                    {listed.comparisons.length === 0 && <p className="muted">There are no saved comparisons here.</p>}
                    <ul className="tickets">
                        {listed.comparisons.map((comparison) => (
                            <li key={comparison.id}>
                                <Link href={`/comparisons/${comparison.id}`} lang={comparison.language}>
                                    {start(comparison.text)}
                                </Link>
                                <p className="meta">{when(comparison.createdAt)}</p>
                            </li>
                        ))}
                    </ul>
                    <p className="pages">
                        {listed.page > 1 && <Link href={`/comparisons?page=${listed.page - 1}`}>Newer ones</Link>}
                        {listed.more && <Link href={`/comparisons?page=${listed.page + 1}`}>Older ones</Link>}
                    </p>
                </>
            )}
        </main>
    );
}
