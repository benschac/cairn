create table subscriptions (
  workspace_id text primary key references workspaces(id),
  plan text not null,
  status text not null,
  customer text not null,
  subscription text not null unique,
  seats integer not null check (seats > 0),
  period_end text not null,
  cancel_at_period_end integer not null default 0,
  grace_ends_at text,
  grace_invoice text,
  stripe_created integer not null,
  stripe_updated integer not null,
  revision integer not null,
  grace_confirmed integer not null default 0
);
create table billing_events (
  id text primary key,
  type text not null,
  received_at text not null
);

-- Serialize checkout creation while Stripe is receiving requests or delivering webhooks.
create table billing_checkouts (
  workspace_id text primary key references workspaces(id),
  attempt text not null,
  price text not null,
  seats integer not null,
  customer text,
  session text
);
