// What the web side does with the switch: show it to anyone, and change it for the owner.
import type { Side } from './model.ts';
import type { SideCount } from './store.ts';
import { applyChange, chooseSide, miniState, readSettings, SIDES, SWITCH_MESSAGES } from './switch.ts';
import type { MiniState, Mode, SideModels } from './switch.ts';
import { currentSwitch, isOwner } from './tickets.ts';
import type { Tickets } from './tickets.ts';
import { sameOrigin } from './visitor.ts';

export interface Panel {
    mode: Mode;
    // Where a ticket sent now would run
    next: Side;
    models: Record<Side, SideModels>;
    mini: { state: MiniState; lastCheckIn: Date | null };
    sides: Record<Side, Omit<SideCount, 'side'>>;
}

// A side that has no run today and none in line
const NOTHING = { inLine: 0, tickets: 0, costUsd: 0, unpriced: 0 };

export async function readPanel(web: Pick<Tickets, 'store' | 'models'>): Promise<Panel> {
    const [{ settings, checkIn, clock }, counts] = await Promise.all([currentSwitch(web), web.store.sidesToday()]);
    const countsOf = (side: Side) => {
        const { inLine, tickets, costUsd, unpriced } = counts.find((count) => count.side === side) ?? NOTHING;
        return { inLine, tickets, costUsd, unpriced };
    };
    return {
        mode: settings.mode,
        next: chooseSide(settings, checkIn, clock),
        models: { cloud: settings.cloud, mini: settings.mini },
        mini: { state: miniState(checkIn, clock), lastCheckIn: checkIn?.at ?? null },
        sides: Object.fromEntries(SIDES.map((side) => [side, countsOf(side)])) as Panel['sides'],
    };
}

export type Switched = { status: 200 } | { status: 400 | 403 | 409; error: string };

// `headers` are the request's, `session` the owner's cookie and `change` whatever the request held. Both
// the origin and the session are checked here, for every change.
export async function changeSwitch(
    tickets: Pick<Tickets, 'store' | 'models' | 'auth'>,
    { headers, session, change }: { headers: Headers; session?: string; change: unknown },
): Promise<Switched> {
    if (!sameOrigin(headers)) return { status: 403, error: SWITCH_MESSAGES.origin };
    if (!isOwner(tickets, session)) return { status: 403, error: SWITCH_MESSAGES.owner };
    let answer: Switched = { status: 200 };
    await tickets.store.updateSwitch((stored) => {
        const applied = applyChange(readSettings(stored, tickets.models), change);
        if ('settings' in applied) return applied.settings;
        answer = applied;
        return undefined;
    });
    return answer;
}
