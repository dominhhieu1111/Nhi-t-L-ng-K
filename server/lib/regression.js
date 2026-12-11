// Dự đoán nhiệt độ bằng hồi quy tuyến tính cục bộ (OLS) trên cửa sổ 15 phút.
import { isNum, mad, median, ols, round } from './stats.js';

export const FORECAST_DEFAULTS = Object.freeze({
  windowMin: 15,
  minSamples: 30,
  horizonMin: 10,
  targets: [60, 80],
  minSlope: 0.02, // °C/phút: dưới mức này coi như không tăng
  madFloor: 0.05, // °C: tránh loại bỏ mọi điểm khi dữ liệu quá phẳng
});

export const FORECAST_NOTE =
  'Hồi quy tuyến tính cục bộ 15 phút (OLS). Chỉ ngoại suy xu hướng gần đây, không cam kết tuyệt đối: ' +
  'khi bật/tắt dây đốt hoặc đổi lượng nước, kết quả thay đổi ngay.';

export function forecastTemperature(samples, options = {}) {
  const cfg = { ...FORECAST_DEFAULTS, ...options };
  const now = options.now ?? (samples.length ? samples[samples.length - 1].ts : Date.now());
  const from = now - cfg.windowMin * 60000;
  const points = samples.filter((s) => s.ts >= from && s.ts <= now && isNum(s.t));

  const base = {
    method: 'Hồi quy tuyến tính cục bộ 15 phút',
    windowMinutes: cfg.windowMin,
    minSamples: cfg.minSamples,
    sampleCount: points.length,
    note: FORECAST_NOTE,
  };
  if (points.length < cfg.minSamples) {
    return {
      ...base,
      status: 'insufficient',
      message: `Cần tối thiểu ${cfg.minSamples} mẫu trong ${cfg.windowMin} phút, hiện có ${points.length}.`,
    };
  }

  // x tính bằng phút so với thời điểm hiện tại (âm = quá khứ) => intercept = giá trị dự đoán "bây giờ".
  const xsAll = points.map((s) => (s.ts - now) / 60000);
  const ysAll = points.map((s) => s.t);

  // Lọc ngoại lai: phần dư so với đường khớp sơ bộ nằm ngoài median ± 3·MAD.
  const rough = ols(xsAll, ysAll);
  const residuals = xsAll.map((x, k) => ysAll[k] - (rough.slope * x + rough.intercept));
  const resMed = median(residuals);
  const limit = 3 * Math.max(mad(residuals, resMed), cfg.madFloor);
  const keep = residuals.map((r) => Math.abs(r - resMed) <= limit);
  const xs = xsAll.filter((_, k) => keep[k]);
  const ys = ysAll.filter((_, k) => keep[k]);
  const outliers = points.length - xs.length;

  if (xs.length < cfg.minSamples) {
    return { ...base, status: 'insufficient', message: 'Quá nhiều điểm ngoại lai sau khi lọc.', outliersRemoved: outliers };
  }

  const model = ols(xs, ys);

  // MAE trên 20 % cuối: khớp trên 80 % đầu, đánh giá trên phần còn lại.
  const split = Math.floor(xs.length * 0.8);
  const train = ols(xs.slice(0, split), ys.slice(0, split));
  let mae = null;
  if (train && xs.length - split >= 3) {
    let sum = 0;
    for (let k = split; k < xs.length; k++) sum += Math.abs(ys[k] - (train.slope * xs[k] + train.intercept));
    mae = sum / (xs.length - split);
  }

  const slope = model.slope;
  const current = model.intercept;
  const eta = cfg.targets.map((target) => {
    if (current >= target) return { target, reached: true, minutes: 0, at: now };
    if (slope <= cfg.minSlope) return { target, reached: false, minutes: null, at: null };
    const minutes = (target - current) / slope;
    return { target, reached: false, minutes: round(minutes, 1), at: Math.round(now + minutes * 60000) };
  });

  const forecast = [];
  for (let m = 0; m <= cfg.horizonMin; m++) {
    forecast.push({ ts: now + m * 60000, t: round(current + slope * m, 2) });
  }

  // Điểm quan sát để vẽ biểu đồ (tối đa ~90 điểm), đánh dấu điểm bị loại.
  const stride = Math.max(1, Math.ceil(points.length / 90));
  const observed = [];
  for (let k = 0; k < points.length; k++) {
    if (k % stride === 0 || !keep[k] || k === points.length - 1) {
      observed.push({ ts: points[k].ts, t: round(points[k].t, 2), outlier: !keep[k] });
    }
  }

  const flat = Math.abs(slope) < cfg.minSlope;
  const confidence = rateConfidence({ r2: model.r2, n: xs.length, mae, flat });

  return {
    ...base,
    status: 'ok',
    usedCount: xs.length,
    outliersRemoved: outliers,
    slopePerMin: round(slope, 4),
    intercept: round(current, 2),
    current: round(current, 2),
    lastActual: round(ysAll[ysAll.length - 1], 2),
    r2: round(model.r2, 3),
    mae: mae === null ? null : round(mae, 3),
    trend: flat ? 'on_dinh' : slope > 0 ? 'tang' : 'giam',
    eta,
    fit: [
      { ts: points[0].ts, t: round(current + slope * xsAll[0], 2) },
      { ts: now, t: round(current, 2) },
    ],
    forecast,
    observed,
    confidence: confidence.level,
    confidenceLabel: confidence.label,
    confidenceReason: confidence.reason,
  };
}

// Khi nhiệt độ gần như phẳng, R² thấp là bình thường (không có xu hướng để giải thích),
// nên đánh giá bằng MAE thay vì R².
export function rateConfidence({ r2, n, mae, flat }) {
  if (flat) {
    if (mae !== null && mae < 0.2 && n >= 90) return { level: 'cao', label: 'Cao', reason: 'Nhiệt độ ổn định, sai số nhỏ.' };
    if (mae !== null && mae < 0.5) return { level: 'trung_binh', label: 'Trung bình', reason: 'Nhiệt độ gần như ổn định.' };
    return { level: 'thap', label: 'Thấp', reason: 'Dữ liệu dao động, không có xu hướng rõ.' };
  }
  if (r2 >= 0.9 && n >= 90) return { level: 'cao', label: 'Cao', reason: `R² = ${r2.toFixed(2)}, ${n} mẫu.` };
  if (r2 >= 0.6 && n >= 45) return { level: 'trung_binh', label: 'Trung bình', reason: `R² = ${r2.toFixed(2)}, ${n} mẫu.` };
  return { level: 'thap', label: 'Thấp', reason: `R² = ${r2.toFixed(2)} hoặc ít mẫu (${n}).` };
}
