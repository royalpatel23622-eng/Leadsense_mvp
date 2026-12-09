-- Record signup terms acceptance on the private account profile.
-- This is additive and does not change or delete any existing account data.

alter table public.app_users
  add column if not exists terms_accepted_at timestamptz,
  add column if not exists terms_version text;

create or replace function public.create_app_user_profile()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  accepted_at timestamptz;
  accepted_version text;
begin
  -- The app server validates the required checkbox and supplies the timestamp.
  -- Parse defensively because Auth user metadata is user-editable and may be malformed.
  if coalesce(new.raw_user_meta_data ->> 'terms_accepted_at', '') ~ '^\d{4}-\d{2}-\d{2}T' then
    begin
      accepted_at := (new.raw_user_meta_data ->> 'terms_accepted_at')::timestamptz;
    exception when others then
      accepted_at := null;
    end;
  end if;
  accepted_version := left(coalesce(new.raw_user_meta_data ->> 'terms_version', ''), 32);

  insert into public.app_users(id, email, terms_accepted_at, terms_version)
  values (new.id, new.email, accepted_at, nullif(accepted_version, ''))
  on conflict (id) do update set email = excluded.email;
  return new;
end;
$$;

-- The SECURITY DEFINER function remains trigger-only, matching migration 002.
revoke execute on function public.create_app_user_profile() from public, anon, authenticated, service_role;
notify pgrst, 'reload schema';
