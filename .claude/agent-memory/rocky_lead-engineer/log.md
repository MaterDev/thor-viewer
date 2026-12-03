
## 2026-09-19 shared tabs (19b33fe, develop)
Server owns one tab list (/api/shared-tabs, ~/.cache/thor-viewer-tabs.json); Stream derives it from headless tabs, Live enter/exit carry the active URL. Isolation env (HEADLESS_AB_ARGS, THOR_TABS_FILE, THOR_THEME_FILE, LIVE_*) makes a second instance on 4851 safe while Key is in Live; test/tabs.mjs 6/6. Open risk: Live open() replaces the active tab rather than adding one; headless multi-tab and live multi-tab only reconcile by active URL.
