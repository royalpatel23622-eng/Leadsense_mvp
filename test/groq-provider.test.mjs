import test from 'node:test';
import assert from 'node:assert/strict';
import { groqChatJson, groqEndpointForTest } from '../lib/groq-provider.mjs';

const schema = { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' } }, required: ['ok'] };
const response = (status, payload, headers = {}) => new Response(payload == null ? null : JSON.stringify(payload), { status, headers });

test('Groq sends a server bearer key and requests strict JSON schema output', async () => {
  let request;
  const result = await groqChatJson({ apiKey: 'server-only', schemaName: 'test_result', schema, system: 'system', user: 'user', fetchImpl: async (url, init) => {
    request = { url, init, body: JSON.parse(init.body) };
    return response(200, { choices: [{ message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 14, completion_tokens: 6 } });
  } });
  assert.equal(request.url, groqEndpointForTest);
  assert.equal(request.init.headers.Authorization, 'Bearer server-only');
  assert.equal(request.body.response_format.json_schema.strict, true);
  assert.deepEqual(result.data, { ok: true });
  assert.deepEqual(result.usage, { inputTokens: 14, outputTokens: 6 });
});

test('Groq retries a 429 only when Retry-After fits the request deadline', async () => {
  let calls = 0;
  const result = await groqChatJson({ apiKey: 'key', schemaName: 'test_result', schema, system: 's', user: 'u', maxRetries: 1, sleep: async () => {}, fetchImpl: async () => {
    calls += 1;
    return calls === 1 ? response(429, {}, { 'retry-after': '0' }) : response(200, { choices: [{ message: { content: '{"ok":true}' } }] });
  } });
  assert.equal(calls, 2);
  assert.equal(result.data.ok, true);
});

test('Groq converts provider failures and malformed output into safe errors', async () => {
  await assert.rejects(groqChatJson({ apiKey: 'key', schemaName: 'test_result', schema, system: 's', user: 'u', maxRetries: 0, fetchImpl: async () => response(400, { error: { message: 'sensitive provider detail' } }) }), error => error.code === 'AI_PROVIDER_REJECTED' && !error.message.includes('sensitive'));
  await assert.rejects(groqChatJson({ apiKey: 'key', schemaName: 'test_result', schema, system: 's', user: 'u', fetchImpl: async () => response(200, { choices: [{ message: { content: 'not-json' } }] }) }), error => error.code === 'AI_INVALID_RESPONSE');
});

test('Groq maps aborted requests to a deterministic fallback error', async () => {
  const timeout = Object.assign(new Error('aborted'), { name: 'AbortError' });
  await assert.rejects(groqChatJson({ apiKey: 'key', schemaName: 'test_result', schema, system: 's', user: 'u', fetchImpl: async () => { throw timeout; } }), error => error.code === 'AI_TIMEOUT');
});
