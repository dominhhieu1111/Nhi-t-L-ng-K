import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { DashboardService } from '../server/lib/service.js';
import { SampleStore } from '../server/lib/store.js';

const quiet = { info() {}, warn() {}, error() {} };
let server;
let base;
let service;
let dataDir;

function seededRandom(seed = 42) {
  let s = seed;
  return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlk-'));
  const store = new SampleStore({ dir: dataDir });
  service = new DashboardService({ store, rand: seededRandom(), logger: quiet }).start();
  const env = { NODE_ENV: 'test', DEVICE_KEY: 'secret-key', INGEST_RATE_PER_MIN: '5' };
  const app = createApp({ service, env, logger: quiet });
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(() => {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const post = (p, body, headers = {}) =>
  fetch(base + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

test('GET /api/health', async () => {
  const res = await fetch(`${base}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, 'ok');
  assert.equal(body.mode, 'simulation');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('chế độ mô phỏng: có sẵn 6 giờ lịch sử và nhãn rõ ràng', async () => {
  const res = await fetch(`${base}/dashboard?minutes=360`);
  const body = await res.json();
  assert.equal(body.meta.simulation, true);
  assert.equal(body.device.mode, 'simulation');
  assert.equal(body.live.source, 'simulation');
  assert.ok(body.series.points.length > 150);
  assert.equal(body.insights.regression.status, 'ok');
  assert.ok(Array.isArray(body.insights.anomalies.active));
  assert.ok(body.insights.energy.kWh24h > 0);
});

test('query không hợp lệ trả 400', async () => {
  const res = await fetch(`${base}/history?minutes=abc`);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, 'invalid_query');
});

test('endpoint không tồn tại trả 404 dạng lỗi thống nhất', async () => {
  const res = await fetch(`${base}/khong-co`);
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, 'not_found');
});

test('POST /api/ingest: sai key 401, JSON hỏng 400, giá trị sai 422', async () => {
  let res = await post('/ingest', { t: 30 });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error.code, 'invalid_device_key');

  res = await post('/ingest', '{bad json', { 'X-Device-Key': 'secret-key' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, 'invalid_json');

  res = await post('/ingest', { t: 500 }, { 'X-Device-Key': 'secret-key' });
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, 'out_of_range');
});

test('mẫu thật đầu tiên tắt mô phỏng và xoá dữ liệu giả', async () => {
  const res = await post(
    '/ingest',
    { deviceId: 'esp32-lab', t: 31.5, t0: 25, u: 12.02, i: 3.99, p: 47.96, v: 1190, h: 18.7, d: 11.3, qe: 1000, qw: 900, sec: 60, rssi: -60 },
    { 'X-Device-Key': 'secret-key' },
  );
  assert.equal(res.status, 201);
  assert.equal((await res.json()).mode, 'live');

  const dash = await (await fetch(`${base}/dashboard`)).json();
  assert.equal(dash.meta.simulation, false);
  assert.equal(dash.device.mode, 'live');
  assert.equal(dash.device.deviceId, 'esp32-lab');
  assert.equal(dash.live.source, 'device');
  assert.equal(dash.live.t, 31.5);
  assert.equal(service.store.samples.filter((s) => s.src === 'sim').length, 0);

  // Mẫu thật được ghi xuống NDJSON để đọc lại sau restart.
  const reloaded = new SampleStore({ dir: dataDir });
  assert.equal(reloaded.load(), 1);
});

test('rate limit ingest trả 429', async () => {
  let last;
  for (let k = 0; k < 6; k++) last = await post('/ingest', { t: 32 }, { 'X-Device-Key': 'secret-key' });
  assert.equal(last.status, 429);
  assert.ok(last.headers.get('retry-after'));
  assert.equal((await last.json()).error.code, 'rate_limited');
});

test('POST /api/chat trả lời bằng trợ lý nội bộ khi không có key', async () => {
  const res = await post('/chat', { messages: [{ role: 'user', content: 'Nhiệt độ hiện tại?' }] });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.mode, 'local');
  assert.match(body.reply, /32,00 °C/); // Mẫu cuối từ test rate limit
  assert.ok(body.suggestions.length > 0);
});

test('POST /api/chat kiểm tra input', async () => {
  let res = await post('/chat', { messages: [] });
  assert.equal(res.status, 400);
  res = await post('/chat', { messages: [{ role: 'system', content: 'x' }] });
  assert.equal(res.status, 422);
});

test('production không có DEVICE_KEY: từ chối mọi ingest', async () => {
  const store = new SampleStore();
  const svc = new DashboardService({ store, simulate: 'off', logger: quiet }).start();
  const app = createApp({ service: svc, env: { NODE_ENV: 'production' }, logger: quiet });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Device-Key': 'bat-ky' },
      body: JSON.stringify({ t: 30 }),
    });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error.code, 'device_key_not_configured');
    assert.ok(res.headers.get('strict-transport-security'));
    assert.equal(svc.mode, 'waiting');
  } finally {
    srv.close();
  }
});

test('POST /api/water: nhập tay khối lượng nước để tính c đo, lưu vào settings.json', async () => {
  const wait = () => new Promise((resolve) => setTimeout(resolve, 1100));
  let res = await post('/water', { g: 20 });
  assert.equal(res.status, 422);
  res = await post('/water', {});
  assert.equal(res.status, 400);
  await wait();
  res = await post('/water', { g: 1200 });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).water.manualG, 1200);
  const dash = await (await fetch(`${base}/dashboard`)).json();
  assert.equal(dash.meta.water.manualG, 1200);
  assert.equal(dash.insights.energy.massG, 1200);
  assert.equal(dash.insights.energy.massSource, 'manual');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')).waterG, 1200);
  res = await post('/water', { g: null });
  assert.equal((await res.json()).water.manualG, null);
});
