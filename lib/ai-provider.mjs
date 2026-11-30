import { DEFAULT_GROQ_MODEL, groqChatJson } from './groq-provider.mjs';

const providers = new Map([
  ['groq', Object.freeze({ name: 'groq', defaultModel: DEFAULT_GROQ_MODEL, chatJson: groqChatJson })],
]);

/** Provider selection stays outside feature logic so another adapter can be added later. */
export function getAiProvider(name = process.env.AI_PROVIDER || 'groq') {
  const provider = providers.get(String(name || '').trim().toLowerCase());
  if (!provider) throw Object.assign(new Error('The configured AI provider is not supported.'), { code: 'AI_PROVIDER_UNSUPPORTED', status: 503 });
  return provider;
}

export function supportedAiProviders() { return [...providers.keys()]; }
