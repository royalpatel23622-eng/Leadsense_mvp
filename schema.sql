-- LeadSense MVP schema for Supabase PostgreSQL.
-- YouTube channel/search responses are deliberately never written to these tables.

create extension if not exists pgcrypto;

create table if not exists public.external_prospects (
  id uuid primary key default gen_random_uuid(),
  business_name text not null check (length(btrim(business_name)) between 1 and 160),
  website text,
  category text,
  target_service text,
  target_market text,
  stage text not null default 'New Prospect',
  notes text not null default '',
  next_action text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists external_prospects_stage_updated_idx
  on public.external_prospects(stage, updated_at desc);

create table if not exists public.opportunity_evidence (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid not null references public.external_prospects(id) on delete cascade,
  dimension text not null check (dimension in (
    'service_relevance','verified_gaps','buying_intent',
    'operational_readiness','contact_route','freshness'
  )),
  description text not null check (length(btrim(description)) between 1 and 2000),
  source_url text,
  checked_at timestamptz not null default now(),
  confidence text not null default 'medium' check (confidence in ('high','medium','low')),
  strength numeric(4,3) not null default 0.5 check (strength between 0 and 1),
  verified boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists opportunity_evidence_prospect_idx
  on public.opportunity_evidence(prospect_id, checked_at desc);

create table if not exists public.crm_tasks (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid references public.external_prospects(id) on delete set null,
  title text not null check (length(btrim(title)) between 1 and 240),
  due_at date,
  done boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists crm_tasks_due_idx on public.crm_tasks(done, due_at);

-- Presets contain query settings only; they never contain API response data.
create table if not exists public.youtube_search_presets (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  query text not null check (length(btrim(query)) between 1 and 200),
  region_code char(2) not null default 'US',
  declared_country_code char(2),
  country_unknown_only boolean not null default false,
  topic text,
  include_unknown boolean not null default true,
  exclude_declared_india boolean not null default true,
  created_at timestamptz not null default now()
);

-- App-side counters use the YouTube quota reset date (midnight Pacific Time).
create table if not exists public.youtube_api_usage (
  usage_date date primary key,
  search_calls integer not null default 0 check (search_calls >= 0),
  other_units integer not null default 0 check (other_units >= 0),
  channels_list_calls integer not null default 0 check (channels_list_calls >= 0),
  videos_list_calls integer not null default 0 check (videos_list_calls >= 0),
  playlists_list_calls integer not null default 0 check (playlists_list_calls >= 0),
  playlist_items_list_calls integer not null default 0 check (playlist_items_list_calls >= 0),
  updated_at timestamptz not null default now()
);

create or replace function public.take_youtube_api_slot(p_method text, p_search_limit integer, p_other_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_date date := (now() at time zone 'America/Los_Angeles')::date;
  v_row public.youtube_api_usage%rowtype;
begin
  if p_search_limit < 1 or p_search_limit > 100 or p_other_limit < 1 or p_other_limit > 10000 then
    raise exception 'Invalid internal YouTube quota limit';
  end if;

  if p_method = 'search.list' then
    insert into public.youtube_api_usage(usage_date, search_calls)
    values (v_date, 1)
    on conflict (usage_date) do update
      set search_calls = public.youtube_api_usage.search_calls + 1, updated_at = now()
      where public.youtube_api_usage.search_calls < p_search_limit
    returning * into v_row;
  elsif p_method in ('channels.list','videos.list','playlists.list','playlistItems.list') then
    insert into public.youtube_api_usage(usage_date, other_units,
      channels_list_calls, videos_list_calls, playlists_list_calls, playlist_items_list_calls)
    values (v_date, 1,
      case when p_method = 'channels.list' then 1 else 0 end,
      case when p_method = 'videos.list' then 1 else 0 end,
      case when p_method = 'playlists.list' then 1 else 0 end,
      case when p_method = 'playlistItems.list' then 1 else 0 end)
    on conflict (usage_date) do update set
      other_units = public.youtube_api_usage.other_units + 1,
      channels_list_calls = public.youtube_api_usage.channels_list_calls + case when p_method = 'channels.list' then 1 else 0 end,
      videos_list_calls = public.youtube_api_usage.videos_list_calls + case when p_method = 'videos.list' then 1 else 0 end,
      playlists_list_calls = public.youtube_api_usage.playlists_list_calls + case when p_method = 'playlists.list' then 1 else 0 end,
      playlist_items_list_calls = public.youtube_api_usage.playlist_items_list_calls + case when p_method = 'playlistItems.list' then 1 else 0 end,
      updated_at = now()
    where public.youtube_api_usage.other_units < p_other_limit
    returning * into v_row;
  else
    raise exception 'Unsupported YouTube API method';
  end if;

  if v_row.usage_date is null then raise exception 'DAILY_YOUTUBE_QUOTA_LIMIT'; end if;
  return jsonb_build_object('usageDate', v_row.usage_date, 'method', p_method,
    'searchCalls', v_row.search_calls, 'otherUnits', v_row.other_units,
    'channelsListCalls', v_row.channels_list_calls, 'videosListCalls', v_row.videos_list_calls,
    'playlistsListCalls', v_row.playlists_list_calls, 'playlistItemsListCalls', v_row.playlist_items_list_calls,
    'resetTimeZone', 'America/Los_Angeles');
end;
$$;

create or replace function public.take_youtube_search_slot(p_daily_limit integer)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_count integer;
begin
  if p_daily_limit < 1 or p_daily_limit > 1000 then
    raise exception 'Invalid internal search limit';
  end if;
  insert into public.youtube_api_usage(usage_date, search_calls)
  values (current_date, 1)
  on conflict (usage_date) do update
    set search_calls = public.youtube_api_usage.search_calls + 1,
        updated_at = now()
    where public.youtube_api_usage.search_calls < p_daily_limit
  returning search_calls into v_count;
  if v_count is null then
    raise exception 'DAILY_SEARCH_LIMIT';
  end if;
  return v_count;
end;
$$;

-- These tables are only accessed by the app server using the service key.
-- RLS is enabled with no browser-facing policies; do not expose the service key.
alter table public.external_prospects enable row level security;
alter table public.opportunity_evidence enable row level security;
alter table public.crm_tasks enable row level security;
alter table public.youtube_search_presets enable row level security;
alter table public.youtube_api_usage enable row level security;

revoke all on public.external_prospects from anon, authenticated;
revoke all on public.opportunity_evidence from anon, authenticated;
revoke all on public.crm_tasks from anon, authenticated;
revoke all on public.youtube_search_presets from anon, authenticated;
revoke all on public.youtube_api_usage from anon, authenticated;
grant all on public.external_prospects to service_role;
grant all on public.opportunity_evidence to service_role;
grant all on public.crm_tasks to service_role;
grant all on public.youtube_search_presets to service_role;
grant select on public.youtube_api_usage to service_role;
revoke all on function public.take_youtube_search_slot(integer) from public, anon, authenticated;
grant execute on function public.take_youtube_search_slot(integer) to service_role;
revoke all on function public.take_youtube_api_slot(text, integer, integer) from public, anon, authenticated;
grant execute on function public.take_youtube_api_slot(text, integer, integer) to service_role;

-- Optional Groq usage limits and token metrics. See migrations/008_ai_usage_limits.sql.

-- Shared daily AI request and token usage counters. No prompts or AI outputs are stored.
create table if not exists public.ai_usage_daily (
  usage_date date not null,
  scope text not null check (scope in ('global', 'user')),
  scope_id text not null,
  category text not null check (category in ('all', 'websignal', 'youtube_interpretation')),
  request_count integer not null default 0 check (request_count >= 0),
  input_tokens bigint not null default 0 check (input_tokens >= 0),
  output_tokens bigint not null default 0 check (output_tokens >= 0),
  total_latency_ms bigint not null default 0 check (total_latency_ms >= 0),
  updated_at timestamptz not null default now(),
  primary key (usage_date, scope, scope_id, category),
  check ((scope = 'global' and scope_id = 'global') or (scope = 'user' and scope_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
);

alter table public.ai_usage_daily enable row level security;
revoke all on table public.ai_usage_daily from public, anon, authenticated;
grant all on table public.ai_usage_daily to service_role;

create or replace function public._bump_ai_usage_counter(
  p_usage_date date, p_scope text, p_scope_id text, p_category text, p_limit integer, p_error text
) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_count integer;
begin
  insert into public.ai_usage_daily(usage_date, scope, scope_id, category, request_count)
  values (p_usage_date, p_scope, p_scope_id, p_category, 1)
  on conflict (usage_date, scope, scope_id, category) do update
    set request_count = public.ai_usage_daily.request_count + 1, updated_at = now()
    where public.ai_usage_daily.request_count < p_limit
  returning request_count into v_count;
  if v_count is null then raise exception '%', p_error using errcode = 'P0001'; end if;
  return v_count;
end;
$$;

create or replace function public.take_ai_usage_slot(
  p_user_id uuid,
  p_category text,
  p_global_limit integer,
  p_global_category_limit integer,
  p_user_limit integer,
  p_user_category_limit integer
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_date date := (now() at time zone 'America/Los_Angeles')::date;
  v_global integer; v_global_category integer; v_user integer; v_user_category integer;
begin
  if p_user_id is null or p_category is null or p_category not in ('websignal', 'youtube_interpretation')
     or p_global_limit not between 1 and 100000 or p_global_category_limit not between 1 and p_global_limit
     or p_user_limit not between 1 and 10000 or p_user_category_limit not between 1 and p_user_limit then
    raise exception 'Invalid internal AI usage limits' using errcode = '22023';
  end if;
  delete from public.ai_usage_daily where usage_date < v_date - 90;
  v_global := public._bump_ai_usage_counter(v_date, 'global', 'global', 'all', p_global_limit, 'AI_GLOBAL_DAILY_LIMIT');
  v_global_category := public._bump_ai_usage_counter(v_date, 'global', 'global', p_category, p_global_category_limit, 'AI_CATEGORY_DAILY_LIMIT');
  v_user := public._bump_ai_usage_counter(v_date, 'user', p_user_id::text, 'all', p_user_limit, 'AI_USER_DAILY_LIMIT');
  v_user_category := public._bump_ai_usage_counter(v_date, 'user', p_user_id::text, p_category, p_user_category_limit, 'AI_USER_DAILY_LIMIT');
  return jsonb_build_object('global', v_global, 'globalLimit', p_global_limit, 'category', v_global_category,
    'categoryLimit', p_global_category_limit, 'userTotal', v_user, 'userLimit', p_user_limit,
    'user', v_user_category, 'userCategoryLimit', p_user_category_limit);
end;
$$;

create or replace function public.record_ai_usage_metrics(
  p_user_id uuid, p_category text, p_input_tokens integer, p_output_tokens integer, p_latency_ms integer
) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_date date := (now() at time zone 'America/Los_Angeles')::date;
begin
  if p_user_id is null or p_category is null or p_category not in ('websignal', 'youtube_interpretation')
     or p_input_tokens not between 0 and 1000000 or p_output_tokens not between 0 and 1000000
     or p_latency_ms not between 0 and 120000 then
    raise exception 'Invalid AI usage metrics' using errcode = '22023';
  end if;
  update public.ai_usage_daily set input_tokens = input_tokens + p_input_tokens,
    output_tokens = output_tokens + p_output_tokens, total_latency_ms = total_latency_ms + p_latency_ms, updated_at = now()
    where usage_date = v_date and ((scope = 'global' and scope_id = 'global' and category in ('all', p_category))
      or (scope = 'user' and scope_id = p_user_id::text and category in ('all', p_category)));
end;
$$;

revoke all on function public._bump_ai_usage_counter(date, text, text, text, integer, text) from public, anon, authenticated, service_role;
revoke all on function public.take_ai_usage_slot(uuid, text, integer, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.record_ai_usage_metrics(uuid, text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.take_ai_usage_slot(uuid, text, integer, integer, integer, integer) to service_role;
grant execute on function public.record_ai_usage_metrics(uuid, text, integer, integer, integer) to service_role;

notify pgrst, 'reload schema';
