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
