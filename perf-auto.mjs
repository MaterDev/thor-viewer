// The auto `perf` level from the device's temperatures (°C), with hysteresis. Pure: no I/O, so it is testable.
//   eco when battery ≥ 45 °C (113 °F) or CPU ≥ 85 °C (185 °F); low when battery ≥ 50 °C (122 °F) or CPU ≥ 93 °C (200 °F).
//   Hotter: the median of the last 3 samples (one minute at 20 s) decides, so a single CPU spike doesn't count.
//   Cooler: 9 samples in a row (three minutes) at least 2 °C under the current level's thresholds before stepping down.
export const PERF_T = { eco: { battery: 45, cpu: 85 }, low: { battery: 50, cpu: 93 } };
export function perfTarget(samples, current) {
  const over = (s, lv) => (s.battery != null && s.battery >= PERF_T[lv].battery) || (s.cpu != null && s.cpu >= PERF_T[lv].cpu);
  const under = (s, lv) => (s.battery == null || s.battery < PERF_T[lv].battery - 2) && (s.cpu == null || s.cpu < PERF_T[lv].cpu - 2);
  const last3 = samples.slice(-3); if (last3.length < 3) return current;
  const med = (k) => { const v = last3.map((s) => s[k]).filter((x) => x != null).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
  const m = { battery: med('battery'), cpu: med('cpu') };
  const up = over(m, 'low') ? 'low' : over(m, 'eco') ? 'eco' : 'full';
  const rank = { full: 0, eco: 1, low: 2 };
  if (rank[up] > rank[current]) return up;                  // hotter: step up at once (median of three)
  const last9 = samples.slice(-9);
  if (current !== 'full' && last9.length === 9 && last9.every((s) => under(s, current))) return current === 'low' ? (last9.every((s) => under(s, 'eco')) ? 'full' : 'eco') : 'full';
  return current;                                           // otherwise hold (hysteresis)
}
