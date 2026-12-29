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

interface SavedSide {
    model?: string;
    models: string[];
}

// The switch as it is stored: only what the owner set, so that the defaults still apply to the rest
export interface Saved {
    mode?: Mode;
    cloud: SavedSide;
    mini: SavedSide;
}

function readSaved(stored: unknown): Saved {
    const saved = record(stored);
    const savedSide = (side: Side): SavedSide => {
        const { model, models } = record(saved[side]);
        return {
            model: typeof model === 'string' && model ? model : undefined,
            models: Array.isArray(models) ? models.filter((name): name is string => typeof name === 'string') : [],
        };
    };
    return { mode: isMode(saved.mode) ? saved.mode : undefined, cloud: savedSide('cloud'), mini: savedSide('mini') };
}

// The stored switch, with `defaults` for the model of a side where the owner has picked none
export function readSettings(stored: unknown, defaults: Record<Side, string>): Settings {
    const saved = readSaved(stored);
    const sideModels = (side: Side): SideModels => {
        const { model = defaults[side], models } = saved[side];
        return { model, models: models.includes(model) ? models : [model, ...models] };
    };
    return { mode: saved.mode ?? 'cloud', cloud: sideModels('cloud'), mini: sideModels('mini') };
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

export type Applied = { saved: Saved } | { status: 400 | 409; error: string };

// What to store after a change. The change comes from a request, so it can be anything.
export function applyChange(stored: unknown, defaults: Record<Side, string>, change: unknown): Applied {
    const saved = readSaved(stored);
    const { action, mode, side, model } = record(change);
    const unknown = { status: 400 as const, error: SWITCH_MESSAGES.change };
    if (action === 'mode') return isMode(mode) ? { saved: { ...saved, mode } } : unknown;
    if ((side !== 'cloud' && side !== 'mini') || typeof model !== 'string') return unknown;

    const name = model.trim();
    // The side as the owner sees it, with the default
    const shown = readSettings(stored, defaults)[side];
    const listed = shown.models.includes(name);
    const changed = (next: Partial<SavedSide>) => ({ saved: { ...saved, [side]: { ...saved[side], ...next } } });
    switch (action) {
        case 'add':
            if (!isModelName(side, name)) return { status: 400, error: SWITCH_MESSAGES.name[side] };
            if (listed) return { saved };
            if (shown.models.length >= MAX_MODELS) return { status: 409, error: SWITCH_MESSAGES.full };
            return changed({ models: [...saved[side].models, name] });
        case 'choose':
            // With the list as it is shown, so that the model in use until now stays on it
            return listed
                ? changed({ model: name, models: shown.models })
                : { status: 409, error: SWITCH_MESSAGES.unlisted };
        case 'remove':
            if (name === shown.model) return { status: 409, error: SWITCH_MESSAGES.chosen };
            return changed({ models: saved[side].models.filter((one) => one !== name) });
        default:
            return unknown;
    }
}
