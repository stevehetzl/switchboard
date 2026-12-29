// Scores a model on the test tickets in evals/tickets.json and writes the full result to evals/results/.
// It calls the model, so it is run by hand, never in CI.
//   npm run eval -- --side cloud|mini [--model <name>] [--limit <n>] [--max-usd <dollars>]
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import set from '../evals/tickets.json' with { type: 'json' };
import { MAX_USD, runEval } from '../lib/eval.ts';
import { sideSettings } from '../lib/model.ts';
import { missesOf, summarize, summaryLines } from '../lib/score.ts';

const usage = 'Usage: npm run eval -- --side cloud|mini [--model <name>] [--limit <n>] [--max-usd <dollars>]';
const root = fileURLToPath(new URL('..', import.meta.url));

function read() {
    const { values } = parseArgs({
        options: {
            side: { type: 'string' },
            model: { type: 'string' },
            limit: { type: 'string' },
            'max-usd': { type: 'string', default: String(MAX_USD) },
        },
    });
    const { side, model } = values;
    const limit = values.limit === undefined ? undefined : Number(values.limit);
    const maxUsd = Number(values['max-usd']);
    const wrongLimit = limit !== undefined && !(Number.isInteger(limit) && limit > 0);
    if (!['cloud', 'mini'].includes(side) || model === '' || wrongLimit || !(maxUsd > 0)) throw new Error(usage);
    return { side, model, limit, maxUsd };
}

// Null outside a git checkout. `dirty` says that the commit is not all of what ran.
function commit() {
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
    try {
        return { commit: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain') !== '' };
    } catch {
        return { commit: null, dirty: null };
    }
}

try {
    if (process.env.CI) throw new Error('This calls a model: run it by hand, not in CI.');
    const { side, model, limit, maxUsd } = read();
    const settings = sideSettings(side, process.env);
    if (model) settings.model = model;

    const startedAt = new Date().toISOString();
    const version = commit();
    const running = Math.min(limit ?? set.tickets.length, set.tickets.length);
    console.log(`${running} tickets of set version ${set.version}, ${side} ${settings.model}\n`);

    const { results, stopped, totals } = await runEval({
        set,
        settings,
        fetch,
        limit,
        maxUsd,
        onTicket(result) {
            console.log(`${result.passed ? 'pass' : 'FAIL'}  ${result.id}  (${result.ms} ms)`);
            if (!result.passed) for (const miss of missesOf(result)) console.log(`        ${miss}`);
        },
    });

    const summary = summarize(results);
    if (stopped) console.log(`\nStopped after ${results.length} of ${running} tickets. ${stopped}`);
    console.log(`\n${summaryLines(summary, totals).join('\n')}`);

    const directory = new URL('../evals/results/', import.meta.url);
    mkdirSync(directory, { recursive: true });
    const name = `${startedAt.replace(/[:.]/g, '-')}-${side}-${settings.model.replace(/[^\w.-]+/g, '_')}.json`;
    const file = new URL(name, directory);
    const report = {
        set: { version: set.version, tickets: set.tickets.length, today: set.today },
        ...version,
        side,
        model: settings.model,
        startedAt,
        limit: limit ?? null,
        maxUsd,
        stopped,
        totals,
        summary,
        tickets: results,
    };
    writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    console.log(`\nWritten to ${relative(root, fileURLToPath(file))}`);
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
