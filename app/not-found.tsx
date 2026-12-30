import Link from 'next/link';

export default function NotFound() {
    return (
        <main className="wrap">
            <div className="intro">
                <h1>Not found</h1>
                <p>There is no such page, or the ticket is not yours to see.</p>
                <p>
                    <Link href="/">Send a ticket</Link>
                </p>
            </div>
        </main>
    );
}
