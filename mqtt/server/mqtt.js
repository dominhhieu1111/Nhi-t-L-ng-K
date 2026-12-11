// Cầu nối MQTT: kết nối broker (EMQX Serverless) qua TLS, nhận binh_nuoc/data + binh_nuoc/status,
// gửi lệnh lên binh_nuoc/control. Phát sự kiện 'data', 'status', 'broker' cho tầng Socket.io.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import mqtt from 'mqtt';

export const TOPICS = Object.freeze({
  data: 'binh_nuoc/data',
  status: 'binh_nuoc/status',
  control: 'binh_nuoc/control',
});

export const MAX_PAYLOAD_BYTES = 2048;
const PUBLISH_TIMEOUT_MS = 5000;
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CODE_RE = /^[a-z0-9_]{1,32}$/;

// Dải hợp lệ của các trường số; ngoài dải → null (không đẩy giá trị rác lên web).
const NUMBER_FIELDS = Object.freeze({
  voltage_v: [-1, 60],
  current_a: [-20, 20],
  power_w: [-100, 1000],
  temperature_c: [-55, 125],
  level_pct: [0, 100],
  distance_cm: [0, 500],
  target_c: [0, 125],
  rssi: [-127, 0],
  uptime_s: [0, 1e10],
  seq: [0, 1e12],
});

const fail = (error) => ({ ok: false, error });

function parseJsonObject(buffer) {
  if (buffer.length > MAX_PAYLOAD_BYTES) return fail('too_large');
  let value;
  try {
    value = JSON.parse(buffer.toString('utf8'));
  } catch {
    return fail('invalid_json');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('not_object');
  return { ok: true, value };
}

function optionalCode(value) {
  return typeof value === 'string' && CODE_RE.test(value) ? value : null;
}

// Kiểm tra và làm sạch bản tin số liệu. Chỉ giữ các trường đã biết.
export function parseDataMessage(buffer, now = Date.now()) {
  const parsed = parseJsonObject(buffer);
  if (!parsed.ok) return parsed;
  const raw = parsed.value;

  if (typeof raw.device_id !== 'string' || !DEVICE_ID_RE.test(raw.device_id)) return fail('invalid_device_id');
  if (typeof raw.heater_on !== 'boolean') return fail('invalid_heater_on');

  const data = { device_id: raw.device_id };
  for (const [key, [min, max]] of Object.entries(NUMBER_FIELDS)) {
    const v = raw[key];
    if (v === undefined || v === null) {
      data[key] = null;
      continue;
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) return fail(`invalid_${key}`);
    data[key] = v >= min && v <= max ? v : null;
  }

  data.heater_on = raw.heater_on;
  data.heater_enabled = typeof raw.heater_enabled === 'boolean' ? raw.heater_enabled : raw.heater_on;
  data.error = optionalCode(raw.error);
  data.safety = optionalCode(raw.safety);

  // ts của thiết bị (ms, đồng bộ NTP). Lệch quá 1 ngày → dùng giờ server.
  const ts = raw.ts;
  data.ts = typeof ts === 'number' && Number.isFinite(ts) && Math.abs(ts - now) < 86_400_000 ? ts : now;
  data.received_at = now;

  if (raw.ack && typeof raw.ack === 'object' && !Array.isArray(raw.ack)) {
    const { id, ok, reason } = raw.ack;
    if (typeof id === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(id) && typeof ok === 'boolean') {
      data.ack = { id, ok, reason: optionalCode(reason) };
    }
  }
  return { ok: true, data };
}

// Trạng thái thiết bị: JSON {"device_id","state":"online"|"offline"} hoặc chữ "online"/"offline".
export function parseStatusMessage(buffer, now = Date.now()) {
  if (buffer.length > MAX_PAYLOAD_BYTES) return fail('too_large');
  const text = buffer.toString('utf8').trim();
  if (text === 'online' || text === 'offline') {
    return { ok: true, status: { device_id: null, online: text === 'online', fw: null, at: now } };
  }
  const parsed = parseJsonObject(buffer);
  if (!parsed.ok) return parsed;
  const raw = parsed.value;
  if (raw.state !== 'online' && raw.state !== 'offline') return fail('invalid_state');
  return {
    ok: true,
    status: {
      device_id: typeof raw.device_id === 'string' && DEVICE_ID_RE.test(raw.device_id) ? raw.device_id : null,
      online: raw.state === 'online',
      fw: typeof raw.fw === 'string' && raw.fw.length <= 32 ? raw.fw : null,
      at: now,
    },
  };
}

export class BridgeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function createMqttBridge(config, { logger = console, connect = mqtt.connect } = {}) {
  const bus = new EventEmitter();
  const clientId = `binh-nuoc-server-${crypto.randomBytes(4).toString('hex')}`;
  let connected = false;
  let invalidCount = 0;

  const client = connect(config.mqtt.url, {
    clientId,
    username: config.mqtt.username,
    password: config.mqtt.password,
    ca: config.mqtt.ca,
    rejectUnauthorized: true,
    protocolVersion: 4,
    clean: true,
    keepalive: 30,
    reconnectPeriod: 5000,
    connectTimeout: 10000,
    resubscribe: false, // tự subscribe lại trong 'connect' để luôn đúng QoS
  });

  client.on('connect', () => {
    connected = true;
    logger.info(`[mqtt] Đã kết nối ${config.mqtt.host} (clientId ${clientId})`);
    client.subscribe({ [TOPICS.data]: { qos: 1 }, [TOPICS.status]: { qos: 1 } }, (err, granted) => {
      if (err) {
        logger.error(`[mqtt] Subscribe lỗi: ${err.message}`);
        return;
      }
      for (const g of granted ?? []) {
        if (g.qos === 128) logger.error(`[mqtt] Broker từ chối subscribe ${g.topic} (kiểm tra quyền của credential)`);
      }
    });
    bus.emit('broker', { connected: true });
  });

  client.on('reconnect', () => logger.info('[mqtt] Đang kết nối lại...'));

  client.on('close', () => {
    if (!connected) return;
    connected = false;
    logger.warn('[mqtt] Mất kết nối broker, tự thử lại mỗi 5 giây');
    bus.emit('broker', { connected: false });
  });

  // Thông báo lỗi của mqtt.js không chứa mật khẩu (ví dụ "Connection refused: Not authorized").
  client.on('error', (err) => logger.error(`[mqtt] Lỗi: ${err.message}`));

  client.on('message', (topic, payload) => {
    if (topic === TOPICS.data) {
      const result = parseDataMessage(payload);
      if (result.ok) bus.emit('data', result.data);
      else if (invalidCount++ % 20 === 0) logger.warn(`[mqtt] Bỏ bản tin data không hợp lệ: ${result.error}`);
    } else if (topic === TOPICS.status) {
      const result = parseStatusMessage(payload);
      if (result.ok) bus.emit('status', result.status);
      else logger.warn(`[mqtt] Bỏ bản tin status không hợp lệ: ${result.error}`);
    }
  });

  // Chỉ publish lên đúng topic control, QoS 1, không retain. Resolve khi broker PUBACK.
  function publishControl(command) {
    if (!connected) return Promise.reject(new BridgeError('broker_offline', 'Server chưa kết nối broker'));
    const body = JSON.stringify(command);
    if (Buffer.byteLength(body) > 256) return Promise.reject(new BridgeError('too_large', 'Lệnh quá dài'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new BridgeError('publish_timeout', 'Broker không xác nhận lệnh')), PUBLISH_TIMEOUT_MS);
      client.publish(TOPICS.control, body, { qos: 1, retain: false }, (err) => {
        clearTimeout(timer);
        if (err) reject(new BridgeError('publish_failed', err.message));
        else resolve();
      });
    });
  }

  function end() {
    return new Promise((resolve) => client.end(false, {}, () => resolve()));
  }

  return Object.assign(bus, {
    clientId,
    publishControl,
    end,
    isConnected: () => connected,
  });
}
