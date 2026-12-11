import assert from 'node:assert/strict';
import { test } from 'node:test';
import { levelSummary } from '../server/lib/level.js';
import { SampleStore } from '../server/lib/store.js';

const NOW = Date.UTC(2026, 10, 1, 8, 0, 0);

// Mỗi 2 s một mẫu trong 70 phút; heightAt(phút) với phút ≤ 0 (0 = bây giờ). 1 mm = 6,362 ml (Ø 9 cm).
function storeWith(heightAt) {
  const store = new SampleStore();
  for (let ts = NOW - 70 * 60000; ts <= NOW; ts += 2000) {
    const h = heightAt((ts - NOW) / 60000);
    store.add({ ts, src: 'device', h, d: 30 - h, v: h * 63.62, pct: (h / 23.6) * 100 }, { persist: false });
  }
  return store;
}

test('levelSummary: chưa có số liệu HC-SR04', () => {
  const r = levelSummary(new SampleStore(), NOW);
  assert.equal(r.available, false);
});

test('levelSummary: tăng/giảm 1, 15, 60 phút tính theo mm và ml', () => {
  const r = levelSummary(storeWith((min) => 18 + min * 0.01), NOW); // tăng 0,1 mm/phút
  assert.equal(r.available, true);
  assert.equal(r.h, 18);
  assert.equal(r.d, 12);
  const byMin = Object.fromEntries(r.changes.map((c) => [c.minutes, c]));
  assert.equal(byMin[1].mm, 0.1);
  assert.equal(byMin[15].mm, 1.5);
  assert.equal(byMin[60].mm, 6);
  assert.equal(byMin[60].ml, 38); // 0,6 cm × 63,62 cm²
  assert.equal(r.trend, 'on_dinh'); // 1,5 mm < ngưỡng nhiễu 2 mm

  const drop = levelSummary(storeWith((min) => 18 - min * 0.05), NOW); // giảm 0,5 mm/phút
  assert.equal(drop.trend, 'giam');
  assert.equal(drop.changes.find((c) => c.minutes === 15).mm, -7.5);
});
