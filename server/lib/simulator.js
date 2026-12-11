// Mô phỏng vật lý bình nhiệt lượng kế khi chưa có thiết bị thật.
// Mô hình 2 nút nhiệt: dây đốt (C_h) truyền nhiệt sang nước (C_w) qua hệ số
// k_hw nên nhiệt độ nước tăng có độ trễ; nước tỏa nhiệt ra môi trường qua k_loss.
// Dây đốt bật/tắt theo trễ 45 °C ↔ 68 °C để tạo chu kỳ gia nhiệt.

import { specificHeat, WATER_C } from './heat.js';

export const SIM_DEFAULTS = Object.freeze({
  stepMs: 5000,
  supplyV: 12.0,
  heaterOhm: 3.0, // 12 V / 3 Ω = 4 A = 48 W
  volumeMl: 1200,
  capMl: 1500,
  areaCm2: 63.62,
  dEmptyCm: 30,
  ambientC: 26,
  startC: 24,
  heaterCapJK: 350,
  kHeaterWater: 18, // W/K
  kLoss: 0.85, // W/K
  onBelowC: 45,
  offAboveC: 68,
});

export class Simulator {
  constructor(options = {}, rand = Math.random) {
    this.cfg = { ...SIM_DEFAULTS, ...options };
    this.rand = rand;
    const c = this.cfg;
    this.water = c.startC;
    this.heater = c.startC;
    this.volume = c.volumeMl;
    this.heating = true;
    this.runStartTs = null;
    this.runQe = 0;
    this.runT0 = c.startC;
    this.spikeLeft = 0;
    this.voltageSpikeLeft = 0;
  }

  noise(amplitude) {
    return (this.rand() - 0.5) * 2 * amplitude;
  }

  startRun(ts) {
    this.runStartTs = ts;
    this.runQe = 0;
    this.runOnSec = 0;
    this.runT0 = this.water;
  }

  step(ts, dtSec = this.cfg.stepMs / 1000) {
    const c = this.cfg;
    if (this.runStartTs === null) this.startRun(ts);

    // Bộ điều nhiệt có trễ: mỗi lần bật lại là một lần đo mới (reset Q, T0).
    if (this.heating && this.water >= c.offAboveC) this.heating = false;
    if (!this.heating && this.water <= c.onBelowC) {
      this.heating = true;
      this.startRun(ts);
    }

    // Thỉnh thoảng cài lỗi để minh hoạ phát hiện bất thường.
    if (this.voltageSpikeLeft === 0 && this.rand() < 1 / 2200) this.voltageSpikeLeft = 3;
    const u = this.voltageSpikeLeft > 0 ? 15.4 + this.noise(0.15) : c.supplyV + this.noise(0.04);
    if (this.voltageSpikeLeft > 0) this.voltageSpikeLeft--;

    const i = this.heating ? u / c.heaterOhm + this.noise(0.01) : Math.abs(this.noise(0.002));
    const p = u * i;

    // Tích phân Euler với bước con 1 s cho ổn định.
    const massKg = this.volume / 1000;
    const waterCap = massKg * WATER_C;
    const sub = Math.max(1, Math.round(dtSec));
    const h = dtSec / sub;
    for (let k = 0; k < sub; k++) {
      const toWater = c.kHeaterWater * (this.heater - this.water);
      const loss = c.kLoss * (this.water - c.ambientC);
      this.heater += ((p - toWater) / c.heaterCapJK) * h;
      this.water += ((toWater - loss) / waterCap) * h;
    }
    this.runQe += p * dtSec;
    if (this.heating) this.runOnSec += dtSec;

    // Bay hơi rất chậm khi nước nóng.
    this.volume -= Math.max(0, this.water - 30) * 4.6e-5 * dtSec;

    let t = this.water + this.noise(0.03);
    if (this.spikeLeft === 0 && this.rand() < 1 / 900) this.spikeLeft = 1;
    if (this.spikeLeft > 0) {
      t += 4 + this.rand() * 2; // Gai nhiễu cảm biến
      this.spikeLeft--;
    }

    const v = this.volume + this.noise(3);
    const hCm = v / c.areaCm2;
    const qw = massKg * WATER_C * (this.water - this.runT0);
    const sec = Math.round((ts - this.runStartTs) / 1000);

    return {
      ts,
      src: 'sim',
      t: round(t, 2),
      t0: round(this.runT0, 2),
      u: round(u, 3),
      i: round(i, 4),
      p: round(p, 3),
      v: round(v, 1),
      h: round(hCm, 2),
      d: round(c.dEmptyCm - hCm, 2),
      pct: round((v / c.capMl) * 100, 1),
      qe: round(this.runQe, 1),
      qw: round(qw, 1),
      cw: specificHeat(this.runQe, v, t - this.runT0),
      sec,
      onSec: Math.round(this.runOnSec),
      runStart: this.runStartTs,
      rssi: null,
    };
  }

  // Sinh sẵn lịch sử `hours` giờ, kết thúc tại `now`.
  seed(now, hours = 6) {
    const stepMs = this.cfg.stepMs;
    const count = Math.floor((hours * 3600 * 1000) / stepMs);
    const out = [];
    for (let k = count; k >= 1; k--) out.push(this.step(now - k * stepMs, stepMs / 1000));
    return out;
  }

  get vessel() {
    return { capMl: this.cfg.capMl, areaCm2: this.cfg.areaCm2, dEmptyCm: this.cfg.dEmptyCm };
  }
}

function round(v, digits) {
  return Number(v.toFixed(digits));
}
