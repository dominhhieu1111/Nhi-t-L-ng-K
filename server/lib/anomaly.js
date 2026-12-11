// Phát hiện bất thường dựa trên luật (giải thích được, không hộp đen).
// Mỗi phát hiện có: mức độ, tiêu đề, mô tả, bằng chứng (số liệu cụ thể) và khuyến nghị.
import { WATER_C } from './heat.js';
import { isNum, mean, ols } from './stats.js';

export const ANOMALY_LIMITS = Object.freeze({
  tempWarnC: 80,
  tempCriticalC: 90,
  jumpC: 3,
  powerMaxW: 60,
  voltageMaxV: 15,
  heaterOnW: 5,
  noRiseWindowMin: 3,
  noRiseMinC: 0.2,
  dropRateCpm: -0.5,
  offlineSec: 30,
  maxHeatRatio: 2, // c đo > 2 × c chuẩn: hơn nửa nhiệt lượng thất thoát
  heatLossAfterSec: 300,
  dedupeMs: 5 * 60 * 1000,
});

const fmt = (v, d = 1) => (isNum(v) ? v.toFixed(d) : '--');

function windowStats(samples, now, minutes) {
  const from = now - minutes * 60000;
  const win = samples.filter((s) => s.ts >= from && s.ts <= now);
  const temps = win.filter((s) => isNum(s.t));
  const powers = win.map((s) => s.p).filter(isNum);
  // Phải có dữ liệu phủ gần hết cửa sổ mới kết luận.
  const covered = win.length >= 10 && win[0].ts <= from + 20000;
  const fit = temps.length >= 6 ? ols(temps.map((s) => (s.ts - now) / 60000), temps.map((s) => s.t)) : null;
  return {
    win,
    covered,
    meanPower: powers.length ? mean(powers) : NaN,
    poweredRatio: powers.length ? powers.filter((p) => p > ANOMALY_LIMITS.heaterOnW).length / powers.length : 0,
    slope: fit ? fit.slope : NaN,
    rise: temps.length >= 2 ? temps[temps.length - 1].t - temps[0].t : NaN,
  };
}

export function evaluateRules(samples, { now = Date.now(), mode = 'live' } = {}) {
  const L = ANOMALY_LIMITS;
  const findings = [];
  const last = samples[samples.length - 1];
  if (!last) return findings;

  // 1) Thiết bị offline (chỉ áp dụng với thiết bị thật).
  const ageSec = (now - last.ts) / 1000;
  if (mode === 'live' && ageSec > L.offlineSec) {
    findings.push({
      rule: 'offline',
      severity: 'critical',
      title: 'Thiết bị mất kết nối',
      description: `Không nhận được mẫu mới trong ${Math.round(ageSec)} giây (ngưỡng ${L.offlineSec} s).`,
      evidence: [`Mẫu cuối lúc ${new Date(last.ts).toISOString()}`],
      recommendation: 'Kiểm tra nguồn ESP32, WiFi, URL /api/ingest và DEVICE_KEY. Xem Serial Monitor để biết mã lỗi HTTP.',
    });
    return findings; // Các luật khác dựa trên dữ liệu cũ nên bỏ qua.
  }

  // 2) Nhiệt độ cao.
  if (isNum(last.t) && last.t >= L.tempWarnC) {
    const critical = last.t >= L.tempCriticalC;
    findings.push({
      rule: 'temp_high',
      severity: critical ? 'critical' : 'warning',
      title: critical ? 'Nhiệt độ nguy hiểm' : 'Nhiệt độ cao',
      description: `Nước đang ở ${fmt(last.t, 2)} °C, vượt ngưỡng ${critical ? L.tempCriticalC : L.tempWarnC} °C.`,
      evidence: [`T = ${fmt(last.t, 2)} °C`, `P = ${fmt(last.p, 1)} W`],
      recommendation: critical
        ? 'Ngắt nguồn dây đốt ngay, không chạm vào bình, để nguội tự nhiên.'
        : 'Giảm công suất hoặc ngắt dây đốt; theo dõi để không vượt 90 °C.',
    });
  }

  // 3) Nhảy nhiệt bất thường giữa 2 mẫu liên tiếp (trong 2 phút gần nhất).
  const recent = samples.filter((s) => s.ts >= now - 120000 && isNum(s.t));
  for (let k = recent.length - 1; k >= 1; k--) {
    const jump = recent[k].t - recent[k - 1].t;
    if (Math.abs(jump) > L.jumpC) {
      findings.push({
        rule: 'temp_jump',
        severity: 'warning',
        title: 'Nghi lỗi cảm biến nhiệt',
        description: `Nhiệt độ thay đổi ${jump > 0 ? '+' : ''}${fmt(jump, 2)} °C giữa 2 mẫu liên tiếp, vượt ngưỡng ${L.jumpC} °C.`,
        evidence: [
          `${fmt(recent[k - 1].t, 2)} °C → ${fmt(recent[k].t, 2)} °C`,
          `Cách nhau ${Math.round((recent[k].ts - recent[k - 1].ts) / 1000)} s`,
        ],
        recommendation: 'Kiểm tra dây DS18B20, điện trở kéo lên 4.7 kΩ và đầu dò có chạm dây đốt không.',
      });
      break;
    }
  }

  // 4) Bất thường điện.
  const powerHigh = isNum(last.p) && last.p > L.powerMaxW;
  const voltHigh = isNum(last.u) && last.u > L.voltageMaxV;
  if (powerHigh || voltHigh) {
    const evidence = [];
    if (powerHigh) evidence.push(`P = ${fmt(last.p, 1)} W > ${L.powerMaxW} W`);
    if (voltHigh) evidence.push(`U = ${fmt(last.u, 2)} V > ${L.voltageMaxV} V`);
    findings.push({
      rule: 'electrical',
      severity: (isNum(last.p) && last.p > 90) || (isNum(last.u) && last.u > 20) ? 'critical' : 'warning',
      title: 'Bất thường điện',
      description: 'Công suất hoặc điện áp vượt giới hạn thiết kế của mạch.',
      evidence,
      recommendation: 'Kiểm tra bộ nguồn/LM2596, điện trở dây đốt và chiều đấu INA219 (VIN+ → VIN−).',
    });
  }

  // 5) Đang cấp điện nhưng nhiệt độ không tăng trong 3 phút (cấp điện suốt cả 3 phút,
  //    để không báo nhầm ngay lúc vừa bật dây đốt khi nước còn đang nguội dần).
  const w3 = windowStats(samples, now, L.noRiseWindowMin);
  if (w3.covered && w3.poweredRatio === 1 && isNum(w3.slope)) {
    const fittedRise = w3.slope * L.noRiseWindowMin;
    if (fittedRise < L.noRiseMinC && w3.slope >= -0.1) {
      findings.push({
        rule: 'heater_no_rise',
        severity: 'warning',
        title: 'Cấp điện nhưng nước không nóng lên',
        description: `P trung bình ${fmt(w3.meanPower, 1)} W trong ${L.noRiseWindowMin} phút nhưng nhiệt độ chỉ tăng ${fmt(fittedRise, 2)} °C.`,
        evidence: [`P̄ = ${fmt(w3.meanPower, 1)} W`, `Độ dốc ${fmt(w3.slope, 3)} °C/phút`],
        recommendation: 'Kiểm tra dây đốt có ngập trong nước, đầu dò DS18B20 có nằm trong nước, và dây đốt có bị đứt không.',
      });
    }
  }

  // 6) Nhiệt độ giảm nhanh trong khi vẫn cấp điện.
  if (w3.covered && w3.poweredRatio >= 0.9 && isNum(w3.slope) && w3.slope < L.dropRateCpm) {
    findings.push({
      rule: 'temp_drop_powered',
      severity: 'warning',
      title: 'Nhiệt độ giảm khi đang cấp điện',
      description: `Nhiệt độ giảm ${fmt(Math.abs(w3.slope), 2)} °C/phút dù P = ${fmt(w3.meanPower, 1)} W.`,
      evidence: [`Độ dốc ${fmt(w3.slope, 3)} °C/phút < ${L.dropRateCpm}`],
      recommendation: 'Kiểm tra có ai thêm nước lạnh, nắp bình bị mở, hoặc INA219 đo nhầm mạch.',
    });
  }

  // 7) Nhiệt dung riêng đo được lệch quá xa giá trị chuẩn sau 5 phút gia nhiệt: thất thoát nhiệt lớn.
  if (isNum(last.cw) && isNum(last.p) && last.p > L.heaterOnW && isNum(last.sec) &&
      last.sec >= L.heatLossAfterSec && last.cw > L.maxHeatRatio * WATER_C) {
    findings.push({
      rule: 'heat_loss',
      severity: 'info',
      title: 'Thất thoát nhiệt lớn',
      description: `c đo = ${fmt(last.cw, 0)} J/(kg·K), gấp ${fmt(last.cw / WATER_C, 1)} lần giá trị chuẩn ${WATER_C} J/(kg·K) sau ${Math.round(last.sec / 60)} phút gia nhiệt.`,
      evidence: [`Q tỏa = ${fmt(last.qe / 1000, 2)} kJ`, `Q thu = ${fmt(last.qw / 1000, 2)} kJ`],
      recommendation: 'Đậy kín nắp, bọc thêm lớp cách nhiệt; nhiệt độ càng cao thì thất thoát ra môi trường càng lớn.',
    });
  }

  // 8) Lỗi do chính ESP32 báo (firmware MQTT): cảm biến hỏng hoặc PTC vừa bị tắt an toàn.
  const DEVICE_ERRORS = {
    over_temp: ['critical', 'Thiết bị báo quá nhiệt', 'Nước ≥ 85 °C, ESP32 đã ngắt relay PTC.', 'Để nước nguội dưới 80 °C rồi mới bật lại.'],
    temp_sensor: ['warning', 'Thiết bị báo mất DS18B20', 'ESP32 không đọc được cảm biến nhiệt nên không cho bật PTC.', 'Kiểm tra GPIO7, điện trở 4,7 kΩ và dây nguồn DS18B20.'],
    ina219: ['warning', 'Thiết bị báo mất INA219', 'ESP32 không đọc được điện áp/dòng điện.', 'Kiểm tra dây SDA (GPIO17), SCL (GPIO18) và nguồn 3V3 của INA219.'],
    level_sensor: ['info', 'Thiết bị báo mất RCWL-9610A', 'Không đo được mức nước.', 'Kiểm tra RCWL-9610A: VCC 3V3, TRIG → GPIO13, ECHO nối thẳng GPIO12.'],
    relay_stuck: ['critical', 'Relay không nhả', 'ESP32 đã tắt PTC nhưng INA219 vẫn đo được dòng qua PTC.', 'Ngắt nguồn PTC. Cấp VCC relay = 3V3 (rút jumper JD-VCC, JD-VCC = 5V), kiểm tra PTC nối vào NO chứ không phải NC.'],
    no_current: ['warning', 'PTC bật nhưng không có dòng', 'Relay không đóng, PTC hở mạch hoặc INA219 không nằm trên đường cấp cho PTC.', 'Nghe tiếng "tách" của relay, đo thông mạch COM–NO, kiểm tra dây VIN−→COM và NO→PTC(+).'],
  };
  if (mode === 'live' && DEVICE_ERRORS[last.error]) {
    const [severity, title, description, recommendation] = DEVICE_ERRORS[last.error];
    findings.push({ rule: `device_${last.error}`, severity, title, description, evidence: [`error = ${last.error}`], recommendation });
  }
  const SAFETY = { over_temp: 'quá nhiệt ≥ 85 °C', temp_sensor: 'mất cảm biến nhiệt', mqtt_lost: 'mất MQTT quá 60 giây' };
  if (mode === 'live' && SAFETY[last.safety] && last.heaterEnabled === false) {
    findings.push({
      rule: 'safety_shutdown',
      severity: 'info',
      title: 'PTC đã bị tắt an toàn',
      description: `ESP32 tự ngắt relay PTC vì ${SAFETY[last.safety]}.`,
      evidence: [`safety = ${last.safety}`],
      recommendation: 'Kiểm tra nguyên nhân rồi bấm "Bật PTC" để chạy lại.',
    });
  }

  // 9) Thiết bị gửi mẫu nhưng thiếu nhiệt độ.
  if (mode === 'live' && !isNum(last.t) && last.error !== 'temp_sensor') {
    findings.push({
      rule: 'sensor_missing',
      severity: 'warning',
      title: 'Không đọc được DS18B20',
      description: 'Mẫu mới nhất không có nhiệt độ.',
      evidence: ['t = null'],
      recommendation: 'Kiểm tra GPIO7, điện trở 4.7 kΩ và dây nguồn của DS18B20.',
    });
  }

  return findings;
}

const SEVERITY_RANK = { info: 0, warning: 1, critical: 2 };

// Gom phát hiện thành sự kiện; cùng luật trong 5 phút thì cập nhật, không tạo mới.
export class AnomalyTracker {
  constructor({ dedupeMs = ANOMALY_LIMITS.dedupeMs, historyMs = 24 * 3600 * 1000, maxEvents = 200 } = {}) {
    this.dedupeMs = dedupeMs;
    this.historyMs = historyMs;
    this.maxEvents = maxEvents;
    this.events = [];
    this.active = [];
    this.seq = 0;
  }

  reset() {
    this.events = [];
    this.active = [];
  }

  update(findings, now = Date.now()) {
    const active = [];
    for (const f of findings) {
      let event = this.events.find((e) => e.rule === f.rule && now - e.lastSeen <= this.dedupeMs);
      if (event) {
        event.lastSeen = now;
        event.count++;
        if (SEVERITY_RANK[f.severity] > SEVERITY_RANK[event.severity]) event.severity = f.severity;
        Object.assign(event, { title: f.title, description: f.description, evidence: f.evidence, recommendation: f.recommendation });
      } else {
        event = { id: `a${now.toString(36)}${(this.seq++).toString(36)}`, ...f, firstSeen: now, lastSeen: now, count: 1 };
        this.events.unshift(event);
      }
      active.push({ ...event, severity: f.severity, active: true });
    }
    const cutoff = now - this.historyMs;
    this.events = this.events.filter((e) => e.lastSeen >= cutoff).slice(0, this.maxEvents);
    active.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
    this.active = active;
    return this.snapshot(now);
  }

  snapshot(now = Date.now()) {
    const activeRules = new Set(this.active.map((a) => a.rule));
    return {
      active: this.active,
      recent: this.events.slice(0, 30).map((e) => ({ ...e, active: activeRules.has(e.rule) && now - e.lastSeen < 60000 })),
      counts: {
        critical: this.active.filter((a) => a.severity === 'critical').length,
        warning: this.active.filter((a) => a.severity === 'warning').length,
        info: this.active.filter((a) => a.severity === 'info').length,
        last24h: this.events.length,
      },
    };
  }
}
