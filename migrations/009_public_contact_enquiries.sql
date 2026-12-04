-- Public contact form messages. Read/write access is server-only; administrators
-- access records through the authenticated /api/admin/enquiries routes.
create table if not exists public.contact_enquiries (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  email text not null check (length(btrim(email)) between 3 and 254),
  subject text not null check (length(btrim(subject)) between 1 and 180),
  message text not null check (length(btrim(message)) between 20 and 4000),
  created_at timestamptz not null default now()
);

create index if not exists contact_enquiries_created_at_idx
  on public.contact_enquiries (created_at desc);

alter table public.contact_enquiries enable row level security;
revoke all on table public.contact_enquiries from public, anon, authenticated;
grant all on table public.contact_enquiries to service_role;

notify pgrst, 'reload schema';
