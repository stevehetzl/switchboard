import { finishSignIn, readAuthConfig } from '@/lib/auth.ts';

export function GET(request: Request): Promise<Response> {
    return finishSignIn(request, readAuthConfig(process.env));
}
