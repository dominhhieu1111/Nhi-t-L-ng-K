// Cân bằng năng lượng: Q tỏa (điện), Q thu (nước), nhiệt dung riêng đo được, điện năng kWh.
import { specificHeat, specificHeatErrorPct, WATER_C } from './heat.js';
import { isNum, mean, round } from './stats.js';

const MAX_GAP_MS = 30000; // Không tích phân qua khoảng mất dữ liệu

export function integrateEnergyJ(samples) {
  let joules = 0;
  for (let k = 1; k < samples.length; k++) {
    const a = samples[k - 1];
    const b = samples[k];
    const dt = b.ts - a.ts;
    if (dt <= 0 || dt > MAX_GAP_MS || !isNum(a.p) || !isNum(b.p)) continue;
    joules += ((a.p + b.p) / 2) * (dt / 1000);
  }
  return joules;
}

// massG: khối lượng nước nhập tay (g); không có thì dùng thể tích RCWL-9610A của mẫu cuối (1 ml ≈ 1 g).
export function energySummary(samples, { now = Date.now(), massG = null } = {}) {
  const last = samples[samples.length - 1] ?? null;
  const joules24h = integrateEnergyJ(samples);
  const recent = samples.filter((s) => s.ts >= now - 15 * 60000).map((s) => s.p).filter(isNum);

  const qe = last && isNum(last.qe) ? last.qe : null;
  const dT = last && isNum(last.t) && isNum(last.t0) ? last.t - last.t0 : null;
  const manual = isNum(massG);
  const mass = manual ? massG : last && isNum(last.v) ? last.v : null;
  const qw = manual ? (isNum(dT) ? (massG / 1000) * WATER_C * dT : null) : last && isNum(last.qw) ? last.qw : null;
  const cw = !last ? null : !manual && isNum(last.cw) ? last.cw : specificHeat(qe, mass, dT);

  return {
    qeJ: round(qe, 1),
    qwJ: round(qw, 1),
    lossJ: qe !== null && qw !== null ? round(qe - qw, 1) : null,
    specificHeat: cw,
    specificHeatRef: WATER_C,
    specificHeatErrPct: specificHeatErrorPct(cw),
    massG: isNum(mass) ? round(mass, 0) : null,
    massSource: manual ? 'manual' : isNum(mass) ? 'sensor' : null,
    runSeconds: last && isNum(last.sec) ? last.sec : null,
    kWhRun: qe !== null ? round(qe / 3.6e6, 5) : null,
    kWh24h: round(joules24h / 3.6e6, 4),
    avgPower15mW: recent.length ? round(mean(recent), 2) : null,
  };
}
