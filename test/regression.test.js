import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forecastTemperature, rateConfidence } from '../server/lib/regression.js';
import { mad, median, ols } from '../server/lib/stats.js';

const NOW = Date.UTC(2026, 9, 31, 8, 0, 0);

// Sinh chuỗi mẫu mỗi 5 s trong `minutes` phút: T = start + slope·phút (+ nhiễu xác định).
function ramp({ minutes = 15, slope = 0.5, start = 30, noise = 0 } = {}) {
  const out = [];
  const count = (minutes * 60) / 5;
  for (let k = 0; k <= count; k++) {
    const ts = NOW - (count - k) * 5000;
    const min = (ts - NOW) / 60000;
    const jitter = noise ? Math.sin(k * 12.9898) * noise : 0;
    out.push({ ts, t: start + slope * (min + minutes) + jitter });
  }
  return out;
}

test('stats: median, MAD và OLS cơ bản', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(mad([1, 2, 3, 4, 100]), 1);
  const fit = ols([0, 1, 2, 3], [1, 3, 5, 7]);
  assert.equal(fit.slope, 2);
  assert.equal(fit.intercept, 1);
  assert.equal(fit.r2, 1);
  assert.equal(ols([1, 1], [2, 3]), null);
});

test('thiếu mẫu (< 30) thì trả về insufficient', () => {
  const samples = ramp({ minutes: 2 }); // 25 mẫu
  const r = forecastTemperature(samples, { now: NOW });
  assert.equal(r.status, 'insufficient');
  assert.equal(r.sampleCount, 25);
  assert.match(r.message, /30 mẫu/);
});

test('khớp đúng độ dốc, R² ≈ 1, MAE ≈ 0 trên chuỗi tuyến tính', () => {
  const r = forecastTemperature(ramp({ slope: 0.5, start: 30 }), { now: NOW });
  assert.equal(r.status, 'ok');
  assert.ok(Math.abs(r.slopePerMin - 0.5) < 1e-6);
  assert.ok(r.r2 > 0.999);
  assert.ok(r.mae < 1e-6);
  assert.ok(Math.abs(r.current - 37.5) < 1e-6); // 30 + 0.5·15
  assert.equal(r.confidence, 'cao');
  assert.equal(r.forecast.length, 11);
  assert.ok(Math.abs(r.forecast[10].t - 42.5) < 1e-6);
  assert.match(r.note, /Hồi quy tuyến tính cục bộ 15 phút/);
});

test('ETA đạt 60 °C và 80 °C tính đúng', () => {
  const r = forecastTemperature(ramp({ slope: 0.5, start: 30 }), { now: NOW });
  const [eta60, eta80] = r.eta;
  assert.equal(eta60.target, 60);
  assert.ok(Math.abs(eta60.minutes - 45) < 0.05); // (60 − 37.5)/0.5
  assert.ok(Math.abs(eta80.minutes - 85) < 0.05);
  assert.ok(Math.abs(eta60.at - (NOW + 45 * 60000)) < 5000);
});

test('không tính ETA khi độ dốc ≤ 0.02 °C/phút', () => {
  const r = forecastTemperature(ramp({ slope: 0.01, start: 40 }), { now: NOW });
  assert.equal(r.status, 'ok');
  assert.equal(r.eta[0].minutes, null);
  assert.equal(r.trend, 'on_dinh');
});

test('đã vượt mục tiêu thì đánh dấu reached', () => {
  const r = forecastTemperature(ramp({ slope: 0.2, start: 62 }), { now: NOW });
  assert.equal(r.eta[0].reached, true);
  assert.equal(r.eta[1].reached, false);
});

test('lọc ngoại lai median ± 3·MAD không làm lệch độ dốc', () => {
  const samples = ramp({ slope: 0.4, start: 30, noise: 0.03 });
  samples[60].t += 8;
  samples[120].t -= 6;
  const r = forecastTemperature(samples, { now: NOW });
  assert.equal(r.outliersRemoved >= 2, true);
  assert.ok(Math.abs(r.slopePerMin - 0.4) < 0.01);
});

test('chỉ dùng cửa sổ 15 phút gần nhất', () => {
  const old = ramp({ minutes: 60, slope: -1, start: 90 }).map((s) => ({ ...s, ts: s.ts - 30 * 60000 }));
  const r = forecastTemperature([...old, ...ramp({ slope: 0.3 })], { now: NOW });
  assert.ok(Math.abs(r.slopePerMin - 0.3) < 1e-6);
});

test('độ tin cậy theo R² và số mẫu', () => {
  assert.equal(rateConfidence({ r2: 0.95, n: 180, mae: 0.1, flat: false }).level, 'cao');
  assert.equal(rateConfidence({ r2: 0.95, n: 50, mae: 0.1, flat: false }).level, 'trung_binh');
  assert.equal(rateConfidence({ r2: 0.4, n: 180, mae: 0.1, flat: false }).level, 'thap');
  assert.equal(rateConfidence({ r2: 0.1, n: 180, mae: 0.05, flat: true }).level, 'cao');
});
