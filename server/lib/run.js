// Chuyển bản tin MQTT của ESP32 sang mẫu của dashboard và tự tính năng lượng.
// Firmware MQTT chỉ gửi U, I, P, T, mức nước; server tính Q tỏa = ∫P·dt, Q thu = m·c·(T − T₀)
// và nhiệt dung riêng đo được c đo = Q tỏa / (m·ΔT). Mỗi lần PTC chuyển TẮT → BẬT là bắt đầu một lần đo mới.
import { specificHeat, WATER_C } from './heat.js';
import { isNum, round } from './stats.js';

const MAX_GAP_MS = 30000; // mất dữ liệu lâu hơn thì không tích phân qua khoảng trống

export function nextRun(run, data, now) {
  const t = isNum(data.temperature_c) ? data.temperature_c : null;
  const p = isNum(data.power_w) ? Math.max(0, data.power_w) : 0;
  const heater = Boolean(data.heater_on);

  if (!run || (heater && !run.heater)) {
    return { startTs: now, t0: t, qe: 0, onMs: 0, lastTs: now, lastP: p, heater };
  }
  const dt = now - run.lastTs;
  const valid = dt > 0 && dt <= MAX_GAP_MS;
  const qe = valid ? run.qe + ((run.lastP + p) / 2) * (dt / 1000) : run.qe;
  // Thời gian PTC thật sự BẬT trong lần đo (dùng cho Q = U·I·t).
  const onMs = (run.onMs ?? 0) + (valid && run.heater ? dt : 0);
  return { ...run, t0: run.t0 ?? t, qe, onMs, lastTs: now, lastP: p, heater };
}

// manualG: khối lượng nước người dùng tự nhập (g), có thì dùng thay thể tích RCWL-9610A để tính Q thu, c đo.
export function mqttToSample(data, vessel, run, now, manualG = null) {
  const pct = isNum(data.level_pct) ? data.level_pct : null;
  const v = pct === null ? null : round((pct / 100) * vessel.capMl, 1);
  // Firmware mới gửi kèm chiều cao cột nước và kích thước bình đã hiệu chuẩn.
  const fullCm = isNum(data.tank_cm) ? data.tank_cm : vessel.capMl / vessel.areaCm2;
  const h = isNum(data.level_cm) ? round(data.level_cm, 2) : pct === null ? null : round((pct / 100) * fullCm, 2);
  const t = data.temperature_c;
  const dT = isNum(t) && isNum(run.t0) ? t - run.t0 : null;
  const mass = isNum(manualG) ? manualG : v;
  const qw = isNum(mass) && isNum(dT) ? (mass / 1000) * WATER_C * dT : null;

  return {
    deviceId: data.device_id,
    via: 'mqtt',
    t,
    t0: round(run.t0, 2),
    u: data.voltage_v,
    i: data.current_a,
    p: data.power_w,
    v,
    h,
    d: data.distance_cm,
    pct,
    area: isNum(data.tank_cm) ? round(vessel.capMl / data.tank_cm, 2) : undefined,
    dEmpty: isNum(data.empty_cm) ? data.empty_cm : undefined,
    qe: round(run.qe, 1),
    qw: round(qw, 1),
    cw: specificHeat(run.qe, mass, dT),
    sec: Math.round((now - run.startTs) / 1000),
    onSec: Math.round((run.onMs ?? 0) / 1000),
    runStart: run.startTs,
    rssi: data.rssi,
    heater: data.heater_on,
    heaterEnabled: data.heater_enabled,
    target: data.target_c,
    error: data.error,
    safety: data.safety,
    uptime: data.uptime_s,
  };
}
