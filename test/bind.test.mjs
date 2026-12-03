// One button, one action (Key, 2026-12-03: R2 zoomed in and hid the interface): the binding map never puts two
// actions on one physical button. bindFrom lives in public/app.js (a classic script); it is pure, so it is lifted out
// of the source and run here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const DEFAULT_BIND = (0, eval)('(' + /const DEFAULT_BIND = (\{[^}]*\})/.exec(src)[1] + ')');
const body = /function bindFrom\(saved\) \{[\s\S]*?\n\}/.exec(src)[0];
const bindFrom = new Function('DEFAULT_BIND', body + '; return bindFrom;')(DEFAULT_BIND);
const clashes = (b) => Object.entries(b).filter(([k, v]) => v != null && Object.entries(b).some(([k2, v2]) => k2 !== k && v2 === v)).map(([k]) => k);

test('a skipped calibration step never leaves its default sharing a calibrated button', () => {
  const b = bindFrom({ tap: 0, back: 1, pageup: 6, pagedown: 7 }); // chrome skipped: its default 7 is R2 = pagedown
  assert.deepEqual(clashes(b), []); assert.equal(b.pagedown, 7); assert.equal(b.chrome, null);
});
test('an old save that stored the merged map is repaired: the leftover default gives way', () => {
  const b = bindFrom({ tap: 0, back: 1, tabs: 3, address: 4, pageup: 6, pagedown: 7, chrome: 7 });
  assert.deepEqual(clashes(b), []); assert.equal(b.pagedown, 7); assert.equal(b.chrome, null); assert.equal(b.tabs, 3);
});
test('a full calibration is kept as it is (control)', () => {
  const saved = { tap: 0, back: 1, tabs: 2, address: 3, pageup: 4, pagedown: 5, chrome: 8 };
  assert.deepEqual(bindFrom(saved), { ...DEFAULT_BIND, ...saved });
  console.log('# bind: 3 cases');
});
