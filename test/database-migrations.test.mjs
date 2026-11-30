import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const readMigration = name => readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
const profileRevoke = /revoke\s+execute\s+on\s+function\s+public\.create_app_user_profile\s*\(\)\s+from\s+public\s*,\s*anon\s*,\s*authenticated\s*,\s*service_role\s*;/i;

test('profile trigger remains installed while its SECURITY DEFINER RPC is not granted to API roles', async () => {
  const accountMigration = await readMigration('002_accounts_search_history.sql');
  const hardeningMigration = await readMigration('007_restrict_profile_trigger_rpc.sql');
  const triggerPosition = accountMigration.indexOf('create trigger create_app_user_profile_after_signup');
  const revokePosition = accountMigration.indexOf('revoke execute on function public.create_app_user_profile()');

  assert.notEqual(triggerPosition, -1);
  assert.ok(revokePosition > triggerPosition, 'revoke follows trigger creation on clean installs');
  assert.match(accountMigration, profileRevoke);
  assert.match(hardeningMigration, profileRevoke);
  assert.doesNotMatch(hardeningMigration, /drop\s+trigger|drop\s+function|delete\s+from/i);
});

test('AI usage migration enforces global and per-user counters and keeps RPCs service-only', async () => {
  const migration = await readMigration('008_ai_usage_limits.sql');
  assert.match(migration, /create table if not exists public\.ai_usage_daily/i);
  assert.match(migration, /category in \('all', 'websignal', 'youtube_interpretation'\)/i);
  assert.match(migration, /create or replace function public\.take_ai_usage_slot/i);
  assert.match(migration, /AI_GLOBAL_DAILY_LIMIT/);
  assert.match(migration, /AI_CATEGORY_DAILY_LIMIT/);
  assert.match(migration, /AI_USER_DAILY_LIMIT/);
  assert.match(migration, /alter table public\.ai_usage_daily enable row level security/i);
  assert.match(migration, /revoke all on function public\.take_ai_usage_slot[^;]+from public, anon, authenticated/i);
  assert.match(migration, /grant execute on function public\.take_ai_usage_slot[^;]+to service_role/i);
  assert.match(migration, /record_ai_usage_metrics/i);
  assert.match(migration, /usage_date < v_date - 90/i);
  assert.doesNotMatch(migration, /prompt text|response text|completion text/i);
});
