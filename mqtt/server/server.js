// Điểm khởi động: HTTP (Express) + Socket.io + cầu nối MQTT. Chạy trên Render: `npm start`.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { ConfigError, loadConfig } from './config.js';
import { createMqttBridge } from './mqtt.js';
import { attachSocket } from './socket.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SHUTDOWN_TIMEOUT_MS = 10_000;

export function createApp({ getHealth }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
        "object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    );
    next();
  });

  // Healthcheck cho Render. Luôn 200 khi tiến trình sống: broker gặp sự cố thì
  // khởi động lại server cũng không giúp gì (mqtt.js tự kết nối lại).
  app.get('/healthz', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getHealth());
  });

  // Thư viện cho trình duyệt phục vụ từ node_modules: không cần CDN bên ngoài.
  const nm = path.join(here, 'node_modules');
  const vendor = { immutable: true, maxAge: '7d' };
  app.use('/vendor/three/addons', express.static(path.join(nm, 'three', 'examples', 'jsm'), vendor));
  app.use('/vendor/three', express.static(path.join(nm, 'three', 'build'), vendor));
  app.use('/vendor/socket.io', express.static(path.join(nm, 'socket.io-client', 'dist'), vendor));
  // Web app: luôn hỏi lại server (ETag) để bản deploy mới có hiệu lực ngay.
  app.use(express.static(path.join(here, 'public'), { maxAge: 0 }));

  app.use((req, res) => res.status(404).json({ error: 'not_found' }));
  return app;
}

function main() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`[config] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  for (const w of config.warnings) console.warn(`[config] Cảnh báo: ${w}`);

  const startedAt = Date.now();
  const bridge = createMqttBridge(config);
  let socketLayer = null;

  const app = createApp({
    getHealth: () => ({
      status: 'ok',
      uptime_s: Math.round((Date.now() - startedAt) / 1000),
      mqtt: { connected: bridge.isConnected() },
      device: socketLayer ? socketLayer.deviceStatus() : null,
      clients: socketLayer ? socketLayer.io.engine.clientsCount : 0,
    }),
  });
  const server = http.createServer(app);
  socketLayer = attachSocket(server, bridge, config);

  server.listen(config.port, () => {
    console.info(`[http] Lắng nghe cổng ${config.port}; MQTT ${config.mqtt.host}; CORS ${config.corsOrigins.join(', ')}`);
  });

  let stopping = false;
  async function shutdown(signal) {
    if (stopping) return;
    stopping = true;
    console.info(`[http] Nhận ${signal}, đang tắt...`);
    const force = setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS);
    force.unref();
    await socketLayer.close(); // đóng mọi socket và HTTP server
    await bridge.end();
    console.info('[http] Đã tắt gọn.');
    process.exit(0);
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
