-- The database's schema. Safe to run more than once: `npm run db:setup` runs it every time.
-- LangGraph's checkpoint tables are not here: its own setup() makes them.

-- The made-up shop, loaded from data/. An order's dates are kept as days before today, so that the
-- shop never grows old. `position` keeps the order of the files, which breaks a tie in a search.
create table if not exists shop_customers (
    id text primary key,
    name text not null,
    email text not null
);

create table if not exists shop_products (
    id text primary key,
    position integer not null,
    name text not null,
    category text not null,
    price_cents integer not null,
    materials text[] not null,
    size text not null,
    voltage text,
    description text not null
);

create table if not exists shop_orders (
    id text primary key,
    customer_id text not null references shop_customers (id),
    -- [{ "productId": "P01", "quantity": 1 }]
    lines jsonb not null,
    placed_days_ago integer not null,
    due_days_ago integer,
    shipped_days_ago integer,
    delivered_days_ago integer,
    cancelled_days_ago integer,
    returned_days_ago integer,
    refunded_cents integer
);

create table if not exists shop_help_pages (
    id text primary key,
    position integer not null,
    title text not null,
    body text not null
);

create table if not exists tickets (
    id uuid primary key default gen_random_uuid(),
    text text not null,
    visitor_id text not null,
    -- 'open' until every run of it has finished, then 'closed'
    status text not null default 'open',
    created_at timestamptz not null default now()
);

create index if not exists tickets_visitor on tickets (visitor_id, created_at);
-- The keyed hash of the address a visitor's ticket came from, for the limits. Never the address itself.
-- Null for a ticket that no visitor sent, as the owner's own.
alter table tickets add column if not exists address_key text;
create index if not exists tickets_sent on tickets (created_at) where address_key is not null;

-- One try at a ticket by the graph. Its id is the checkpointer's thread id.
create table if not exists runs (
    id uuid primary key default gen_random_uuid(),
    ticket_id uuid not null references tickets (id) on delete cascade,
    side text not null check (side in ('cloud', 'mini')),
    model text not null,
    -- 'queued', 'running' or 'done'
    status text not null default 'queued',
    created_at timestamptz not null default now(),
    started_at timestamptz,
    finished_at timestamptz,
    -- The totals of the model calls. Null when a call didn't report the number.
    tokens_in integer,
    tokens_out integer,
    cost_usd double precision,
    steps jsonb not null default '[]',
    outcome text,
    reply text,
    -- The proposed action
    proposal jsonb,
    -- The lease: who holds the run, until when, and a token that is new for each claim
    lease_holder text,
    lease_token uuid,
    lease_until timestamptz
);

create index if not exists runs_ticket on runs (ticket_id);
create index if not exists runs_waiting on runs (side, created_at) where status in ('queued', 'running');

-- The switch, which a later change uses
create table if not exists settings (
    key text primary key,
    value jsonb not null,
    updated_at timestamptz not null default now()
);
