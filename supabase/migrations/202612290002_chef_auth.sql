create table if not exists public.chef_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (length(trim(display_name)) between 1 and 80),
  login_key text not null unique,
  created_at timestamptz not null default now()
);

alter table public.chef_profiles enable row level security;

drop policy if exists "Chefs can read own profile" on public.chef_profiles;
create policy "Chefs can read own profile"
  on public.chef_profiles for select to authenticated
  using (auth.uid() = id);

grant select on public.chef_profiles to authenticated;
grant all privileges on public.chef_profiles to service_role;

create or replace function public.is_chef()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.chef_profiles where id = auth.uid()
  );
$$;

revoke all on function public.is_chef() from public, anon;
grant execute on function public.is_chef() to authenticated;

drop policy if exists "Public chef can list driver names" on public.driver_profiles;
drop policy if exists "Public chef can read deliveries" on public.deliveries;
drop policy if exists "Public chef can read shifts" on public.shifts;
drop policy if exists "Public chef can read ledger" on public.ledger_entries;
drop policy if exists "Public chef can record payment notes and reversals" on public.ledger_entries;

drop policy if exists "Chefs can list driver profiles" on public.driver_profiles;
create policy "Chefs can list driver profiles"
  on public.driver_profiles for select to authenticated
  using (public.is_chef());

drop policy if exists "Chefs can read all deliveries" on public.deliveries;
create policy "Chefs can read all deliveries"
  on public.deliveries for select to authenticated
  using (public.is_chef());

drop policy if exists "Chefs can read all shifts" on public.shifts;
create policy "Chefs can read all shifts"
  on public.shifts for select to authenticated
  using (public.is_chef());

drop policy if exists "Chefs can read all ledger entries" on public.ledger_entries;
create policy "Chefs can read all ledger entries"
  on public.ledger_entries for select to authenticated
  using (public.is_chef());

drop policy if exists "Chefs can record payment notes and reversals" on public.ledger_entries;
create policy "Chefs can record payment notes and reversals"
  on public.ledger_entries for insert to authenticated
  with check (
    public.is_chef()
    and (created_by is null or created_by = auth.uid())
    and (
      (
        entry_type = 'payment_to_driver'
        and source_mode = 'chef'
        and receipt_path is not null
        and transaction_status = 'completed'
        and correction_of is null
      )
      or (
        entry_type = 'adjustment_credit'
        and source_mode = 'chef'
        and correction_of is not null
      )
    )
  );
