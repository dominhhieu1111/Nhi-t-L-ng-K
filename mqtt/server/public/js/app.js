// Frontend: Socket.io (realtime) + Three.js (mô hình 3D) + nút điều khiển PTC.
// init() đăng ký mọi listener đúng 1 lần; dispose() gỡ hết (tránh rò rỉ khi nhúng/tải lại).
import { io } from '/vendor/socket.io/socket.io.esm.min.js';
import { POWER_GAUGE_MAX_W, SERVER_URL } from './config.js';
import { CalorimeterScene, temperatureColor, webglAvailable } from './scene.js';

const DOM_THROTTLE_MS = 250;
const BUTTON_LOCK_MS = 1000;
const ACK_TIMEOUT_MS = 5000;
const DEVICE_CONFIRM_MS = 6000;

const SERVER_ERRORS = {
  rate_limited: 'Bấm quá nhanh, đợi 1 giây rồi thử lại.',
  device_offline: 'Thiết bị đang offline, lệnh không được gửi.',
  broker_offline: 'Server đang mất kết nối broker MQTT.',
  invalid_cmd: 'Lệnh không hợp lệ.',
  invalid_payload: 'Lệnh không hợp lệ.',
  unexpected_field: 'Lệnh chứa trường không cho phép.',
  publish_failed: 'Broker từ chối lệnh.',
  publish_timeout: 'Broker không xác nhận lệnh trong 5 giây.',
};
const DEVICE_REASONS = {
  too_hot: 'nước đang ≥ 80 °C nên không cho bật',
  temp_sensor: 'mất cảm biến nhiệt DS18B20',
  expired: 'lệnh đến quá trễ (> 30 s)',
  bad_value: 'giá trị không hợp lệ',
};
const DEVICE_ERRORS = {
  over_temp: 'Quá nhiệt (≥ 85 °C): PTC đã bị tắt',
  temp_sensor: 'Không đọc được DS18B20',
  ina219: 'Không đọc được INA219',
  level_sensor: 'Không đo được mức nước (HC-SR04)',
  relay_stuck: 'PTC đã TẮT nhưng vẫn có dòng: relay không nhả',
  no_current: 'PTC đã BẬT nhưng không có dòng: relay không đóng hoặc hở PTC',
};
const SAFETY_REASONS = {
  over_temp: 'Lần tắt an toàn gần nhất: quá nhiệt ≥ 85 °C',
  temp_sensor: 'Lần tắt an toàn gần nhất: mất cảm biến nhiệt',
  mqtt_lost: 'Lần tắt an toàn gần nhất: mất MQTT quá 60 s',
};

const app = {
  started: false,
  socket: null,
  scene: null,
  el: {},
  listeners: [], // [target, event, handler] để gỡ trong dispose()
  timers: new Set(),
  data: null,
  device: null,
  connection: 'connecting',
  buttonsLocked: false,
  pending: null,
  domTimer: 0,
  lastDomAt: 0,
};

const $ = (id) => document.getElementById(id);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const fmt = (v, d) => (isNum(v) ? v.toLocaleString('vi-VN', { minimumFractionDigits: d, maximumFractionDigits: d }) : '--');

function listen(target, event, handler) {
  target.on ? target.on(event, handler) : target.addEventListener(event, handler);
  app.listeners.push([target, event, handler]);
}

function later(fn, ms) {
  const id = setTimeout(() => {
    app.timers.delete(id);
    fn();
  }, ms);
  app.timers.add(id);
  return id;
}

function cancel(id) {
  clearTimeout(id);
  app.timers.delete(id);
}

// ------------------------------------------------------------------ hiển thị
function setPill(el, tone, text) {
  el.dataset.tone = tone;
  el.querySelector('span').textContent = text;
}

function renderConnection() {
  const map = {
    connected: ['ok', 'Server: đã kết nối'],
    connecting: ['wait', 'Server: đang kết nối…'],
    reconnecting: ['wait', 'Server: đang kết nối lại…'],
    disconnected: ['bad', 'Server: mất kết nối'],
  };
  setPill(app.el.pillSocket, ...map[app.connection]);
}

function renderDevice() {
  const d = app.device;
  if (!d || app.connection !== 'connected') {
    setPill(app.el.pillDevice, 'wait', 'Thiết bị: chưa rõ');
    setPill(app.el.pillBroker, 'wait', 'Broker: chưa rõ');
  } else {
    setPill(app.el.pillBroker, d.broker_connected ? 'ok' : 'bad', d.broker_connected ? 'Broker: OK' : 'Broker: mất kết nối');
    if (!d.online) setPill(app.el.pillDevice, 'bad', 'Thiết bị: offline');
    else if (d.stale) setPill(app.el.pillDevice, 'wait', 'Thiết bị: không có số liệu mới');
    else setPill(app.el.pillDevice, 'ok', `Thiết bị: online${d.device_id ? ` · ${d.device_id}` : ''}`);
  }
  updateButtons();
}

function controllable() {
  const d = app.device;
  return app.connection === 'connected' && d && d.online && !d.stale && d.broker_connected;
}

function updateButtons() {
  const disabled = app.buttonsLocked || !controllable();
  app.el.btnOn.disabled = disabled;
  app.el.btnOff.disabled = disabled;
}

// Cập nhật chữ số tối đa 4 lần/giây dù dữ liệu đến dồn dập.
function scheduleDom() {
  if (app.domTimer) return;
  const wait = Math.max(0, DOM_THROTTLE_MS - (performance.now() - app.lastDomAt));
  app.domTimer = later(() => {
    app.domTimer = 0;
    app.lastDomAt = performance.now();
    renderData();
  }, wait);
}

function renderData() {
  const d = app.data;
  if (!d) return;
  const e = app.el;
  e.temp.textContent = fmt(d.temperature_c, 1);
  e.sceneTemp.textContent = isNum(d.temperature_c) ? `${fmt(d.temperature_c, 1)} °C` : '-- °C';
  if (isNum(d.temperature_c)) e.sceneTemp.style.borderColor = `#${temperatureColor(d.temperature_c, app.tmpColor).getHexString()}`;
  e.voltage.textContent = fmt(d.voltage_v, 2);
  e.current.textContent = fmt(d.current_a, 3);
  e.power.textContent = fmt(d.power_w, 1);
  e.level.textContent = fmt(d.level_pct, 0);

  const powerPct = isNum(d.power_w) ? Math.min(100, Math.max(0, (d.power_w / POWER_GAUGE_MAX_W) * 100)) : 0;
  e.powerBar.style.width = `${powerPct}%`;
  e.powerGauge.setAttribute('aria-valuenow', String(Math.round(isNum(d.power_w) ? d.power_w : 0)));
  const levelPct = isNum(d.level_pct) ? d.level_pct : 0;
  e.levelBar.style.width = `${levelPct}%`;
  e.levelGauge.setAttribute('aria-valuenow', String(Math.round(levelPct)));

  e.heater.textContent = d.heater_on ? 'ĐANG BẬT' : 'ĐANG TẮT';
  e.heater.dataset.on = String(d.heater_on);
  e.target.textContent = isNum(d.target_c) ? `Giữ nhiệt ở ${fmt(d.target_c, 0)} °C` : '';

  const problems = [];
  if (d.error) problems.push(DEVICE_ERRORS[d.error] ?? `Lỗi thiết bị: ${d.error}`);
  if (d.safety && !d.heater_enabled) problems.push(SAFETY_REASONS[d.safety] ?? `Đã tắt an toàn: ${d.safety}`);
  e.alerts.textContent = problems.join(' · ');
  e.alerts.hidden = problems.length === 0;
  renderAge();
}

function renderAge() {
  const d = app.data;
  if (!d) {
    app.el.updated.textContent = 'Chưa có số liệu';
    return;
  }
  const s = Math.max(0, Math.round((Date.now() - d.ts) / 1000));
  app.el.updated.textContent = s < 3 ? 'Cập nhật vừa xong' : `Cập nhật ${s} giây trước`;
}

function say(text, tone = 'info') {
  app.el.feedback.textContent = text;
  app.el.feedback.dataset.tone = tone;
}

// ------------------------------------------------------------------ socket
function onSensorData(data) {
  app.data = data;
  app.scene?.update(data);
  scheduleDom();

  const p = app.pending;
  if (p && data.ack && data.ack.id === p.id) {
    cancel(p.timer);
    app.pending = null;
    if (data.ack.ok) {
      say(p.cmd === 'on' ? 'Thiết bị xác nhận: PTC đã BẬT.' : 'Thiết bị xác nhận: PTC đã TẮT.', 'ok');
    } else {
      say(`Thiết bị từ chối lệnh: ${DEVICE_REASONS[data.ack.reason] ?? data.ack.reason ?? 'không rõ lý do'}.`, 'bad');
    }
  }
}

function onDeviceStatus(status) {
  app.device = status;
  renderDevice();
}

function connectSocket() {
  const socket = io(SERVER_URL || undefined, {
    transports: ['websocket'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10000,
    timeout: 10000,
  });
  app.socket = socket;

  listen(socket, 'connect', () => {
    app.connection = 'connected';
    renderConnection();
    renderDevice();
  });
  listen(socket, 'disconnect', () => {
    app.connection = 'disconnected';
    renderConnection();
    renderDevice();
  });
  listen(socket, 'connect_error', () => {
    app.connection = 'disconnected';
    renderConnection();
  });
  listen(socket.io, 'reconnect_attempt', () => {
    app.connection = 'reconnecting';
    renderConnection();
  });
  listen(socket, 'sensor_data', onSensorData);
  listen(socket, 'device_status', onDeviceStatus);
}

// ------------------------------------------------------------------ điều khiển
export function controlDevice(cmd) {
  if (cmd !== 'on' && cmd !== 'off') throw new Error('cmd phải là "on" hoặc "off"');
  if (!app.socket || app.buttonsLocked) return;

  // Khoá nút 1 giây để chống bấm liên tục (server cũng giới hạn 1 lệnh/giây).
  app.buttonsLocked = true;
  updateButtons();
  later(() => {
    app.buttonsLocked = false;
    updateButtons();
  }, BUTTON_LOCK_MS);

  if (app.pending) cancel(app.pending.timer);
  app.pending = null;
  say(cmd === 'on' ? 'Đang gửi lệnh BẬT…' : 'Đang gửi lệnh TẮT…', 'wait');

  app.socket.timeout(ACK_TIMEOUT_MS).emit('control_device', { cmd }, (err, res) => {
    if (err) return say('Server không phản hồi trong 5 giây.', 'bad');
    if (!res?.ok) return say(SERVER_ERRORS[res?.error] ?? `Lỗi: ${res?.error ?? 'không rõ'}`, 'bad');
    say('Broker đã nhận lệnh, chờ thiết bị xác nhận…', 'wait');
    const pending = { id: res.id, cmd };
    pending.timer = later(() => {
      if (app.pending !== pending) return;
      app.pending = null;
      say('Thiết bị chưa xác nhận sau 6 giây. Xem trạng thái PTC ở trên để biết kết quả.', 'bad');
    }, DEVICE_CONFIRM_MS);
    app.pending = pending;
  });
}

// ------------------------------------------------------------------ vòng đời
export function init() {
  if (app.started) return;
  app.started = true;

  const ids = ['pillSocket', 'pillDevice', 'pillBroker', 'temp', 'voltage', 'current', 'power', 'powerBar', 'powerGauge',
    'level', 'levelBar', 'levelGauge', 'heater', 'target', 'alerts', 'updated', 'feedback', 'btnOn', 'btnOff', 'scene', 'sceneTemp'];
  for (const id of ids) app.el[id] = $(id);

  if (webglAvailable()) {
    app.scene = new CalorimeterScene(app.el.scene, app.el.sceneTemp);
    app.tmpColor = app.scene._tmpColor.clone();
  } else {
    app.el.scene.classList.add('no-webgl');
    app.el.scene.insertAdjacentHTML('beforeend', '<p class="no-webgl__msg">Trình duyệt không hỗ trợ WebGL; số liệu vẫn hiển thị bên phải.</p>');
    app.tmpColor = { getHexString: () => 'F26722' };
  }

  listen(app.el.btnOn, 'click', () => controlDevice('on'));
  listen(app.el.btnOff, 'click', () => controlDevice('off'));
  const ageTimer = setInterval(renderAge, 1000);
  app.timers.add(ageTimer);
  app.ageTimer = ageTimer;

  renderConnection();
  renderDevice();
  connectSocket();
}

export function dispose() {
  if (!app.started) return;
  for (const [target, event, handler] of app.listeners) {
    target.off ? target.off(event, handler) : target.removeEventListener(event, handler);
  }
  app.listeners = [];
  for (const id of app.timers) {
    clearTimeout(id);
    clearInterval(id);
  }
  app.timers.clear();
  app.socket?.disconnect();
  app.socket = null;
  app.scene?.dispose();
  app.scene = null;
  app.pending = null;
  app.domTimer = 0;
  app.started = false;
}

init();
window.binhNuoc = { controlDevice, dispose, init };
