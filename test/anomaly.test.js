import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AnomalyTracker, evaluateRules } from '../server/lib/anomaly.js';

const NOW = Date.UTC(2026, 9, 31, 8, 0, 0);

// 6 phút mẫu mỗi 5 s; hàm `at(min)` trả về các trường theo phút (âm = quá khứ).
function series(at, minutes = 6) {
  const out = [];
  for (let k = (minutes * 60) / 5; k >= 0; k--) {
    const ts = NOW - k * 5000;
    out.push({ ts, u: 12, i: 4, p: 48, t: 40, ...at((ts - NOW) / 60000) });
  }
  return out;
}

const rules = (samples, mode = 'live') => evaluateRules(samples, { now: NOW, mode }).map((f) => f.rule);
const heating = series((m) => ({ t: 40 + 0.5 * (m + 6) }));

test('gia nhiệt bình thường không có bất thường', () => {
  assert.deepEqual(rules(heating), []);
});

test('nhiệt độ ≥ 80 °C cảnh báo, ≥ 90 °C nguy hiểm', () => {
  const warn = evaluateRules(series((m) => ({ t: 81 + 0.4 * (m + 6) })), { now: NOW });
  assert.equal(warn.find((f) => f.rule === 'temp_high').severity, 'warning');
  const crit = evaluateRules(series((m) => ({ t: 90 + 0.4 * (m + 6) })), { now: NOW });
  const f = crit.find((x) => x.rule === 'temp_high');
  assert.equal(f.severity, 'critical');
  assert.ok(f.recommendation.length > 10);
  assert.ok(f.evidence.length > 0);
});

test('nhảy nhiệt > 3 °C giữa 2 mẫu: nghi lỗi cảm biến', () => {
  const s = heating.map((x) => ({ ...x }));
  s[s.length - 3].t += 5;
  assert.ok(rules(s).includes('temp_jump'));
});

test('P > 60 W hoặc U > 15 V: bất thường điện', () => {
  assert.ok(rules(series((m) => ({ t: 40 + 0.5 * (m + 6), p: 65 }))).includes('electrical'));
  assert.ok(rules(series((m) => ({ t: 40 + 0.5 * (m + 6), u: 15.5 }))).includes('electrical'));
});

test('P > 5 W nhưng nhiệt độ không tăng trong 3 phút', () => {
  assert.ok(rules(series(() => ({ t: 40 }))).includes('heater_no_rise'));
  // Không cấp điện thì không cảnh báo luật này.
  assert.ok(!rules(series(() => ({ t: 40, p: 0, i: 0 }))).includes('heater_no_rise'));
});

test('nhiệt độ giảm > 0.5 °C/phút khi vẫn cấp điện', () => {
  assert.ok(rules(series((m) => ({ t: 50 - 0.8 * (m + 6) }))).includes('temp_drop_powered'));
});

test('không nhận mẫu > 30 s: offline (chỉ với thiết bị thật)', () => {
  const stale = heating.map((x) => ({ ...x, ts: x.ts - 45000 }));
  assert.deepEqual(rules(stale), ['offline']);
  assert.ok(!rules(stale, 'sim').includes('offline'));
});

test('c đo > 2 lần chuẩn sau 5 phút: thất thoát nhiệt lớn', () => {
  const s = series((m) => ({ t: 40 + 0.5 * (m + 6), cw: 9950, sec: 400, qe: 19200, qw: 8000 }));
  assert.ok(rules(s).includes('heat_loss'));
  const early = series((m) => ({ t: 40 + 0.5 * (m + 6), cw: 9950, sec: 120, qe: 5000, qw: 2000 }));
  assert.ok(!rules(early).includes('heat_loss'));
  const ok = series((m) => ({ t: 40 + 0.5 * (m + 6), cw: 4600, sec: 400, qe: 19200, qw: 17400 }));
  assert.ok(!rules(ok).includes('heat_loss'));
});

test('chống trùng lặp trong 5 phút, tạo sự kiện mới sau đó', () => {
  const tracker = new AnomalyTracker();
  const finding = { rule: 'temp_high', severity: 'warning', title: 'x', description: 'y', evidence: [], recommendation: 'z' };
  tracker.update([finding], NOW);
  tracker.update([finding], NOW + 60000);
  tracker.update([{ ...finding, severity: 'critical' }], NOW + 4 * 60000);
  let snap = tracker.snapshot(NOW + 4 * 60000);
  assert.equal(snap.recent.length, 1);
  assert.equal(snap.recent[0].count, 3);
  assert.equal(snap.recent[0].severity, 'critical');

  tracker.update([finding], NOW + 10 * 60000);
  snap = tracker.snapshot(NOW + 10 * 60000);
  assert.equal(snap.recent.length, 2);
  assert.equal(snap.counts.warning, 1);
});
