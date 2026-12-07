create table if not exists public.parts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  part_data jsonb not null check (jsonb_typeof(part_data) = 'object')
);

alter table public.parts enable row level security;

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.parts to anon, authenticated;

drop policy if exists "Public can read parts" on public.parts;
create policy "Public can read parts"
  on public.parts for select
  to anon, authenticated
  using (true);

drop policy if exists "Public can add parts" on public.parts;
create policy "Public can add parts"
  on public.parts for insert
  to anon, authenticated
  with check (true);

drop policy if exists "Public can update parts" on public.parts;
create policy "Public can update parts"
  on public.parts for update
  to anon, authenticated
  using (true)
  with check (true);

drop policy if exists "Public can delete parts" on public.parts;
create policy "Public can delete parts"
  on public.parts for delete
  to anon, authenticated
  using (true);

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'parts'
    )
  then
    alter publication supabase_realtime add table public.parts;
  end if;
end
$$;
