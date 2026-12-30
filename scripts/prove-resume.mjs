// Proves that a run can be finished by another process. The first process claims a run and is killed
// halfway, as the model is asked for a draft. The second waits for its lease to end, claims the run and
// takes it to the pause for approval. The refund is then approved, and a third finishes the run. They
// share nothing but the database. The model is fake, so nothing is paid for.
// Run by hand, after `npm run db:setup`:
//   node --env-file-if-exists=.env.local scripts/prove-resume.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createCheckpointer, leasedCheckpointer } from '../lib/checkpointer.ts';
import { openDatabase } from '../lib/db.ts';
import { CHECK_SCHEMA, SORT_SCHEMA } from '../lib/graph/prompts.ts';
import { createPostgresShop } from '../lib/postgres-shop.ts';
import { carryOut } from '../lib/run.ts';
import { createStore } from '../lib/store.ts';

const LEASE_SECONDS = 5;
const TICKET = 'Hi, the two mugs from order A1042 are not what I hoped for. Can I get a refund?';
const REPLY = 'A refund of $28 is possible for order A1042. It waits for approval.';

function fakeModel(phase) {
    return {
        async complete({ schema }) {
            const kind = schema === SORT_SCHEMA ? 'sort' : schema === CHECK_SCHEMA ? 'check' : 'draft';
            console.log(`  the ${phase} process asks the model: ${kind}`);
            // Nothing is asked after the approval
            if (phase === 'third') throw new Error('The model was asked after the approval');
            if (phase === 'first' && kind === 'draft') {
                // The steps so far are written to the run while a real model would be thinking
                await new Promise((resolve) => setTimeout(resolve, 2000));
                // A crash: nothing is cleaned up, and the lease is not given back
                process.kill(process.pid, 'SIGKILL');
            }
            // An error that is not the model's stops the run
            if (phase === 'second' && kind === 'sort') throw new Error('The sort was asked again, so nothing was resumed');
            const answers = {
                sort: { category: 'refund', orderId: 'A1042', language: 'en', needsPerson: false },
                draft: REPLY,
                check: { problem: null, ok: true },
            };
            const usage = { side: 'cloud', model: 'fake', ms: 0, tokensIn: 0, tokensOut: 0, costUsd: 0 };
            return { ...usage, answer: answers[kind] };
        },
    };
}

// One of the three processes. All it is told is which run.
async function work(phase, runId) {
    const db = openDatabase(process.env);
    try {
        const store = createStore(db);
        const clock = () => new Date();
        const giveUp = Date.now() + LEASE_SECONDS * 3000;
        let claimed;
        while (!(claimed = await store.claim({ runId, holder: `prove-resume ${phase}`, leaseSeconds: LEASE_SECONDS }))) {
            if (Date.now() > giveUp) throw new Error('The run could not be claimed');
            console.log(`  the ${phase} process waits for the lease to end`);
            await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        await carryOut(claimed, {
            store,
            model: fakeModel(phase),
            shop: createPostgresShop(db, clock),
            clock,
            checkpointer: leasedCheckpointer(db, claimed.lease),
            leaseSeconds: LEASE_SECONDS,
        });
    } finally {
        await db.end();
    }
}

async function prove() {
    const db = openDatabase(process.env);
    const store = createStore(db);
    let ticket;
    let run;
    const start = (phase) =>
        spawnSync(process.execPath, [fileURLToPath(import.meta.url), phase, run.id], { stdio: 'inherit' });
    try {
        ticket = await store.createTicket({ text: TICKET, visitorId: 'prove-resume' });
        run = await store.createRun(ticket.id, { side: 'cloud', model: 'fake' });

        assert.equal(start('first').signal, 'SIGKILL', 'the first process was not stopped at the draft');
        const halfway = await store.findRun(run.id);
        assert.equal(halfway.status, 'running');
        console.log(`Stopped after: ${halfway.steps.map((step) => step.name).join(', ')}`);

        assert.equal(start('second').status, 0, 'the second process did not take the run to the pause');
        const waiting = await store.findRun(run.id);
        assert.equal(waiting.status, 'waiting');
        assert.equal(waiting.leaseHolder, null);
        assert.equal(waiting.reply, REPLY);
        const { reason, ...proposed } = waiting.proposal;
        assert.deepEqual(proposed, { action: 'refund', orderId: 'A1042', amountCents: 2800 });
        assert.match(reason, /within the 30 days/);
        const asked = waiting.steps.map((step) => step.name);
        assert.deepEqual(asked, ['rules', 'sort', 'lookup', 'policy', 'draft', 'check']);
        // The steps before the stop are the first process's own, not done again
        assert.ok(halfway.steps.length > 0, 'nothing was saved before the stop');
        assert.deepEqual(waiting.steps.slice(0, halfway.steps.length), halfway.steps);

        assert.equal(await store.decide(run.id, { decision: 'approve' }), true);
        assert.equal(start('third').status, 0, 'the third process did not finish the run');
        const done = await store.findRun(run.id);
        assert.equal(done.status, 'done');
        // Code wrote this: the draft, which waits for approval, is not sent
        assert.equal(done.reply, 'Thank you for waiting. The refund for order A1042 was approved, and we have refunded $28.');
        const names = done.steps.map((step) => step.name);
        assert.deepEqual(names, [...asked, 'change']);
        assert.deepEqual(done.steps.slice(0, asked.length), waiting.steps);
        const changes = await store.ticketChanges(ticket.id);
        assert.deepEqual(
            changes.map(({ action, orderId, amountCents }) => ({ action, orderId, amountCents })),
            [proposed],
        );
        console.log(`Finished: ${names.join(', ')}. A run was resumed by other processes.`);
    } finally {
        if (run) await createCheckpointer(db).deleteThread(run.id);
        if (ticket) await db.query('delete from tickets where id = $1', [ticket.id]);
        await db.end();
    }
}

const [phase, runId] = process.argv.slice(2);
try {
    await (phase ? work(phase, runId) : prove());
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
