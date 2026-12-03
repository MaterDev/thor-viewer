// The auto `perf` level (perf-auto.mjs): steps up on the median of three, never on one spike; steps down only after
// three cool minutes; holds in between (no flapping).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { perfTarget } from '../perf-auto.mjs';

const s = (battery, cpu) => ({ battery, cpu });
test('one CPU spike does not change the level; a sustained one does', () => {
  assert.equal(perfTarget([s(33, 60), s(33, 95), s(33, 60)], 'full'), 'full');
  assert.equal(perfTarget([s(33, 88), s(33, 87), s(33, 60)], 'full'), 'eco');
  assert.equal(perfTarget([s(33, 95), s(33, 96), s(33, 94)], 'full'), 'low');
  assert.equal(perfTarget([s(51, 60), s(51, 60), s(50, 60)], 'eco'), 'low');
});
test('coming down needs nine cool samples in a row; anything warm holds (hysteresis)', () => {
  const cool = Array(9).fill(s(33, 60));
  assert.equal(perfTarget(cool, 'eco'), 'full');
  assert.equal(perfTarget([...Array(8).fill(s(33, 60))], 'eco'), 'eco', 'eight is not enough');
  assert.equal(perfTarget([...Array(8).fill(s(33, 60)), s(33, 84)], 'eco'), 'eco', 'within 2 °C of the threshold holds');
  assert.equal(perfTarget(Array(9).fill(s(33, 92)), 'low'), 'low', 'within 2 °C of low holds low');
  assert.equal(perfTarget(Array(9).fill(s(33, 84)), 'low'), 'eco', 'under low but not under eco steps to eco');
  assert.equal(perfTarget(Array(9).fill(s(33, 60)), 'low'), 'full');
  console.log('# perf-auto: 10 cases');
});
