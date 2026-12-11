// Điểm khởi động: đọc cấu hình, nạp dữ liệu, bật mô phỏng nếu cần, nối MQTT, mở cổng HTTP.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { createApp } from './app.js';
import { pickModel, resolveProvider } from './lib/chat.js';
import { MqttConfigError, createMqttBridge, loadMqttConfig } from './lib/mqtt.js';
import { DashboardService } from './lib/service.js';
import { SampleStore } from './lib/store.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Đọc .env khi chạy local (Node >= 20.12 có process.loadEnvFile).
try {
  process.loadEnvFile?.(path.join(root, '.env'));
} catch {
  // Không có .env: dùng biến môi trường của hệ thống (ví dụ trên Render).
}

const env = process.env;
const port = Number(env.PORT || 3000);
const dataDir = path.resolve(root, env.DATA_DIR || 'data');

let mqttConfig;
try {
  mqttConfig = loadMqttConfig(env);
} catch (err) {
  if (!(err instanceof MqttConfigError)) throw err;
  console.error(`[config] ${err.message}`);
  process.exit(1);
}

const store = new SampleStore({ dir: dataDir });
const loaded = store.load();
console.info(`[store] Đọc ${loaded} mẫu thật từ ${path.join(dataDir, 'samples.ndjson')}`);

const service = new DashboardService({ store, simulate: env.SIMULATE || 'auto' }).start();
const timer = setInterval(() => service.tick(), 5000);

// ESP32 → EMQX → server: mỗi bản tin binh_nuoc/data thành một mẫu của dashboard.
let bridge = null;
if (mqttConfig) {
  bridge = createMqttBridge(mqttConfig);
  service.setBroker(false);
  bridge.on('broker', (connected) => service.setBroker(connected));
  bridge.on('data', (data) => service.ingestMqtt(data));
  bridge.on('status', (status) => service.setDeviceStatus(status));
  bridge.on('wifi', (wifi) => service.setWifi(wifi));
} else {
  console.info('[mqtt] Không có MQTT_URL: chỉ nhận dữ liệu qua /api/ingest (HTTP).');
}

const app = createApp({ service, env, bridge, distDir: path.join(root, 'dist') });

// Chọn model LLM ngay khi khởi động để nhãn trên dashboard đúng từ lần tải đầu, và ghi vào log.
if (env.AI_API_KEY) {
  pickModel(env, fetch)
    .then((model) => console.info(`[chat] LLM ${resolveProvider(env).name} · model ${model}`))
    .catch((err) => console.warn(`[chat] Chưa chọn được model LLM: ${err.message}`));
}
const server = app.listen(port, () => {
  console.info(`[http] Dashboard chạy tại http://localhost:${port} (chế độ: ${service.mode})`);
});

// Nhịp tim mỗi 5 phút: cho biết tiến trình còn sống, có nhận request không, có bị nghẽn không.
// Nếu trang treo mà log vẫn có dòng [alive] thì lỗi nằm ở đường mạng của Render, không phải ở server.
const loopDelay = monitorEventLoopDelay({ resolution: 50 });
loopDelay.enable();
const traffic = { count: 0, slow: 0, open: 0 };
server.on('request', (req, res) => {
  const startedAt = performance.now();
  traffic.count++;
  traffic.open++;
  res.on('close', () => {
    traffic.open--;
    const ms = performance.now() - startedAt;
    if (ms > 2000) {
      traffic.slow++;
      console.warn(`[http] Chậm ${Math.round(ms)} ms: ${req.method} ${req.originalUrl ?? req.url}`);
    }
  });
});
const heartbeat = setInterval(() => {
  const mem = process.memoryUsage();
  const mb = (n) => Math.round(n / 1048576);
  console.info(
    `[alive] chạy ${Math.round(process.uptime() / 60)} phút · ${traffic.count} request (${traffic.slow} chậm, ${traffic.open} đang mở)` +
      ` · RAM ${mb(mem.rss)} MB, heap ${mb(mem.heapUsed)} MB · nghẽn tối đa ${Math.round(loopDelay.max / 1e6)} ms` +
      ` · ${service.store.size} mẫu · MQTT ${bridge ? (bridge.isConnected() ? 'nối' : 'mất') : 'tắt'}`,
  );
  traffic.count = 0;
  traffic.slow = 0;
  loopDelay.reset();
}, 5 * 60000);
heartbeat.unref();

async function shutdown(signal) {
  console.info(`[http] Nhận ${signal}, đang tắt...`);
  clearInterval(timer);
  clearInterval(heartbeat);
  setTimeout(() => process.exit(0), 5000).unref();
  await bridge?.end();
  server.close(() => process.exit(0));
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
