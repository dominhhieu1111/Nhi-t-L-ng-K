import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../config.js';
import { parseDataMessage, parseStatusMessage } from '../mqtt.js';
import { validateControl } from '../socket.js';

const baseEnv = {
  MQTT_URL: 'mqtts://abc12345.ala.ap-southeast-1.emqxsl.com:8883',
  MQTT_USERNAME: 'server',
  MQTT_PASSWORD: 'secret-pass',
  CORS_ORIGIN: 'https://binh.onrender.com',
};

test('config: thiếu biến bắt buộc → fail-fast, không lộ giá trị', () => {
  assert.throws(() => loadConfig({}), (err) => err instanceof ConfigError && /MQTT_URL, MQTT_USERNAME, MQTT_PASSWORD, CORS_ORIGIN/.test(err.message));
  assert.throws(() => loadConfig({ ...baseEnv, MQTT_PASSWORD: ' ' }), /MQTT_PASSWORD/);
});

test('config: hợp lệ, mật khẩu không nằm trong host dùng để log', () => {
  const c = loadConfig({ ...baseEnv, PORT: '10000', CORS_ORIGIN: 'https://a.example, https://b.example/' });
  assert.equal(c.port, 10000);
  assert.equal(c.mqtt.host, 'abc12345.ala.ap-southeast-1.emqxsl.com:8883');
  assert.deepEqual(c.corsOrigins, ['https://a.example', 'https://b.example']);
  assert.equal(c.mqtt.ca, undefined);
  assert.ok(!JSON.stringify({ host: c.mqtt.host, url: c.mqtt.url }).includes('secret-pass'));
});

test('config: từ chối credential trong URL, mqtt:// ở production, CORS có đường dẫn', () => {
  assert.throws(() => loadConfig({ ...baseEnv, MQTT_URL: 'mqtts://u:p@abc:8883' }), /MQTT_USERNAME/);
  assert.throws(() => loadConfig({ ...baseEnv, MQTT_URL: 'mqtt://localhost:1883', NODE_ENV: 'production' }), /TLS/);
  assert.equal(loadConfig({ ...baseEnv, MQTT_URL: 'mqtt://localhost:1883' }).warnings.length, 1);
  assert.throws(() => loadConfig({ ...baseEnv, CORS_ORIGIN: 'https://a.example/app' }), /đường dẫn/);
  assert.throws(() => loadConfig({ ...baseEnv, PORT: 'abc' }), /PORT/);
});

test('config: CA PEM chấp nhận "\\n" dạng chữ', () => {
  const pem = '-----BEGIN CERTIFICATE-----\\nMIIBfake\\n-----END CERTIFICATE-----';
  const c = loadConfig({ ...baseEnv, MQTT_CA_CERT: pem });
  assert.match(c.mqtt.ca, /^-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----\n$/);
  assert.throws(() => loadConfig({ ...baseEnv, MQTT_CA_CERT: 'not a cert' }), /PEM/);
});

const NOW = Date.UTC(2026, 9, 31, 8, 0, 0);
const sample = {
  device_id: 'binh-nuoc-01', ts: NOW - 500, seq: 7, voltage_v: 12.01, current_a: 3.5, power_w: 42.1,
  temperature_c: 45.2, level_pct: 78, heater_on: true, heater_enabled: true, error: null, extra: 'bỏ qua',
};
const buf = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v));

test('parseDataMessage: bản tin hợp lệ được làm sạch', () => {
  const r = parseDataMessage(buf(sample), NOW);
  assert.equal(r.ok, true);
  assert.equal(r.data.temperature_c, 45.2);
  assert.equal(r.data.ts, NOW - 500);
  assert.equal(r.data.received_at, NOW);
  assert.equal(r.data.extra, undefined);
  assert.equal(r.data.target_c, null);
});

test('parseDataMessage: JSON hỏng, sai kiểu, quá lớn bị từ chối; ngoài dải → null', () => {
  assert.equal(parseDataMessage(buf('{oops'), NOW).error, 'invalid_json');
  assert.equal(parseDataMessage(buf([1, 2]), NOW).error, 'not_object');
  assert.equal(parseDataMessage(buf({ ...sample, device_id: 'x y' }), NOW).error, 'invalid_device_id');
  assert.equal(parseDataMessage(buf({ ...sample, heater_on: 'yes' }), NOW).error, 'invalid_heater_on');
  assert.equal(parseDataMessage(buf({ ...sample, power_w: '42' }), NOW).error, 'invalid_power_w');
  assert.equal(parseDataMessage(Buffer.alloc(3000, 32), NOW).error, 'too_large');
  const r = parseDataMessage(buf({ ...sample, temperature_c: -127, error: 'DROP TABLE' }), NOW);
  assert.equal(r.data.temperature_c, null);
  assert.equal(r.data.error, null);
});

test('parseDataMessage: ts lệch quá 1 ngày → dùng giờ server; ack được giữ', () => {
  const r = parseDataMessage(buf({ ...sample, ts: 0, ack: { id: 'abc123', ok: false, reason: 'too_hot' } }), NOW);
  assert.equal(r.data.ts, NOW);
  assert.deepEqual(r.data.ack, { id: 'abc123', ok: false, reason: 'too_hot' });
});

test('parseStatusMessage: JSON và chữ thuần', () => {
  assert.equal(parseStatusMessage(buf({ device_id: 'binh-nuoc-01', state: 'offline' }), NOW).status.online, false);
  assert.equal(parseStatusMessage(buf('online'), NOW).status.online, true);
  assert.equal(parseStatusMessage(buf({ state: 'sleeping' }), NOW).ok, false);
});

test('validateControl: chỉ nhận on/off/set_target, không nhận trường lạ', () => {
  assert.deepEqual(validateControl({ cmd: 'on' }), { ok: true, command: { cmd: 'on' } });
  assert.deepEqual(validateControl({ cmd: 'off' }), { ok: true, command: { cmd: 'off' } });
  assert.deepEqual(validateControl({ cmd: 'set_target', value: 60.04 }), { ok: true, command: { cmd: 'set_target', value: 60 } });
  assert.deepEqual(validateControl({ cmd: 'set_target', value: null }).command, { cmd: 'set_target', value: null });
  assert.equal(validateControl({ cmd: 'set_target', value: 95 }).error, 'invalid_value');
  assert.equal(validateControl({ cmd: 'reboot' }).error, 'invalid_cmd');
  assert.equal(validateControl({ cmd: 'on', topic: 'binh_nuoc/data' }).error, 'unexpected_field');
  assert.equal(validateControl('on').error, 'invalid_payload');
  assert.equal(validateControl(null).error, 'invalid_payload');
});
