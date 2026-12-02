import test from 'node:test';
import assert from 'node:assert/strict';
import { interpretWebsiteScan, interpretYoutubeSearch, deterministicAiFallback } from '../lib/ai-intelligence.mjs';
import { getAiProvider, supportedAiProviders } from '../lib/ai-provider.mjs';
import { interpretSearchQuery } from '../lib/search-query.mjs';

const groq = data => async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(data) } }], usage: { prompt_tokens: 11, completion_tokens: 17 } }), { status: 200, headers: { 'content-type': 'application/json' } });

const report = {
  targetUrl: 'https://public.example/', pagesScanned: 2,
  findings: [{ id: 'mobile_viewport', category: 'mobile', status: 'finding', severity: 'medium', summary: 'No mobile viewport was detected.', evidence: 'viewport tag not found' }],
  opportunities: [{ id: 'web_design_1', service: 'Web design', score: 61, evidenceIds: ['mobile_viewport'] }],
};

test('Website interpretation accepts only finding and opportunity IDs from the scan', async () => {
  const analysis = { executive_summary: 'The scan found a mobile viewport issue.', finding_groups: [{ title: 'Mobile support', finding_ids: ['mobile_viewport'], explanation: 'The page does not declare a mobile viewport.' }], opportunity_insights: [{ opportunity_id: 'web_design_1', interpretation: 'A mobile review may help.', next_steps: ['Check the page on a phone.'], outreach_angle: 'The page is missing a mobile viewport.' }], caveats: ['This scan checked 2 pages.'] };
  const result = await interpretWebsiteScan(report, { apiKey: 'test', fetchImpl: groq(analysis) });
  assert.equal(result.analysis.provider, 'groq');
  assert.equal(result.analysis.finding_groups[0].finding_ids[0], 'mobile_viewport');
  assert.equal(result.usage.inputTokens, 11);
  await assert.rejects(interpretWebsiteScan(report, { apiKey: 'test', fetchImpl: groq({ ...analysis, finding_groups: [{ ...analysis.finding_groups[0], finding_ids: ['made_up'] }] }) }), error => error.code === 'AI_UNGROUNDED_ID');
  await assert.rejects(interpretWebsiteScan(report, { apiKey: 'test', fetchImpl: groq({ ...analysis, executive_summary: 'This business wants to hire us.' }) }), error => error.code === 'AI_UNGROUNDED_RESPONSE');
});

test('YouTube interpretation only retains query-grounded countries, service, numbers, and terms', async () => {
  const query = 'I do video editing for gaming channels in US with 5k to 100k subscribers';
  const deterministic = interpretSearchQuery(query);
  const valid = { searchTerms: 'gaming', queryVariations: ['gaming video editing', 'gaming channels editing'], service: 'Video editing', declaredCountries: ['US'], minSubscribers: 5000, maxSubscribers: 100000, requestedCount: deterministic.filters.requestedCount };
  const result = await interpretYoutubeSearch(query, deterministic, { apiKey: 'test', fetchImpl: groq(valid) });
  assert.equal(result.result.filters.service, 'Video editing');
  assert.deepEqual(result.result.filters.declaredCountries, ['US']);
  assert.equal(result.result.originalQuery, query);
  assert.deepEqual(result.result.queryVariations, ['gaming', 'gaming video editing', 'gaming channels editing']);
  await assert.rejects(interpretYoutubeSearch(query, deterministic, { apiKey: 'test', fetchImpl: groq({ ...valid, declaredCountries: ['CA'] }) }), error => error.code === 'AI_UNGROUNDED_RESPONSE');
  await assert.rejects(interpretYoutubeSearch(query, deterministic, { apiKey: 'test', fetchImpl: groq({ ...valid, maxSubscribers: 200000 }) }), error => error.code === 'AI_UNGROUNDED_RESPONSE');
  await assert.rejects(interpretYoutubeSearch(query, deterministic, { apiKey: 'test', fetchImpl: groq({ ...valid, searchTerms: 'gaming minecraft' }) }), error => error.code === 'AI_UNGROUNDED_RESPONSE');
  await assert.rejects(interpretYoutubeSearch(query, deterministic, { apiKey: 'test', fetchImpl: groq({ ...valid, queryVariations: ['minecraft gaming', 'gaming editing'] }) }), error => error.code === 'AI_UNGROUNDED_RESPONSE');
});

test('deterministic YouTube interpretation keeps the original description and gives one safe fallback phrase', async () => {
  const { deterministicYoutubeDraft } = await import('../lib/ai-intelligence.mjs');
  const query = 'video editing for gaming creators';
  const result = deterministicYoutubeDraft(query, interpretSearchQuery(query));
  assert.equal(result.originalQuery, query);
  assert.deepEqual(result.queryVariations, [result.filters.searchTerms || query]);
});

test('fallback messages cover missing AI quota migration and keep deterministic feature available', () => {
  assert.equal(deterministicAiFallback({ code: 'AI_USAGE_MIGRATION_REQUIRED' }).code, 'AI_USAGE_MIGRATION_REQUIRED');
  assert.match(deterministicAiFallback({ code: 'AI_USAGE_MIGRATION_REQUIRED' }).message, /migration/i);
});

test('provider selection is isolated behind a small adapter registry', () => {
  assert.deepEqual(supportedAiProviders(), ['groq']);
  assert.equal(getAiProvider('groq').name, 'groq');
  assert.throws(() => getAiProvider('unknown'), error => error.code === 'AI_PROVIDER_UNSUPPORTED');
  assert.equal(deterministicAiFallback({ code: 'AI_PROVIDER_UNSUPPORTED' }).code, 'AI_PROVIDER_UNSUPPORTED');
});
