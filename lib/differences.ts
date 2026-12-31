// A ticket's two runs next to each other: what the browser is told about them, and what differed. Pure,
// and it imports only types from the server's side, so that nothing of the server reaches the browser.
import type { Category } from './graph/facts.ts';
import type { Step } from './graph/index.ts';
import type { Side } from './model.ts';
import { dollars } from './policy.ts';
import { OUTCOME_LABELS } from './progress.ts';
import type { TicketView } from './progress.ts';
import type { Run } from './store.ts';

export interface SideView extends TicketView {
    // The model the run started with
    model: string;
}

export interface Difference {
    what: string;
    // Null while the run hasn't got there
    cloud: string | null;
    mini: string | null;
    differs: boolean;
}

export interface ComparisonView {
    text: string;
    // The ticket's, as a two-letter code
    language: string;
    sides: Record<Side, SideView>;
    differences: Difference[];
}

type Compared = Pick<Run, 'status' | 'steps' | 'outcome' | 'approval'>;

const CATEGORY_LABELS: Record<Category, string> = {
    shipping: 'Shipping',
    refund: 'Refund',
    cancel: 'Cancellation',
    account: 'Account',
    product_question: 'Product question',
    other: 'Other',
};

function policyOf({ decided }: Step): string {
    if (!decided) return 'Nothing to decide';
    const { outcome, amountCents } = decided;
    if (outcome === 'allowed') return `Allowed, ${dollars(amountCents)} paid back`;
    return outcome === 'refused' ? 'Refused' : 'Needs a person';
}

function ending({ status, outcome, approval }: Compared): string | null {
    if (status === 'waiting') return OUTCOME_LABELS.needs_approval;
    if (status !== 'done' || !outcome) return null;
    const after = approval ? `, after ${approval.decision === 'approve' ? 'an approval' : 'a decline'}` : '';
    return `${OUTCOME_LABELS[outcome]}${after}`;
}

function factsOf(run: Compared) {
    // A run that waits or ended gets to no step that it hasn't been to, except after the pause
    const settled = run.status === 'waiting' || run.status === 'done';
    const sort = run.steps.find((step) => step.name === 'sort');
    const policy = run.steps.find((step) => step.name === 'policy');
    const sorted = sort?.sorted;
    const unsorted = sort || settled ? 'Not sorted' : null;
    return {
        category: sorted ? CATEGORY_LABELS[sorted.category] : unsorted,
        order: sorted ? (sorted.orderId ?? 'No order') : unsorted,
        policy: policy ? policyOf(policy) : settled ? 'Not reached' : null,
        ending: ending(run),
    };
}

const ROWS = [
    ['category', 'Category'],
    ['order', 'Order'],
    ['policy', 'Policy result'],
    ['ending', 'How it ended'],
] as const;

export function differences(cloud: Compared, mini: Compared): Difference[] {
    const [left, right] = [factsOf(cloud), factsOf(mini)];
    return ROWS.map(([key, what]) => ({
        what,
        cloud: left[key],
        mini: right[key],
        differs: left[key] !== null && right[key] !== null && left[key] !== right[key],
    }));
}
