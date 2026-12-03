# Thor Viewer

Full-screen live view of Claude's browser (the agent-browser `thor` session) for the Thor's top screen. See README.md for what it is; this file is for working on it.

## Run and test

```
node server.mjs      # http://127.0.0.1:4850/  (fixed port; don't change)
npm test             # 23-check end-to-end smoke test; needs the viewer and agent-browser running
npm run test:intents # controller intents: isolated viewer on 4853 + own session, fake pad (safe while Key works)
npm run build:icons  # regenerate public/icons.svg from @carbon/icons after editing tools/build-icons.mjs
node --import /home/key/.local/share/playwright-mcp/platform-linux.mjs tools/screenshots.mjs   # README images
```

`skills/` holds skills the viewer provides to every app shown in it. They're symlinked into `~/.claude/skills/` so they load in any project. `skills/animation-preview/` makes temp clips, frames and contact sheets of what the viewer renders, for review in chat.

Normally started by `~/.claude/skills/agent-browser/start.sh`, which also starts agent-browser and its dashboard and prints the URL. Everything dies when the Claude Code process ends; rerun the script.

## Live Page Mode (agents: this is all you need)

- Two modes (toggle top-centre, left of the stats bar): **Stream** (your headless `thor` page, JPEG) and **Live** (Key's real page in the viewer app). Check: `curl -s 127.0.0.1:4850/api/mode`.
- `~/.local/bin/agent-browser` is the routing gate (`tools/agent-browser-gate`): plain commands follow the mode; in Live they act on Key's page (`@refs` from `snapshot`); `close`/`set`/`session`/`stream` are refused, `tab` goes to the viewer (see above). `--headless` borrows your own page for one command. Scripts that always mean the headless page (tests, start.sh, this server) set `THOR_GATE=off`. Install/remove: `bash tools/install-gate.sh install` / `uninstall` (`status` to check).
- Heat guard (`heat-guard.mjs`): while Live is on the server reads the hottest thermal zone at 1 Hz; above 80°C for 20 s it falls back to Stream (notice with "Back to Live"; no auto-return). The thermometer button beside the mode pill turns it off for 30 min (`/api/heat`, persisted).
- Live falls back to Stream by itself (with a notice) if adb/CDP is missing or lost; the headless page is paused in Live only while the gate is installed (`LIVE_PAUSE_HEADLESS=auto`). Live tabs: only the active one is loaded; switching reloads it (deliberate).
- **Pinned tabs** (Key, 2026-09-19): pin button per drawer row; pinned tabs sit first in pin order, can't be closed until unpinned, and agents must never navigate, reuse or close them. Stored durably in `~/.local/state/thor-viewer/pins.json` (atomic write, `.bak` fallback; `THOR_PINS_FILE`). **Only Key changes pins**: `POST /api/pins` accepts the drawer (same-origin fetch) or `tools/pins` (header `x-thor-pins`), and the Claude Code hook `~/.claude/hooks/guard-pins.py` denies `tools/pins pin|unpin`, pins-API POSTs and pins-file writes unless Key's latest message says "pin"/"unpin". `tools/pins list` is free. matching by tab id then URL is in `public/pins.js` (shared by page and server). `/api/pins/active` says whether the current tab is pinned: the gate turns `open` on a pinned tab into `tab new` (both modes) and refuses `tab close` for it; `start.sh` reopens missing pins (`POST /api/pins/restore`) and opens its URL in a new tab when the current one is pinned. `/api/shared-tabs` marks each tab `pinned`.
- **One shared tab list** for Stream and Live, owned by the server (`GET/POST /api/shared-tabs`, file `~/.cache/thor-viewer-tabs.json`, `THOR_TABS_FILE` to override). In Stream it is read from the headless tabs; entering Live opens the active tab. **Closing a tab closes the page behind it** (Key, 2026-09-19: no floating streams): in Live the client posts `/api/shared-tabs/closed {url}`, and leaving Live (`POST /api/shared-tabs/to-stream`) syncs the headless tabs to the shared list, closing extras and opening what's missing. Pinned URLs are never closed by a sync. Test: `npm run test:tabs` (isolated instance on 4851, own session/profile; safe while Key is in Live).
- Code: `modes.mjs` (state machine), `live-bridge.mjs`, `headless.mjs`, `public/live.js`. Tests: `npm run test:live`. Risks and mitigations: `docs/live-mode-risks.md`.

## How it works

- `server.mjs` (Termux node, no runtime dependencies): static files from `public/`, plus a small API where each route is one agent-browser CLI call: `POST /api/viewport`, `POST /api/nav/{back,forward,reload}`, `POST /api/nav/open {url}`, `GET /api/tabs`, `POST /api/tabs/{new,switch,close}`, `GET /api/errors`, `POST /api/input-log`.
- `public/app.js`: connects to agent-browser's stream (`ws://127.0.0.1:9223/`, ack pacing, 15 fps cap), draws frames on a full-window canvas, injects mouse/keyboard input, and renders the overlays: the **drawer** (left: tabs from the stream's `tabs` messages, plus the footer tools: settings, keyboard, console, controls, full screen; ids keep the old `tabsBtn`/`tabList` names), address bar (right), console panel, full-screen toggle, controls-reference panel (the ? button), **Settings** modal (the gear: themes), controller pointer.
- **Top-centre cluster:** left of centre, the heat-guard thermometer (48px), the temperatures pill (°F: battery, body = `xo-therm`, CPU = max `cpu-*`/`cpuss-*`, GPU = max `gpuss-*`, from `GET /api/temp`, polled only while the stats bar shows) and the Stream|Live pill; right of centre, the stats bar (fps · resolution · Mb/s; in Live, the live page's fps from its `[lab]` readout or a self-stopping rAF sampler via `/api/live/eval`). Under 640px the group centres in the free space and the stats bar drops to a second line.
- **Themes** are token swaps on `<html data-theme>`: Standard (frosted glass, default) and Solid (same muted palette, opaque, no backdrop-filter). Persisted in localStorage `thorTheme`; `?theme=solid|standard` overrides for testing. Same names and mechanism in thor-canvas-lab.
- `public/app.css`: neutral glassmorphism (token names shared with thor-canvas-lab; the viewer's tint is faintly cool). Closed panes are `display:none` (an invisible backdrop-filter still costs GPU). Address and refresh form one joined pill top-right; `.top-pill` is the slot for the Stream/Live toggle at top centre. Carbon icons via `<use href="icons.svg#name">`. Icon names are the Carbon 32px file names (`arrow--left`, `trash-can`, ...).
- `manifest.webmanifest` + `sw.js` + PNG icons (rendered from `icon.svg` with headless Chromium) make it installable from Chrome's "Add to Home screen".

## App contract (for any app shown in the viewer)

ONE channel from the viewer to whatever app it is showing (Key, 2026-09-20: one pattern, any number of
settings, rather than a new mechanism per feature). The viewer holds a small **state object**; each key is
pushed into the hosted page as `<html data-KEY>` plus a single `thor:state` event carrying the whole state and
which keys changed. `theme` is just a key. One-shot actions that are not state go out as `thor:command`.

| Setting | Values | Meaning |
|---|---|---|
| `theme` | `standard` (default, frosted glass, no attribute) · `solid` | Same palette, opaque, no `backdrop-filter`. |
| `chrome` | `shown` (default) · `hidden` | Hide the interface: the viewer hides its own controls **and the app hides its own**. One faint button (top-right, 12% opacity) brings it back, as does the controller button bound to HIDE / SHOW. |
| `input` | `touch` (default) · `controller` | What Key last used: any bound pad button or stick → `controller`; a tap on the Stream picture (or, in Live, focus moving into the frame) → `touch`. Apps use it to show their button legend. |

- State lives at `~/.local/state/thor-viewer/app-state.json` (`THOR_APP_STATE_FILE`); the old theme file is
  migrated once. `GET /api/app` → `{state, settings}`; `POST /api/app {key: value}` changes and pushes;
  `POST /api/app/apply` re-pushes after a navigation (keys at their default are skipped, since a fresh page
  already matches); `POST /api/app/command {name, args}` fires `thor:command`. `/api/theme` remains as an alias.
- Applied the same way in both modes: Live over CDP into the frame, Stream via agent-browser `eval` with the
  gate off, and on every new live context.
- **An app honours it** by reading `?theme=` / `?chrome=` on first load, reading `document.documentElement.dataset`
  (the viewer may have set it before the app's script ran), and listening for `thor:state`. Pages without the
  contract are unaffected. Canvas Lab implements it (`public/app.js`, top of file).
- Adding a setting later = one entry in `SETTINGS` in `server.mjs` and in each app. No new endpoints.

## History and toggles

- The tabs button (touch top-left, controller tabs) and address button (touch top-right, controller address) each TOGGLE their panel: press again to close (`toggleDrawer`, `toggleUrlBar`).
- Recent history is built client-side from the stream's `url`/`tabs` events (the browser exposes no readable history list), stored in localStorage `thorHistory` (cap 100, per device browser). Opening the address bar shows the most recent 15 unique URLs in `#histList`; typing filters them (`urlEdited` gates filtering so the pre-filled current URL doesn't hide everything). Clicking one navigates via `/api/nav/open`.

## Rules learned the hard way

- **One viewer sets the page size.** The viewer POSTs its size to `/api/viewport` on load, width change, rotation and full-screen change, only when visible and focused. Height-only resizes (Android toolbar, keyboard) are ignored. The server refuses size changes from `HeadlessChrome` user agents so Playwright MCP test copies can't resize the session the user is watching. Two live viewers with different sizes make the page "zoom out and back"; every size change is logged with its user agent in `~/.cache/thor-viewer-input.log`.
- **Tabs come from the stream, not from polling.** The stream sends the full tab list ~9 times a second; re-fetching on each message flickered. `setTabs()` redraws only when the list changes. Closing a tab is two taps (× then trash) and reverts after 4s.
- **Console:** stream `console` events can arrive twice; `addLog` dedupes identical lines within a short window. Uncaught exceptions are not on the stream; `/api/errors` is polled while the panel is open and every 20s for the badge.
- **Error buffer:** agent-browser's error buffer is append-only and `errors --clear` is BROKEN in v0.37.1 (returns ✗, never clears; a full `close --all` + reopen is the only flush). So the viewer sets an index baseline at startup (`initErrorBaseline`) to skip pre-existing junk, shows only entries past `errSeen`, and on navigation clears the visible log without hiding new-page errors. This fixed the "ton of errors" (stale errors from closed test tabs re-surfacing).
- **agent-browser quirks:** refs (`@e2`) exist only after `snapshot`; `eval` output is a JSON-quoted string (parse twice); plain `errors` prints nothing useful, use `--json`.
- **Controller:** shows up as "Odin Controller (Vendor: 2020 Product: 0111)", `mapping: ""`; axes 0/1 are the left stick. Axis rest values are sampled after 1s of stillness. Button indices are still a guess; presses are logged to the input log for mapping.
- **Testing by hand:** load the viewer with the Playwright MCP tools, dispatch `mousedown`/`mouseup` on `#screen` at `view.x + x*view.scale`, verify with `agent-browser get text`, and close the test page promptly. `pkill -f` kills the Bash tool's own shell; kill by PID.

## Controller intents (control-system v1)

Design: worldbuilding `docs/architecture.md` §9 (Rocky's ruling). Apps contain no gamepad code; the viewer turns the pad into **trusted keys** for pages that ask.
- **Opt-in:** `<meta name="gamepad-intents" content="keys-v1">`. The server reads it on every navigation in both modes (`GET /api/input/intents[?url=]`; Live also pushes an `intents` SSE event on each new frame context) and **fails closed**: no tag, still loading or unreadable = today's behaviour. `POST /api/input/key {type: down|up, key, alt, repeat}` answers 409 unless the last reading of the current page said `keys-v1`, and accepts only the non-printing keys in `KEYS` (server.mjs) plus `/` and Space, sent without text.
- **Map** (`padIntents` in `public/app.js`): D-pad / left stick → arrows (stick digitised with hysteresis 0.5/0.3, one direction at a time; auto-repeat 400/80 ms), tap (A) → Enter, pageup/pagedown → PageUp/PageDown, optional calibrated `prev`/`next` → Alt+PageUp/PageDown, `menu` → ContextMenu, `search` → `/`, `mark` → Space, `snap` → Home (cursor snap in apps; hold = previous; End is also accepted). **`pointer-v1`** (a second token in the same meta, 2026-12-03): the stick and the d-pad become two sources; stick arrows carry Shift (CDP modifier 8), d-pad arrows stay plain, so an app can move a pointer with the stick and hop with the d-pad. Pages without the token get plain arrows from both, as before. Analog values are not sent yet (the page ramps a held stick); a real analog channel is the next step if Key wants it. Right stick still scrolls. Tabs, address and hide keep their meaning; while any viewer panel is open the pad behaves as before. Held keys are released on blur (not when focus goes into the live frame), page hide, mode switch, navigation and when the drawer or address bar opens.
- **B is PENDING KEY'S RULING** (§9 amendment 4). Default is Rocky's proposal: on an opted-in page a **tap sends Escape, a hold ≥600 ms is viewer back**. Change `BACK_POLICY` in `public/app.js` (`'tap-escape-hold-back'` | `'escape'` | `'back'`), or per device with localStorage `thorBackPolicy`. Pages without the tag: B is back, as always.
- **Injection.** Stream: the server's own socket to agent-browser's stream (`THOR_STREAM_WS`, default 9223; ack pacing, never acks, closes after 30 s idle) sends `input_keyboard` with `windowsVirtualKeyCode` (+ `text` for Enter). Checked 2026-12-03: key/code alone arrive with `keyCode 0` and Enter does not click, which is also why the touch keyboard's `pressKey` now sends codes. The stream **drops `autoRepeat`**, so repeats arrive with `e.repeat === false` in Stream. Live: `live-bridge.mjs` `key()` focuses `#liveFrame`, then `Input.dispatchKeyEvent` on the viewer's target.
- **Tests:** `npm run test:intents` (19 checks: opted-in fixture logs trusted keys, Enter clicks the focused button, repeat, stick, B tap/hold, right stick, `input`, drawer release; the twin `test/fixtures/intents-off.html` gets no keys and still scrolls). `test/live.mjs` adds 3 Live checks on a headless host (same-site frame).
- **Live hand check on the Thor** (no harness for Android Chrome): in Live, open an opted-in page (e.g. the worldbuilding GUI), then: D-pad moves focus, A activates, B tap closes a panel, B hold goes back, right stick scrolls; open and close the drawer and the address bar, then press an arrow (keys must reach the page again); repeat with a **cross-site** page (out-of-process frame, §9 [U]). Also check whether Android delivers the pad as key events as well (the window `keydown` handler is off while intents are on).

## Controller

Buttons are learned by in-app calibration, not hardcoded, because the Thor pad ("Odin Controller", non-standard) has variable indices and phantom/sticky buttons (9 always, 4 intermittently). Controls panel (? button) has "Calibrate controller": it samples held/phantom buttons first (500ms) to exclude them, then steps through each action (tap, back, tabs, address bar, page up, page down, hide, then the optional previous section, next section, menu, search, mark for intents apps; Skip any without a spare button) capturing one fresh button-down each, and saves the action->index map to localStorage ("thorButtons"). `BIND` loads it at startup over `DEFAULT_BIND`.

**One button, one action (2026-12-03).** A skipped calibration step used to keep its default index, so a default
(hide = 7) could share a physical button with a calibrated action (page down = 7, R2): R2 then zoomed in *and* hid the
interface. `bindFrom()` now gives every default way to a calibrated use of its index, a skipped step binds nothing,
and old saves (which stored the merged map) are repaired on load: the action still on its default index yields.
Re-calibrate to give "hide / show" a button of its own. Test: `node --test test/bind.test.mjs`.

Stable, not calibrated: D-pad = 12/13/14/15 (`DPAD`), left stick = axes 0/1 (scroll), right stick = axes 2/3 (pointer). Start, Select, L3, R3 are intercepted by Android/AYN Game Assistant and often do not reach the page; if calibration can't capture a button, use Skip and pick a working one.

localStorage is per browser/origin, so calibration is per device browser (and separate in the Playwright test browser).
## Performance

Render path: CDP screencast (JPEG) -> agent-browser WS -> viewer. Client-side tuning that matters:
- Frame cap `maxFps=60` (was 15), ack pacing kept (bounds in-flight frames to 1, so latency never builds — go as fast as the device renders, never queue stale frames).
- Decode with `createImageBitmap(Blob)` (off-main-thread), not `new Image()` + data URL; previous bitmap `.close()`d each frame.
- Canvas backing store = frame's native pixels (e.g. 832x468), CSS-scaled to fill; NOT `innerWidth*devicePixelRatio` (was ~3x the pixels on a hi-DPI screen for no quality gain). 2d context created with `{alpha:false, desynchronized:true}`.
- Measured ~53 fps rendered on-device (tools/measure-fps.mjs animates a page and counts acks), up from the old 15 cap.
- Persistent stats bar (localStorage `thorStats`, default on; "Hide stats bar" in the controls panel): right of centre, the viewer's own FPS · resolution · bandwidth of the stream (in Live, the live page's fps instead). Left of centre, beside the heat-guard thermometer, a temperatures pill in °F: battery, body (`xo-therm`), CPU and GPU, from `GET /api/temp` (the page can't read /sys; the API is in °C). See "Top-centre cluster" above.

GPU is real now (updated): the remote Chromium runs `--use-angle=vulkan` (NOT `--disable-gpu`) and renders WebGL2 AND WebGPU on the actual Adreno 740 GPU via Mesa Turnip + the companion `turnip-kgsl-shim` (see that repo). Canvas Lab pieces run at 60fps through the viewer. Do NOT re-add `--disable-gpu` or the Vulkan compositing feature (the latter crash-loops/overheats the device). Daemon-wide stream quality is `AGENT_BROWSER_STREAM_QUALITY` (default 80) if gradients need it.
