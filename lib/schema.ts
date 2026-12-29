// Checks a model's JSON answer against the schema it was asked to follow. Only the keywords below are
// checked, so a schema that uses any other is refused instead of being half checked.

export type JsonType = 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';

export interface JsonSchema {
    type?: JsonType | JsonType[];
    enum?: (string | number | boolean | null)[];
    properties?: Record<string, JsonSchema>;
    required?: string[];
    additionalProperties?: boolean;
    items?: JsonSchema;
    title?: string;
    description?: string;
}

export type Fit = { ok: true; value: unknown } | { ok: false; problem: string };

const KEYWORDS = new Set([
    'type',
    'enum',
    'properties',
    'required',
    'additionalProperties',
    'items',
    'title',
    'description',
]);

export function assertSupported(schema: JsonSchema): void {
    for (const keyword of Object.keys(schema)) {
        if (!KEYWORDS.has(keyword)) throw new Error(`The schema keyword "${keyword}" isn't checked here`);
    }
    if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
        throw new Error('additionalProperties can only be true or false');
    }
    Object.values(schema.properties ?? {}).forEach(assertSupported);
    if (schema.items) assertSupported(schema.items);
}

function isType(value: unknown, type: JsonType): boolean {
    switch (type) {
        case 'null':
            return value === null;
        case 'array':
            return Array.isArray(value);
        case 'object':
            return typeof value === 'object' && value !== null && !Array.isArray(value);
        case 'integer':
            return Number.isInteger(value);
        case 'number':
            return Number.isFinite(value);
        default:
            return typeof value === type;
    }
}

function fitsType(value: unknown, { type }: JsonSchema): boolean {
    return type === undefined || [type].flat().some((one) => isType(value, one));
}

function fitsEnum(value: unknown, schema: JsonSchema): boolean {
    return schema.enum === undefined || (schema.enum as unknown[]).includes(value);
}

// The value that comes back is the answer with "null" and "" made null where the schema allows null:
// a small model writes those for it. Problems name the place, never what the model wrote there.
export function fit(value: unknown, schema: JsonSchema, path = 'answer'): Fit {
    const saysWhatFits = schema.type !== undefined || schema.enum !== undefined;
    if ((value === 'null' || value === '') && saysWhatFits && fitsType(null, schema) && fitsEnum(null, schema)) {
        return { ok: true, value: null };
    }
    if (!fitsType(value, schema)) return { ok: false, problem: `${path} has the wrong type` };
    if (!fitsEnum(value, schema)) return { ok: false, problem: `${path} is not one of the allowed values` };

    if (Array.isArray(value)) {
        const { items } = schema;
        if (!items) return { ok: true, value };
        const out: unknown[] = [];
        for (const [index, item] of value.entries()) {
            const result = fit(item, items, `${path}[${index}]`);
            if (!result.ok) return result;
            out.push(result.value);
        }
        return { ok: true, value: out };
    }

    if (typeof value === 'object' && value !== null) {
        const properties = schema.properties ?? {};
        for (const name of schema.required ?? []) {
            if (!Object.hasOwn(value, name)) return { ok: false, problem: `${path}.${name} is missing` };
        }
        const out: [string, unknown][] = [];
        for (const [name, item] of Object.entries(value)) {
            if (Object.hasOwn(properties, name)) {
                const result = fit(item, properties[name], `${path}.${name}`);
                if (!result.ok) return result;
                out.push([name, result.value]);
            } else if (schema.additionalProperties === false) {
                return { ok: false, problem: `${path} has a property the schema doesn't allow` };
            } else {
                out.push([name, item]);
            }
        }
        return { ok: true, value: Object.fromEntries(out) };
    }

    return { ok: true, value };
}
