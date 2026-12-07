// Browser checks for /verbal-drills/ (one free go; recordings go to the web-drill endpoint).
// The endpoint, Cloudflare Turnstile and MediaRecorder are faked, so nothing leaves the machine;
// the page itself is served from this repository.
//
//   cd tests && npm install && npx playwright install chromium && npm test
//
// Each test lists every check that failed, by name.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const ENDPOINT = 'https://uqekeszdgeumwjdbompd.supabase.co/functions/v1/web-drill';
const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const CAUTION = 'You do not have to say anything, but it may harm your defence if you do not mention when questioned something which you later rely on in Court. Anything you do say may be given in evidence.';
const LINE = 'Your recording is sent to our speech provider to be transcribed and is not stored.';
const DAY = 86400000;

// ---------------------------------------------------------------- the site, served locally
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.json': 'application/json', '.ico': 'image/x-icon', '.txt': 'text/plain', '.xml': 'application/xml', '.woff2': 'font/woff2' };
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

// ---------------------------------------------------------------- fakes
const recorder = (mode) => `(() => {
  const mode = ${JSON.stringify(mode)};
  window.__stopped = 0;
  if (mode === 'none') { delete window.MediaRecorder; return; }
  const supported = mode === 'safari' ? ['audio/mp4'] : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
  class FakeRecorder {
    constructor(stream, opts) { this.mimeType = (opts && opts.mimeType) || (mode === 'safari' ? 'audio/mp4' : 'audio/webm'); this.state = 'inactive'; window.__recOpts = opts; }
    static isTypeSupported(t) { return supported.includes(t); }
    start() { this.state = 'recording'; this._t = setTimeout(() => this.ondataavailable && this.ondataavailable({ data: new Blob([new Uint8Array(6000)], { type: this.mimeType }) }), 50); }
    stop() { this.state = 'inactive'; setTimeout(() => { this.ondataavailable && this.ondataavailable({ data: new Blob([new Uint8Array(2000)], { type: this.mimeType }) }); this.onstop && this.onstop(); }, 20); }
  }
  window.MediaRecorder = FakeRecorder;
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => {
    if (mode === 'denied') { const e = new Error('denied'); e.name = 'NotAllowedError'; throw e; }
    return { getTracks: () => [{ stop() { window.__stopped++; } }] };
  } } });
})();`;
const TURNSTILE = "window.__tsRuns = 0; window.turnstile = { render(el, o) { window.__ts = o; return 'w1'; }, execute() { window.__tsRuns++; setTimeout(() => window.__ts.callback('test-token-' + window.__tsRuns + '-abcdefgh'), 10); }, reset() {} };";
const config = (over = {}) => `window.PAC_SITE_CONFIG = ${JSON.stringify({ showStoreButtons: false, appStoreUrl: '', playStoreUrl: '', speechEndpoint: ENDPOINT, turnstileSiteKey: 'test-site-key', ...over })};`;

// reply(call) -> { status, body } | 'abort'
async function page({ mode = 'chrome', reply, cfg, viewport = { width: 390, height: 844 }, bypassCSP = false, clock = false, flag } = {}) {
  const ctx = await browser.newContext({ viewport, bypassCSP });
  await ctx.addInitScript({ content: recorder(mode) });
  if (flag !== undefined) await ctx.addInitScript({ content: `localStorage.setItem('pac.verbalDrills.used', ${JSON.stringify(flag)});` });
  const p = await ctx.newPage();
  if (clock) await p.clock.install();
  const calls = [];
  await p.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort()); // nothing leaves the machine
  await p.route('**/assets/site-config.js', (r) => r.fulfill({ contentType: 'application/javascript', body: config(cfg) }));
  await p.route('https://challenges.cloudflare.com/**', (r) => r.fulfill({ contentType: 'application/javascript', body: TURNSTILE }));
  await p.route(ENDPOINT, async (r) => {
    const req = r.request();
    const ct = req.headers()['content-type'] || '';
    const raw = req.postDataBuffer() || Buffer.alloc(0);
    const text = raw.toString('latin1');
    const call = { ct, size: raw.length };
    if (ct.startsWith('multipart')) {
      call.kind = 'spoken';
      call.drill = (text.match(/name="drill"\r\n\r\n([^\r]*)/) || [])[1];
      call.token = (text.match(/name="token"\r\n\r\n([^\r]*)/) || [])[1];
      call.file = (text.match(/name="audio"; filename="([^"]+)"\r\nContent-Type: ([^\r]+)/) || []).slice(1);
    } else { call.kind = 'json'; call.json = JSON.parse(text || '{}'); }
    calls.push(call);
    const ans = reply ? reply(call) : { status: 500, body: { error: 'x' } };
    if (ans === 'abort') { await r.abort(); return; }
    await r.fulfill({ status: ans.status, contentType: 'application/json', body: JSON.stringify(ans.body) });
  });
  p.on('console', (m) => { if (m.type() === 'error' && !/cloudflareinsights|ERR_FAILED|posthog|Failed to load resource/i.test(m.text())) errors.push(m.text().slice(0, 160)); });
  p.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 160)}`));
  return { ctx, p, calls };
}

// Soft checks: every check in a test runs, then the test fails listing the ones that did not hold.
function checks() {
  const failed = [];
  const t = (ok, name, extra = '') => { if (!ok) failed.push(`${name}${extra ? ` (${extra})` : ''}`); };
  t.done = () => assert.deepEqual(failed, []);
  return t;
}
const txt = (p) => p.evaluate(() => document.querySelector('#vd-app').innerText);
const flagOf = (p) => p.evaluate(() => localStorage.getItem('pac.verbalDrills.used'));
const record = async (p) => { await p.click('.vd-mic'); await p.waitForTimeout(120); await p.click('.vd-mic'); };
const open = async (p, hash = '') => { await p.goto(`${BASE}verbal-drills/${hash}`, { waitUntil: 'load' }); };
async function lockedChecks(t, p, name) {
  const s = await txt(p);
  t((await p.locator('button.vd-pick[data-id]').count()) === 0 && (await p.locator('.vd-locked').count()) === 3, `${name}: every drill locked`);
  t(/Liked it\? Get the full set of verbal drills in the Prep a Constable app/.test(s) && /Coming soon to iPhone and Android/.test(s), `${name}: "Liked it?" prompt with Coming soon`);
  t(!/Try again/.test(s) && (await p.locator('#vd-mem, #vd-remember, .vd-mic, #vd-text').count()) === 0, `${name}: no Try again, memory mode, remember box, mic or typing`);
}
// the flag: { v: 2, until } about 30 days ahead
const flagGood = (raw) => { try { const f = JSON.parse(raw); return f.v === 2 && Math.abs(f.until - (Date.now() + 30 * DAY)) < 5 * 60000; } catch (e) { return false; } };

// ---------------------------------------------------------------- the checks
test('Chrome: record, upload, marked by the app\'s marker, then locked, and still locked on a later visit', async () => {
  const t = checks();
  const { ctx, p, calls } = await page({ reply: (c) => (c.kind === 'spoken' ? { status: 200, body: { text: CAUTION } } : { status: 500, body: {} }) });
  await open(p); await p.waitForSelector('.vd-mic');
  t((await p.locator('.vd-mic-note').innerText()) === LINE, 'the recording line is shown before recording, word for word');
  t(/You get one free go, spoken or typed\./.test(await txt(p)), 'says it is one free go');
  await p.click('.vd-mic'); await p.waitForTimeout(120);
  t(await p.locator('.vd-mic').getAttribute('aria-pressed') === 'true' && /Stop/.test(await p.locator('.vd-mic').innerText()), 'recording, with a Stop button');
  t(JSON.stringify(await p.evaluate(() => window.__recOpts)) === JSON.stringify({ audioBitsPerSecond: 64000, mimeType: 'audio/webm;codecs=opus' }), 'Chrome records WebM/Opus at 64 kbit/s');
  await p.click('.vd-mic');
  await p.waitForSelector('#vd-result:not([hidden])');
  const c1 = calls[0] || {};
  t(calls.length === 1 && c1.kind === 'spoken' && c1.drill === 'caution' && /^test-token-1-/.test(c1.token || '') && c1.file[0] === 'drill.webm' && c1.file[1] === 'audio/webm', 'upload carries the drill, a Turnstile token and a WebM file', JSON.stringify(c1));
  t(/100%/.test(await txt(p)) && /Word-perfect/.test(await txt(p)) && /What we heard/.test(await txt(p)), 'xAI\'s text is marked by the app\'s marker');
  t((await p.evaluate(() => window.__stopped)) >= 1, 'the microphone is released');
  t(flagGood(await flagOf(p)), 'one-go flag set in localStorage, expiring in 30 days', await flagOf(p));
  await lockedChecks(t, p, 'after a spoken go');
  t(await p.locator('text=Show answer').count() === 1, 'Show answer is still offered');
  await p.reload({ waitUntil: 'load' }); await p.waitForSelector('#vd-had');
  t(/You've had your free go/.test(await txt(p)), 'a later visit is locked from the flag');
  await lockedChecks(t, p, 'on a later visit');
  await ctx.close();
  t.done();
});

test('the flag lasts 30 days: an expired, old or unreadable flag is removed and ignored', async () => {
  const t = checks();
  for (const [name, flag] of [['expired', JSON.stringify({ v: 2, until: Date.now() - 1000 })], ['without an expiry', '{"v":1,"at":"2026-12-01"}'], ['unreadable', 'yes']]) {
    const { ctx, p } = await page({ flag });
    await open(p); await p.waitForSelector('.vd-mic');
    t((await p.locator('#vd-had').count()) === 0 && (await p.locator('button.vd-pick[data-id]').count()) === 2, `${name} flag: the free go is offered`);
    t((await flagOf(p)) === null, `${name} flag: removed`);
    await ctx.close();
  }
  const { ctx, p } = await page({ flag: JSON.stringify({ v: 2, until: Date.now() + 29 * DAY }) });
  await open(p); await p.waitForSelector('#vd-had');
  t(/You've had your free go/.test(await txt(p)), 'a flag still in date locks the page');
  await ctx.close();
  t.done();
});

test('Safari / iPhone: MP4 (AAC), uploaded as drill.m4a', async () => {
  const t = checks();
  const { ctx, p, calls } = await page({ mode: 'safari', reply: () => ({ status: 200, body: { text: CAUTION } }) });
  await open(p); await p.waitForSelector('.vd-mic');
  await record(p); await p.waitForSelector('#vd-result:not([hidden])');
  t((calls[0] || {}).file && calls[0].file[0] === 'drill.m4a' && calls[0].file[1] === 'audio/mp4' && (await p.evaluate(() => window.__recOpts.mimeType)) === 'audio/mp4', 'Safari/iPhone records MP4 (AAC) and uploads drill.m4a', JSON.stringify(calls[0] && calls[0].file));
  await ctx.close();
  t.done();
});

test('a typed go: counted on the server, marked, locked', async () => {
  const t = checks();
  const { ctx, p, calls } = await page({ reply: (c) => (c.kind === 'json' ? { status: 200, body: { ok: true } } : { status: 500, body: {} }) });
  await open(p, '#esd-arrest'); await p.waitForSelector('.vd-mic');
  await p.click('text=Type it instead');
  await p.fill('#vd-text', 'I am arresting you because the breath test is positive and because I suspect you of driving having had too much to drink');
  await p.keyboard.press('Control+Enter');
  await p.waitForSelector('#vd-result:not([hidden])');
  t(calls.length === 1 && calls[0].kind === 'json' && calls[0].json.action === 'typed' && /^test-token-/.test(calls[0].json.token), 'a typed go is counted on the server, with a Turnstile token', JSON.stringify(calls[0]));
  t(/100%/.test(await txt(p)) && /What you typed/.test(await txt(p)), 'typed ESD wording marked');
  await lockedChecks(t, p, 'after a typed go');
  await ctx.close();
  t.done();
});

test('browser cleared, but the server remembers the address ("used")', async () => {
  const t = checks();
  let { ctx, p } = await page({ reply: () => ({ status: 429, body: { error: 'used' } }) });
  await open(p); await p.waitForSelector('.vd-mic');
  await p.click('text=Type it instead'); await p.fill('#vd-text', CAUTION); await p.click('text=Check my answer');
  await p.waitForSelector('#vd-had');
  t(/already had your free go from this connection/.test(await txt(p)) && await p.locator('#vd-result').count() === 0, 'server limit: cleared browser stays locked, no result shown');
  t(flagGood(await flagOf(p)), 'server limit sets the local flag again');
  await lockedChecks(t, p, 'after the server limit');
  await ctx.close();
  ({ ctx, p } = await page({ reply: () => ({ status: 429, body: { error: 'used' } }) }));
  await open(p); await p.waitForSelector('.vd-mic');
  await record(p); await p.waitForSelector('#vd-had');
  t(/already had your free go from this connection/.test(await txt(p)), 'server limit applies to a recording too');
  await ctx.close();
  t.done();
});

test('upload fails: typing instead, nothing used up', async () => {
  const t = checks();
  const { ctx, p } = await page({ reply: (c) => (c.kind === 'spoken' ? 'abort' : { status: 200, body: { ok: true } }) });
  await open(p); await p.waitForSelector('.vd-mic');
  await record(p); await p.waitForSelector('.vd-why');
  t(await p.locator('#vd-text').isVisible() && /didn't go through, so type it instead/.test(await txt(p)) && !(await flagOf(p)), 'failed upload falls back to typing and uses nothing');
  await p.fill('#vd-text', CAUTION); await p.click('text=Check my answer'); await p.waitForSelector('#vd-result:not([hidden])');
  t(/100%/.test(await txt(p)) && flagGood(await flagOf(p)), 'the typed go then works and locks');
  await ctx.close();
  t.done();
});

test('"busy" (a recording already in flight, or the day\'s cap): typing instead, nothing used up', async () => {
  const t = checks();
  for (const status of [429, 503]) {
    const { ctx, p, calls } = await page({ reply: (c) => (c.kind === 'spoken' ? { status, body: { error: 'busy' } } : { status: 200, body: { ok: true } }) });
    await open(p); await p.waitForSelector('.vd-mic');
    await record(p); await p.waitForSelector('.vd-why');
    const s = await txt(p);
    t(await p.locator('#vd-text').isVisible() && (await p.locator('.vd-mic').count()) === 0 && /Recordings are busy right now, so type it instead/.test(s) && !(await flagOf(p)), `busy (${status}): falls back to typing and uses nothing`);
    await p.fill('#vd-text', CAUTION); await p.click('text=Check my answer'); await p.waitForSelector('#vd-result:not([hidden])');
    t(/100%/.test(await txt(p)) && flagGood(await flagOf(p)) && calls.map((c) => c.kind).join() === 'spoken,json', `busy (${status}): the typed go then works and locks`);
    await ctx.close();
  }
  t.done();
});

test('no words heard (422): try again, not locked', async () => {
  const t = checks();
  const { ctx, p } = await page({ reply: () => ({ status: 422, body: { error: 'empty' } }) });
  await open(p); await p.waitForSelector('.vd-mic');
  await record(p); await p.waitForTimeout(400);
  t(/didn't catch any words/.test(await txt(p)) && !(await flagOf(p)) && await p.locator('.vd-mic').count() === 1, 'no words heard: try again, nothing used');
  await ctx.close();
  t.done();
});

test('microphone refused, no MediaRecorder, or Turnstile not set up: typing', async () => {
  const t = checks();
  let { ctx, p, calls } = await page({ mode: 'denied' });
  await open(p); await p.waitForSelector('.vd-mic');
  await p.click('.vd-mic'); await p.waitForTimeout(150);
  t(await p.locator('#vd-text').isVisible() && /microphone was blocked/i.test(await txt(p)), 'refused microphone falls back to typing');
  await ctx.close();
  ({ ctx, p } = await page({ mode: 'none' }));
  await open(p); await p.waitForSelector('#vd-text');
  t((await p.locator('.vd-mic').count()) === 0 && /can't record here/.test(await txt(p)), 'no recorder: typing only');
  await ctx.close();
  ({ ctx, p, calls } = await page({ cfg: { turnstileSiteKey: '' } }));
  await open(p); await p.waitForSelector('#vd-text');
  t((await p.locator('.vd-mic').count()) === 0 && /isn't switched on here yet/.test(await txt(p)), 'no Turnstile key: no recording offered');
  await p.fill('#vd-text', CAUTION); await p.click('text=Check my answer'); await p.waitForSelector('#vd-result:not([hidden])');
  t(calls.length === 0 && flagGood(await flagOf(p)), 'no Turnstile key: typed go counted on the device only');
  await ctx.close();
  t.done();
});

test('one minute at most: the timer, then it stops itself and is sent', async () => {
  const t = checks();
  const { ctx, p, calls } = await page({ clock: true, reply: () => ({ status: 200, body: { text: CAUTION } }) });
  await open(p); await p.waitForSelector('.vd-mic');
  await p.click('.vd-mic'); await p.clock.runFor(30000);
  t(calls.length === 0 && /0:30 of 1:00/.test(await txt(p)), 'timer shows the time used', ((await txt(p)).match(/\d:\d\d of 1:00/) || [])[0]);
  await p.clock.runFor(31000); await p.clock.runFor(1000);
  await p.waitForSelector('#vd-result:not([hidden])', { timeout: 5000 }).catch(() => {});
  t(calls.length === 1, 'recording stops itself at one minute and is sent');
  await ctx.close();
  t.done();
});

test('with the store flag on, the prompt has the App Store and Google Play buttons', async () => {
  const t = checks();
  const { ctx, p } = await page({ flag: JSON.stringify({ v: 2, until: Date.now() + DAY }), cfg: { showStoreButtons: true, appStoreUrl: 'https://apps.apple.com/app/id1', playStoreUrl: 'https://play.google.com/store/apps/details?id=x' } });
  await open(p); await p.waitForSelector('#vd-had');
  t((await p.locator('.vd-badges a').count()) === 2 && !/Coming soon/.test(await txt(p)), 'store flag on: App Store and Google Play buttons in the prompt');
  await ctx.close();
  t.done();
});

test('keyboard and accessibility (axe), light and dark, before and after the go', async () => {
  const t = checks();
  const { ctx, p } = await page({ viewport: { width: 1280, height: 900 }, bypassCSP: true, reply: (c) => (c.kind === 'json' ? { status: 200, body: { ok: true } } : { status: 200, body: { text: CAUTION.replace('harm', 'help') } }) });
  await open(p); await p.waitForSelector('.vd-mic');
  const seen = [];
  for (let i = 0; i < 18; i++) { await p.keyboard.press('Tab'); seen.push(await p.evaluate(() => { const a = document.activeElement; return a ? (a.id || a.getAttribute('data-id') || a.textContent.trim().slice(0, 24)) : ''; })); }
  t(['caution', 'esd-arrest', 'Record your answer', 'Type it instead'].every((x) => seen.includes(x)), 'controls reachable by Tab', seen.join(' | '));
  await p.addScriptTag({ content: AXE });
  const axe = async (label) => {
    const v = await p.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] })).violations.map((x) => `${x.id} (${x.impact}): ${x.nodes.length} ${x.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(', ')}`));
    t(v.length === 0, `axe ${label}: no violations`, v.join(' || '));
  };
  await axe('before the go (light)');
  await p.emulateMedia({ colorScheme: 'dark' }); await axe('before the go (dark)');
  await record(p); await p.waitForSelector('#vd-result:not([hidden])'); await p.click('text=Show answer');
  await axe('after the go (dark)');
  await p.emulateMedia({ colorScheme: 'light' }); await axe('after the go (light)');
  await ctx.close();
  t.done();
});

test('no console or script errors on any of the above', () => {
  assert.deepEqual(errors, []);
});
