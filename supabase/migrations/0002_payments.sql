-- Errorless payments (Razorpay): orders, payments, subscriptions, refunds, webhook events.
-- Accessed ONLY from the Next.js server with the service-role key. RLS is enabled with no policies, so the
-- public anon key can read and write nothing; users see their own data through authenticated API routes.
-- Subscription plans live in code (lib/billing/plans.ts): the server is the only source of prices.

create table if not exists public.payment_orders (
  id                   text primary key,                 -- Razorpay order id
  user_id              text not null,                    -- Clerk user id
  plan_id              text not null check (plan_id in ('basic', 'premium')),
  amount               integer not null check (amount > 0),   -- paise, as stored when the order was created
  currency             text not null,
  status               text not null default 'created' check (status in ('created', 'paid', 'failed', 'mismatch')),
  razorpay_payment_id  text,
  receipt              text not null,
  failure_reason       text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  paid_at              timestamptz
);
create index if not exists payment_orders_user_idx on public.payment_orders (user_id, created_at desc);

create table if not exists public.payments (
  id                  text primary key,                  -- Razorpay payment id
  razorpay_order_id   text not null references public.payment_orders (id),
  user_id             text not null,
  amount              integer not null,
  currency            text not null,
  method              text,
  status              text not null check (status in ('created', 'authorized', 'captured', 'failed', 'refunded', 'partially_refunded')),
  amount_refunded     integer not null default 0,
  error_code          text,
  error_description   text,
  granted_at          timestamptz,                       -- set once when access was granted for this payment
  revoked_at          timestamptz,                       -- set once when a refund revoked that access
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  captured_at         timestamptz
);
create index if not exists payments_user_idx on public.payments (user_id, created_at desc);
create index if not exists payments_order_idx on public.payments (razorpay_order_id);

create table if not exists public.subscriptions (
  id                        text primary key,
  user_id                   text not null unique,        -- one current subscription per user
  plan_id                   text not null check (plan_id in ('basic', 'premium')),
  status                    text not null check (status in ('active', 'refunded', 'cancelled')),
  start_date                timestamptz not null,
  expiry_date               timestamptz not null,        -- "expired" is derived: status active and expiry_date in the past
  razorpay_subscription_id  text,                        -- reserved for Razorpay Subscriptions (auto-renew); unused with Orders
  last_payment_id           text not null,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now()
);

create table if not exists public.refunds (
  id                   text primary key,                 -- Razorpay refund id
  razorpay_payment_id  text not null,
  amount               integer not null,
  status               text not null check (status in ('created', 'processed', 'failed')),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index if not exists refunds_payment_idx on public.refunds (razorpay_payment_id);

create table if not exists public.payment_events (
  event_id           text primary key,                   -- X-Razorpay-Event-Id: the deduplication key
  event_type         text not null,
  processing_status  text not null check (processing_status in ('received', 'processed', 'failed', 'ignored')),
  received_at        timestamptz not null default now(),
  processed_at       timestamptz,
  error              text
);

alter table public.payment_orders enable row level security;
alter table public.payments enable row level security;
alter table public.subscriptions enable row level security;
alter table public.refunds enable row level security;
alter table public.payment_events enable row level security;
