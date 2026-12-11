// Ứng dụng Express: API + phục vụ file tĩnh đã build (dist/).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { answerChat, currentModel } from './lib/chat.js';
import { ApiError, badRequest, sendError, unauthorized } from './lib/errors.js';
import { BridgeError, validateControl } from './lib/mqtt.js';
import { rateLimit } from './lib/ratelimit.js';
import { parseIntParam, validateChat, validateIngest, validateWater } from './lib/validate.js';

const VERSION = '1.0.0';

function safeEqual(a, b) {
  // So sánh băm SHA-256 để hai buffer luôn cùng độ dài, tránh lộ thông tin qua thời gian.
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function securityHeaders(production) {
  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
        "font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    );
    if (production) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    next();
  };
}

const CONTROL_ERRORS = {
  invalid_payload: 'Lệnh phải là JSON {"cmd": "on" | "off"}.',
  unexpected_field: 'Lệnh chỉ được có trường "cmd" (và "value" với set_target).',
  invalid_cmd: 'cmd phải là "on", "off", "set_target", "cal_empty" hoặc "cal_full".',
  invalid_value: 'value của set_target phải trong [30, 80] °C hoặc null.',
};
const NOT_READY = {
  mqtt_disabled: [503, 'Máy chủ chưa cấu hình MQTT nên không điều khiển được thiết bị.'],
  broker_offline: [503, 'Máy chủ đang mất kết nối broker MQTT.'],
  device_offline: [409, 'Thiết bị đang offline hoặc chưa gửi số liệu trong 10 giây qua.'],
};

const MISSING_INPUTS = { mass: 'khối lượng nước', temp: 'nhiệt độ (DS18B20)', power: 'U, I (INA219)' };

// Đếm số lần nhập sai PIN theo IP để chặn dò mã: 10 lần sai trong 15 phút → khoá.
function pinGuard({ max = 10, windowMs = 15 * 60000, now = () => Date.now() } = {}) {
  const fails = new Map();
  return {
    blocked(ip) {
      const e = fails.get(ip);
      return Boolean(e && e.reset > now() && e.count >= max);
    },
    fail(ip) {
      const t = now();
      const e = fails.get(ip);
      if (!e || e.reset <= t) fails.set(ip, { count: 1, reset: t + windowMs });
      else e.count++;
    },
    clear(ip) {
      fails.delete(ip);
    },
  };
}

export function createApp({ service, env = process.env, logger = console, distDir = null, fetchImpl = fetch, bridge = null }) {
  const production = env.NODE_ENV === 'production';
  const deviceKey = env.DEVICE_KEY || '';
  const controlPin = env.CONTROL_PIN || '';
  const controlInfo = { requiresPin: Boolean(controlPin) || production };

  if (bridge && !controlPin) {
    logger.warn?.(production
      ? '[cảnh báo] CONTROL_PIN chưa được đặt: /api/control sẽ từ chối mọi lệnh ở production.'
      : '[cảnh báo] CONTROL_PIN chưa được đặt: ai mở được trang web cũng bật/tắt được PTC (chỉ nên dùng khi phát triển).');
  }
  const readOrigins = (env.CORS_READ_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  // Tính lại mỗi lần: model tự chọn chỉ biết sau khi hỏi nhà cung cấp, và có thể đổi khi model cũ bị gỡ.
  const aiInfo = () => ({ llm: Boolean(env.AI_API_KEY), model: env.AI_API_KEY ? currentModel(env) : null });

  if (!deviceKey) {
    logger.warn?.(production
      ? '[cảnh báo] DEVICE_KEY chưa được đặt: /api/ingest sẽ từ chối mọi thiết bị ở production.'
      : '[cảnh báo] DEVICE_KEY chưa được đặt: /api/ingest chấp nhận mọi thiết bị (chỉ nên dùng khi phát triển).');
  }

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // Render đứng sau proxy: lấy IP thật từ X-Forwarded-For
  app.use(securityHeaders(production));

  // CORS chỉ cho các endpoint đọc, và chỉ khi khai báo CORS_READ_ORIGINS.
  const readCors = (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (readOrigins.includes('*') || readOrigins.includes(origin))) {
      res.setHeader('Access-Control-Allow-Origin', readOrigins.includes('*') ? '*' : origin);
      res.setHeader('Vary', 'Origin');
    }
    next();
  };

  const api = express.Router();
  api.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  api.get('/health', readCors, (req, res) => {
    res.json({
      status: 'ok',
      version: VERSION,
      mode: service.mode,
      samples: service.store.size,
      uptimeSec: Math.round(process.uptime()),
      time: new Date().toISOString(),
    });
  });

  api.get('/dashboard', readCors, (req, res) => {
    const minutes = parseIntParam(req.query.minutes, { name: 'minutes', min: 5, max: 1440, fallback: 360 });
    res.json(service.dashboard(minutes, { ai: aiInfo(), control: controlInfo }));
  });

  api.get('/live', readCors, (req, res) => {
    res.json({ live: service.live(), device: service.device() });
  });

  api.get('/history', readCors, (req, res) => {
    const minutes = parseIntParam(req.query.minutes, { name: 'minutes', min: 5, max: 1440, fallback: 360 });
    const points = parseIntParam(req.query.points, { name: 'points', min: 10, max: 720, fallback: 120 });
    res.json(service.history(minutes, points));
  });

  // Số liệu tại một mốc thời gian của lần đo hiện tại: /api/run?sec=300 (giây kể từ lúc PTC bật).
  api.get('/run', readCors, (req, res) => {
    const sec = parseIntParam(req.query.sec, { name: 'sec', min: 0, max: 86400, fallback: null });
    res.json(service.runPoint(sec));
  });

  api.get('/insights', readCors, (req, res) => {
    res.json(service.insights());
  });

  const ingestLimiter = rateLimit({
    windowMs: 60000,
    max: Number(env.INGEST_RATE_PER_MIN || 30),
    key: (req) => `${req.ip}|${req.get('x-device-key') ? 'k' : '-'}`,
  });
  api.post('/ingest', ingestLimiter, express.json({ limit: '8kb' }), (req, res) => {
    const provided = req.get('x-device-key') || '';
    if (!deviceKey) {
      if (production) throw unauthorized('device_key_not_configured', 'Máy chủ chưa cấu hình DEVICE_KEY nên không nhận dữ liệu.');
    } else if (!provided || !safeEqual(provided, deviceKey)) {
      throw unauthorized('invalid_device_key', 'Thiếu hoặc sai header X-Device-Key.');
    }
    const sample = validateIngest(req.body);
    const stored = service.ingest(sample);
    res.status(201).json({ ok: true, mode: service.mode, ts: stored.ts });
  });

  // Điều khiển PTC qua MQTT. Trả về khi broker đã nhận lệnh (PUBACK); thiết bị xác nhận
  // bằng trường ack trong bản tin số liệu kế tiếp (meta.control.lastAck của /api/dashboard).
  const controlLimiter = rateLimit({ windowMs: 1000, max: 1 });
  const pins = pinGuard();
  // Lệnh đổi trạng thái thiết bị hoặc cách tính kết quả: cần mã PIN (khi máy chủ có yêu cầu PIN).
  const checkPin = (req) => {
    if (!controlInfo.requiresPin) return;
    if (!controlPin) throw new ApiError(503, 'control_pin_not_configured', 'Máy chủ chưa cấu hình CONTROL_PIN nên không nhận lệnh.');
    if (pins.blocked(req.ip)) throw new ApiError(429, 'too_many_pin_attempts', 'Nhập sai PIN quá nhiều lần, thử lại sau 15 phút.');
    const provided = req.get('x-control-pin') || '';
    if (!provided || !safeEqual(provided, controlPin)) {
      pins.fail(req.ip);
      throw unauthorized('invalid_control_pin', 'Thiếu hoặc sai mã PIN điều khiển.');
    }
    pins.clear(req.ip);
  };
  api.post('/control', controlLimiter, express.json({ limit: '1kb' }), async (req, res, next) => {
    try {
      checkPin(req);
      const checked = validateControl(req.body);
      if (!checked.ok) throw badRequest(checked.error, CONTROL_ERRORS[checked.error]);
      const ready = bridge ? service.controlReady() : { ready: false, reason: 'mqtt_disabled' };
      if (!ready.ready) {
        const [status, message] = NOT_READY[ready.reason];
        throw new ApiError(status, ready.reason, message);
      }
      // Bật PTC là bắt đầu một lần đo: phải có đủ chỉ số để tính c đo.
      if (checked.command.cmd === 'on') {
        const missing = service.missingInputs();
        if (missing.length) {
          throw new ApiError(409, 'missing_inputs', `Chưa bật được PTC, còn thiếu: ${missing.map((k) => MISSING_INPUTS[k]).join(', ')}.`);
        }
      }
      // id để thiết bị trả ack; ts để thiết bị bỏ lệnh bị giao trễ quá 30 s.
      const command = { ...checked.command, id: crypto.randomBytes(6).toString('hex'), ts: Date.now() };
      await bridge.publishControl(command);
      logger.info?.(`[control] ${command.cmd}${command.value !== undefined ? `=${command.value}` : ''} id=${command.id}`);
      res.status(202).json({ ok: true, id: command.id });
    } catch (err) {
      if (err instanceof BridgeError) return next(new ApiError(err.code === 'publish_timeout' ? 504 : 503, err.code, err.message));
      next(err);
    }
  });

  // Khối lượng nước nhập tay (g): dùng thay RCWL-9610A để tính Q thu và c đo; g = null để dùng lại cảm biến.
  const waterLimiter = rateLimit({ windowMs: 1000, max: 2 });
  api.post('/water', waterLimiter, express.json({ limit: '1kb' }), (req, res, next) => {
    try {
      checkPin(req);
      const { g } = validateWater(req.body);
      res.json({ ok: true, water: service.setWaterMass(g) });
    } catch (err) {
      next(err);
    }
  });

  const chatLimiter = rateLimit({ windowMs: 60000, max: Number(env.CHAT_RATE_PER_MIN || 20) });
  api.post('/chat', chatLimiter, express.json({ limit: '32kb' }), async (req, res, next) => {
    try {
      const messages = validateChat(req.body);
      const ctx = { live: service.live(), insights: service.insights(), device: service.device(), run: service.runPoint() };
      const result = await answerChat(messages, ctx, { env, fetchImpl, logger });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  api.use((req, res) => sendError(res, 404, 'not_found', `Không có endpoint ${req.method} /api${req.path}.`));

  app.use('/api', api);

  // File tĩnh: asset có hash => cache lâu; index.html => không cache.
  if (distDir && fs.existsSync(path.join(distDir, 'index.html'))) {
    app.use('/assets', express.static(path.join(distDir, 'assets'), { immutable: true, maxAge: '1y' }));
    // Service worker và manifest phải luôn được kiểm tra bản mới để app cài đặt tự cập nhật.
    for (const file of ['sw.js', 'manifest.webmanifest']) {
      app.get(`/${file}`, (req, res) => {
        res.setHeader('Cache-Control', 'no-cache');
        if (file.endsWith('.webmanifest')) res.type('application/manifest+json');
        res.sendFile(path.join(distDir, file));
      });
    }
    app.use(express.static(distDir, { index: false, maxAge: '1h' }));
    app.get('*', (req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    app.get('/', (req, res) => res.type('text').send('Frontend chưa được build. Chạy "npm run build" rồi khởi động lại.'));
  }

  // Bộ xử lý lỗi thống nhất, không lộ stack trace.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof ApiError) return sendError(res, err.status, err.code, err.message);
    if (err?.type === 'entity.parse.failed') return sendError(res, 400, 'invalid_json', 'Body không phải JSON hợp lệ.');
    if (err?.type === 'entity.too.large') return sendError(res, 413, 'payload_too_large', 'Body vượt quá kích thước cho phép.');
    if (err?.type === 'encoding.unsupported' || err?.type === 'charset.unsupported') {
      return sendError(res, 400, 'unsupported_encoding', 'Mã hoá body không được hỗ trợ.');
    }
    logger.error?.('[lỗi]', err?.message ?? err);
    return sendError(res, 500, 'internal_error', 'Lỗi máy chủ, vui lòng thử lại.');
  });

  return app;
}
