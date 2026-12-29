import { cookies } from 'next/headers';
import Link from 'next/link';
import { readAuthConfig } from '@/lib/auth.ts';
import { readSession, SESSION_COOKIE } from '@/lib/session.ts';

// The owner's sign-in, or their tickets and sign-out. Nothing when sign-in is not set up.
export default async function OwnerMenu() {
    // Asked first, so that the settings are read for each request, not when the site is built
    const session = (await cookies()).get(SESSION_COOKIE)?.value;
    const config = readAuthConfig(process.env);
    if (!config) return null;
    const owner = readSession(session, config);
    return (
        <nav aria-label="Owner">
            {owner ? (
                <>
                    <Link href="/tickets">All tickets</Link>
                    <span className="muted">Signed in as {owner.login}</span>
                    {/* A plain form, as signing out is a POST */}
                    <form method="post" action="/auth/signout">
                        <button type="submit">Sign out</button>
                    </form>
                </>
            ) : (
                // Not `Link`, which would fetch the route ahead of time
                <a href="/auth/github">Owner sign-in</a>
            )}
        </nav>
    );
}
