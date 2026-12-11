// Mực nước từ RCWL-9610A: khoảng cách cảm biến → mặt nước (d), chiều cao cột nước (h),
// thể tích (v) và mức tăng/giảm so với 1, 15, 60 phút trước (theo mẫu thật, không làm mượt).
import { isNum, round } from './stats.js';

const WINDOWS_MIN = [1, 15, 60];
const FLAT_MM = 2; // RCWL-9610A nhiễu khoảng ±2–3 mm: thay đổi nhỏ hơn coi như đứng yên

// Mẫu có mực nước gần nhất ở thời điểm `ts` (trong khoảng ±tolerance).
function sampleNear(store, ts, toleranceMs) {
  const list = store.range(ts - toleranceMs, ts + toleranceMs).filter((s) => isNum(s.h));
  let best = null;
  for (const s of list) if (!best || Math.abs(s.ts - ts) < Math.abs(best.ts - ts)) best = s;
  return best;
}

export function levelSummary(store, now = Date.now()) {
  const recent = store.range(now - 60000, now).filter((s) => isNum(s.h));
  const last = recent.at(-1) ?? null;
  if (!last) return { available: false, d: null, h: null, v: null, pct: null, changes: [], trend: null };

  const changes = WINDOWS_MIN.map((minutes) => {
    const ref = sampleNear(store, last.ts - minutes * 60000, Math.max(15000, minutes * 6000));
    if (!ref || ref === last) return { minutes, mm: null, ml: null };
    return {
      minutes,
      mm: round((last.h - ref.h) * 10, 1),
      ml: isNum(last.v) && isNum(ref.v) ? round(last.v - ref.v, 0) : null,
    };
  });
  const c15 = changes.find((c) => c.minutes === 15)?.mm ?? changes[0].mm;
  const trend = c15 === null ? null : c15 > FLAT_MM ? 'tang' : c15 < -FLAT_MM ? 'giam' : 'on_dinh';

  return {
    available: true,
    ts: last.ts,
    d: round(last.d, 1),
    h: round(last.h, 2),
    v: round(last.v, 0),
    pct: round(last.pct, 1),
    changes,
    trend,
  };
}
