// Cầu nối MQTT (EMQX Serverless, TLS 8883): nhận binh_nuoc/data + binh_nuoc/status từ ESP32,
// gửi lệnh bật/tắt PTC lên binh_nuoc/control. Không bắt buộc: thiếu MQTT_URL thì dashboard
// vẫn chạy với /api/ingest (HTTP) hoặc chế độ mô phỏng.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import mqtt from 'mqtt';

export const TOPICS = Object.freeze({
  data: 'binh_nuoc/data',
  status: 'binh_nuoc/status',
  control: 'binh_nuoc/control',
  wifi: 'binh_nuoc/wifi',
});

export const MAX_PAYLOAD_BYTES = 2048;
const PUBLISH_TIMEOUT_MS = 5000;
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CODE_RE = /^[a-z0-9_]{1,32}$/;
const TARGET_RANGE = [30, 80];

// Dải hợp lệ của các trường số; ngoài dải → null (không đẩy giá trị rác lên web).
const NUMBER_FIELDS = Object.freeze({
  voltage_v: [-1, 60],
  current_a: [-20, 20],
  power_w: [-100, 1000],
  temperature_c: [-55, 125],
  level_pct: [0, 100],
  distance_cm: [0, 500],
  level_cm: [0, 500],
  tank_cm: [0.5, 500],
  empty_cm: [0.5, 500],
  target_c: [0, 125],
  rssi: [-127, 0],
  uptime_s: [0, 1e10],
  seq: [0, 1e12],
});

export class MqttConfigError extends Error {}

// Đọc cấu hình MQTT. Trả về null khi không khai báo MQTT_URL (tắt MQTT).
export function loadMqttConfig(env = process.env) {
  const raw = env.MQTT_URL?.trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new MqttConfigError('MQTT_URL không hợp lệ, ví dụ: mqtts://xxxxxxxx.ala.asia-southeast1.emqxsl.com:8883');
  }
  if (url.username || url.password) throw new MqttConfigError('Không đặt user/mật khẩu trong MQTT_URL; dùng MQTT_USERNAME và MQTT_PASSWORD.');
  if (!['mqtts:', 'mqtt:'].includes(url.protocol)) throw new MqttConfigError('MQTT_URL phải bắt đầu bằng mqtts://');
  if (url.protocol === 'mqtt:' && env.NODE_ENV === 'production') {
    throw new MqttConfigError('Production bắt buộc MQTT_URL dạng mqtts:// (TLS 8883).');
  }
  const missing = ['MQTT_USERNAME', 'MQTT_PASSWORD'].filter((k) => !env[k]?.trim());
  if (missing.length) throw new MqttConfigError(`Đã đặt MQTT_URL nhưng thiếu ${missing.join(', ')}.`);
  const ca = env.MQTT_CA_CERT?.trim() ? env.MQTT_CA_CERT.replace(/\\n/g, '\n').trim() + '\n' : undefined;
  return Object.freeze({ url: url.toString(), host: url.host, username: env.MQTT_USERNAME.trim(), password: env.MQTT_PASSWORD, ca });
}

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

const optionalCode = (v) => (typeof v === 'string' && CODE_RE.test(v) ? v : null);

// Kiểm tra và làm sạch bản tin số liệu của ESP32. Chỉ giữ các trường đã biết.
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
  data.ts = typeof raw.ts === 'number' && Number.isFinite(raw.ts) && Math.abs(raw.ts - now) < 86_400_000 ? raw.ts : now;

  if (raw.ack && typeof raw.ack === 'object' && !Array.isArray(raw.ack)) {
    const { id, ok, reason } = raw.ack;
    if (typeof id === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(id) && typeof ok === 'boolean') {
      data.ack = { id, ok, reason: optionalCode(reason) };
    }
  }
  return { ok: true, data };
}

// Trạng thái thiết bị (LWT): {"device_id","state":"online"|"offline"} hoặc chữ "online"/"offline".
export function parseStatusMessage(buffer, now = Date.now()) {
  if (buffer.length > MAX_PAYLOAD_BYTES) return fail('too_large');
  const text = buffer.toString('utf8').trim();
  if (text === 'online' || text === 'offline') return { ok: true, status: { deviceId: null, online: text === 'online', fw: null, at: now } };
  const parsed = parseJsonObject(buffer);
  if (!parsed.ok) return parsed;
  const raw = parsed.value;
  if (raw.state !== 'online' && raw.state !== 'offline') return fail('invalid_state');
  return {
    ok: true,
    status: {
      deviceId: typeof raw.device_id === 'string' && DEVICE_ID_RE.test(raw.device_id) ? raw.device_id : null,
      online: raw.state === 'online',
      fw: typeof raw.fw === 'string' && raw.fw.length <= 32 ? raw.fw : null,
      at: now,
    },
  };
}

// Tên Wi-Fi: 1–32 ký tự, không có ký tự điều khiển.
const SSID_RE = /^[^\u0000-\u001f\u007f]{1,32}$/;
const WIFI_MAX_NETS = 16;

// Danh sách Wi-Fi thiết bị đã biết (binh_nuoc/wifi, retain): chỉ tên mạng, nguồn, sóng. Không có mật khẩu.
export function parseWifiMessage(buffer, now = Date.now()) {
  const parsed = parseJsonObject(buffer);
  if (!parsed.ok) return parsed;
  const raw = parsed.value;
  if (typeof raw.device_id !== 'string' || !DEVICE_ID_RE.test(raw.device_id)) return fail('invalid_device_id');
  if (!Array.isArray(raw.known)) return fail('invalid_known');
  const rssiOf = (v) => (Number.isInteger(v) && v >= -120 && v < 0 ? v : null);
  const known = [];
  for (const n of raw.known.slice(0, WIFI_MAX_NETS)) {
    if (!n || typeof n !== 'object' || typeof n.ssid !== 'string' || !SSID_RE.test(n.ssid)) continue;
    if (known.some((k) => k.ssid === n.ssid)) continue;
    known.push({ ssid: n.ssid, src: n.src === 'saved' ? 'saved' : 'preset', rssi: rssiOf(n.rssi) });
  }
  const current = typeof raw.current === 'string' && SSID_RE.test(raw.current) ? raw.current : '';
  return { ok: true, wifi: { deviceId: raw.device_id, current, rssi: rssiOf(raw.rssi), known, at: now } };
}

// Chỉ chấp nhận đúng khoá cmd/value: client không chọn được topic hay chèn trường lạ.
export function validateControl(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, error: 'invalid_payload' };
  if (Object.keys(payload).some((k) => k !== 'cmd' && k !== 'value')) return { ok: false, error: 'unexpected_field' };
  const { cmd, value } = payload;
  if (cmd === 'on' || cmd === 'off') {
    if (value !== undefined) return { ok: false, error: 'unexpected_field' };
    return { ok: true, command: { cmd } };
  }
  if (cmd === 'set_target') {
    if (value === null) return { ok: true, command: { cmd, value: null } };
    if (typeof value !== 'number' || !Number.isFinite(value) || value < TARGET_RANGE[0] || value > TARGET_RANGE[1]) {
      return { ok: false, error: 'invalid_value' };
    }
    return { ok: true, command: { cmd, value: Math.round(value * 10) / 10 } };
  }
  if (cmd === 'cal_empty' || cmd === 'cal_full' || cmd === 'wifi_scan') {
    if (value !== undefined) return { ok: false, error: 'unexpected_field' };
    return { ok: true, command: { cmd } };
  }
  // Chỉ gửi tên mạng; thiết bị dùng mật khẩu đã lưu sẵn, mạng lạ thì thiết bị bỏ qua.
  if (cmd === 'wifi_connect') {
    if (typeof value !== 'string' || !SSID_RE.test(value)) return { ok: false, error: 'invalid_value' };
    return { ok: true, command: { cmd, value } };
  }
  return { ok: false, error: 'invalid_cmd' };
}

export class BridgeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function createMqttBridge(config, { logger = console, connect = mqtt.connect } = {}) {
  const bus = new EventEmitter();
  const clientId = `binh-nuoc-dashboard-${crypto.randomBytes(4).toString('hex')}`;
  let connected = false;
  let invalidCount = 0;

  const client = connect(config.url, {
    clientId,
    username: config.username,
    password: config.password,
    ca: config.ca,
    rejectUnauthorized: true,
    protocolVersion: 4,
    clean: true,
    keepalive: 30,
    reconnectPeriod: 5000,
    connectTimeout: 10000,
    resubscribe: false, // tự subscribe lại trong 'connect'
  });

  client.on('connect', () => {
    connected = true;
    logger.info?.(`[mqtt] Đã kết nối ${config.host}`);
    client.subscribe({ [TOPICS.data]: { qos: 1 }, [TOPICS.status]: { qos: 1 }, [TOPICS.wifi]: { qos: 1 } }, (err, granted) => {
      if (err) return logger.error?.(`[mqtt] Subscribe lỗi: ${err.message}`);
      for (const g of granted ?? []) {
        if (g.qos === 128) logger.error?.(`[mqtt] Broker từ chối subscribe ${g.topic} (kiểm tra Authorization)`);
      }
    });
    bus.emit('broker', true);
  });
  client.on('reconnect', () => logger.info?.('[mqtt] Đang kết nối lại...'));
  client.on('close', () => {
    if (!connected) return;
    connected = false;
    logger.warn?.('[mqtt] Mất kết nối broker, tự thử lại mỗi 5 giây');
    bus.emit('broker', false);
  });
  // Thông báo lỗi của mqtt.js không chứa mật khẩu.
  client.on('error', (err) => logger.error?.(`[mqtt] Lỗi: ${err.message}`));

  client.on('message', (topic, payload) => {
    if (topic === TOPICS.data) {
      const r = parseDataMessage(payload);
      if (r.ok) bus.emit('data', r.data);
      else if (invalidCount++ % 20 === 0) logger.warn?.(`[mqtt] Bỏ bản tin data không hợp lệ: ${r.error}`);
    } else if (topic === TOPICS.status) {
      const r = parseStatusMessage(payload);
      if (r.ok) bus.emit('status', r.status);
      else logger.warn?.(`[mqtt] Bỏ bản tin status không hợp lệ: ${r.error}`);
    } else if (topic === TOPICS.wifi) {
      const r = parseWifiMessage(payload);
      if (r.ok) bus.emit('wifi', r.wifi);
      else logger.warn?.(`[mqtt] Bỏ bản tin wifi không hợp lệ: ${r.error}`);
    }
  });

  // Chỉ publish lên đúng topic control, QoS 1, không retain. Resolve khi broker PUBACK.
  function publishControl(command) {
    if (!connected) return Promise.reject(new BridgeError('broker_offline', 'Server chưa kết nối broker MQTT.'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new BridgeError('publish_timeout', 'Broker không xác nhận lệnh trong 5 giây.')), PUBLISH_TIMEOUT_MS);
      client.publish(TOPICS.control, JSON.stringify(command), { qos: 1, retain: false }, (err) => {
        clearTimeout(timer);
        if (err) reject(new BridgeError('publish_failed', 'Broker từ chối lệnh.'));
        else resolve();
      });
    });
  }

  const end = () => new Promise((resolve) => client.end(false, {}, () => resolve()));
  return Object.assign(bus, { clientId, publishControl, end, isConnected: () => connected });
}
