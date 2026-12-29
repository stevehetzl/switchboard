// The switch: where a new ticket runs, and the model on each side. Pure, and it imports only types, so
// that the browser can use it too.
import type { Side } from './model.ts';
import type { Clock } from './shop.ts';

export const MODES = ['cloud', 'auto', 'mini'] as const;
export type Mode = (typeof MODES)[number];
export const MODE_LABELS: Record<Mode, string> = { cloud: 'Cloud', auto: 'Auto', mini: 'Mini' };

export const SIDES: readonly Side[] = ['cloud', 'mini'];

export interface SideModels {
    // The one that new tickets get, which is always on the list
    model: string;
    models: string[];
}

export interface Settings {
    mode: Mode;
    cloud: SideModels;
    mini: SideModels;
}

// What the mini's worker last said, and when, by the database's clock
export interface CheckIn {
    at: Date;
    ready: boolean;
    busy: boolean;
}

// How old a check-in may be for the mini to count as online. The worker has to check in more often than
// this, also while it works on a ticket.
export const ONLINE_SECONDS = 120;

export const MAX_MODELS = 20;
const MAX_NAME_CHARACTERS = 100;

export type MiniState = 'offline' | 'not_ready' | 'busy' | 'free';

export function miniState(checkIn: CheckIn | null, clock: Clock): MiniState {
    if (!checkIn || clock().getTime() - checkIn.at.getTime() > ONLINE_SECONDS * 1000) return 'offline';
    if (!checkIn.ready) return 'not_ready';
    return checkIn.busy ? 'busy' : 'free';
}

// Where a ticket sent now runs. Mini stays mini when it can't take the ticket, which then waits in line.
export function chooseSide({ mode }: Pick<Settings, 'mode'>, checkIn: CheckIn | null, clock: Clock): Side {
    if (mode !== 'auto') return mode;
    return miniState(checkIn, clock) === 'free' ? 'mini' : 'cloud';
}

// One part of a name: letters, digits, dots, dashes and underscores, starting with a letter or a digit
const PART = '[a-z0-9][a-z0-9._-]*';

const SHAPES: Record<Side, RegExp> = {
    // OpenRouter: maker/model, with an optional :variant
    cloud: new RegExp(`^${PART}/${PART}(:${PART})?$`, 'i'),
    // Ollama: model or namespace/model, with an optional :tag. Never with a host, which Ollama would
    // take as the address to get a model from.
    mini: new RegExp(`^(${PART}/)?${PART}(:${PART})?$`, 'i'),
};

export const isModelName = (side: Side, name: string) =>
    name.length <= MAX_NAME_CHARACTERS && SHAPES[side].test(name);

const record = (value: unknown) => (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
const isMode = (value: unknown): value is Mode => (MODES as readonly unknown[]).includes(value);

// The settings as they are stored, with `defaults` for the models of a side that has none saved
export function readSettings(stored: unknown, defaults: Record<Side, string>): Settings {
    const saved = record(stored);
    const sideModels = (side: Side): SideModels => {
        const { model, models } = record(saved[side]);
        const chosen = typeof model === 'string' && model ? model : defaults[side];
        const listed = Array.isArray(models) ? models.filter((name): name is string => typeof name === 'string') : [];
        return { model: chosen, models: listed.includes(chosen) ? listed : [chosen, ...listed] };
    };
    return { mode: isMode(saved.mode) ? saved.mode : 'cloud', cloud: sideModels('cloud'), mini: sideModels('mini') };
}

// A check-in as it is stored. Null when there is none. What it doesn't say counts against the mini.
export function readCheckIn(stored: unknown, at: Date | null): CheckIn | null {
    if (!at) return null;
    const { ready, busy } = record(stored);
    return { at, ready: ready === true, busy: busy !== false };
}

export const SWITCH_MESSAGES = {
    origin: 'The switch can only be changed from this site.',
    owner: 'Only the owner can change the switch.',
    change: 'That is not a change to the switch.',
    name: {
        cloud: 'A cloud model is named like maker/model, or maker/model:variant.',
        mini: 'A model on the mini is named like model, or model:tag.',
    },
    full: `The list takes at most ${MAX_MODELS} models. Remove one first.`,
    unlisted: 'That model is not on the list.',
    chosen: 'That model is in use. Choose another one first.',
};

export type SwitchChange =
    | { action: 'mode'; mode: Mode }
    | { action: 'choose' | 'add' | 'remove'; side: Side; model: string };

export type Applied = { settings: Settings } | { status: 400 | 409; error: string };

// The settings after a change. The change comes from a request, so it can be anything.
export function applyChange(settings: Settings, change: unknown): Applied {
    const { action, mode, side, model } = record(change);
    const unknown = { status: 400 as const, error: SWITCH_MESSAGES.change };
    if (action === 'mode') return isMode(mode) ? { settings: { ...settings, mode } } : unknown;
    if ((side !== 'cloud' && side !== 'mini') || typeof model !== 'string') return unknown;

    const name = model.trim();
    const { models } = settings[side];
    const listed = models.includes(name);
    const changed = (next: Partial<SideModels>) => ({
        settings: { ...settings, [side]: { ...settings[side], ...next } },
    });
    switch (action) {
        case 'add':
            if (!isModelName(side, name)) return { status: 400, error: SWITCH_MESSAGES.name[side] };
            if (listed) return { settings };
            if (models.length >= MAX_MODELS) return { status: 409, error: SWITCH_MESSAGES.full };
            return changed({ models: [...models, name] });
        case 'choose':
            return listed ? changed({ model: name }) : { status: 409, error: SWITCH_MESSAGES.unlisted };
        case 'remove':
            if (name === settings[side].model) return { status: 409, error: SWITCH_MESSAGES.chosen };
            return changed({ models: models.filter((one) => one !== name) });
        default:
            return unknown;
    }
}
