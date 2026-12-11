// Nhiệt dung riêng của nước đo được: c đo = Q tỏa / (m·ΔT).
// Phép đo coi toàn bộ nhiệt dây đốt tỏa ra đều vào nước, nên phần thất thoát ra vỏ bình
// và không khí làm c đo lớn hơn giá trị chuẩn. Độ lệch so với chuẩn là sai số của phép đo.
import { isNum, round } from './stats.js';

export const WATER_C = 4180; // J/(kg·K), nước ở khoảng 25 °C
export const MIN_DT_C = 0.5; // ΔT nhỏ hơn thì sai số DS18B20 (±0,1 °C) lấn át kết quả
const MIN_WATER_ML = 50;

// qe: Q tỏa (J); vMl: thể tích nước (1 ml ≈ 1 g); dT: T − T₀ (°C). Trả J/(kg·K) hoặc null.
export function specificHeat(qe, vMl, dT) {
  if (!isNum(qe) || !isNum(vMl) || !isNum(dT) || qe <= 0 || vMl < MIN_WATER_ML || dT < MIN_DT_C) return null;
  return round(qe / ((vMl / 1000) * dT), 0);
}

// Sai số tương đối của c đo so với giá trị chuẩn (%).
export function specificHeatErrorPct(c) {
  return isNum(c) ? round(((c - WATER_C) / WATER_C) * 100, 1) : null;
}
