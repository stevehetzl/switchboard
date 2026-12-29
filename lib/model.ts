// One client for the models on both sides: OpenRouter for the cloud, Ollama for the mini. Both take
// OpenAI-style chat completion requests. Nothing here logs, and no error carries the key.
import { assertSupported, fit, type Fit, type JsonSchema } from './schema.ts';

export type Side = 'cloud' | 'mini';

export interface Message {
    role: 'system' | 'user' | 'assistant';
    content: string;
}

export interface ModelSettings {
    side: Side;
    baseUrl: string;
    apiKey?: string;
    model: string;
}

export interface ModelOptions extends ModelSettings {
    fetch: typeof fetch;
    timeoutMs?: number;
    retryDelayMs?: number;
}

export interface ModelRequest {
    messages: Message[];
    maxTokens: number;
    schema?: JsonSchema;
}

// What a call used, over every request it made, so a second try is counted too. A number is null when
// it isn't known: it wasn't reported, or a request that may have used some got no count back.
export interface Usage {
    tokensIn: number | null;
    tokensOut: number | null;
    costUsd: number | null;
}

export interface ModelResult<T> extends Usage {
    // The text, or with a schema the parsed and checked value
    answer: T;
    side: Side;
    model: string;
    ms: number;
}

export interface ModelClient {
    complete(request: ModelRequest & { schema?: undefined }): Promise<ModelResult<string>>;
    complete<T = unknown>(request: ModelRequest & { schema: JsonSchema }): Promise<ModelResult<T>>;
}

export type ModelErrorKind = 'timeout' | 'network' | 'http' | 'response' | 'answer';

export class ModelError extends Error {
    kind: ModelErrorKind;
    side: Side;
    status: number | undefined;
    // The model, and what the failed call used all the same. The client sets it.
    spent: (Usage & { model: string }) | undefined;

    constructor(kind: ModelErrorKind, side: Side, message: string, status?: number) {
        super(message);
        this.name = 'ModelError';
        this.kind = kind;
        this.side = side;
        this.status = status;
    }
}

// The mini may have to load the model before it answers
export const TIMEOUT_MS: Record<Side, number> = { cloud: 30_000, mini: 180_000 };

export function sideSettings(side: Side, env: Record<string, string | undefined>): ModelSettings {
    if (side === 'mini') {
        return {
            side,
            baseUrl: env.OLLAMA_URL || 'http://localhost:11434/v1',
            model: env.MINI_MODEL || 'qwen3.5:9b',
        };
    }
    const apiKey = env.OPENROUTER_API_KEY?.trim();
    if (!apiKey) throw new Error('OPENROUTER_API_KEY is not set');
    return {
        side,
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey,
        model: env.CLOUD_MODEL || 'qwen/qwen3.5-9b',
    };
}

// Thinking is off on both sides, but each takes its own field for it. OpenRouter also gets the rule
// on which providers may serve the request.
function sideFields(side: Side) {
    return side === 'cloud'
        ? { reasoning: { effort: 'none' }, provider: { data_collection: 'deny', require_parameters: true } }
        : { reasoning_effort: 'none' };
}

interface Failure {
    code?: unknown;
    message?: unknown;
}

interface Choice {
    message?: { content?: unknown };
    finish_reason?: unknown;
    error?: Failure;
}

interface Completion {
    choices?: Choice[];
    usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; cost?: unknown };
    error?: Failure;
}

// The codes of a connection that was never made, so the request reached no model
const NOT_CONNECTED: unknown[] = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'];
// A 4xx refuses a request before a model works on it. A 408 is a timeout, which may come after.
const refused = (status: number) => status >= 400 && status < 500 && status !== 408;

function parseJson(text: string): { value: unknown } | undefined {
    try {
        return { value: JSON.parse(text) };
    } catch {
        return undefined;
    }
}

function fitAnswer(content: unknown, schema: JsonSchema): Fit {
    const parsed = typeof content === 'string' ? parseJson(content) : undefined;
    return parsed ? fit(parsed.value, schema) : { ok: false, problem: 'the answer is not JSON' };
}

const reported = (value: unknown) => (typeof value === 'number' && value >= 0 ? value : null);
const add = (total: number | null, more: number | null) => (total === null || more === null ? null : total + more);

// Adds what one request used to the call's numbers. Without a count, what it used is not known.
type Count = (usage?: Completion['usage']) => void;

export function createModel(options: ModelOptions): ModelClient {
    const { side, model, fetch, retryDelayMs = 1000 } = options;
    const timeoutMs = options.timeoutMs ?? TIMEOUT_MS[side];
    const apiKey = options.apiKey?.trim();
    const url = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    function failure(kind: ModelErrorKind, problem: string, status?: number) {
        return new ModelError(kind, side, `The ${side} model ${model}: ${problem}`, status);
    }

    // What the other end says about an error could quote the key back
    function redact(text: string) {
        const without = apiKey ? text.replaceAll(apiKey, '[key]') : text;
        return without.replace(/sk-[\w-]+/g, '[key]').slice(0, 200);
    }

    // Counts the request, unless it can't have used anything
    async function post(body: string, count: Count): Promise<Choice> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let response: Response;
        let text: string;
        try {
            response = await fetch(url, { method: 'POST', headers, body, signal: controller.signal });
            text = await response.text();
        } catch (error) {
            if (controller.signal.aborted) {
                count();
                throw failure('timeout', `no answer in ${timeoutMs} ms`);
            }
            // Only the code is passed on: fetch quotes a bad header, so the key, in its message
            const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code;
            const known = typeof code === 'string' && /^[A-Z_0-9]+$/.test(code) ? ` (${code})` : '';
            if (!NOT_CONNECTED.includes(code)) count();
            throw failure('network', `the request failed${known}`);
        } finally {
            clearTimeout(timer);
        }

        const data = parseJson(text)?.value as Completion | null | undefined;
        if (data?.usage || !refused(response.status)) count(data?.usage);
        const choice = data?.choices?.[0];
        // OpenRouter can also report an error inside a 200 response
        const error = data?.error ?? choice?.error;
        if (!response.ok || error) {
            const status = response.ok ? Number(error?.code) || undefined : response.status;
            const said = typeof error?.message === 'string' ? `: ${redact(error.message)}` : '';
            throw failure('http', `error ${status ?? 'without a code'}${said}`, status);
        }
        if (!choice) throw failure('response', 'the response is not a chat completion');
        return choice;
    }

    async function send(body: string, count: Count) {
        try {
            return await post(body, count);
        } catch (error) {
            const { kind, status = 0 } = error as ModelError;
            if (kind !== 'network' && status !== 429 && status < 500) throw error;
            await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
            return post(body, count);
        }
    }

    function complete(request: ModelRequest & { schema?: undefined }): Promise<ModelResult<string>>;
    function complete<T = unknown>(request: ModelRequest & { schema: JsonSchema }): Promise<ModelResult<T>>;
    async function complete({ messages, maxTokens, schema }: ModelRequest): Promise<ModelResult<unknown>> {
        if (schema) assertSupported(schema);
        const body = JSON.stringify({
            model,
            messages,
            max_tokens: maxTokens,
            ...(schema && {
                response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema } },
            }),
            ...sideFields(side),
        });

        const started = performance.now();
        let tokensIn: number | null = 0;
        let tokensOut: number | null = 0;
        let costUsd: number | null = 0;
        const count: Count = (usage) => {
            tokensIn = add(tokensIn, reported(usage?.prompt_tokens));
            tokensOut = add(tokensOut, reported(usage?.completion_tokens));
            // The mini costs nothing, whether or not its tokens are known
            costUsd = add(costUsd, side === 'mini' ? 0 : reported(usage?.cost));
        };
        const result = (answer: unknown) => {
            const ms = Math.round(performance.now() - started);
            return { answer, side, model, ms, tokensIn, tokensOut, costUsd };
        };

        try {
            for (let attempt = 1; ; attempt++) {
                const choice = await send(body, count);

                const content = choice.message?.content;
                const cutOff = choice.finish_reason === 'length' ? ' (cut off at the token limit)' : '';
                if (!schema) {
                    const empty = typeof content !== 'string' || !content.trim();
                    // Part of a reply could leave out a condition, so it isn't an answer
                    if (!empty && !cutOff) return result(content);
                    throw failure('answer', `the answer is ${empty ? 'empty' : 'incomplete'}${cutOff}`);
                }
                const checked = fitAnswer(content, schema);
                if (checked.ok) return result(checked.value);
                if (attempt === 2) {
                    throw failure('answer', `two answers didn't fit the schema: ${checked.problem}${cutOff}`);
                }
            }
        } catch (error) {
            if (error instanceof ModelError) error.spent = { model, tokensIn, tokensOut, costUsd };
            throw error;
        }
    }

    return { complete };
}
