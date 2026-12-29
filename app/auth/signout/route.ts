import { readAuthConfig, signOut } from '@/lib/auth.ts';

export function POST(request: Request): Response {
    return signOut(request, readAuthConfig(process.env));
}
