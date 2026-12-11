// Giới hạn tần suất kiểu cửa sổ cố định, lưu trong RAM (đủ cho 1 instance Render).
import { sendError } from './errors.js';

export function rateLimit({ windowMs, max, key = (req) => req.ip, now = () => Date.now() }) {
  const hits = new Map();

  const sweep = setInterval(() => {
    const t = now();
    for (const [k, entry] of hits) if (entry.reset <= t) hits.delete(k);
  }, windowMs);
  sweep.unref?.();

  return function rateLimitMiddleware(req, res, next) {
    const t = now();
    const k = key(req);
    let entry = hits.get(k);
    if (!entry || entry.reset <= t) {
      entry = { count: 0, reset: t + windowMs };
      hits.set(k, entry);
    }
    entry.count++;
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    if (entry.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((entry.reset - t) / 1000)));
      return sendError(res, 429, 'rate_limited', 'Gửi quá nhiều yêu cầu, vui lòng thử lại sau.');
    }
    next();
  };
}
