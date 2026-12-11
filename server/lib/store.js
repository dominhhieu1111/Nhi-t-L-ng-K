// Lưu chuỗi thời gian trong RAM, ghi thêm (append) vào file NDJSON để đọc lại
// sau khi khởi động lại. Chỉ giữ 24 giờ gần nhất.
import fs from 'node:fs';
import path from 'node:path';

export const DAY_MS = 24 * 3600 * 1000;

export class SampleStore {
  constructor({ dir = null, retentionMs = DAY_MS, fileName = 'samples.ndjson' } = {}) {
    this.retentionMs = retentionMs;
    this.file = dir ? path.join(dir, fileName) : null;
    this.samples = [];
    this.appendedSinceCompact = 0;
    if (this.file) fs.mkdirSync(dir, { recursive: true });
  }

  get size() {
    return this.samples.length;
  }

  load(now = Date.now()) {
    if (!this.file || !fs.existsSync(this.file)) return 0;
    const cutoff = now - this.retentionMs;
    const lines = fs.readFileSync(this.file, 'utf8').split('\n');
    const loaded = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const sample = JSON.parse(line);
        if (typeof sample.ts === 'number' && sample.ts >= cutoff) loaded.push(sample);
      } catch {
        // Bỏ qua dòng hỏng (ví dụ mất điện khi đang ghi).
      }
    }
    loaded.sort((a, b) => a.ts - b.ts);
    this.samples = loaded;
    this.compact();
    return loaded.length;
  }

  // persist = false cho dữ liệu mô phỏng: không ghi xuống đĩa.
  add(sample, { persist = true } = {}) {
    const last = this.samples[this.samples.length - 1];
    if (last && sample.ts < last.ts) {
      this.samples.splice(this.indexAtOrAfter(sample.ts), 0, sample);
    } else {
      this.samples.push(sample);
    }
    if (persist && this.file) {
      fs.appendFileSync(this.file, JSON.stringify(sample) + '\n');
      this.appendedSinceCompact++;
    }
  }

  addMany(samples, options) {
    for (const sample of samples) this.add(sample, options);
  }

  prune(now = Date.now()) {
    const cutoff = now - this.retentionMs;
    const idx = this.indexAtOrAfter(cutoff);
    if (idx > 0) this.samples.splice(0, idx);
    if (this.file && this.appendedSinceCompact > Math.max(2000, this.samples.length)) this.compact();
  }

  clear(predicate = () => true) {
    this.samples = this.samples.filter((s) => !predicate(s));
    this.compact();
  }

  // Ghi lại file chỉ với các mẫu cần lưu (mẫu thật, còn trong 24 giờ).
  compact() {
    if (!this.file) return;
    const persistent = this.samples.filter((s) => s.src !== 'sim');
    const body = persistent.map((s) => JSON.stringify(s)).join('\n');
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, body ? body + '\n' : '');
    fs.renameSync(tmp, this.file);
    this.appendedSinceCompact = 0;
  }

  latest() {
    return this.samples[this.samples.length - 1] ?? null;
  }

  range(fromTs, toTs = Infinity) {
    const start = this.indexAtOrAfter(fromTs);
    const out = [];
    for (let k = start; k < this.samples.length && this.samples[k].ts <= toTs; k++) {
      out.push(this.samples[k]);
    }
    return out;
  }

  // Tìm nhị phân vị trí mẫu đầu tiên có ts >= value.
  indexAtOrAfter(value) {
    let lo = 0;
    let hi = this.samples.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.samples[mid].ts < value) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
}
