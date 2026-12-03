// Live Page Mode end-to-end test, without the device and without touching the `thor` session.
//
// Two throwaway headless sessions with their own profiles:
//   livetest-host  hosts the viewer page (stands in for Key's installed app); its CDP port is the
//                  bridge's endpoint (LIVE_CDP), so no adb is involved.
//   livetest-park  stands in for the `thor` session that Live mode must freeze and resume.
// A fixture server plays the dev page shown live. Run: node test/live.mjs
import { execFile, spawn } from 'node:child_process';
import { createServer, connect as tcp } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const AB = process.env.AGENT_BROWSER || '/home/key/.local/bin/agent-browser';
const VIEWER = 4857, FIXTURE = 4858;
const V = `http://127.0.0.1:${VIEWER}`, F = `http://127.0.0.1:${FIXTURE}`;
const tmp = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'live-test-'));
const HOST = ['--session', 'livetest-host', '--profile', join(tmp, 'host')];
const PARK = ['--session', 'livetest-park', '--profile', join(tmp, 'park')];

const ab = (args, ms = 60000) => new Promise(res => execFile(AB, args, { timeout: ms, killSignal: 'SIGKILL' }, (e, out) => res(String(out || '').trim())));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = async p => (await fetch(V + p)).json();
const post = async (p, b) => (await fetch(V + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b || {}) })).json();
const evalHost = async js => { const o = await ab([...HOST, 'eval', js]); try { return JSON.parse(o); } catch { return o; } };
async function until(fn, ms = 12000) { const end = Date.now() + ms; let v; while (Date.now() < end) { if ((v = await fn())) return v; await sleep(400); } return v; }

let pass = 0, fail = 0;
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : '\n        ' + JSON.stringify(detail)}`); };
const procs = [];
// A TCP proxy in front of the host browser's CDP port, so the test can cut CDP like a lost adb forward.
function cdpProxy(listenPort, targetPort) {
  const socks = new Set(); let blocked = false;
  const srv = createServer(c => {
    if (blocked) return c.destroy();
    const u = tcp(targetPort, '127.0.0.1'); socks.add(c); socks.add(u);
    c.pipe(u); u.pipe(c);
    const end = () => { c.destroy(); u.destroy(); socks.delete(c); socks.delete(u); };
    c.on('error', end); u.on('error', end); c.on('close', end); u.on('close', end);
  }).listen(listenPort, '127.0.0.1');
  return { cut() { blocked = true; for (const x of socks) x.destroy(); }, heal() { blocked = false; }, close() { srv.close(); } };
}
let proxy = null;
function serve(cmd, args, env) { const p = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: process.env.LIVE_TEST_VERBOSE ? 'inherit' : 'ignore' }); procs.push(p); return p; }   // LIVE_TEST_VERBOSE=1 shows server output

try {
  serve(process.execPath, ['test/fixtures/serve.mjs'], { PORT: String(FIXTURE) });
  await ab([...PARK, 'open', `${F}/?p=1#h`]);
  await ab([...HOST, 'open', 'about:blank']);
  const cdp = await ab([...HOST, 'get', 'cdp-url']);
  const port = (cdp.match(/127\.0\.0\.1:(\d+)/) || [])[1];
  check('host browser exposes CDP', !!port, cdp);
  proxy = cdpProxy(4856, Number(port));
  const setTemp = c => writeFileSync(join(tmp, 'thermal'), String(c * 1000));
  setTemp(50);
  serve(process.execPath, ['server.mjs'], { PORT: String(VIEWER), LIVE_CDP: 'http://127.0.0.1:4856', LIVE_PAUSE_HEADLESS: 'always',
    LIVE_THERMAL_FILE: join(tmp, 'thermal'), LIVE_HEAT_HOLD_MS: '2000', LIVE_HEAT_FILE: join(tmp, 'heat.json'),
    HEADLESS_AB_ARGS: PARK.join(' '), LIVE_NOTIFY: '0', LIVE_MODE_FILE: join(tmp, 'mode'), LIVE_MODE_LOG: join(tmp, 'modes.log'),
    THOR_TABS_FILE: join(tmp, 'tabs.json'), THOR_THEME_FILE: join(tmp, 'theme'), THOR_APP_STATE_FILE: join(tmp, 'app-state.json') });
  // Tabs are one shared list owned by the server: the (test) headless page shows the fixture, and Live starts on it.
  await ab([...PARK, 'open', `${F}/`]);
  // A ticking page in the headless session: rAF and timer counters, some scroll.
  await ab([...PARK, 'eval', "window.__n=0;(function f(){__n++;requestAnimationFrame(f)})();window.__t=0;setInterval(()=>__t++,100);document.body.style.height='3000px';scrollTo(0,321);1"]);
  await until(() => fetch(V + '/').then(r => r.ok, () => false), 8000);
  const tick = async () => { let o = await ab([...PARK, 'eval', 'JSON.stringify([__n,__t,location.href,scrollY])'], 8000); try { o = JSON.parse(o); o = JSON.parse(o); } catch {} return o; };
  const hA = await tick(), tA = Date.now();

  // Enter Live mode on load, with one live tab on the fixture.
  await ab([...HOST, 'open', `${V}/manifest.webmanifest`]);
  await evalHost(`localStorage.setItem('thorMode','live'); 1`);
  await ab([...HOST, 'open', `${V}/`]);
  const st = await until(async () => { const s = await get('/api/live/status'); return s.attached && s.frameUrl ? s : null; });
  check('bridge attaches to the viewer page and finds the live frame', st?.frameUrl === `${F}/`, st);

  console.log('one GPU: the headless page is frozen while Live is on');
  const mode1 = await get('/api/mode');
  check('mode is live', mode1.mode === 'live', mode1);
  await sleep(5000);                                    // let the frozen headless page sit
  const idle = await evalHost(`JSON.stringify({ws: typeof ws === 'undefined' ? null : (ws && ws.readyState), hidden: document.getElementById('screen').classList.contains('hidden'), streamOn})`);
  check('viewer: no stream socket, canvas hidden', (() => { const o = JSON.parse(idle); return o.ws == null && o.hidden && o.streamOn === false; })(), idle);

  console.log('the gate routes an agent to the live page (no flags)');
  const gate = (args) => new Promise(res => execFile(join(ROOT, 'tools/agent-browser-gate'), args, { timeout: 60000,
    env: { ...process.env, THOR_VIEWER_URL: V, THOR_GATE_REAL: '/home/key/.local/share/agent-browser/bin/agent-browser', AGENT_BROWSER_SESSION: 'thor', THOR_GATE: 'on', THOR_GATE_LIVE_SESSION: 'livetest-gate' } },
    (e, out, err) => res({ code: e?.code ?? 0, out: String(out) + String(err) })));
  const gs = await gate(['snapshot', '-i']);
  check('gate: snapshot shows the live frame', /button "Add one"/.test(gs.out), gs.out.slice(0, 300));
  const gu = await gate(['get', 'url']);
  check('gate: get url is the live page', gu.out.trim() === `${F}/`, gu);
  const gc = await gate(['close']);
  check('gate: close is refused', gc.code === 64, gc);
  await ab(['--session', 'livetest-gate', 'close'], 20000);

  console.log('the agent drives the live frame');
  const snap = await ab([...HOST, 'snapshot', '-i']);
  const ref = (snap.match(/button "Add one" \[ref=(e\d+)\]/) || [])[1];
  check('snapshot reaches inside the frame', !!ref, snap.slice(0, 300));
  if (ref) { await ab([...HOST, 'click', '@' + ref]); await ab([...HOST, 'click', '@' + ref]); }
  const count = await post('/api/live/eval', { expression: "document.getElementById('count').textContent" });
  check('clicks landed in the live page', count.value === '2', count);
  const logs = await until(async () => { const l = await get('/api/live/logs'); return l.some(x => x.text === 'count 2') ? l : null; }, 5000);
  check('live page console reaches the viewer logs', !!logs, logs);
  await post('/api/live/eval', { expression: "setTimeout(() => { throw new Error('fixture boom'); }); 1" });
  check('uncaught errors reach the logs', !!(await until(async () => (await get('/api/live/logs')).some(x => x.type === 'error' && /fixture boom/.test(x.text)), 5000)));
  const viewerLogs = await evalHost(`document.getElementById('log').textContent`);
  check('...and show in the viewer console overlay', /count 2/.test(viewerLogs) && /fixture boom/.test(viewerLogs), viewerLogs);

  const deep = `${F}/page2.html?scene=7&seed=42`;
  await evalHost(`nav.open('${deep}'); 1`);
  const s2 = await until(async () => { const s = await get('/api/live/status'); return s.frameUrl === deep && s.title ? s : null; });
  check('address bar opens a URL in the frame; title tracked', s2?.title === 'Live fixture two', s2);
  await post('/api/live/nav', { op: 'back' });
  check('back goes back inside the frame', !!(await until(async () => (await get('/api/live/status')).frameUrl === `${F}/`, 6000)));
  await post('/api/live/nav', { op: 'forward' });
  await until(async () => (await get('/api/live/status')).frameUrl === deep, 6000);

  console.log('controller intents in Live (control-system v1; Android Chrome stays a hand check)');
  await evalHost(`nav.open('${F}/intents.html'); 1`);
  const li = await until(async () => { const r = await get('/api/input/intents'); return r.ok ? r : null; }, 8000);
  check('live: the opted-in page is detected over CDP', li?.intents === 'keys-v1', li || await get('/api/input/intents'));
  await post('/api/input/key', { type: 'down', key: 'Enter' }); await post('/api/input/key', { type: 'up', key: 'Enter' });
  const lc = await until(async () => { const r = await post('/api/live/eval', { expression: 'JSON.stringify([__clicks, __keys])' }); const v = JSON.parse(r.value || '[0,[]]'); return v[0] ? v : null; }, 5000);
  check('live: the key reaches the frame as a trusted Enter that clicks', lc?.[0] === 1 && lc[1].some(k => k.key === 'Enter' && k.trusted && k.keyCode === 13), lc);
  await evalHost(`nav.open('${deep}'); 1`);
  const lo = await until(async () => { const r = await get('/api/input/intents'); return r.url === deep && !r.ok ? r : null; }, 8000);
  check('live: a page without the tag is read as closed and refuses keys', !!lo && (await post('/api/input/key', { type: 'down', key: 'Enter' })).ok === false, lo);

  console.log('borrowing (agent needs its headless page)');
  await post('/api/live/eval', { expression: 'window.__n=0;(function f(){__n++;requestAnimationFrame(f)})();1' });
  await sleep(500);
  const l0 = (await post('/api/live/eval', { expression: '__n' })).value;
  const b1 = await post('/api/mode/borrow', { owner: 'test-a', ms: 20000 });
  check('borrow accepted', b1.ok && b1.mode === 'borrowed', b1);
  const hB = await tick(), tB = Date.now();
  const effFps = (hB[0] - hA[0]) / ((tB - tA) / 1000);   // includes the ~1s before the freeze landed
  check(`headless page was frozen during Live: ${effFps.toFixed(1)} rAF/s over ${Math.round((tB - tA) / 1000)}s (60 when running)`, effFps < 20, { hA, hB });
  const b2 = await post('/api/mode/borrow', { owner: 'test-b' });
  check('a second borrower is refused', !b2.ok && /already borrowed by test-a/.test(b2.reason), b2);
  check('the live page refuses evals while paused (no hang)', /paused/.test((await post('/api/live/eval', { expression: '1' })).reason || ''));
  await sleep(2000); const hC = await tick();
  check('headless page runs during the borrow', hC[0] - hB[0] > 30, { hB, hC });
  check('only the owner can give back', !(await post('/api/mode/return', { owner: 'test-b' })).ok);
  const r1 = await post('/api/mode/return', { owner: 'test-a' });
  check('give back -> live', r1.ok && r1.mode === 'live', r1);
  const l1 = (await post('/api/live/eval', { expression: '__n' })).value;
  check('live page was paused during the borrow (~2.5s)', l1 - l0 < 30, { l0, l1 });
  await sleep(1500); const l2 = (await post('/api/live/eval', { expression: '__n' })).value;
  check('live page running again', l2 - l1 > 30, { l1, l2 });
  check('the paused note is gone', (await evalHost(`String(!!document.getElementById('liveNote'))`)) === 'false');
  await post('/api/mode/borrow', { owner: 'crashy', ms: 1500 });
  check('a borrow nobody returns times out back to live', !!(await until(async () => (await get('/api/mode')).mode === 'live', 6000)));

  console.log('leaving Live mode');
  await sleep(1000);
  await evalHost(`live.exit(); 1`);
  check('mode back to stream', !!(await until(async () => (await get('/api/mode')).mode === 'stream', 8000)));
  const a0 = await tick(); await sleep(1500); const a1 = await tick();
  check('headless page resumed where it was (URL with params, scroll, JS state)', a0[2] === `${F}/?p=1#h` && a0[3] === 321 && a0[0] >= hC[0], { hC, a0 });
  check('...and is ticking again at speed', a1[0] - a0[0] > 30, { a0, a1 });
  const log = await import('node:fs').then(fs => fs.readFileSync(join(tmp, 'modes.log'), 'utf8'));
  check('mode changes are logged', /stream -> live/.test(log) && /live -> borrowed/.test(log) && /timed out/.test(log) && /live -> stream/.test(log), log);

  console.log('the viewer page navigating away ends Live (regression: on-device run stayed "live")');
  await evalHost(`localStorage.setItem('thorMode','live'); 1`);
  await ab([...HOST, 'open', `${V}/`]);
  check('back in live', !!(await until(async () => (await get('/api/live/status')).attached, 12000)));
  await ab([...HOST, 'open', `${F}/page2.html`]);
  check('navigating the viewer away -> stream, detached', !!(await until(async () => { const m = await get('/api/mode'), st = await get('/api/live/status'); return m.mode === 'stream' && !st.attached && st.clients === 0; }, 8000)));

  console.log('heat guard (simulated thermometer)');
  await ab([...HOST, 'open', `${V}/`]);
  check('live for the heat test', !!(await until(async () => (await get('/api/live/status')).attached, 12000)));
  setTemp(85);
  const hot = await until(async () => { const v = JSON.parse(await evalHost(`JSON.stringify({mode, notice: document.getElementById('notice')?.textContent || ''})`)); return v.mode === 'stream' && /Too hot/.test(v.notice) ? v : null; }, 10000);
  check('above 80C for the hold time -> Stream with "Too hot" and a Back to Live button', !!hot && /Back to Live/.test(hot.notice), hot);
  check('...server in stream (no auto-return)', (await get('/api/mode')).mode === 'stream');
  setTemp(50);
  await evalHost(`document.querySelector('#notice button').click(); 1`);
  check('Back to Live works', !!(await until(async () => (await get('/api/live/status')).attached, 12000)));
  await evalHost(`document.getElementById('heatBtn').click(); 1`);
  const hs = await until(async () => { const h = await get('/api/heat'); return h.on === false ? h : null; }, 5000);
  check('the switch turns the guard off for 30 min (server state)', !!hs && hs.offUntil - Date.now() > 29 * 60000, hs);
  setTemp(90); await sleep(4000);
  check('guard off: hot does not leave Live', (await get('/api/mode')).mode === 'live');
  await ab([...HOST, 'open', `${V}/`]);
  const badge = await until(async () => { const t = await evalHost(`document.getElementById('heatLeft').classList.contains('hidden') ? '' : document.getElementById('heatLeft').textContent`); return /\d+m/.test(t) ? t : null; }, 8000);
  check('after a reload the switch still shows off with time left', !!badge, badge);
  await evalHost(`document.getElementById('heatBtn').click(); 1`);
  check('tapping again turns it back on', !!(await until(async () => (await get('/api/heat')).on, 5000)));
  setTemp(50);

  console.log('auto-fallback to Stream');
  await ab([...HOST, 'open', `${V}/`]);
  check('live again', !!(await until(async () => (await get('/api/live/status')).attached, 12000)));
  proxy.cut();                                         // like the adb forward going away
  const fell = await until(async () => { const m = await get('/api/mode'); if (m.mode !== 'stream') return null;
    const v = JSON.parse(await evalHost(`JSON.stringify({mode, notice: document.getElementById('notice')?.textContent || '', saved: localStorage.getItem('thorMode'), stream: streamOn})`)); return v.mode === 'stream' ? v : null; }, 10000);
  check('lost CDP -> viewer back in Stream with a notice; Key\'s choice kept', fell && /Live is unavailable/.test(fell.notice) && fell.saved === 'live' && fell.stream, fell);
  const f0 = await tick(); await sleep(1200); const f1 = await tick();
  check('...and the headless page is not left paused', f1[0] - f0[0] > 30, { f0, f1 });
  await ab([...HOST, 'open', `${V}/`]);              // Live again, but CDP is still down
  const fell2 = await until(async () => { const v = JSON.parse(await evalHost(`JSON.stringify({mode, notice: document.getElementById('notice')?.textContent || ''})`)); return v.mode === 'stream' && v.notice ? v : null; }, 12000);
  check('Live cannot start -> Stream with a notice', !!fell2 && /no CDP endpoint/.test(fell2.notice), fell2);
  check('...server in stream, nothing paused', (await get('/api/mode')).mode === 'stream');
  proxy.heal();

  console.log('crash safety');
  const crash = `import('${ROOT}headless.mjs').then(async m => { await m.freezeHeadless(); process.exit(0); })`;
  await new Promise(r => execFile(process.execPath, ['-e', crash], { env: { ...process.env, HEADLESS_AB_ARGS: PARK.join(' ') }, timeout: 30000 }, r));
  const c0 = await tick(); await sleep(1500); const c1 = await tick();
  check('a process that froze the headless page and died leaves it running', c1[0] - c0[0] > 30, { c0, c1 });
  const s3 = await get('/api/live/status');
  check('bridge detached', !s3.attached, s3);
} catch (e) {
  check('test ran without throwing', false, String(e?.stack || e));
} finally {
  await ab([...HOST, 'close'], 20000); await ab([...PARK, 'close'], 20000);
  for (const p of procs) p.kill();
  proxy?.close();
  await ab(['--session', 'livetest-gate', 'close'], 20000);
  rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
