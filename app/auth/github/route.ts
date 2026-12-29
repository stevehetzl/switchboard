import { readAuthConfig, startSignIn } from '@/lib/auth.ts';

// The settings are read for each request, not when the site is built
export const dynamic = 'force-dynamic';

export function GET(): Response {
    return startSignIn(readAuthConfig(process.env));
}
