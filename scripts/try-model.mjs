// Sends one line to a side's model and prints the answer with its time, tokens and cost. With --json
// it asks for an answer that follows a small schema.
//   node --env-file-if-exists=.env.local scripts/try-model.mjs <cloud|mini> "<line>" [--json]
import { createModel, sideSettings } from '../lib/model.ts';

const schema = {
    type: 'object',
    properties: { reply: { type: 'string' }, orderId: { type: ['string', 'null'] } },
    required: ['reply', 'orderId'],
    additionalProperties: false,
};

const args = process.argv.slice(2);
const json = args.includes('--json');
const [side, line, ...rest] = args.filter((arg) => arg !== '--json');

if ((side !== 'cloud' && side !== 'mini') || !line || rest.length > 0) {
    console.error('Usage: node scripts/try-model.mjs <cloud|mini> "<line>" [--json]');
    process.exit(1);
}

try {
    const client = createModel({ ...sideSettings(side, process.env), fetch });
    const result = await client.complete({
        messages: [{ role: 'user', content: line }],
        maxTokens: 500,
        schema: json ? schema : undefined,
    });
    console.log(json ? JSON.stringify(result.answer, null, 2) : result.answer);
    console.log();
    console.log(`side:   ${result.side}`);
    console.log(`model:  ${result.model}`);
    console.log(`time:   ${result.ms} ms`);
    console.log(`tokens: ${result.tokensIn ?? 'not reported'} in, ${result.tokensOut ?? 'not reported'} out`);
    console.log(`cost:   ${result.costUsd === null ? 'not reported' : `$${result.costUsd}`}`);
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
