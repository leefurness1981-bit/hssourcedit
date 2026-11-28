-- Gift / money-off vouchers made in Admin › Vouchers. Each is a one-use Stripe promotion code;
-- the Stripe webhook marks it used (with the order) when someone pays with it.
create table if not exists vouchers (
  code text primary key,
  amount numeric(10,2) not null check (amount > 0),
  min_spend numeric(10,2) not null default 0,
  expires_at timestamptz not null,
  note text not null default '',
  stripe_promo_id text unique,
  sent_to text not null default '',
  sent_at timestamptz,
  used_at timestamptz,
  order_id text,
  cancelled_at timestamptz,
  created_at timestamptz not null default now()
);
alter table vouchers enable row level security;
drop policy if exists "admin vouchers" on vouchers;
create policy "admin vouchers" on vouchers for all using (is_admin()) with check (is_admin());
