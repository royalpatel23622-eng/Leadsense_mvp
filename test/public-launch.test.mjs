import test from 'node:test';
import assert from 'node:assert/strict';
import { createAppServer } from '../server.mjs';

async function withServer(services, run) {
  // Render runs `npm test` with NODE_ENV=production. Keep these local route
  // tests isolated from production-only Supabase rate-limit RPCs and use their
  // ephemeral origin for same-origin checks instead of calling live services.
  const previousNodeEnv = process.env.NODE_ENV;
  const previousAppUrl = process.env.APP_URL;
  process.env.NODE_ENV = 'test';
  const server = createAppServer(services);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  delete process.env.APP_URL;
  try { await run(origin); }
  finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = previousAppUrl;
  }
}

test('public marketing routes render unique SEO metadata and structured data', async () => {
  const routes = ['/', '/features', '/youtube-discovery', '/website-intelligence', '/about', '/contact', '/faq', '/privacy.html', '/data-use.html', '/terms.html'];
  await withServer({}, async origin => {
    const titles = new Set();
    for (const route of routes) {
      const response = await fetch(origin + route);
      const html = await response.text();
      assert.equal(response.status, 200, route);
      assert.match(html, /<title>[^<]+<\/title>/, route);
      assert.match(html, /<meta name="description" content="[^"]+"/i, route);
      assert.match(html, /<link rel="canonical" href="https:\/\/leadsense-mvp\.onrender\.com\//, route);
      assert.match(html, /property="og:title"/, route);
      assert.match(html, /property="og:image"/, route);
      assert.match(html, /name="twitter:card"/, route);
      assert.match(html, /application\/ld\+json/, route);
      const structured = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gis)].map(match => JSON.parse(match[1]));
      assert.ok(structured.some(item => item['@type'] === 'Organization'), `Organization JSON-LD on ${route}`);
      if (route === '/faq') assert.ok(structured.some(item => item['@type'] === 'FAQPage'), 'FAQ JSON-LD matches the FAQ route');
      assert.match(html, /name="robots" content="index,follow"/, route);
      const title = html.match(/<title>([^<]+)<\/title>/)[1];
      assert.equal(titles.has(title), false, `duplicate title: ${title}`);
      titles.add(title);
      assert.equal((html.match(/<h1\b/gi) || []).length, 1, `one H1 on ${route}`);
    }
  });
});

test('robots, sitemap, favicon and manifest responses are valid and exclude the private app', async () => {
  await withServer({}, async origin => {
    const robots = await fetch(origin + '/robots.txt');
    assert.equal(robots.status, 200);
    const robotText = await robots.text();
    assert.match(robotText, /Disallow: \/app/);
    assert.match(robotText, /Sitemap: https:\/\/leadsense-mvp\.onrender\.com\/sitemap\.xml/);
    const sitemap = await fetch(origin + '/sitemap.xml');
    const xml = await sitemap.text();
    assert.equal(sitemap.status, 200);
    assert.match(sitemap.headers.get('content-type'), /application\/xml/);
    assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
    assert.match(xml, /<loc>https:\/\/leadsense-mvp\.onrender\.com\/website-intelligence<\/loc>/);
    assert.doesNotMatch(xml, /\/app|\/api\//);
    for (const asset of ['/favicon.ico', '/favicon.svg', '/brand/favicon-32.png', '/brand/favicon-180.png', '/brand/favicon-192.png', '/brand/favicon-512.png', '/site.webmanifest', '/brand/social-preview.png', '/brand/leadsense-lockup.png']) {
      assert.equal((await fetch(origin + asset)).status, 200, asset);
    }
    const app = await fetch(origin + '/app', { redirect: 'manual' });
    assert.equal(app.status, 303, 'unauthenticated users are redirected before the app HTML is served');
    assert.equal(app.headers.get('location'), '/login?next=%2Fapp');
    const login = await fetch(origin + '/login');
    const loginHtml = await login.text();
    assert.equal(login.status, 200);
    assert.match(login.headers.get('x-robots-tag'), /noindex/);
    assert.match(loginHtml, /name="robots" content="noindex,nofollow"/);
    assert.match(loginHtml, /id="authGate"/);
    assert.doesNotMatch(loginHtml, /app-1\.js|id="content"/);
    const signup = await fetch(origin + '/signup');
    assert.match(await signup.text(), /id="authGate"/);
    assert.equal((await fetch(origin + '/api/admin/enquiries')).status, 401, 'the contact inbox is not public');
  });
});

test('public page forms and API calls use same-origin paths rather than localhost endpoints', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const files = (await readdir(new URL('../outputs/', import.meta.url))).filter(name => name.endsWith('.html') || name.endsWith('.js'));
  for (const file of files) {
    const source = await readFile(new URL(`../outputs/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /localhost:3000|127\.0\.0\.1:3000/i, `${file} must not call a developer localhost server`);
    if (file.endsWith('.html') && file !== 'index.html') {
      const forms = [...source.matchAll(/<form\b([^>]*)>/gi)];
      for (const form of forms) assert.doesNotMatch(form[1], /action=["']https?:/i, `${file} form must submit to this application`);
    }
  }
});

test('signup terms migration is additive and leaves existing profile rows untouched', async () => {
  const { readFile } = await import('node:fs/promises');
  const migration = await readFile(new URL('../migrations/20261209053736_signup_terms_acceptance.sql', import.meta.url), 'utf8');
  assert.match(migration, /add column if not exists terms_accepted_at timestamptz/i);
  assert.match(migration, /add column if not exists terms_version text/i);
  assert.match(migration, /on conflict \(id\) do update set email = excluded\.email/i);
  assert.doesNotMatch(migration, /\bdelete\s+from\b|\bdrop\s+table\b/i);
});

test('public configuration exposes only a valid optional GA measurement id', async () => {
  await withServer({}, async origin => {
    const response = await fetch(origin + '/api/public-config');
    assert.equal(response.status, 200);
    const json = await response.json();
    assert.deepEqual(Object.keys(json), ['analytics']);
    assert.deepEqual(Object.keys(json.analytics), ['measurementId']);
    assert.ok(json.analytics.measurementId === null || /^G-[A-Z0-9]+$/.test(json.analytics.measurementId));
  });
});

test('contact form validates, ignores honeypot submissions, and stores valid messages server-side', async () => {
  const stored = [];
  await withServer({ saveContactEnquiry: async row => stored.push(row) }, async origin => {
    const submit = body => fetch(origin + '/api/contact', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body) });
    let response = await submit({ name: 'A User', email: 'not-an-email', subject: 'Hello', message: 'This is a sufficiently long message.' });
    assert.equal(response.status, 400);
    assert.equal(stored.length, 0);
    response = await submit({ name: 'Bot', email: 'bot@example.com', subject: 'Spam', message: 'A sufficiently long spam message here.', website: 'https://spam.example' });
    assert.equal(response.status, 202);
    assert.equal(stored.length, 0);
    response = await submit({ name: 'A User', email: 'USER@example.com', subject: 'Product question', message: 'I would like to ask about the public discovery features.' });
    assert.equal(response.status, 202);
    assert.deepEqual(stored, [{ name: 'A User', email: 'user@example.com', subject: 'Product question', message: 'I would like to ask about the public discovery features.' }]);
  });
});

test('deployment asset versions prevent cached scripts from mixing releases', async () => {
  const previous = process.env.RENDER_GIT_COMMIT;
  try {
    await withServer({}, async origin => {
      const versions = ['a'.repeat(40), 'b'.repeat(40)];
      for (const version of versions) {
        process.env.RENDER_GIT_COMMIT = version;
        const response = await fetch(origin + '/login');
        const html = await response.text();
        const scripts = [...html.matchAll(/src="(\/[^"?]+\.js\?v=([^"]+))"/g)];
        assert.ok(scripts.length > 0);
        assert.ok(scripts.every(match => match[2] === version));
        assert.match(html, /nonce="[^"]+" src="\/auth\.js\?v=/);
        for (const [, asset] of scripts) assert.equal((await fetch(origin + asset)).status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
      }
    });
  } finally {
    if (previous === undefined) delete process.env.RENDER_GIT_COMMIT;
    else process.env.RENDER_GIT_COMMIT = previous;
  }
});
