const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-20b';

function aiError(code, message, options = {}) {
  return Object.assign(new Error(message), { code, status: options.status || 502, retryAfterSeconds: options.retryAfterSeconds || null });
}

function retryDelayMs(value, now = Date.now()) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : null;
}

export async function groqChatJson({
  apiKey,
  model = DEFAULT_GROQ_MODEL,
  schemaName,
  schema,
  system,
  user,
  timeoutMs = 45_000,
  maxRetries = 1,
  fetchImpl = fetch,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
}) {
  if (!apiKey) throw aiError('AI_NOT_CONFIGURED', 'AI interpretation is not configured.', { status: 503 });
  if (!/^[a-z0-9][a-z0-9._/-]{0,119}$/i.test(String(model || ''))) throw aiError('AI_MODEL_INVALID', 'The configured AI model name is invalid.', { status: 503 });
  if (!schema || typeof schema !== 'object' || typeof schemaName !== 'string' || !schemaName) throw aiError('AI_SCHEMA_INVALID', 'The AI response schema is not configured.', { status: 500 });
  const retryLimit = Math.max(0, Math.min(2, Number(maxRetries) || 0));
  const deadline = Date.now() + Math.max(1000, Math.min(120_000, Number(timeoutMs) || 45_000));
  let lastError;

  for (let attempt = 0; attempt <= retryLimit; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw aiError('AI_TIMEOUT', 'AI analysis took too long. The deterministic report is still available.', { status: 504 });
    let response;
    try {
      response = await fetchImpl(GROQ_ENDPOINT, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          response_format: { type: 'json_schema', json_schema: { name: schemaName, strict: true, schema } },
          temperature: 0,
          max_completion_tokens: 1800,
        }),
        signal: AbortSignal.timeout(Math.max(1, remaining)),
      });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw aiError('AI_TIMEOUT', 'AI analysis took too long. The deterministic report is still available.', { status: 504 });
      lastError = aiError('AI_UNAVAILABLE', 'The AI provider could not be reached. The deterministic report is still available.', { status: 502 });
      if (attempt < retryLimit && Date.now() + 250 < deadline) { await sleep(250); continue; }
      throw lastError;
    }

    if (response.status === 429) {
      const waitMs = retryDelayMs(response.headers?.get?.('retry-after'));
      lastError = aiError('AI_RATE_LIMITED', 'The AI provider is at its current usage limit. The deterministic report is still available.', { status: 429, retryAfterSeconds: waitMs == null ? null : Math.ceil(waitMs / 1000) });
      if (attempt < retryLimit && waitMs != null && Date.now() + waitMs < deadline) { await sleep(waitMs); continue; }
      throw lastError;
    }
    if (response.status >= 500 && attempt < retryLimit && Date.now() + 250 < deadline) { await sleep(250); continue; }
    if (!response.ok) {
      throw aiError('AI_PROVIDER_REJECTED', 'The configured AI model could not process this request. Check the model setting or use deterministic analysis.', { status: response.status === 400 ? 503 : 502 });
    }

    let payload;
    try { payload = await response.json(); } catch { throw aiError('AI_INVALID_RESPONSE', 'The AI provider returned an unreadable response. The deterministic report is still available.'); }
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw aiError('AI_INVALID_RESPONSE', 'The AI provider returned an empty response. The deterministic report is still available.');
    let parsed;
    try { parsed = JSON.parse(content); } catch { throw aiError('AI_INVALID_RESPONSE', 'The AI provider returned invalid structured data. The deterministic report is still available.'); }
    return {
      data: parsed,
      model,
      provider: 'groq',
      usage: {
        inputTokens: Number.isSafeInteger(payload?.usage?.prompt_tokens) ? payload.usage.prompt_tokens : null,
        outputTokens: Number.isSafeInteger(payload?.usage?.completion_tokens) ? payload.usage.completion_tokens : null,
      },
    };
  }
  throw lastError || aiError('AI_UNAVAILABLE', 'The AI provider could not complete this request. The deterministic report is still available.');
}

export const groqEndpointForTest = GROQ_ENDPOINT;
