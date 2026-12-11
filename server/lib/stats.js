// Hàm thống kê nhỏ dùng chung cho hồi quy, phát hiện bất thường và năng lượng.

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function mean(values) {
  if (values.length === 0) return NaN;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

export function median(values) {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Median Absolute Deviation (không nhân hệ số 1.4826).
export function mad(values, med = median(values)) {
  return median(values.map((v) => Math.abs(v - med)));
}

// Bình phương tối thiểu y = a·x + b. Trả về null nếu không đủ điểm hoặc x không đổi.
export function ols(xs, ys) {
  const n = xs.length;
  if (n < 2) return null;
  const mx = mean(xs);
  const my = mean(ys);
  let sxx = 0;
  let sxy = 0;
  for (let k = 0; k < n; k++) {
    const dx = xs[k] - mx;
    sxx += dx * dx;
    sxy += dx * (ys[k] - my);
  }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  const intercept = my - slope * mx;

  let ssRes = 0;
  let ssTot = 0;
  for (let k = 0; k < n; k++) {
    const fit = slope * xs[k] + intercept;
    ssRes += (ys[k] - fit) ** 2;
    ssTot += (ys[k] - my) ** 2;
  }
  // Dữ liệu phẳng tuyệt đối: mô hình khớp hoàn hảo nếu phần dư cũng bằng 0.
  const r2 = ssTot === 0 ? (ssRes === 0 ? 1 : 0) : 1 - ssRes / ssTot;
  return { slope, intercept, r2, n };
}

export const round = (v, digits = 2) => (isNum(v) ? Number(v.toFixed(digits)) : null);
