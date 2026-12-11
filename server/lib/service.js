// Điều phối: kho mẫu, mô phỏng, hồi quy, bất thường, năng lượng.
import fs from 'node:fs';
import path from 'node:path';
import { AnomalyTracker, evaluateRules } from './anomaly.js';
import { energySummary } from './energy.js';
import { specificHeat, WATER_C } from './heat.js';
import { levelSummary } from './level.js';
import { forecastTemperature } from './regression.js';
import { mqttToSample, nextRun } from './run.js';
import { Simulator } from './simulator.js';
import { isNum, mean, round } from './stats.js';

const DEFAULT_VESSEL = { capMl: 1500, areaCm2: 63.62, dEmptyCm: 30 };
const ONLINE_SEC = 30;
const CONTROL_FRESH_SEC = 10; // chỉ cho gửi lệnh khi mẫu cuối mới hơn 10 s
const SERIES_FIELDS = ['t', 'p', 'u', 'i', 'v', 'h', 'd', 'cw'];

export class DashboardService {
  constructor({ store, simulate = 'auto', now = () => Date.now(), rand = Math.random, logger = console }) {
    this.store = store;
    this.simulateMode = simulate; // 'auto' | 'on' | 'off'
    this.now = now;
    this.rand = rand;
    this.logger = logger;
    this.tracker = new AnomalyTracker();
    this.simulator = null;
    this.mode = 'waiting'; // 'live' | 'simulation' | 'waiting'
    this.deviceId = null;
    this.vessel = { ...DEFAULT_VESSEL };
    this.startedAt = now();
    // MQTT: lần đo hiện tại, trạng thái broker/thiết bị, kết quả lệnh gần nhất.
    this.run = null;
    this.mqtt = { enabled: false, connected: false, deviceOnline: null, fw: null, statusAt: null };
    this.lastAck = null;
    this.wifi = null; // danh sách Wi-Fi thiết bị đã biết (binh_nuoc/wifi)
    // Khối lượng nước nhập tay (g), lưu cạnh file số liệu để còn sau khi khởi động lại.
    this.water = { manualG: null };
    this.settingsFile = store?.file ? path.join(path.dirname(store.file), 'settings.json') : null;
    this.loadSettings();
  }

  loadSettings() {
    if (!this.settingsFile) return;
    try {
      const saved = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8'));
      if (isNum(saved.waterG)) this.water.manualG = saved.waterG;
    } catch {
      // Chưa có file hoặc file hỏng: dùng RCWL-9610A.
    }
  }

  // g = null: bỏ số nhập tay, quay lại dùng thể tích RCWL-9610A.
  setWaterMass(g) {
    this.water.manualG = isNum(g) ? g : null;
    if (this.settingsFile) {
      try {
        fs.writeFileSync(this.settingsFile, JSON.stringify({ waterG: this.water.manualG }));
      } catch (err) {
        this.logger.warn?.(`[settings] Không lưu được khối lượng nước: ${err.message}`);
      }
    }
    this.logger.info?.(`[water] ${isNum(g) ? `Khối lượng nước nhập tay: ${g} g` : 'Dùng thể tích RCWL-9610A'}`);
    return this.waterInfo();
  }

  waterInfo() {
    const v = this.store.latest()?.v;
    return { manualG: this.water.manualG, sensorMl: isNum(v) ? round(v, 0) : null };
  }

  // Khối lượng nước dùng để tính (g): số nhập tay nếu có, không thì thể tích RCWL-9610A (1 ml ≈ 1 g).
  massFor(sample) {
    return isNum(this.water.manualG) ? this.water.manualG : sample && isNum(sample.v) ? sample.v : null;
  }

  // Chỉ số còn thiếu để tính c đo = Q tỏa / (m·ΔT). Còn thiếu thì không cho bật PTC:
  // mass = khối lượng nước nhập tay, temp = nhiệt độ (DS18B20), power = U và I (INA219).
  missingInputs() {
    const last = this.store.latest();
    const missing = [];
    if (!isNum(this.water.manualG)) missing.push('mass');
    if (!isNum(last?.t)) missing.push('temp');
    if (!isNum(last?.u) || !isNum(last?.i)) missing.push('power');
    return missing;
  }

  // Bản tin binh_nuoc/data đã được làm sạch (xem lib/mqtt.js).
  ingestMqtt(data) {
    const now = this.now();
    this.run = nextRun(this.run, data, now);
    const stored = this.ingest(mqttToSample(data, this.vessel, this.run, now, this.water.manualG));
    this.mqtt.deviceOnline = true;
    if (data.ack) this.lastAck = { ...data.ack, ts: now };
    return stored;
  }

  setWifi(wifi) {
    this.wifi = wifi;
  }

  setBroker(connected) {
    this.mqtt.enabled = true;
    this.mqtt.connected = connected;
  }

  setDeviceStatus(status) {
    this.mqtt.deviceOnline = status.online;
    this.mqtt.statusAt = status.at;
    if (status.fw) this.mqtt.fw = status.fw;
    if (status.deviceId && this.mode === 'live') this.deviceId = status.deviceId;
    this.logger.info?.(`[device] ${status.deviceId ?? 'thiết bị'} ${status.online ? 'ONLINE' : 'OFFLINE'}`);
  }

  // Có gửi lệnh được không: phải là thiết bị thật qua MQTT, đang online, số liệu còn mới.
  controlReady() {
    if (!this.mqtt.enabled) return { ready: false, reason: 'mqtt_disabled' };
    if (!this.mqtt.connected) return { ready: false, reason: 'broker_offline' };
    const last = this.store.latest();
    const fresh = this.mode === 'live' && last?.via === 'mqtt' && (this.now() - last.ts) / 1000 <= CONTROL_FRESH_SEC;
    if (!fresh || this.mqtt.deviceOnline === false) return { ready: false, reason: 'device_offline' };
    return { ready: true, reason: null };
  }

  start() {
    const hasDevice = this.store.samples.some((s) => s.src === 'device');
    if (hasDevice) {
      this.mode = 'live';
      const last = this.store.latest();
      this.deviceId = last?.deviceId ?? null;
      this.updateVessel(last);
      this.rebuildAnomalies();
    } else if (this.simulateMode !== 'off') {
      this.startSimulation();
    }
    return this;
  }

  startSimulation() {
    const now = this.now();
    this.simulator = new Simulator({}, this.rand);
    this.vessel = { ...this.simulator.vessel };
    const seeded = this.simulator.seed(now, 6);
    this.store.addMany(seeded, { persist: false });
    this.mode = 'simulation';
    this.rebuildAnomalies();
    this.logger.info?.(`[sim] Bật mô phỏng, đã tạo ${seeded.length} mẫu (6 giờ).`);
  }

  // Chạy luật bất thường lại trên lịch sử, mỗi phút một lần, để có nhật ký sự kiện.
  rebuildAnomalies() {
    this.tracker.reset();
    const samples = this.store.samples;
    if (samples.length === 0) return;
    const end = samples[samples.length - 1].ts;
    const from = Math.max(samples[0].ts, end - 6 * 3600 * 1000);
    for (let t = from + 5 * 60000; t <= end; t += 60000) {
      const win = this.store.range(t - 6 * 60000, t);
      this.tracker.update(evaluateRules(win, { now: t, mode: 'replay' }), t);
    }
  }

  // Gọi mỗi 5 giây.
  tick() {
    const now = this.now();
    if (this.mode === 'simulation' && this.simulator) {
      this.store.add(this.simulator.step(now), { persist: false });
    }
    this.store.prune(now);
    this.evaluate(now);
  }

  evaluate(now = this.now()) {
    const win = this.store.range(now - 6 * 60000, now);
    const mode = this.mode === 'live' ? 'live' : 'sim';
    return this.tracker.update(evaluateRules(win.length ? win : this.tailSamples(1), { now, mode }), now);
  }

  tailSamples(count) {
    return this.store.samples.slice(-count);
  }

  ingest(sample) {
    const now = this.now();
    if (this.mode !== 'live') {
      // Mẫu thật đầu tiên: tắt mô phỏng và xoá sạch dữ liệu giả.
      this.simulator = null;
      this.store.clear((s) => s.src === 'sim');
      this.tracker.reset();
      this.mode = 'live';
      this.logger.info?.('[ingest] Nhận mẫu thật đầu tiên: đã tắt mô phỏng và xoá dữ liệu giả.');
    }
    const stored = { ts: now, src: 'device', ...sample };
    if (!isNum(stored.pct) && isNum(stored.v)) stored.pct = round((stored.v / (stored.cap ?? this.vessel.capMl)) * 100, 1);
    if (!isNum(stored.cw)) {
      stored.cw = specificHeat(stored.qe, this.massFor(stored), isNum(stored.t) && isNum(stored.t0) ? stored.t - stored.t0 : null);
    }
    this.store.add(stored);
    this.deviceId = sample.deviceId ?? this.deviceId;
    this.updateVessel(stored);
    this.evaluate(now);
    return stored;
  }

  updateVessel(sample) {
    if (!sample) return;
    if (isNum(sample.cap)) this.vessel.capMl = sample.cap;
    if (isNum(sample.area)) this.vessel.areaCm2 = sample.area;
    if (isNum(sample.dEmpty)) this.vessel.dEmptyCm = sample.dEmpty;
  }

  live() {
    const last = this.store.latest();
    if (!last) return null;
    const { src, ts, ...fields } = last;
    return { ts, source: src === 'sim' ? 'simulation' : 'device', ageSec: round((this.now() - ts) / 1000, 1), ...pickLive(fields) };
  }

  device() {
    const last = this.store.latest();
    const ageSec = last ? (this.now() - last.ts) / 1000 : null;
    const recent = last !== null && ageSec <= ONLINE_SEC;
    return {
      mode: this.mode,
      online: this.mode === 'simulation' ? true : recent && this.mqtt.deviceOnline !== false,
      deviceId: this.mode === 'simulation' ? 'simulator' : this.deviceId,
      lastSeen: last?.ts ?? null,
      ageSec: ageSec === null ? null : round(ageSec, 1),
      sampleCount: this.store.size,
      rssi: last?.rssi ?? null,
      firmwareSlope: last?.slope ?? null,
      transport: this.mode === 'simulation' ? 'simulation' : last?.via === 'mqtt' ? 'mqtt' : last ? 'http' : null,
      broker: this.mqtt.enabled ? { connected: this.mqtt.connected } : null,
      fw: this.mqtt.fw,
      uptimeSec: last?.uptime ?? null,
      vessel: { ...this.vessel },
      wifi: this.wifi,
    };
  }

  insights() {
    const now = this.now();
    const samples = this.store.samples;
    const window15 = this.store.range(now - 16 * 60000, now);
    return {
      regression: forecastTemperature(window15, { now: this.mode === 'live' ? now : samples.at(-1)?.ts ?? now }),
      anomalies: this.tracker.snapshot(now),
      energy: energySummary(samples, { now, massG: this.water.manualG }),
      level: levelSummary(this.store, now),
    };
  }

  // Gộp mẫu theo khung thời gian (trung bình từng khung) để biểu đồ nhẹ.
  history(minutes = 360, points = 180) {
    const now = this.now();
    const from = now - minutes * 60000;
    const samples = this.store.range(from, now);
    const bucketMs = (minutes * 60000) / points;
    const buckets = new Map();
    for (const s of samples) {
      const idx = Math.min(points - 1, Math.floor((s.ts - from) / bucketMs));
      let b = buckets.get(idx);
      if (!b) buckets.set(idx, (b = []));
      b.push(s);
    }
    const out = [];
    for (const [idx, list] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
      const point = { ts: Math.round(from + (idx + 0.5) * bucketMs) };
      for (const key of SERIES_FIELDS) {
        const values = list.map((s) => s[key]).filter(isNum);
        point[key] = values.length ? round(mean(values), key === 'i' ? 4 : 2) : null;
      }
      out.push(point);
    }
    return { minutes, points: out, bucketSeconds: round(bucketMs / 1000, 1) };
  }

  // Lần đo hiện tại (từ lúc PTC bật) và số liệu tại mốc `sec` giây kể từ lúc bắt đầu.
  // Không truyền sec → lấy mốc mới nhất.
  runPoint(sec = null) {
    const last = this.store.latest();
    if (!last || !isNum(last.sec)) return { run: null, point: null };
    // Mẫu MQTT/mô phỏng mang sẵn mốc bắt đầu; mẫu HTTP thì suy ra từ sec.
    const startTs = isNum(last.runStart) ? last.runStart : last.ts - last.sec * 1000;
    const samples = this.store.range(startTs - 1500, last.ts)
      .filter((s) => isNum(s.sec) && s.sec <= last.sec && (!isNum(s.runStart) || s.runStart === startTs));
    const run = {
      startTs,
      durationSec: last.sec,
      onSec: isNum(last.onSec) ? last.onSec : null,
      heater: typeof last.heater === 'boolean' ? last.heater : null,
      t0: last.t0 ?? null,
      sampleCount: samples.length,
    };
    if (samples.length === 0) return { run, point: null };

    const want = isNum(sec) ? Math.min(Math.max(sec, 0), last.sec) : last.sec;
    let pick = samples[0];
    for (const s of samples) if (Math.abs(s.sec - want) < Math.abs(pick.sec - want)) pick = s;

    // Trung bình U, I, P trong lúc PTC bật, từ đầu lần đo tới mốc đã chọn.
    const on = samples.filter((s) => s.sec <= pick.sec && (typeof s.heater === 'boolean' ? s.heater : isNum(s.i) && s.i > 0.05));
    const avg = (key) => {
      const values = on.map((s) => s[key]).filter(isNum);
      return values.length ? mean(values) : null;
    };
    const avgU = avg('u');
    const avgI = avg('i');
    const onSec = isNum(pick.onSec) ? Math.min(pick.onSec, pick.sec) : pick.sec;
    const qUIt = isNum(avgU) && isNum(avgI) ? avgU * avgI * onSec : null;
    const dT = isNum(pick.t) && isNum(pick.t0) ? round(pick.t - pick.t0, 2) : null;
    const mass = this.massFor(pick);

    return {
      run,
      point: {
        ts: pick.ts,
        sec: pick.sec,
        onSec,
        u: pick.u ?? null,
        i: pick.i ?? null,
        p: pick.p ?? null,
        t: pick.t ?? null,
        t0: pick.t0 ?? null,
        dT,
        v: pick.v ?? null,
        qe: pick.qe ?? null,
        qw: isNum(mass) && isNum(dT) ? round((mass / 1000) * WATER_C * dT, 1) : pick.qw ?? null,
        massG: isNum(mass) ? round(mass, 0) : null,
        cw: specificHeat(pick.qe, mass, dT),
        cwUIt: specificHeat(qUIt, mass, dT),
        avgU: round(avgU, 3),
        avgI: round(avgI, 4),
        avgP: round(avg('p'), 3),
        qUIt: round(qUIt, 1),
        heater: typeof pick.heater === 'boolean' ? pick.heater : null,
      },
    };
  }

  dashboard(minutes = 360, { ai, control } = {}) {
    const ready = this.controlReady();
    return {
      live: this.live(),
      insights: this.insights(),
      series: this.history(minutes, 180),
      device: this.device(),
      meta: {
        serverTime: this.now(),
        simulation: this.mode === 'simulation',
        mode: this.mode,
        pollSeconds: 3,
        ai: ai ?? null,
        water: this.waterInfo(),
        control: {
          available: this.mqtt.enabled,
          requiresPin: Boolean(control?.requiresPin),
          ready: ready.ready,
          reason: ready.reason,
          lastAck: this.lastAck,
          missing: this.missingInputs(),
        },
        units: { t: '°C', u: 'V', i: 'A', p: 'W', v: 'ml', h: 'cm', d: 'cm', pct: '%', cw: 'J/(kg·K)', qe: 'J', qw: 'J', sec: 's', kWh: 'kWh' },
      },
    };
  }
}

function pickLive(f) {
  const keys = ['t', 't0', 'u', 'i', 'p', 'v', 'h', 'd', 'pct', 'qe', 'qw', 'cw', 'sec', 'onSec', 'rssi', 'slope', 'deviceId',
    'heater', 'heaterEnabled', 'target', 'error', 'safety'];
  const out = {};
  for (const k of keys) out[k] = f[k] ?? null;
  return out;
}
