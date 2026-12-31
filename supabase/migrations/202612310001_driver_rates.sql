create table if not exists public.driver_rates (
  driver_id uuid primary key references public.driver_profiles(id) on delete cascade,
  center_fee_cents integer not null default 750 check (center_fee_cents > 0),
  industrial_fee_cents integer not null default 1200 check (industrial_fee_cents > 0),
  foquete_fee_cents integer not null default 1600 check (foquete_fee_cents > 0),
  elevation_surcharge_cents integer not null default 600 check (elevation_surcharge_cents > 0),
  shift_hourly_cents integer not null default 1000 check (shift_hourly_cents > 0),
  updated_at timestamptz not null default now()
);

alter table public.driver_rates enable row level security;

drop policy if exists "Chefs can read all driver rates" on public.driver_rates;
create policy "Chefs can read all driver rates"
  on public.driver_rates for select to authenticated
  using (public.is_chef());

drop policy if exists "Chefs can insert driver rates" on public.driver_rates;
create policy "Chefs can insert driver rates"
  on public.driver_rates for insert to authenticated
  with check (public.is_chef());

drop policy if exists "Chefs can update driver rates" on public.driver_rates;
create policy "Chefs can update driver rates"
  on public.driver_rates for update to authenticated
  using (public.is_chef())
  with check (public.is_chef());

drop policy if exists "Drivers can read own rates" on public.driver_rates;
create policy "Drivers can read own rates"
  on public.driver_rates for select to authenticated
  using ((select auth.uid()) = driver_id);

grant select, insert, update on public.driver_rates to authenticated;
grant all privileges on public.driver_rates to service_role;

create or replace function public.set_delivery_base_fee()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rates public.driver_rates%rowtype;
begin
  select * into v_rates
  from public.driver_rates
  where driver_id = new.driver_id;

  if new.zone <> 'custom' then
    if found then
      new.base_fee_cents := case new.zone
        when 'center' then v_rates.center_fee_cents
        when 'industrial' then v_rates.industrial_fee_cents
        when 'foquete' then v_rates.foquete_fee_cents
      end;
    else
      select fee_cents into new.base_fee_cents
      from public.delivery_pricing
      where zone = new.zone;
      if not found then
        raise exception 'No delivery price is configured for zone %.', new.zone;
      end if;
    end if;
  end if;

  if new.elevated then
    if v_rates.driver_id is not null then
      new.elevation_surcharge_cents := v_rates.elevation_surcharge_cents;
    else
      select elevation_surcharge_cents into new.elevation_surcharge_cents
      from public.delivery_settings
      where singleton = true;
      if not found then
        raise exception 'No high-elevation surcharge is configured.';
      end if;
    end if;
  else
    new.elevation_surcharge_cents := 0;
  end if;

  return new;
end;
$$;

create or replace function public.set_shift_wage()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hourly_cents integer;
begin
  select shift_hourly_cents into v_hourly_cents
  from public.driver_rates
  where driver_id = new.driver_id;

  if not found then
    v_hourly_cents := 1000;
  end if;

  new.wage_cents := round(new.hours * v_hourly_cents);
  return new;
end;
$$;

drop trigger if exists set_shift_wage_before_insert on public.shifts;
create trigger set_shift_wage_before_insert
before insert on public.shifts
for each row execute function public.set_shift_wage();
