insert into public.delivery_pricing (zone, fee_cents) values
  ('industrial', 1200)
on conflict (zone) do update
set fee_cents = excluded.fee_cents;

alter table public.deliveries
  add column if not exists platform text not null default 'own'
    check (platform in ('own', 'ifood', '99food')),
  add column if not exists order_locator text not null default '';
