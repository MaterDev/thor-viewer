// control-system v1: controller intents (worldbuilding docs/architecture.md §9). Runs an ISOLATED viewer (port 4853)
// with its own agent-browser session, profile, stream and state files, so it never touches Key's viewer or his
// `thor` session. A fake gamepad in a headless page drives the real public/app.js through Stream mode.
//   node --import /home/key/.local/share/playwright-mcp/platform-linux.mjs test/intents.mjs      (npm run test:intents)
// Live is a hand check on the device (see CLAUDE.md); test/live.mjs covers the bridge's key path headlessly.
import { spawn, execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname, V = 'http://127.0.0.1:4853', FPORT = 4859, F = `http://127.0.0.1:${FPORT}`;
const tmp = mkdtempSync(join(tmpdir(), 'thor-intents-'));
const SESS = ['--session', 'intenttest', '--profile', join(tmp, 'profile')];
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === '' ? '' : '  (' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) + ')'}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ab = (args, timeout = 30000) => new Promise(r => execFile('/home/key/.local/bin/agent-browser', args, { timeout, env: { ...process.env, THOR_GATE: 'off' } }, (e, out) => r(String(out || '').trim())));
const inPage = async js => { let o = await ab([...SESS, 'eval', js]); try { while (typeof o === 'string') o = JSON.parse(o); } catch {} return o; };
const get = p => fetch(V + p).then(r => r.json());
const key = (b) => fetch(V + '/api/input/key', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.status);
async function until(fn, ms = 10000) { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(250); } return v; }
const reset = () => inPage('__keys = []; __ups = []; __clicks = 0; scrollTo(0, 0); document.getElementById("go").focus(); 1');
const log = () => inPage('JSON.stringify({ keys: __keys, ups: __ups, clicks: __clicks, y: scrollY, url: location.pathname })');

const procs = [];
let browser;
try {
  procs.push(spawn(process.execPath, ['test/fixtures/serve.mjs'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, PORT: String(FPORT) } }));
  await sleep(400);
  await ab([...SESS, 'open', `${F}/intents-off.html`]);          // history: the twin first, so a long B goes back to it
  await ab([...SESS, 'open', `${F}/intents.html`]);
  let st = await ab([...SESS, 'stream', 'status']);
  if (!/127\.0\.0\.1:\d+/.test(st)) st = await ab([...SESS, 'stream', 'enable']);
  const sport = (st.match(/127\.0\.0\.1:(\d+)/) || [])[1];
  check('isolated session has a stream', !!sport, st);
  procs.push(spawn(process.execPath, ['server.mjs'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, PORT: '4853', HEADLESS_AB_ARGS: SESS.join(' '),
    THOR_STREAM_WS: `ws://127.0.0.1:${sport}/`, LIVE_CDP: 'http://127.0.0.1:9', LIVE_NOTIFY: '0', LIVE_MODE_FILE: join(tmp, 'mode'), LIVE_MODE_LOG: join(tmp, 'modes.log'),
    LIVE_HEAT_FILE: join(tmp, 'heat.json'), THOR_TABS_FILE: join(tmp, 'tabs.json'), THOR_PINS_FILE: join(tmp, 'pins.json'), THOR_THEME_FILE: join(tmp, 'theme'),
    THOR_APP_STATE_FILE: join(tmp, 'app-state.json') } }));
  await until(() => fetch(V + '/').then(r => r.ok, () => false));

  console.log('server: the tag and the key endpoint');
  const i1 = await get('/api/input/intents');
  check('opted-in page detected (keys-v1)', i1.ok === true && i1.intents === 'keys-v1' && i1.url === `${F}/intents.html`, i1);
  await reset();
  const s1 = [await key({ type: 'down', key: 'Enter' }), await key({ type: 'up', key: 'Enter' })];
  const l1 = await until(async () => { const l = await log(); return l.clicks ? l : null; }, 4000) || await log();
  check('POST /api/input/key Enter: trusted keydown with keyCode 13, and it clicks the focused button',
    s1.every(c => c === 200) && l1.clicks === 1 && l1.keys.some(k => k.key === 'Enter' && k.trusted && k.keyCode === 13), { s1, l1 });
  await key({ type: 'down', key: 'PageDown', alt: true }); await key({ type: 'up', key: 'PageDown', alt: true });
  const l1b = await until(async () => { const l = await log(); return l.keys.some(k => k.key === 'PageDown') ? l : null; }, 4000);
  check('Alt+PageDown arrives with altKey and keyCode 34', !!l1b?.keys.some(k => k.key === 'PageDown' && k.alt && k.keyCode === 34 && k.trusted), l1b);
  check('a printing key is refused', (await key({ type: 'down', key: 'a' })) === 409);

  console.log('client: a fake pad drives the real viewer');
  const { chromium } = createRequire('/home/key/.local/share/playwright-mcp/node_modules/')('playwright-core');
  browser = await chromium.launch({ executablePath: '/data/data/com.termux/files/usr/bin/chromium-browser', headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const pg = await browser.newPage({ viewport: { width: 1000, height: 600 } });
  await pg.addInitScript(() => {
    window.__pad = { id: 'Test pad', index: 0, connected: true, mapping: '', timestamp: 0, axes: [0, 0, 0, 0],
      buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })) };
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [window.__pad] });
  });
  const btn = (i, on) => pg.evaluate(([i, on]) => { __pad.buttons[i].pressed = on; __pad.buttons[i].value = on ? 1 : 0; }, [i, on]);
  const axis = (i, v) => pg.evaluate(([i, v]) => { __pad.axes[i] = v; }, [i, v]);
  const hold = async (i, ms) => { await btn(i, true); await sleep(ms); await btn(i, false); };
  await pg.goto(`${V}/?stream=ws://127.0.0.1:${sport}/`);
  const on = await until(() => pg.evaluate(() => document.body.dataset.intents), 10000);
  check('viewer turns intents on for the opted-in page', on === 'keys-v1', on);
  await sleep(1500);                                             // the viewer samples the sticks' rest position first

  await reset();
  await hold(1, 150);                                            // A (DEFAULT_BIND.tap = 1)
  const l2 = await until(async () => { const l = await log(); return l.clicks ? l : null; }, 4000) || await log();
  check('A -> trusted Enter, which clicks the focused button', l2.clicks === 1 && l2.keys.length === 1 && l2.keys[0].key === 'Enter' && l2.keys[0].trusted, l2);

  await reset();
  await hold(13, 1200);                                          // D-pad down, held: 400 ms then every 80 ms
  await sleep(600);
  const l3 = await log(), downs = l3.keys.filter(k => k.key === 'ArrowDown');
  check(`D-pad held 1.2 s -> ${downs.length} trusted ArrowDown keydowns (auto-repeat), then a keyup`,
    downs.length >= 5 && downs.length <= 14 && downs.every(k => k.trusted && k.keyCode === 40) && l3.ups.includes('ArrowDown'), l3);

  await reset();
  await axis(1, 0.9); await sleep(250); await axis(1, 0); await sleep(500);   // left stick: a flick is one arrow
  const l4 = await log();
  check('left stick flick -> one ArrowDown (digitised)', l4.keys.filter(k => k.key === 'ArrowDown').length === 1 && l4.ups.includes('ArrowDown'), l4);

  await reset();
  await hold(2, 150); await sleep(600);                          // B tap (DEFAULT_BIND.back = 2)
  const l5 = await log();
  check('B tap -> Escape, and the page stays', l5.keys.some(k => k.key === 'Escape' && k.trusted) && l5.url === '/intents.html', l5);

  await reset();
  await axis(3, 0.9); await sleep(700); await axis(3, 0); await sleep(500);   // right stick still scrolls
  const l6 = await log();
  check('right stick scrolls an opted-in page and sends no keys', l6.y > 0 && l6.keys.length === 0, l6);

  const app = await get('/api/app'), ds = await inPage('document.documentElement.dataset.input || ""');
  check('app contract: input = controller after pad use, pushed into the page', app.state.input === 'controller' && ds === 'controller', { app: app.state, ds });

  await reset();
  await btn(13, true); await sleep(250);
  await pg.click('#tabsBtn'); await sleep(700);                  // opening the drawer releases the held key
  const l7 = await log();
  check('opening the drawer releases a held arrow', l7.ups.includes('ArrowDown'), l7);
  await btn(13, false); await pg.evaluate(() => closeDrawer()); await sleep(300);

  await pg.mouse.click(500, 300);                                // a tap on the picture: input = touch
  const t = await until(async () => (await get('/api/app')).state.input === 'touch', 4000);
  check('app contract: input = touch after a tap', !!t);

  await hold(2, 900);                                            // B held past 600 ms: viewer back
  const back = await until(async () => (await ab([...SESS, 'get', 'url'])).endsWith('/intents-off.html'), 8000);
  check('B held 600 ms -> viewer back (not Escape)', !!back);
  const off = await until(() => pg.evaluate(() => !document.body.dataset.intents), 6000);
  check('the twin without the tag turns intents off', off);
  const i2 = await get('/api/input/intents');
  check('server: twin has no tag', i2.ok === false && i2.url === `${F}/intents-off.html`, i2);
  check('server refuses keys for the twin', (await key({ type: 'down', key: 'Enter' })) === 409);

  await sleep(800); await reset();
  await hold(13, 700); await sleep(600);                         // D-pad on the twin: today's behaviour
  const l8 = await log();
  check('twin: D-pad sends NO keys and still scrolls', l8.keys.length === 0 && l8.ups.length === 0 && l8.y > 0, l8);
} catch (e) {
  check('test ran to completion', false, String(e?.stack || e));
} finally {
  await browser?.close().catch(() => {});
  for (const p of procs) p.kill();
  await ab([...SESS, 'close']);
  rmSync(tmp, { recursive: true, force: true });
  const failed = results.filter(x => !x).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed || !results.length ? 1 : 0);
}
