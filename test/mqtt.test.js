import assert from 'node:assert/strict';
import { once } from 'node:events';
import net from 'node:net';
import { after, before, test } from 'node:test';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import { createApp } from '../server/app.js';
import { TOPICS, createMqttBridge, loadMqttConfig, parseDataMessage, parseWifiMessage, validateControl } from '../server/lib/mqtt.js';
import { mqttToSample, nextRun } from '../server/lib/run.js';
import { DashboardService } from '../server/lib/service.js';
import { SampleStore } from '../server/lib/store.js';

const quiet = { info() {}, warn() {}, error() {} };
const VESSEL = { capMl: 1500, areaCm2: 63.62, dEmptyCm: 30 };
const msg = (o) => Buffer.from(JSON.stringify(o));

test('loadMqttConfig: tắt khi không có MQTT_URL, bắt buộc user/mật khẩu khi có', () => {
  assert.equal(loadMqttConfig({}), null);
  assert.throws(() => loadMqttConfig({ MQTT_URL: 'mqtts://a.emqxsl.com:8883' }), /MQTT_USERNAME, MQTT_PASSWORD/);
  assert.throws(() => loadMqttConfig({ MQTT_URL: 'mqtts://u:p@a.emqxsl.com:8883', MQTT_USERNAME: 'x', MQTT_PASSWORD: 'y' }), /MQTT_USERNAME/);
  assert.throws(() => loadMqttConfig({ MQTT_URL: 'mqtt://a:1883', MQTT_USERNAME: 'x', MQTT_PASSWORD: 'y', NODE_ENV: 'production' }), /TLS/);
  const c = loadMqttConfig({ MQTT_URL: 'mqtts://a.emqxsl.com:8883', MQTT_USERNAME: 'x', MQTT_PASSWORD: 'secret' });
  assert.equal(c.host, 'a.emqxsl.com:8883');
});

test('parseDataMessage + validateControl', () => {
  const r = parseDataMessage(msg({ device_id: 'binh-nuoc-01', heater_on: true, temperature_c: -127, power_w: 40 }));
  assert.equal(r.ok, true);
  assert.equal(r.data.temperature_c, null);
  assert.equal(parseDataMessage(msg({ device_id: 'x', heater_on: 'yes' })).error, 'invalid_heater_on');
  assert.deepEqual(validateControl({ cmd: 'on' }), { ok: true, command: { cmd: 'on' } });
  assert.equal(validateControl({ cmd: 'on', topic: '#' }).error, 'unexpected_field');
  assert.equal(validateControl({ cmd: 'set_target', value: 95 }).error, 'invalid_value');
});

test('nextRun + mqttToSample: tự tính Q tỏa, Q thu, hiệu suất, lần đo mới khi PTC bật', () => {
  const T0 = 1_000_000;
  const base = { device_id: 'd', voltage_v: 12, current_a: 3.5, level_pct: 80, rssi: -60, heater_enabled: true, error: null, safety: null };
  let run = nextRun(null, { ...base, heater_on: false, power_w: 0, temperature_c: 25 }, T0);
  assert.equal(run.qe, 0);

  // PTC bật → lần đo mới, T0 = 30 °C.
  run = nextRun(run, { ...base, heater_on: true, power_w: 42, temperature_c: 30 }, T0 + 2000);
  assert.equal(run.startTs, T0 + 2000);
  assert.equal(run.t0, 30);
  // 100 s ở 42 W (mẫu cách nhau 10 s) → 4200 J.
  for (let k = 1; k <= 10; k++) run = nextRun(run, { ...base, heater_on: true, power_w: 42, temperature_c: 30.5 }, T0 + 2000 + k * 10000);
  assert.equal(run.qe, 4200);
  const s = mqttToSample({ ...base, heater_on: true, power_w: 42, temperature_c: 30.5 }, VESSEL, run, T0 + 102000);
  assert.equal(s.v, 1200); // 80 % × 1500 ml
  assert.equal(s.qw, 2508); // 1,2 kg × 4180 × 0,5 °C
  assert.equal(s.cw, 7000); // 4200 J / (1,2 kg × 0,5 °C)
  // Khối lượng nước nhập tay 1000 g thay cho thể tích HC-SR04.
  const m = mqttToSample({ ...base, heater_on: true, power_w: 42, temperature_c: 30.5 }, VESSEL, run, T0 + 102000, 1000);
  assert.equal(m.qw, 2090); // 1 kg × 4180 × 0,5 °C
  assert.equal(m.cw, 8400); // 4200 J / (1 kg × 0,5 °C)
  assert.equal(s.sec, 100);
  assert.equal(s.onSec, 100);
  assert.equal(s.heater, true);

  // Mất dữ liệu > 30 s không tích phân qua khoảng trống.
  const gap = nextRun(run, { ...base, heater_on: true, power_w: 42, temperature_c: 31 }, T0 + 200000);
  assert.equal(gap.qe, 4200);
});

test('runPoint: số liệu tại mốc thời gian của lần đo, Q = U·I·t chỉ tính lúc PTC bật', () => {
  let clock = 5_000_000;
  const svc = new DashboardService({ store: new SampleStore(), simulate: 'off', now: () => clock, logger: quiet }).start();
  assert.deepEqual(svc.runPoint(), { run: null, point: null });

  const base = { device_id: 'd', level_pct: 80, rssi: -60, heater_enabled: true, error: null, safety: null };
  // Bật 60 s (12 V · 3 A = 36 W), rồi tắt 30 s.
  for (let k = 0; k <= 6; k++) {
    svc.ingestMqtt({ ...base, heater_on: true, voltage_v: 12, current_a: 3, power_w: 36, temperature_c: 30 + k * 0.5 });
    clock += 10000;
  }
  for (let k = 0; k < 3; k++) {
    svc.ingestMqtt({ ...base, heater_on: false, voltage_v: 0, current_a: 0, power_w: 0, temperature_c: 33.2 });
    clock += 10000;
  }

  const { run, point } = svc.runPoint(30);
  assert.equal(run.durationSec, 90);
  assert.equal(run.onSec, 70);
  assert.equal(run.heater, false);
  assert.equal(point.sec, 30);
  assert.equal(point.u, 12);
  assert.equal(point.i, 3);
  assert.equal(point.t, 31.5);
  assert.equal(point.dT, 1.5);
  assert.equal(point.qe, 1080); // 36 W × 30 s
  assert.equal(point.qUIt, 1080);

  // Mốc cuối: U·I·t chỉ lấy trung bình lúc bật, t = thời gian bật.
  const end = svc.runPoint().point;
  assert.equal(end.sec, 90);
  assert.equal(end.avgU, 12);
  assert.equal(end.qUIt, 12 * 3 * end.onSec);
  assert.equal(svc.runPoint(999).point.sec, 90); // vượt quá → kẹp về mốc cuối
});

// ---------------------------------------------------------------- end-to-end
let broker, brokerServer, brokerUrl, bridge, service, httpServer, base, device;

before(async () => {
  broker = await Aedes.createBroker();
  brokerServer = net.createServer(broker.handle);
  brokerServer.listen(0);
  await once(brokerServer, 'listening');
  brokerUrl = `mqtt://127.0.0.1:${brokerServer.address().port}`;

  service = new DashboardService({ store: new SampleStore(), simulate: 'auto', logger: quiet }).start();
  bridge = createMqttBridge(loadMqttConfig({ MQTT_URL: brokerUrl, MQTT_USERNAME: 's', MQTT_PASSWORD: 'p' }), { logger: quiet });
  bridge.on('broker', (c) => service.setBroker(c));
  bridge.on('data', (d) => service.ingestMqtt(d));
  bridge.on('status', (s) => service.setDeviceStatus(s));
  service.setBroker(false);
  await once(bridge, 'broker');

  const app = createApp({ service, bridge, env: { NODE_ENV: 'test', CONTROL_PIN: '246810' }, logger: quiet });
  httpServer = app.listen(0);
  await once(httpServer, 'listening');
  base = `http://127.0.0.1:${httpServer.address().port}/api`;
});

after(async () => {
  device?.end(true);
  httpServer.close();
  await bridge.end();
  await new Promise((r) => broker.close(r));
  brokerServer.close();
});

const control = (body, pin = '246810') =>
  fetch(`${base}/control`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(pin ? { 'X-Control-PIN': pin } : {}) }, body: JSON.stringify(body) });
const dashboard = async () => (await fetch(`${base}/dashboard?minutes=15`)).json();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(fn, timeoutMs = 4000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await pause(50);
  }
  throw new Error('Hết thời gian chờ');
}

test('MQTT end-to-end: mẫu thật thay mô phỏng, lệnh PTC tới thiết bị, ack về dashboard', async () => {
  let d = await dashboard();
  assert.equal(d.meta.simulation, true);
  assert.equal(d.meta.control.available, true);
  assert.equal(d.meta.control.requiresPin, true);
  assert.equal((await control({ cmd: 'on' })).status, 409); // chưa có thiết bị thật

  device = mqtt.connect(brokerUrl, { clientId: 'esp32-test', reconnectPeriod: 0 });
  await once(device, 'connect');
  await device.subscribeAsync(TOPICS.control, { qos: 1 });
  const send = (extra = {}) => device.publishAsync(TOPICS.data, JSON.stringify({
    device_id: 'binh-nuoc-01', voltage_v: 12.01, current_a: 0, power_w: 0, temperature_c: 28.4,
    level_pct: 75, heater_on: false, heater_enabled: false, error: null, safety: null, ...extra,
  }));
  device.on('message', (topic, payload) => {
    const cmd = JSON.parse(payload.toString());
    send({ heater_on: cmd.cmd === 'on', heater_enabled: cmd.cmd === 'on', power_w: cmd.cmd === 'on' ? 42 : 0, ack: { id: cmd.id, ok: true, reason: null } });
  });

  await send();
  d = await waitUntil(async () => {
    const x = await dashboard();
    return x.device.mode === 'live' ? x : null;
  });
  assert.equal(d.device.transport, 'mqtt');
  assert.equal(d.device.deviceId, 'binh-nuoc-01');
  assert.equal(d.live.heater, false);
  assert.equal(d.meta.control.ready, true);

  await pause(1100); // giới hạn 1 lệnh/giây
  assert.equal((await control({ cmd: 'on' }, '000000')).status, 401);
  await pause(1100);
  assert.equal((await control({ cmd: 'on', topic: 'x' })).status, 400);
  await pause(1100);
  // Chưa nhập khối lượng nước: không cho bật PTC, vẫn cho tắt.
  assert.deepEqual(d.meta.control.missing, ['mass']);
  let res = await control({ cmd: 'on' });
  assert.equal(res.status, 409);
  assert.deepEqual((await res.json()).error, { code: 'missing_inputs', message: 'Chưa bật được PTC, còn thiếu: khối lượng nước.' });
  await pause(1100);
  assert.equal((await control({ cmd: 'off' })).status, 202);
  res = await fetch(`${base}/water`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Control-PIN': '246810' }, body: '{"g":1000}' });
  assert.equal(res.status, 200);
  assert.deepEqual((await dashboard()).meta.control.missing, []);
  await pause(1100);
  res = await control({ cmd: 'on' });
  assert.equal(res.status, 202);
  const { id } = await res.json();
  d = await waitUntil(async () => {
    const x = await dashboard();
    return x.meta.control.lastAck?.id === id ? x : null;
  });
  assert.equal(d.meta.control.lastAck.ok, true);
  assert.equal(d.live.heater, true);
  assert.equal(d.live.p, 42);

  // Bấm lại trong vòng 1 giây → bị giới hạn.
  assert.equal((await control({ cmd: 'off' })).status, 429);
});

test('HC-SR04: lệnh hiệu chuẩn và chiều cao cột nước đã hiệu chuẩn từ firmware', () => {
  assert.deepEqual(validateControl({ cmd: 'cal_empty' }), { ok: true, command: { cmd: 'cal_empty' } });
  assert.deepEqual(validateControl({ cmd: 'cal_full' }), { ok: true, command: { cmd: 'cal_full' } });
  assert.equal(validateControl({ cmd: 'cal_full', value: 1 }).error, 'unexpected_field');

  const r = parseDataMessage(msg({ device_id: 'd', heater_on: false, level_pct: 50, distance_cm: 14, level_cm: 10, tank_cm: 20, empty_cm: 24 }));
  const s = mqttToSample(r.data, VESSEL, nextRun(null, r.data, 1000), 1000);
  assert.equal(s.h, 10);
  assert.equal(s.v, 750);
  assert.equal(s.area, 75); // 1500 ml / 20 cm
  assert.equal(s.dEmpty, 24);
});

test('missingInputs: thiếu khối lượng nước, nhiệt độ hoặc U, I thì chưa bật được PTC', () => {
  const svc = new DashboardService({ store: new SampleStore(), simulate: 'off', logger: quiet }).start();
  assert.deepEqual(svc.missingInputs(), ['mass', 'temp', 'power']);
  const base = { device_id: 'd', heater_on: false, heater_enabled: false, level_pct: null, rssi: -60, error: null, safety: null };
  svc.ingestMqtt({ ...base, voltage_v: null, current_a: null, power_w: null, temperature_c: 30 });
  assert.deepEqual(svc.missingInputs(), ['mass', 'power']);
  svc.setWaterMass(500);
  svc.ingestMqtt({ ...base, voltage_v: 0, current_a: 0, power_w: 0, temperature_c: 30 });
  assert.deepEqual(svc.missingInputs(), []); // U = I = 0 lúc PTC tắt vẫn là số đo hợp lệ
  svc.ingestMqtt({ ...base, voltage_v: 0, current_a: 0, power_w: 0, temperature_c: null });
  assert.deepEqual(svc.missingInputs(), ['temp']);
});

test('binh_nuoc/wifi: chỉ giữ tên mạng hợp lệ, không có trường lạ', () => {
  const msg = Buffer.from(JSON.stringify({
    device_id: 'esp32-lab', current: 'Siro', rssi: -55, pass: 'bí mật',
    known: [{ ssid: 'Siro', src: 'preset', rssi: -55, pass: 'x' }, { ssid: 'Minh Hiếu', src: 'saved', rssi: null },
      { ssid: 'Siro', src: 'saved' }, { ssid: '' }, { ssid: 'a\u0001b' }, { ssid: 'x'.repeat(33) }],
  }));
  const r = parseWifiMessage(msg, 1000);
  assert.equal(r.ok, true);
  assert.deepEqual(r.wifi, {
    deviceId: 'esp32-lab', current: 'Siro', rssi: -55, at: 1000,
    known: [{ ssid: 'Siro', src: 'preset', rssi: -55 }, { ssid: 'Minh Hiếu', src: 'saved', rssi: null }],
  });
  assert.equal(JSON.stringify(r).includes('bí mật'), false);
  assert.equal(parseWifiMessage(Buffer.from('{"device_id":"esp32-lab"}')).ok, false);
});

test('lệnh Wi-Fi: wifi_scan không có value, wifi_connect cần tên mạng hợp lệ', () => {
  assert.deepEqual(validateControl({ cmd: 'wifi_scan' }), { ok: true, command: { cmd: 'wifi_scan' } });
  assert.equal(validateControl({ cmd: 'wifi_scan', value: 1 }).ok, false);
  assert.deepEqual(validateControl({ cmd: 'wifi_connect', value: 'Minh Hiếu' }), { ok: true, command: { cmd: 'wifi_connect', value: 'Minh Hiếu' } });
  assert.equal(validateControl({ cmd: 'wifi_connect', value: '' }).ok, false);
  assert.equal(validateControl({ cmd: 'wifi_connect', value: 'x'.repeat(33) }).ok, false);
  assert.equal(validateControl({ cmd: 'wifi_connect', value: 5 }).ok, false);
  assert.equal(validateControl({ cmd: 'wifi_connect', value: 'Siro', pass: '123' }).ok, false);
});
