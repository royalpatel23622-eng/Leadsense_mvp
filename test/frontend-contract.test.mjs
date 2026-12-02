import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [html, core, experience, intelligence, discovery] = await Promise.all([
  readFile(new URL('../outputs/index.html', import.meta.url), 'utf8'),
  readFile(new URL('../outputs/app-1.js', import.meta.url), 'utf8'),
  readFile(new URL('../outputs/product-experience.js', import.meta.url), 'utf8'),
  readFile(new URL('../outputs/app-2.js', import.meta.url), 'utf8'),
  readFile(new URL('../outputs/discovery-enhancements.js', import.meta.url), 'utf8'),
]);

test('discovery UI wires the frontend contract and requested-count control', () => {
  assert.match(html, /<script src="\/product-experience\.js"><\/script>/);
  assert.match(experience, /id="leadSearchForm"/);
  assert.match(experience, /id="requestedCountFilter"/);
  assert.match(experience, /requestedCount:\s*Number\(/);
  assert.match(experience, /pageSize:\s*50/);
  assert.match(experience, /Object\.assign\(payload, lastSearchPayload, \{ pageToken, excludeChannelIds: inspectedChannelIds/);
  assert.match(experience, /requestedCount: Math\.max\(1, \(lastSearchPayload/);
  assert.match(experience, /id="relatedCreatorGrid"/);
  assert.match(experience, /channels\.filter\(channel => !channel\.isRelated\)/);
});

test('task list renders from the task collection in preview and full modes', () => {
  assert.match(core, /taskRecords\.slice\(0,preview\?3:taskRecords\.length\)/);
  assert.doesNotMatch(core, /taskRecords\.slice\(0,preview\?3:tasks\.length\)/);
});

test('page scripts are same-origin assets and no fictional account count is prefilled', () => {
  assert.match(html, /<script src="\/app-1\.js"><\/script>/);
  assert.match(html, /<script src="\/app-2\.js"><\/script>/);
  assert.doesNotMatch(html, /<script>(?!\s*<\/script>)/);
  assert.match(html, /id="crmCount">0<\/span>/);
});

test('creator country and search region remain separate controls', () => {
  assert.match(experience, /label for="countryFilter"/);
  assert.match(experience, /label for="regionFilter"/);
  assert.doesNotMatch(experience, /selectedCountry\.onchange\s*=\s*\(\)\s*=>\s*\{\s*if\s*\(selectedCountry\.value/);
});

test('AI remains same-origin and the browser no longer connects to local Ollama', () => {
  assert.match(intelligence, /\/api\/websignal\/scans/);
  assert.match(intelligence, /waitForWebsignalScan/);
  assert.match(intelligence, /mapWebsignalReport/);
  assert.doesNotMatch(intelligence, /127\.0\.0\.1:11434|OLLAMA_ORIGINS|ollamaLocalFetch/);
  assert.match(discovery, /aiStatus === 'ready'/);
  assert.match(discovery, /Review each filter before searching/);
});

test('business prospect pages expose a bounded CSV import control', () => {
  assert.match(intelligence, /Import businesses from CSV/);
  assert.match(intelligence, /accept="\.csv,text\/csv"/);
  assert.match(intelligence, /\/api\/prospects\/import-csv/);
  assert.match(intelligence, /file\.size>1_000_000/);
});
