begin;
create table public.service_profiles (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users on delete cascade,
 name text not null check(length(trim(name)) between 1 and 160), description text not null default '',
 audience text not null default '', skills text not null default '', selling_points text not null default '',
 pricing text not null default '', tone text not null default 'Professional', unique(user_id,name)
);
create table public.prospect_drafts (
 id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users on delete cascade,
 prospect_id uuid not null references public.external_prospects on delete cascade,
 kind text not null check(kind in ('pitch','fix')), context jsonb not null,
 content text not null check(length(content) between 1 and 12000), created_at timestamptz not null default now()
);
create index prospect_drafts_owner_idx on public.prospect_drafts(user_id,prospect_id,created_at desc);
alter table public.service_profiles enable row level security;
alter table public.prospect_drafts enable row level security;
create policy read_own_services on public.service_profiles for select to authenticated using(user_id=(select auth.uid()));
create policy read_own_drafts on public.prospect_drafts for select to authenticated using(user_id=(select auth.uid()));
revoke all on public.service_profiles,public.prospect_drafts from public,anon,authenticated;
grant select on public.service_profiles,public.prospect_drafts to authenticated;
grant select,insert,update,delete on public.service_profiles,public.prospect_drafts to service_role;
notify pgrst,'reload schema';
commit;
