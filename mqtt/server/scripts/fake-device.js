// Giả lập ESP32 để kiểm thử server + web khi chưa có phần cứng: cùng topic, cùng JSON,
// cùng LWT, cùng luật an toàn (85 °C, lệnh quá hạn). Chạy: npm run fake-device
import mqtt from 'mqtt';
import { TOPICS } from '../mqtt.js';

const env = process.env;
const url = env.FAKE_MQTT_URL || env.MQTT_URL;
const username = env.FAKE_DEVICE_USERNAME || env.MQTT_USERNAME;
const password = env.FAKE_DEVICE_PASSWORD || env.MQTT_PASSWORD;
const deviceId = env.FAKE_DEVICE_ID || 'binh-nuoc-sim';
if (!url) {
  console.error('Thiếu MQTT_URL (hoặc FAKE_MQTT_URL).');
  process.exit(1);
}

const PUBLISH_MS = 2000;
const state = { temp: 26, level: 78, heaterOn: false, enabled: false, target: null, safety: null, seq: 0, ack: null };

const client = mqtt.connect(url, {
  clientId: `${deviceId}-${Math.random().toString(16).slice(2, 10)}`,
  username,
  password,
  keepalive: 30,
  reconnectPeriod: 2000,
  connectTimeout: 10000,
  clean: true,
  will: { topic: TOPICS.status, payload: JSON.stringify({ device_id: deviceId, state: 'offline' }), qos: 1, retain: true },
});

function publishData() {
  if (!client.connected) return;
  const powerW = state.heaterOn ? 12 * 3.6 + (Math.random() - 0.5) * 0.4 : 0;
  const payload = {
    device_id: deviceId,
    ts: Date.now(),
    seq: ++state.seq,
    voltage_v: +(state.heaterOn ? 11.9 : 12.05).toFixed(3),
    current_a: +(powerW / 12).toFixed(4),
    power_w: +powerW.toFixed(3),
    temperature_c: +state.temp.toFixed(2),
    level_pct: +state.level.toFixed(1),
    distance_cm: +(30 - (state.level / 100) * 23.6).toFixed(1),
    heater_on: state.heaterOn,
    heater_enabled: state.enabled,
    target_c: state.target,
    error: state.temp >= 85 ? 'over_temp' : null,
    safety: state.safety,
    rssi: -58,
    uptime_s: Math.round(process.uptime()),
  };
  if (state.ack) {
    payload.ack = state.ack;
    state.ack = null;
  }
  client.publish(TOPICS.data, JSON.stringify(payload), { qos: 0, retain: false });
}

function setHeater(on) {
  if (state.heaterOn === on) return;
  state.heaterOn = on;
  console.log(`[sim] PTC ${on ? 'BẬT' : 'TẮT'}`);
  publishData();
}

function handleCommand(buffer) {
  let cmd;
  try {
    cmd = JSON.parse(buffer.toString());
  } catch {
    console.log('[sim] Bỏ lệnh: JSON lỗi');
    return;
  }
  const id = typeof cmd.id === 'string' ? cmd.id : null;
  const ack = (ok, reason = null) => {
    if (id) state.ack = { id, ok, reason };
  };
  if (typeof cmd.ts === 'number' && Math.abs(Date.now() - cmd.ts) > 30000) ack(false, 'expired');
  else if (cmd.cmd === 'on') {
    if (state.temp >= 80) ack(false, 'too_hot');
    else {
      state.enabled = true;
      state.safety = null;
      ack(true);
    }
  } else if (cmd.cmd === 'off') {
    state.enabled = false;
    ack(true);
  } else if (cmd.cmd === 'set_target') {
    state.target = cmd.value ?? null;
    ack(true);
  } else {
    console.log(`[sim] Bỏ lệnh lạ: ${cmd.cmd}`);
    return;
  }
  console.log(`[sim] Lệnh ${cmd.cmd} (id ${id})`);
  control();
  publishData();
}

function control() {
  if (state.temp >= 85 && state.enabled) {
    state.enabled = false;
    state.safety = 'over_temp';
  }
  let want = state.enabled;
  if (want && state.target !== null) want = state.heaterOn ? state.temp < state.target : state.temp <= state.target - 1;
  setHeater(want);
}

client.on('connect', () => {
  console.log(`[sim] Đã kết nối ${new URL(url).host} với id ${deviceId}`);
  client.subscribe(TOPICS.control, { qos: 1 });
  client.publish(TOPICS.status, JSON.stringify({ device_id: deviceId, state: 'online', fw: 'sim-1.0.0' }), { qos: 1, retain: true });
});
client.on('message', (topic, payload) => {
  if (topic === TOPICS.control) handleCommand(payload);
});
client.on('error', (err) => console.error(`[sim] Lỗi MQTT: ${err.message}`));

setInterval(() => {
  // Mô hình nhiệt đơn giản: 43 W làm nóng 1,2 L nước, toả nhiệt ra môi trường 26 °C.
  const dt = PUBLISH_MS / 1000;
  const heat = state.heaterOn ? 43 : 0;
  state.temp += ((heat - 0.9 * (state.temp - 26)) / (1.2 * 4180)) * dt * 20; // ×20: tăng tốc cho dễ quan sát
  state.level = Math.max(40, state.level - (state.temp > 60 ? 0.01 : 0));
  control();
  publishData();
}, PUBLISH_MS);

process.on('SIGINT', () => {
  client.publish(TOPICS.status, JSON.stringify({ device_id: deviceId, state: 'offline' }), { qos: 1, retain: true }, () => {
    client.end(false, {}, () => process.exit(0));
  });
});
