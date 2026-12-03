// Live Page Mode, client side. Loaded on first use (dynamic import from app.js).
//
// The real page runs in <iframe name="thorLive"> filling the viewer; Key touches it directly.
// The server (live-bridge.mjs) attaches over CDP to THIS viewer page (matched by a token) and
// reports the frame's URL, title, console and errors as server-sent events. The agent drives the
// same frame through that CDP target (see tools/live-agent.sh).
//
// Tabs are ONE list shared with Stream, owned by the viewer server (/api/shared-tabs): entering Live reads it
// (starting on the stream's active tab), every change here writes it, and leaving Live points the headless page
// at the active URL. Only the active tab is loaded; switching reloads it, so hidden tabs never run.
const FRAME_NAME = 'thorLive';
const OLD_STORE = 'thorLiveTabs';                         // the old per-browser Live list: removed, the server owns tabs now
const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })
  .then(r => r.json()).catch(() => ({ ok: false, reason: 'viewer server not reachable' }));

export function create(shell) {
  let state = { tabs: [], active: null, next: 1 };
  try { localStorage.removeItem(OLD_STORE); } catch {}
  const save = () => post('/api/shared-tabs', state);
  const token = (crypto.randomUUID?.() || String(Math.random()).slice(2)) + '';
  window.__thorLiveToken = token;                        // how the server finds this page over CDP

  let frameEl = null, emptyEl = null, noteEl = null, events = null, on = false;
  function note(until) {                                  // shown just before the server freezes this page
    if (!until) { noteEl?.remove(); noteEl = null; return; }
    if (!noteEl) { noteEl = document.createElement('div'); noteEl.id = 'liveNote'; document.body.appendChild(noteEl); }
    noteEl.textContent = `Paused: an agent is using its own browser · resumes by ${new Date(until).toTimeString().slice(0, 8)} · "Resume now" is in the notification`;
  }
  const activeTab = () => state.tabs.find(t => t.id === state.active) || null;
  const publishTabs = () => shell.setTabs(state.tabs.map(t => ({ id: t.id, title: t.title || t.url, url: t.url, active: t.id === state.active })));

  function show(url) {
    if (!url) {                                           // nothing to show: remove the frame entirely
      frameEl?.remove(); frameEl = null;
      if (!emptyEl) { emptyEl = document.createElement('div'); emptyEl.id = 'liveEmpty'; emptyEl.textContent = 'live · open an address (top right)'; document.body.prepend(emptyEl); }
      shell.setUrl(''); return;
    }
    emptyEl?.remove(); emptyEl = null;
    if (!frameEl) {
      frameEl = document.createElement('iframe');
      frameEl.id = 'liveFrame'; frameEl.name = FRAME_NAME;
      frameEl.allow = 'fullscreen; gamepad; autoplay; clipboard-read; clipboard-write; xr-spatial-tracking; accelerometer; gyroscope';
      document.body.prepend(frameEl);
    }
    if (frameEl.src !== url) frameEl.src = url;
    shell.setUrl(url);
  }

  function onEvent(ev) {
    const t = activeTab();
    if (ev.type === 'url' && ev.url && !ev.url.startsWith('about:')) {
      if (t && t.url !== ev.url) { t.url = ev.url; save(); publishTabs(); }
      shell.setUrl(ev.url); shell.addHistory(ev.url); shell.navigated?.(ev.url);
    } else if (ev.type === 'intents') shell.intents?.(ev); else if (ev.type === 'title' && t) { t.title = ev.title; save(); publishTabs(); }
    else if (ev.type === 'console' || ev.type === 'error') shell.addLog(ev.level || 'log', ev.text);
    else if (ev.type === 'mode') note(ev.mode === 'borrowed' ? ev.until : 0);
    else if (ev.type === 'open' && ev.url) this_.open(ev.url);   // the agent asked to open a page
    else if (ev.type === 'tab-new') { this_.tabNew(); if (ev.url) this_.open(ev.url); }   // ...in a new tab
    else if (ev.type === 'tab-switch' && ev.id) this_.tabSwitch(ev.id);
    else if (ev.type === 'tab-close' && ev.id) this_.tabClose(ev.id);
    else if (ev.type === 'fallback' && on) shell.fallback(ev.reason, ev.heat);
    else if (ev.type === 'state' && ev.attached === false && on && ev.reason) shell.addLog('warning', 'live: ' + ev.reason);
  }

  async function attach() {
    let failures = 0, opened = false;
    events = new EventSource('/api/live/events');       // closing it ends the server's CDP attachment
    events.onmessage = m => { try { onEvent(JSON.parse(m.data)); } catch {} };
    events.onopen = () => {
      failures = 0;
      if (opened && on) start();                          // the server restarted: attach again
      opened = true;
    };
    events.onerror = () => { if (on && ++failures >= 3) shell.fallback('The viewer server is not answering.'); };
    await start();
  }
  async function start() {
    const r = await post('/api/live/start', { token });
    if (!on) return;
    if (!r.ok) shell.fallback(r.reason || 'unknown reason');
    else shell.addLog('info', 'live: agent attached to this page');
  }

  const this_ = {
    async enter() {
      on = true; shell.status('');
      try { const s = await (await fetch('/api/shared-tabs', { cache: 'no-store' })).json(); if (s && Array.isArray(s.tabs)) state = s; } catch {}   // read while still Stream: the headless tabs
      if (!on) return;
      if (!state.tabs.length) {                         // nothing shared yet: take the page the stream was showing
        const u = shell.streamUrl();
        if (/^https?:\/\//.test(u)) { state.tabs.push({ id: 'L' + state.next++, url: u, title: '' }); state.active = state.tabs[0].id; save(); }
      }
      publishTabs(); show(activeTab()?.url || '');
      attach(); shell.pollTemp();
    },
    // The server owns the tab list and an agent can change it while Live is running, so re-read it on demand
    // (when the drawer opens, and while it stays open). Keep showing whatever Key is looking at: his own active
    // tab wins over the server's, and the frame only moves if his tab is no longer in the list.
    async refresh() {
      if (!on) return false;
      let s; try { s = await (await fetch('/api/shared-tabs', { cache: 'no-store' })).json(); } catch { return false; }
      if (!s || !Array.isArray(s.tabs)) return false;
      const before = JSON.stringify(state.tabs), mine = activeTab();
      state = s;
      const kept = mine && state.tabs.some(t => t.id === mine.id);
      if (kept) state.active = mine.id;
      publishTabs();
      if (mine && !kept) show(activeTab()?.url || '');
      return JSON.stringify(state.tabs) !== before;
    },
    exit() {
      on = false;
      events?.close(); events = null;
      post('/api/live/stop').then(() => post('/api/shared-tabs/to-stream'));   // the headless page follows Live's active tab
      frameEl?.remove(); frameEl = null; emptyEl?.remove(); emptyEl = null; note(0);
    },
    open(url) {
      let t = activeTab();
      if (!t) { t = { id: 'L' + state.next++, url, title: '' }; state.tabs.push(t); state.active = t.id; }
      t.url = url; t.title = ''; save(); publishTabs(); show(url); shell.addHistory(url);
    },
    nav(op) {
      if (op === 'reload' && frameEl) { const u = activeTab()?.url || frameEl.src; frameEl.src = 'about:blank'; frameEl.src = u; return; }  // works even when the agent is not attached
      return post('/api/live/nav', { op }).then(r => { if (!r.ok) shell.addLog('warning', `live: ${op} needs the agent attachment (${r.reason || 'failed'})`); });
    },
    tabNew() { const t = { id: 'L' + state.next++, url: '', title: 'new tab' }; state.tabs.push(t); state.active = t.id; save(); publishTabs(); show(''); },
    tabSwitch(id) { if (!state.tabs.some(t => t.id === id)) return; state.active = id; save(); publishTabs(); shell.clearLog(); show(activeTab().url); },
    tabClose(id) {
      const gone = state.tabs.find(t => t.id === id);
      if (gone?.url) post('/api/shared-tabs/closed', { url: gone.url });   // close the page behind it too: no floating streams
      state.tabs = state.tabs.filter(t => t.id !== id);
      if (state.active === id) state.active = state.tabs[state.tabs.length - 1]?.id || null;
      save(); publishTabs(); show(activeTab()?.url || '');
    },
  };
  return this_;
}
