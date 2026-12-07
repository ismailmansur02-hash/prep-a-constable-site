// Browser checks for /ap1-practice/ (ten free AP1 questions, marked in the browser).
// The page is served from this repository and every request to another host is blocked, so the
// checks also prove the quiz needs nothing from the network.
//
//   cd tests && npm install && npx playwright install chromium && npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'ap1-practice', 'index.html'), 'utf8');
const LINE = 'Prep a Constable is independent and not affiliated with any police force.';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.xml': 'application/xml', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://local').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
let BASE;
let browser;
const errors = [];
before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  BASE = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server.close(); });

async function page({ viewport = { width: 390, height: 844 }, colorScheme = 'light', js = true, cfg, bypassCSP = false } = {}) {
  // bypassCSP only for the axe runs, which inject axe as an inline script
  const ctx = await browser.newContext({ viewport, colorScheme, javaScriptEnabled: js, bypassCSP });
  const p = await ctx.newPage();
  const offsite = [];
  await p.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => { offsite.push(r.request().url()); r.abort(); });
  if (cfg) await p.route('**/assets/site-config.js', (r) => r.fulfill({ contentType: 'application/javascript', body: `window.PAC_SITE_CONFIG = ${JSON.stringify(cfg)};` }));
  p.on('pageerror', (e) => errors.push(`script error: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED/.test(m.text())) errors.push(`console: ${m.text()}`); });
  await p.goto(BASE + 'ap1-practice/', { waitUntil: 'load' });
  return { p, ctx, offsite };
}
const rightAnswer = (p, i) => p.evaluate((n) => document.querySelectorAll('#ap-static .ap-q')[n].querySelector('[data-correct]').getAttribute('data-option'), i);

test('page: title, description, one H1, canonical, sitemap and a homepage link', () => {
  const fails = [];
  const check = (ok, name) => { if (!ok) fails.push(name); };
  check(HTML.includes('<title>Free AP1 practice questions | Prep a Constable</title>'), 'title');
  const desc = /<meta name="description" content="([^"]+)">/.exec(HTML);
  check(desc && desc[1].length >= 110 && desc[1].length <= 160, 'meta description 110-160 characters');
  check((HTML.match(/<h1[\s>]/g) || []).length === 1, 'one H1');
  check((HTML.match(/<h2[\s>]/g) || []).length >= 3, 'a few H2s');
  check(HTML.includes('<link rel="canonical" href="https://prepaconstable.co.uk/ap1-practice/">'), 'canonical');
  check(fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8').includes('<loc>https://prepaconstable.co.uk/ap1-practice/</loc>'), 'in the sitemap');
  check(/href="ap1-practice\/"/.test(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')), 'linked from the home page');
  check((HTML.match(/class="ap-q"/g) || []).length === 10, 'ten questions');
  assert.deepEqual(fails, []);
});

test('rules: independence line, no crests or endorsement, no guarantees, nothing about who wrote it, no new trackers', () => {
  const fails = [];
  const check = (ok, name) => { if (!ok) fails.push(name); };
  check(HTML.includes(LINE), 'the independence line');
  const text = HTML.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ');
  for (const bad of [/guarantee/i, /\bpass(ed)? first time\b/i, /endorsed by (?!any)/i, /official (?:met|police) partner/i, /approved by the/i, /serving officer/i, /\bmy (?:job|role|career) as\b/i, /\bcrest\b/i, /\blogo\b/i]) check(!bad.test(text), `no "${bad.source}"`);
  const imgs = [...HTML.matchAll(/<img[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  check(imgs.every((s) => /icon-128\.png|badges\//.test(s)), 'only the app icon and store badges as images');
  // the only third-party scripts are the cookieless page-view statistics every page already loads
  const hosts = [...HTML.matchAll(/https:\/\/([a-z0-9.-]+)/g)].map((m) => m[1]);
  const allowed = new Set(['prepaconstable.co.uk', 'static.cloudflareinsights.com', 'cloudflareinsights.com', 'eu-assets.i.posthog.com', 'eu.i.posthog.com', 'schema.org']);
  check(hosts.every((h) => allowed.has(h)), 'no new third-party hosts: ' + hosts.filter((h) => !allowed.has(h)).join(', '));
  check(!/googletagmanager|facebook|fbq\(|gtag\(|doubleclick|tiktok|linkedin|bing\.com/i.test(HTML), 'no ad pixels');
  assert.deepEqual(fails, []);
});

test('FAQ structured data matches the questions shown on the page', async () => {
  const { p, ctx } = await page();
  const ld = JSON.parse(await p.textContent('script[type="application/ld+json"]'));
  const shown = await p.$$eval('#faq details', (ds) => ds.map((d) => ({ q: d.querySelector('summary').textContent.trim(), a: d.querySelector('p').textContent.trim() })));
  assert.equal(ld['@type'], 'FAQPage');
  assert.deepEqual(ld.mainEntity.map((e) => ({ q: e.name, a: e.acceptedAnswer.text })), shown);
  await ctx.close();
});

test('quiz: one question at a time, marked at once with the explanation, a box after 5, the score at the end', async () => {
  const { p, ctx, offsite } = await page();
  const fails = [];
  const check = (ok, name) => { if (!ok) fails.push(name); };
  check(await p.isHidden('#ap-static'), 'the static list is hidden once the quiz starts');
  check(await p.isHidden('#ap-get'), 'the app box waits for the end');
  check((await p.$$('.ap-choice')).length === 4, 'four answers on screen');
  check((await p.textContent('.ap-count')).trim() === 'Question 1 of 10', 'question 1 of 10');
  const before = offsite.length;
  let right = 0;
  for (let i = 0; i < 10; i++) {
    const answer = await rightAnswer(p, i);
    const pick = i % 3 === 0 ? (answer === 'A' ? 'B' : 'A') : answer; // some right, some wrong
    await p.click(`.ap-choice[data-option="${pick}"]`);
    const verdict = (await p.textContent('.ap-verdict')).trim();
    if (pick === answer) { right++; check(verdict === 'Right.', `Q${i + 1} says Right`); }
    else check(verdict === `Not quite. The answer is ${answer}.`, `Q${i + 1} says the answer`);
    check(((await p.textContent('#ap-feedback .ap-explain')) || '').length > 30, `Q${i + 1} explains`);
    check(await p.$eval(`.ap-choice[data-option="${answer}"]`, (b) => b.classList.contains('right')), `Q${i + 1} marks the right answer`);
    await p.$eval(`.ap-choice[data-option="${answer === 'C' ? 'D' : 'C'}"]`, (b) => b.click()); // a second answer changes nothing
    check((await p.$$('.ap-verdict')).length === 1, `Q${i + 1} is answered once`);
    const mid = await p.$('.ap-get-mid');
    check(i === 4 ? !!mid && (await mid.isVisible()) : !mid, `the app box ${i === 4 ? 'shows' : 'does not show'} after Q${i + 1}`);
    if (i === 4) check(/Get the full set in the app/.test(await mid.textContent()) && !!(await mid.$('.badge-apple')), 'the mid box has its heading and the App Store badge');
    check(await p.evaluate(() => document.activeElement && document.activeElement.classList.contains('ap-next')), `Q${i + 1} moves focus to the next button`);
    await p.click('.ap-next');
  }
  check((await p.textContent('.ap-score-words')).trim() === `You got ${right} of 10 right.`, 'the score is right');
  check(await p.isVisible('#ap-get'), 'the app box shows at the end');
  check(await p.isVisible('#ap-get .badge-apple') && await p.isVisible('#ap-get .badge-play'), 'both store badges, as on the home page');
  check(offsite.length === before, 'answering made no network requests');
  const stored = await p.evaluate(() => localStorage.length + sessionStorage.length + document.cookie.length);
  check(stored === 0, 'nothing stored in the browser');
  await p.click('.ap-again');
  check((await p.textContent('.ap-count')).trim() === 'Question 1 of 10' && await p.isHidden('#ap-get'), 'start again goes back to question 1');
  assert.deepEqual(fails, []);
  await ctx.close();
});

test('keyboard: Tab to an answer, Enter marks it, Enter again moves on', async () => {
  const { p, ctx } = await page({ viewport: { width: 1280, height: 900 } });
  await p.focus('.ap-choice[data-option="A"]');
  await p.keyboard.press('Enter');
  assert.ok(await p.isVisible('.ap-verdict'));
  await p.keyboard.press('Enter');
  assert.equal((await p.textContent('.ap-count')).trim(), 'Question 2 of 10');
  assert.equal(await p.evaluate(() => document.activeElement.id), 'ap-stem');
  await ctx.close();
});

test('with the store flag on, the badges link to the listings', async () => {
  const { p, ctx } = await page({ cfg: { showStoreButtons: true, appStoreUrl: 'https://apps.apple.com/app/id1', playStoreUrl: 'https://play.google.com/store/apps/details?id=x' } });
  assert.equal(await p.getAttribute('#ap-get a:has(.badge-apple)', 'href'), 'https://apps.apple.com/app/id1');
  assert.equal(await p.getAttribute('#ap-get a:has(.badge-play)', 'href'), 'https://play.google.com/store/apps/details?id=x');
  assert.equal(await p.$('#ap-get .ap-soon'), null);
  await ctx.close();
});

test('without JavaScript: all ten questions, each with its answer behind "Show the answer", and the app box', async () => {
  const { p, ctx } = await page({ js: false });
  assert.equal((await p.$$('#ap-static .ap-q')).length, 10);
  assert.ok(await p.isVisible('#ap-static'));
  assert.equal((await p.$$('#ap-static details.ap-reveal')).length, 10);
  assert.ok(await p.isVisible('#ap-get'));
  await ctx.close();
});

test('accessibility (axe) at 390 and 1280, light and dark, at the start, mid-way and at the score', async () => {
  const found = [];
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    for (const colorScheme of ['light', 'dark']) {
      const { p, ctx } = await page({ viewport, colorScheme, bypassCSP: true });
      const run = async (when) => {
        await p.addScriptTag({ content: AXE });
        const v = await p.evaluate(async () => (await axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] })).violations.map((x) => `${x.id}: ${x.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(', ')}`));
        const sideways = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        for (const x of v) found.push(`${viewport.width} ${colorScheme} ${when}: ${x}`);
        if (sideways > 0) found.push(`${viewport.width} ${colorScheme} ${when}: sideways scroll ${sideways}px`);
      };
      await run('start');
      for (let i = 0; i < 5; i++) { await p.click('.ap-choice[data-option="A"]'); if (i < 4) await p.click('.ap-next'); }
      await run('after 5');
      for (let i = 5; i < 10; i++) { await p.click('.ap-next'); await p.click('.ap-choice[data-option="B"]'); }
      await p.click('.ap-next');
      await run('score');
      await ctx.close();
    }
  }
  assert.deepEqual(found, []);
});

test('no console or script errors on any of the above', () => {
  assert.deepEqual(errors, []);
});
