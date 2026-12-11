// Tầng Socket.io: phát số liệu realtime cho trình duyệt, giữ "last state" trong RAM,
// nhận lệnh bật/tắt PTC (đã kiểm tra, giới hạn tần suất) rồi chuyển sang MQTT.
import crypto from 'node:crypto';
import { Server } from 'socket.io';

export const MAX_SOCKET_PAYLOAD_BYTES = 2048;
const COMMAND_INTERVAL_MS = 1000;
const STALE_AFTER_MS = 10_000; // 5 bản tin 2 s liên tiếp bị mất → coi như số liệu cũ
const TARGET_RANGE = [30, 80];

// Chỉ chấp nhận đúng các khoá cmd/value; client không thể chọn topic hay chèn trường lạ.
export function validateControl(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, error: 'invalid_payload' };
  const extra = Object.keys(payload).filter((k) => k !== 'cmd' && k !== 'value');
  if (extra.length) return { ok: false, error: 'unexpected_field' };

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
  return { ok: false, error: 'invalid_cmd' };
}

// Trình duyệt luôn gửi header Origin; CORS của Socket.io không áp lên WebSocket nên tự kiểm tra ở đây.
export function makeOriginCheck(allowed) {
  const any = allowed.includes('*');
  return (req, callback) => {
    const origin = req.headers.origin;
    if (!origin || any || allowed.includes(origin)) return callback(null, true);
    // Cho phép trang web do chính server này phục vụ (cùng origin).
    try {
      if (new URL(origin).host === req.headers.host) return callback(null, true);
    } catch {
      // Origin hỏng → từ chối bên dưới
    }
    return callback('origin_not_allowed', false);
  };
}

export function attachSocket(httpServer, bridge, config, { logger = console, now = Date.now, staleAfterMs = STALE_AFTER_MS } = {}) {
  const io = new Server(httpServer, {
    cors: { origin: config.corsOrigins.includes('*') ? '*' : config.corsOrigins, methods: ['GET', 'POST'] },
    allowRequest: makeOriginCheck(config.corsOrigins),
    maxHttpBufferSize: MAX_SOCKET_PAYLOAD_BYTES,
    serveClient: false, // client được phục vụ từ /vendor/socket.io
    pingInterval: 25000,
    pingTimeout: 20000,
  });

  // Last state trong RAM: client mới mở tab nhận ngay, không phải chờ bản tin kế tiếp.
  const state = {
    data: null,
    device: { device_id: null, online: false, fw: null, status_at: null },
    lastStale: true,
  };

  function deviceStatus() {
    const lastSeen = state.data ? state.data.received_at : null;
    return {
      device_id: state.device.device_id ?? state.data?.device_id ?? null,
      online: state.device.online,
      stale: lastSeen === null || now() - lastSeen > staleAfterMs,
      last_seen: lastSeen,
      fw: state.device.fw,
      broker_connected: bridge.isConnected(),
    };
  }

  const broadcastStatus = () => {
    const status = deviceStatus();
    state.lastStale = status.stale;
    io.emit('device_status', status);
  };

  const onData = (data) => {
    state.data = data;
    let changed = false;
    if (!state.device.online) {
      // Có số liệu tức là thiết bị đang online (kể cả khi chưa nhận bản tin status retain).
      state.device.online = true;
      changed = true;
    }
    if (!state.device.device_id) state.device.device_id = data.device_id;
    io.emit('sensor_data', data);
    if (changed || state.lastStale) broadcastStatus();
  };

  const onStatus = (status) => {
    state.device.online = status.online;
    state.device.status_at = status.at;
    if (status.device_id) state.device.device_id = status.device_id;
    if (status.fw) state.device.fw = status.fw;
    logger.info(`[device] ${state.device.device_id ?? 'thiết bị'} ${status.online ? 'ONLINE' : 'OFFLINE'}`);
    broadcastStatus();
  };

  bridge.on('data', onData);
  bridge.on('status', onStatus);
  bridge.on('broker', broadcastStatus);

  // Báo ngay khi số liệu ngừng đến (trước khi LWT kịp kích hoạt ~45 s).
  const staleTimer = setInterval(() => {
    if (deviceStatus().stale !== state.lastStale) broadcastStatus();
  }, 2000);
  staleTimer.unref();

  io.on('connection', (socket) => {
    if (state.data) socket.emit('sensor_data', state.data);
    socket.emit('device_status', deviceStatus());

    let lastCommandAt = 0;
    socket.on('control_device', async (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const t = now();
      if (t - lastCommandAt < COMMAND_INTERVAL_MS) return reply({ ok: false, error: 'rate_limited' });
      lastCommandAt = t;

      const checked = validateControl(payload);
      if (!checked.ok) return reply({ ok: false, error: checked.error });
      if (!bridge.isConnected()) return reply({ ok: false, error: 'broker_offline' });
      const status = deviceStatus();
      if (!status.online || status.stale) return reply({ ok: false, error: 'device_offline' });

      // id để thiết bị trả ack; ts để thiết bị bỏ lệnh quá hạn (ví dụ bị broker giao trễ).
      const command = { ...checked.command, id: crypto.randomBytes(6).toString('hex'), ts: t };
      try {
        await bridge.publishControl(command);
        logger.info(`[control] ${command.cmd}${command.value !== undefined ? `=${command.value}` : ''} id=${command.id} socket=${socket.id}`);
        return reply({ ok: true, error: null, id: command.id });
      } catch (err) {
        logger.warn(`[control] Gửi lệnh lỗi: ${err.code ?? err.message}`);
        return reply({ ok: false, error: err.code ?? 'publish_failed' });
      }
    });
  });

  function close() {
    clearInterval(staleTimer);
    bridge.off('data', onData);
    bridge.off('status', onStatus);
    bridge.off('broker', broadcastStatus);
    return new Promise((resolve) => io.close(() => resolve()));
  }

  return { io, deviceStatus, close };
}
