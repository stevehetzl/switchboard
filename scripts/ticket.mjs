// Runs one ticket through the support graph and prints each step and the reply.
//   npm run ticket -- "<text>" [--side cloud|mini]
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { MemorySaver } from '@langchain/langgraph';
import { createSupportGraph } from '../lib/graph/index.ts';
import { createModel, sideSettings } from '../lib/model.ts';
import { dollars } from '../lib/policy.ts';
import { createFileShop } from '../lib/shop.ts';

const usage = 'Usage: npm run ticket -- "<text>" [--side cloud|mini]';

function read() {
    const { values, positionals } = parseArgs({
        options: { side: { type: 'string', default: 'cloud' } },
        allowPositionals: true,
    });
    const [text, ...rest] = positionals;
    if (!['cloud', 'mini'].includes(values.side) || !text?.trim() || rest.length > 0) throw new Error(usage);
    return { text, side: values.side };
}

const tokens = (count) => count ?? '?';
const cost = (usd) => (usd === null ? 'cost not reported' : `$${usd.toFixed(6)}`);

function print({ name, result, ms, call }) {
    const model = call
        ? `, ${call.side} ${call.model}, ${tokens(call.tokensIn)} in, ${tokens(call.tokensOut)} out, ${cost(call.costUsd)}`
        : '';
    console.log(`${name.padEnd(8)}${result}  (${ms} ms${model})`);
}

try {
    const { text, side } = read();
    const clock = () => new Date();
    const graph = createSupportGraph({
        model: createModel({ ...sideSettings(side, process.env), fetch }),
        shop: createFileShop(clock),
        clock,
        checkpointer: new MemorySaver(),
    });
    const config = { configurable: { thread_id: randomUUID() } };
    for await (const update of await graph.stream({ ticket: text }, { ...config, streamMode: 'updates' })) {
        for (const change of Object.values(update)) change.steps?.forEach(print);
    }

    const { outcome, proposal, reply } = (await graph.getState(config)).values;
    console.log(`\nEnd: ${outcome.replace('_', ' ')}`);
    if (proposal) {
        console.log(`Proposed: ${proposal.action} order ${proposal.orderId}, ${dollars(proposal.amountCents)} paid back`);
    }
    console.log(`\n${reply}`);
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
