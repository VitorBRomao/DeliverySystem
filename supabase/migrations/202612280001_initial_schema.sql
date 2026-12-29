create extension if not exists pgcrypto;

create table if not exists public.driver_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (length(trim(display_name)) between 1 and 80),
  login_key text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.driver_registration_limits (
  ip_hash text primary key,
  window_started_at timestamptz not null,
  registrations integer not null check (registrations > 0)
);

create table if not exists public.delivery_pricing (
  zone text primary key check (zone in ('center', 'industrial', 'foquete')),
  fee_cents integer not null check (fee_cents > 0)
);

create table if not exists public.delivery_settings (
  singleton boolean primary key default true check (singleton),
  elevation_surcharge_cents integer not null check (elevation_surcharge_cents > 0)
);

insert into public.delivery_pricing (zone, fee_cents) values
  ('center', 750),
  ('industrial', 750),
  ('foquete', 1600)
on conflict (zone) do nothing;
insert into public.delivery_settings (singleton, elevation_surcharge_cents)
values (true, 600)
on conflict (singleton) do nothing;

alter table public.delivery_pricing enable row level security;
alter table public.delivery_settings enable row level security;
create policy "Anyone can read delivery pricing"
  on public.delivery_pricing for select to anon, authenticated using (true);
create policy "Anyone can read delivery settings"
  on public.delivery_settings for select to anon, authenticated using (true);
grant select on public.delivery_pricing, public.delivery_settings to anon, authenticated;

create or replace function public.consume_driver_registration_limit(p_ip_hash text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  current_count integer;
begin
  insert into public.driver_registration_limits (ip_hash, window_started_at, registrations)
  values (p_ip_hash, now(), 1)
  on conflict (ip_hash) do update
  set registrations = case
        when public.driver_registration_limits.window_started_at < now() - interval '1 hour' then 1
        else public.driver_registration_limits.registrations + 1
      end,
      window_started_at = case
        when public.driver_registration_limits.window_started_at < now() - interval '1 hour' then now()
        else public.driver_registration_limits.window_started_at
      end
  returning registrations into current_count;
  return current_count <= 5;
end;
$$;

revoke all on public.driver_registration_limits from anon, authenticated;
revoke all on function public.consume_driver_registration_limit(text) from public, anon, authenticated;
grant execute on function public.consume_driver_registration_limit(text) to service_role;

create table if not exists public.deliveries (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.driver_profiles(id) on delete restrict,
  order_date timestamptz not null default now(),
  customer_name text not null default '',
  phone text not null default '',
  address text not null,
  reference text not null default '',
  items jsonb not null default '[]'::jsonb,
  order_total_cents integer check (order_total_cents is null or order_total_cents >= 0),
  customer_payment_status text not null default 'unknown'
    check (customer_payment_status in ('paid', 'unpaid', 'pending', 'unknown')),
  customer_payment_method text not null default '',
  zone text not null check (zone in ('center', 'industrial', 'foquete', 'custom')),
  base_fee_cents integer not null check (base_fee_cents > 0),
  elevated boolean not null default false,
  elevation_surcharge_cents integer not null default 0 check (elevation_surcharge_cents >= 0),
  check ((elevated and elevation_surcharge_cents > 0) or (not elevated and elevation_surcharge_cents = 0)),
  created_at timestamptz not null default now()
);

create or replace function public.set_delivery_base_fee()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.zone <> 'custom' then
    select fee_cents into new.base_fee_cents
    from public.delivery_pricing
    where zone = new.zone;
    if not found then
      raise exception 'No delivery price is configured for zone %.', new.zone;
    end if;
  end if;
  if new.elevated then
    select elevation_surcharge_cents into new.elevation_surcharge_cents
    from public.delivery_settings
    where singleton = true;
    if not found then
      raise exception 'No high-elevation surcharge is configured.';
    end if;
  else
    new.elevation_surcharge_cents := 0;
  end if;
  return new;
end;
$$;

drop trigger if exists set_delivery_base_fee_before_insert on public.deliveries;
create trigger set_delivery_base_fee_before_insert
before insert on public.deliveries
for each row execute function public.set_delivery_base_fee();

create table if not exists public.shifts (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.driver_profiles(id) on delete restrict,
  shift_date date not null,
  start_time time not null,
  end_time time not null,
  hours numeric(5, 2) not null check (hours > 0 and hours <= 24),
  wage_cents integer not null check (wage_cents > 0),
  description text not null default 'Diária',
  created_at timestamptz not null default now()
);

create table if not exists public.ledger_entries (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.driver_profiles(id) on delete restrict,
  entry_type text not null check (entry_type in (
    'delivery_fee', 'elevation_surcharge', 'shift_wage', 'payment_to_driver',
    'advance', 'product_consumption', 'adjustment_credit', 'adjustment_debit',
    'customer_payment'
  )),
  amount_cents integer not null check (amount_cents > 0),
  description text not null check (length(trim(description)) between 1 and 500),
  effective_at timestamptz not null default now(),
  source_mode text not null check (source_mode in ('driver', 'chef', 'system')),
  created_by uuid references auth.users(id) on delete set null,
  source_record_id uuid,
  transaction_reference text,
  transaction_status text check (transaction_status in ('completed', 'pending', 'failed')),
  receipt_path text,
  correction_of uuid references public.ledger_entries(id),
  created_at timestamptz not null default now(),
  check (
    entry_type <> 'payment_to_driver'
    or (receipt_path is not null and transaction_status = 'completed')
  ),
  unique (source_record_id, entry_type)
);

create unique index if not exists ledger_transaction_reference_unique
  on public.ledger_entries (transaction_reference)
  where transaction_reference is not null and entry_type = 'payment_to_driver';
create unique index if not exists ledger_correction_once
  on public.ledger_entries (correction_of)
  where correction_of is not null;

create or replace function public.validate_payment_correction()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  original public.ledger_entries%rowtype;
begin
  if new.correction_of is null then
    return new;
  end if;

  if new.entry_type <> 'adjustment_credit' then
    raise exception 'A payment reversal must be a positive adjustment.';
  end if;

  select * into original
  from public.ledger_entries
  where id = new.correction_of;

  if not found
    or original.entry_type <> 'payment_to_driver'
    or original.driver_id <> new.driver_id
    or original.amount_cents <> new.amount_cents
    or original.transaction_status <> 'completed'
    or exists (
      select 1 from public.ledger_entries
      where correction_of = original.id
    )
  then
    raise exception 'This payment cannot be reversed or has already been reversed.';
  end if;
  return new;
end;
$$;

drop trigger if exists validate_payment_correction_before_insert on public.ledger_entries;
create trigger validate_payment_correction_before_insert
before insert on public.ledger_entries
for each row execute function public.validate_payment_correction();

create index if not exists deliveries_driver_order_idx
  on public.deliveries (driver_id, order_date desc);
create index if not exists shifts_driver_date_idx
  on public.shifts (driver_id, shift_date desc);
create index if not exists ledger_driver_effective_idx
  on public.ledger_entries (driver_id, effective_at desc);

create or replace function public.add_delivery_ledger_entries()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.ledger_entries (
    driver_id, entry_type, amount_cents, description, effective_at,
    source_mode, source_record_id
  ) values (
    new.driver_id, 'delivery_fee', new.base_fee_cents,
    'Frete da entrega', new.order_date, 'system', new.id
  );

  if new.elevated then
    insert into public.ledger_entries (
      driver_id, entry_type, amount_cents, description, effective_at,
      source_mode, source_record_id
    ) values (
      new.driver_id, 'elevation_surcharge', new.elevation_surcharge_cents,
      'Adicional por alta elevação', new.order_date, 'system', new.id
    );
  end if;
  return new;
end;
$$;

drop trigger if exists delivery_ledger_after_insert on public.deliveries;
create trigger delivery_ledger_after_insert
after insert on public.deliveries
for each row execute function public.add_delivery_ledger_entries();

create or replace function public.sync_shift_ledger_entry()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.ledger_entries (
    driver_id, entry_type, amount_cents, description, effective_at,
    source_mode, source_record_id
  ) values (
    new.driver_id, 'shift_wage', new.wage_cents,
    'Diária - ' || new.hours || ' horas', (new.shift_date + new.start_time) at time zone 'America/Sao_Paulo',
    'system', new.id
  )
  on conflict (source_record_id, entry_type)
  do update set
    driver_id = excluded.driver_id,
    amount_cents = excluded.amount_cents,
    description = excluded.description,
    effective_at = excluded.effective_at;
  return new;
end;
$$;

drop trigger if exists shift_ledger_after_write on public.shifts;
create trigger shift_ledger_after_write
after insert or update on public.shifts
for each row execute function public.sync_shift_ledger_entry();

alter table public.driver_profiles enable row level security;
alter table public.deliveries enable row level security;
alter table public.shifts enable row level security;
alter table public.ledger_entries enable row level security;

create policy "Public chef can list driver names"
  on public.driver_profiles for select to anon using (true);
create policy "Drivers can read own profile"
  on public.driver_profiles for select to authenticated using (auth.uid() = id);
create policy "Public chef can read deliveries"
  on public.deliveries for select to anon using (true);
create policy "Drivers can read own deliveries"
  on public.deliveries for select to authenticated using (auth.uid() = driver_id);
create policy "Drivers can add own deliveries"
  on public.deliveries for insert to authenticated with check (auth.uid() = driver_id);

create policy "Public chef can read shifts"
  on public.shifts for select to anon using (true);
create policy "Drivers can read own shifts"
  on public.shifts for select to authenticated using (auth.uid() = driver_id);
create policy "Drivers can add own shifts"
  on public.shifts for insert to authenticated with check (auth.uid() = driver_id);

create policy "Public chef can read ledger"
  on public.ledger_entries for select to anon using (true);
create policy "Drivers can read own ledger"
  on public.ledger_entries for select to authenticated using (auth.uid() = driver_id);
drop policy if exists "Public chef can record payment notes" on public.ledger_entries;
create policy "Public chef can record payment notes and reversals"
  on public.ledger_entries for insert to anon
  with check (
    (
      entry_type = 'payment_to_driver'
      and source_mode = 'chef'
      and receipt_path is not null
      and transaction_status = 'completed'
      and created_by is null
      and correction_of is null
    )
    or (
      entry_type = 'adjustment_credit'
      and source_mode = 'chef'
      and correction_of is not null
      and created_by is null
    )
  );
create policy "Drivers can add own ledger entries"
  on public.ledger_entries for insert to authenticated
  with check (
    auth.uid() = driver_id
    and (created_by is null or created_by = auth.uid())
    and (
      entry_type <> 'payment_to_driver'
      or (
        source_mode = 'driver'
        and receipt_path is not null
        and transaction_status = 'completed'
      )
    )
  );

grant select on public.driver_profiles to anon, authenticated;
grant select, insert on public.deliveries to anon, authenticated;
grant select, insert on public.shifts to anon, authenticated;
grant select, insert on public.ledger_entries to anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('payment-proofs', 'payment-proofs', true, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
set public = true, file_size_limit = 10485760, allowed_mime_types = excluded.allowed_mime_types;

create policy "Public can view payment proof images"
  on storage.objects for select to anon, authenticated
  using (bucket_id = 'payment-proofs');
create policy "Public can upload payment proof images"
  on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'payment-proofs');
