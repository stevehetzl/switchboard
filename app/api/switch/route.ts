// Takes the owner's change to the switch: where new tickets run, and the models
import { after, NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { logError, needsSetup, openDemo } from '@/lib/demo.ts';
import { changeSwitch } from '@/lib/panel.ts';
import { SESSION_COOKIE } from '@/lib/session.ts';
import { NOT_SET_UP } from '@/lib/setup.ts';

const refuse = (status: number, error: string) => NextResponse.json({ error }, { status });

export async function POST(request: NextRequest) {
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
        return refuse(415, 'Send the change as JSON.');
    }
    try {
        const demo = openDemo();
        if (!demo) return refuse(503, NOT_SET_UP);
        const changed = await changeSwitch(demo, {
            headers: request.headers,
            session: request.cookies.get(SESSION_COOKIE)?.value,
            change: await request.json().catch(() => null),
        });
        if (changed.status !== 200) return refuse(changed.status, changed.error);
        // The mini's worker may have to have another model ready
        after(() => demo.mini?.ring());
        return NextResponse.json({});
    } catch (error) {
        logError('The switch could not be changed', error);
        if (needsSetup(error)) return refuse(503, NOT_SET_UP);
        return refuse(500, 'Something went wrong, and the switch was not changed. Please try again.');
    }
}
