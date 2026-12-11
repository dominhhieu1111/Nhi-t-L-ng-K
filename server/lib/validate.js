// Kiểm tra dữ liệu ở biên: mọi trường số phải hữu hạn và nằm trong dải vật lý hợp lý.
import { badRequest, unprocessable } from './errors.js';

// [min, max] theo đơn vị: °C, V, A, W, ml, cm, %, J, giây, dBm.
export const INGEST_FIELDS = Object.freeze({
  t: [-55, 125],
  t0: [-55, 125],
  u: [0, 40],
  i: [-10, 20],
  p: [-100, 500],
  v: [0, 5000],
  h: [0, 200],
  d: [0, 400],
  pct: [0, 400],
  qe: [-1e3, 1e9],
  qw: [-1e8, 1e9],
  cw: [0, 1e6],
  sec: [0, 1e8],
  slope: [-50, 50],
  r2: [-1, 1],
  rssi: [-120, 0],
  uptime: [0, 1e9],
  cap: [100, 10000],
  area: [1, 2000],
  dEmpty: [2, 400],
});

export function validateIngest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('invalid_body', 'Body phải là một đối tượng JSON.');
  }

  const sample = {};
  for (const [key, [min, max]] of Object.entries(INGEST_FIELDS)) {
    if (!(key in body) || body[key] === null) continue;
    const value = body[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw unprocessable('invalid_field', `Trường "${key}" phải là số hữu hạn hoặc null.`);
    }
    if (value < min || value > max) {
      throw unprocessable('out_of_range', `Trường "${key}" = ${value} nằm ngoài dải [${min}, ${max}].`);
    }
    sample[key] = value;
  }

  if (sample.t === undefined && sample.p === undefined && sample.u === undefined) {
    throw unprocessable('empty_sample', 'Mẫu phải có ít nhất một trong các trường t, u, p.');
  }

  if (body.deviceId !== undefined) {
    if (typeof body.deviceId !== 'string' || !/^[A-Za-z0-9_.-]{1,40}$/.test(body.deviceId)) {
      throw unprocessable('invalid_field', 'deviceId chỉ gồm chữ, số, "_", "-", "." và tối đa 40 ký tự.');
    }
    sample.deviceId = body.deviceId;
  }
  return sample;
}

// Khối lượng nước nhập tay: số gam 50–5000, hoặc null để quay lại dùng RCWL-9610A.
export function validateWater(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !('g' in body)) {
    throw badRequest('invalid_body', 'Body phải có trường "g" (gam) hoặc null.');
  }
  const g = body.g;
  if (g === null) return { g: null };
  if (typeof g !== 'number' || !Number.isFinite(g)) throw unprocessable('invalid_field', 'Khối lượng nước phải là số.');
  if (g < 50 || g > 5000) throw unprocessable('out_of_range', 'Khối lượng nước phải từ 50 đến 5000 g.');
  return { g: Math.round(g) };
}

export function validateChat(body) {
  const messages = body?.messages;
  if (!Array.isArray(messages) || messages.length === 0) {
    throw badRequest('invalid_body', 'Cần trường "messages" là mảng không rỗng.');
  }
  if (messages.length > 40) throw unprocessable('too_many_messages', 'Tối đa 40 tin nhắn mỗi lần gửi.');

  const clean = messages.map((m, idx) => {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) {
      throw unprocessable('invalid_role', `messages[${idx}].role phải là "user" hoặc "assistant".`);
    }
    if (typeof m.content !== 'string' || !m.content.trim()) {
      throw unprocessable('invalid_content', `messages[${idx}].content phải là chuỗi không rỗng.`);
    }
    if (m.content.length > 2000) throw unprocessable('content_too_long', `messages[${idx}].content tối đa 2000 ký tự.`);
    return { role: m.role, content: m.content.trim() };
  });

  if (clean[clean.length - 1].role !== 'user') {
    throw unprocessable('invalid_order', 'Tin nhắn cuối cùng phải là của người dùng.');
  }
  return clean;
}

export function parseIntParam(value, { name, min, max, fallback }) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw badRequest('invalid_query', `Tham số "${name}" phải là số nguyên trong [${min}, ${max}].`);
  }
  return n;
}
