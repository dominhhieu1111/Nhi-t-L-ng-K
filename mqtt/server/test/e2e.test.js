// End-to-end: broker MQTT trong tiến trình (aedes) ↔ server thật ↔ trình duyệt (socket.io-client)
// ↔ "thiết bị" giả (mqtt.js) dùng đúng topic, LWT và định dạng JSON của firmware.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import net from 'node:net';
import { after, before, test } from 'node:test';
import { Aedes } from 'aedes';
import mqtt from 'mqtt';
import { io as ioClient } from 'socket.io-client';
import { loadConfig } from '../config.js';
import { TOPICS, createMqttBridge } from '../mqtt.js';
import { createApp } from '../server.js';
import { attachSocket } from '../socket.js';

const quiet = { info() {}, warn() {}, error() {} };
let broker, brokerServer, brokerUrl, bridge, socketLayer, httpServer, baseUrl;
const cleanups = [];

function waitFor(emitter, event, predicate = () => true, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      emitter.off(event, handler);
      reject(new Error(`Hết thời gian chờ sự kiện ${event}`));
    }, timeoutMs);
    function handler(...args) {
      if (!predicate(...args)) return;
      clearTimeout(timer);
      emitter.off(event, handler);
      resolve(args[0]);
    }
    emitter.on(event, handler);
  });
}

function startDevice(id = 'binh-nuoc-test') {
  const device = mqtt.connect(brokerUrl, {
    clientId: `${id}-${Math.random().toString(16).slice(2, 8)}`,
    reconnectPeriod: 0,
    will: { topic: TOPICS.status, payload: JSON.stringify({ device_id: id, state: 'offline' }), qos: 1, retain: true },
  });
  const sendData = (extra = {}) =>
    device.publish(TOPICS.data, JSON.stringify({
      device_id: id, ts: Date.now(), voltage_v: 12.02, current_a: 0, power_w: 0, temperature_c: 30.5,
      level_pct: 80, heater_on: false, heater_enabled: false, error: null, ...extra,
    }));
  return { device, sendData, id };
}

function connectBrowser(origin) {
  const socket = ioClient(baseUrl, { transports: ['websocket'], reconnection: false, extraHeaders: origin ? { origin } : undefined });
  cleanups.push(() => socket.disconnect());
  return socket;
}

before(async () => {
  broker = await Aedes.createBroker();
  brokerServer = net.createServer(broker.handle);
  brokerServer.listen(0);
  await once(brokerServer, 'listening');
  brokerUrl = `mqtt://127.0.0.1:${brokerServer.address().port}`;

  const config = loadConfig({ MQTT_URL: brokerUrl, MQTT_USERNAME: 'server', MQTT_PASSWORD: 'x', CORS_ORIGIN: 'https://allowed.example' });
  bridge = createMqttBridge(config, { logger: quiet });
  await once(bridge, 'broker');

  httpServer = http.createServer(createApp({ getHealth: () => ({ status: 'ok', mqtt: { connected: bridge.isConnected() } }) }));
  socketLayer = attachSocket(httpServer, bridge, config, { logger: quiet });
  httpServer.listen(0);
  await once(httpServer, 'listening');
  baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
});

after(async () => {
  for (const fn of cleanups) fn();
  await socketLayer.close();
  await bridge.end();
  await new Promise((r) => broker.close(r));
  brokerServer.close();
});

test('/healthz báo trạng thái MQTT; phục vụ thư viện trình duyệt', async () => {
  const res = await fetch(`${baseUrl}/healthz`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).mqtt.connected, true);
  assert.equal((await fetch(`${baseUrl}/vendor/socket.io/socket.io.esm.min.js`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/vendor/three/three.module.min.js`)).status, 200);
  assert.equal((await fetch(`${baseUrl}/vendor/three/addons/controls/OrbitControls.js`)).status, 200);
});

test('origin lạ bị từ chối, origin trong CORS_ORIGIN được nhận', async () => {
  const bad = connectBrowser('https://evil.example');
  await waitFor(bad, 'connect_error');
  const good = connectBrowser('https://allowed.example');
  await waitFor(good, 'connect');
});

test('luồng đầy đủ: data → sensor_data, last state cho tab mới, lệnh on → thiết bị → ack', async () => {
  const { device, sendData, id } = startDevice();
  cleanups.push(() => device.end(true));
  await once(device, 'connect');
  await device.subscribeAsync(TOPICS.control, { qos: 1 });
  await device.publishAsync(TOPICS.status, JSON.stringify({ device_id: id, state: 'online', fw: '1.0.0' }), { qos: 1, retain: true });

  const browser = connectBrowser();
  await waitFor(browser, 'connect');
  const gotData = waitFor(browser, 'sensor_data', (d) => d.temperature_c === 30.5);
  sendData();
  const data = await gotData;
  assert.equal(data.device_id, id);

  // Tab mới mở: nhận ngay last state mà không cần chờ bản tin kế tiếp.
  const newTab = connectBrowser();
  const [last, status] = await Promise.all([
    waitFor(newTab, 'sensor_data'),
    waitFor(newTab, 'device_status', (s) => s.online),
  ]);
  assert.equal(last.temperature_c, 30.5);
  assert.equal(status.device_id, id);
  assert.equal(status.broker_connected, true);

  // Thiết bị giả: nhận lệnh, kiểm tra schema, bật PTC rồi publish ngay bản tin có ack.
  device.on('message', (topic, payload) => {
    if (topic !== TOPICS.control) return;
    const cmd = JSON.parse(payload.toString());
    assert.deepEqual(Object.keys(cmd).sort(), ['cmd', 'id', 'ts']);
    assert.ok(Math.abs(Date.now() - cmd.ts) < 5000);
    sendData({ heater_on: true, heater_enabled: true, power_w: 43, ack: { id: cmd.id, ok: true, reason: null } });
  });

  const ack = await browser.timeout(4000).emitWithAck('control_device', { cmd: 'on' });
  assert.equal(ack.ok, true);
  assert.equal(ack.error, null);
  assert.match(ack.id, /^[0-9a-f]{12}$/);
  const confirmed = await waitFor(browser, 'sensor_data', (d) => d.ack?.id === ack.id);
  assert.equal(confirmed.heater_on, true);

  // Bấm lần nữa trong vòng 1 giây → bị giới hạn.
  const limited = await browser.timeout(4000).emitWithAck('control_device', { cmd: 'off' });
  assert.deepEqual(limited, { ok: false, error: 'rate_limited' });
});

test('lệnh sai schema bị từ chối, không tới broker', async () => {
  const browser = connectBrowser();
  await waitFor(browser, 'connect');
  const res = await browser.timeout(4000).emitWithAck('control_device', { cmd: 'on', topic: '#' });
  assert.deepEqual(res, { ok: false, error: 'unexpected_field' });
});

test('thiết bị rớt mạng → LWT → device_status offline → lệnh bị từ chối', async () => {
  const { device } = startDevice('binh-nuoc-lwt');
  await once(device, 'connect');
  await device.publishAsync(TOPICS.status, JSON.stringify({ device_id: 'binh-nuoc-lwt', state: 'online' }), { qos: 1, retain: true });

  const browser = connectBrowser();
  await waitFor(browser, 'device_status', (s) => s.online);
  const offline = waitFor(browser, 'device_status', (s) => !s.online);
  device.stream.destroy(); // mất kết nối đột ngột, không gửi DISCONNECT → broker phát LWT
  const status = await offline;
  assert.equal(status.device_id, 'binh-nuoc-lwt');
  device.end(true);

  await new Promise((r) => setTimeout(r, 1100));
  const res = await browser.timeout(4000).emitWithAck('control_device', { cmd: 'on' });
  assert.deepEqual(res, { ok: false, error: 'device_offline' });
});
