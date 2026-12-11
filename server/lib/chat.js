// Trợ lý AI: gọi LLM (OpenAI-compatible) nếu có AI_API_KEY, nếu không thì dùng
// engine nội bộ phân loại ý định và trả lời bằng số liệu thật. Engine nội bộ luôn
// tự xưng là "Trợ lý nội bộ", không giả vờ là LLM.
import { isNum } from './stats.js';

export const LOCAL_ENGINE_LABEL = 'Trợ lý nội bộ (luật + số liệu live, không dùng LLM)';

export const INTENTS = ['overview', 'temperature', 'power', 'control', 'forecast', 'anomaly', 'efficiency', 'level', 'run',
  'formula', 'calibrate', 'hardware', 'connection', 'help', 'thanks', 'unknown'];

const KEYWORDS = {
  forecast: ['du doan', 'du bao', 'bao lau nua', 'khi nao', 'eta', 'hoi quy', 'xu huong', 'se dat', 'sap dat', 'toc do tang', 'tang nhanh', 'slope'],
  // Từ ngắn có khoảng trắng hai đầu để không khớp nhầm ("loi" trong "tra loi", "hong" trong "khong").
  anomaly: ['bat thuong', 'canh bao', ' loi ', ' bi loi', 'su co', 'nguy hiem', 'van de', ' hong '],
  efficiency: ['nhiet dung rieng', 'hieu suat', 'sai so', 'that thoat', 'nhiet luong', 'q thu', 'q toa', 'nang luong', 'kwh', 'dien nang', 'can bang'],
  power: ['cong suat', 'dien ap', 'dong dien', 'watt', 'volt', 'ampe', 'day dot', 'ina219', 'nguon'],
  control: ['ptc', 'relay', 'dang bat', 'dang tat', 'bat len', 'tat di', 'dieu khien', 'giu nhiet', 'nhiet do muc tieu', 'an toan', 'ngat'],
  temperature: ['nhiet do', ' nong', ' lanh', 'bao nhieu do', 'ds18b20', ' do c'],
  level: ['muc nuoc', 'the tich', 'luong nuoc', 'bao nhieu nuoc', 'con bao nhieu ml', 'nuoc trong binh', 'hc sr04', 'rcwl', 'sieu am', 'day binh', 'mili lit', ' ml '],
  run: ['khung thoi gian', 'moc thoi gian', ' moc ', 'thi nghiem', 'lan do', 'da chay', 'thoi gian chay', 'u i t', ' uit ', 'chay duoc bao lau'],
  formula: ['cong thuc', 'tinh nhu the nao', 'tinh the nao', 'cach tinh', ' la gi', 'giai thich', 'nghia la', 'y nghia'],
  calibrate: ['hieu chuan', 'calib', 'binh rong', 'sai muc', 'chinh muc'],
  hardware: ['dau day', 'so do', 'khong tim thay', 'cam bien loi', 'khong keu', 'khong doc duoc', 'mat ket noi cam bien', 'noi day'],
  connection: ['ket noi', 'online', 'offline', 'thiet bi', 'esp32', 'wifi', 'mo phong', 'tin hieu', 'du lieu that', 'cap nhat'],
  overview: ['tong quan', 'tinh hinh', 'the nao roi', 'trang thai', 'tom tat', 'bao cao', 'hien tai ra sao'],
  help: ['giup', 'help', 'lam duoc gi', 'huong dan', 'ban la ai', 'xin chao', ' chao ', 'hello', ' hi ', 'hoi gi'],
  thanks: ['cam on', 'thank', 'tuyet voi', ' hay qua'],
};

const SUGGESTIONS = {
  overview: ['Nhiệt độ đang tăng nhanh không?', 'Có bất thường nào không?', 'Trong bình còn bao nhiêu nước?'],
  temperature: ['Khi nào nước đạt 60 °C?', 'Công suất dây đốt bao nhiêu?', 'Có bất thường nào không?'],
  power: ['Nhiệt dung riêng đo được bao nhiêu?', 'Đã tiêu thụ bao nhiêu kWh?', 'PTC đang bật hay tắt?'],
  control: ['Nhiệt độ hiện tại?', 'Có bất thường nào không?', 'Q = U·I·t tính thế nào?'],
  forecast: ['Độ tin cậy dự đoán thế nào?', 'Có bất thường nào không?', 'Tóm tắt tình hình'],
  anomaly: ['Tóm tắt tình hình', 'Thiết bị có online không?', 'Cảm biến không tìm thấy thì làm gì?'],
  efficiency: ['Nhiệt dung riêng tính như thế nào?', 'Vì sao c đo lớn hơn 4180?', 'Lần đo này chạy được bao lâu?'],
  level: ['Hiệu chuẩn mực nước thế nào?', 'Nhiệt độ hiện tại?', 'Tóm tắt tình hình'],
  run: ['Q = U·I·t tính thế nào?', 'Nhiệt dung riêng đo được bao nhiêu?', 'Khi nào nước đạt 60 °C?'],
  formula: ['Nhiệt dung riêng hiện tại bao nhiêu?', 'Lần đo này chạy được bao lâu?', 'Tóm tắt tình hình'],
  calibrate: ['Trong bình còn bao nhiêu nước?', 'RCWL-9610A không đo được thì sao?', 'Tóm tắt tình hình'],
  hardware: ['Thiết bị có online không?', 'Có bất thường nào không?', 'Hiệu chuẩn mực nước thế nào?'],
  connection: ['Tóm tắt tình hình', 'Có bất thường nào không?', 'Bạn làm được gì?'],
  help: ['Tóm tắt tình hình', 'Khi nào nước đạt 60 °C?', 'Trong bình còn bao nhiêu nước?'],
  thanks: ['Tóm tắt tình hình', 'Có bất thường nào không?', 'Bạn làm được gì?'],
  unknown: ['Tóm tắt tình hình', 'Bạn làm được gì?', 'Khi nào nước đạt 60 °C?'],
};

export function normalize(text) {
  return String(text)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function detectIntent(text) {
  const t = ` ${normalize(text)} `;
  let best = null;
  let bestScore = 0;
  for (const intent of ['forecast', 'anomaly', 'efficiency', 'calibrate', 'hardware', 'level', 'run', 'control', 'power',
    'temperature', 'connection', 'overview', 'formula', 'help', 'thanks']) {
    const score = KEYWORDS[intent].reduce((acc, kw) => acc + (t.includes(kw) ? kw.length : 0), 0);
    if (score > bestScore) {
      best = intent;
      bestScore = score;
    }
  }
  // Không khớp từ khoá nào: nói rõ là chưa hiểu, không đổ ra phần tổng quan.
  return best ?? 'unknown';
}

const f = (v, d = 1) => (isNum(v) ? v.toFixed(d).replace('.', ',') : '--');
const kJ = (j) => (isNum(j) ? j / 1000 : null);
const NO_DATA_INTENTS = new Set(['help', 'unknown', 'thanks', 'formula', 'calibrate', 'hardware']);

function duration(sec) {
  if (!isNum(sec)) return '--';
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} giờ ${m} phút` : `${m} phút ${s % 60} giây`;
}

function clock(ts) {
  return isNum(ts) ? new Date(ts).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' }) : '--';
}

function fmtMinutes(min) {
  if (!isNum(min)) return '--';
  if (min < 1) return 'dưới 1 phút';
  if (min < 60) return `khoảng ${Math.round(min)} phút`;
  return `khoảng ${Math.floor(min / 60)} giờ ${Math.round(min % 60)} phút`;
}

function sourceTag(ctx) {
  return ctx.device?.mode === 'simulation' ? ' (dữ liệu MÔ PHỎNG)' : '';
}

function etaSentence(reg) {
  if (!reg || reg.status !== 'ok') return 'Chưa đủ dữ liệu để dự đoán (cần ≥ 30 mẫu trong 15 phút).';
  const parts = reg.eta.map((e) => {
    if (e.reached) return `đã vượt ${e.target} °C`;
    if (e.minutes === null) return `chưa thể ước tính lúc đạt ${e.target} °C vì nhiệt độ không tăng`;
    return `đạt ${e.target} °C sau ${fmtMinutes(e.minutes)}`;
  });
  return `Theo hồi quy tuyến tính 15 phút, nước ${parts.join('; ')}.`;
}

export function localReply(intent, ctx) {
  const live = ctx.live;
  const reg = ctx.insights?.regression;
  const anomalies = ctx.insights?.anomalies;
  const energy = ctx.insights?.energy;
  const tag = sourceTag(ctx);

  if (!live && !NO_DATA_INTENTS.has(intent)) {
    return 'Chưa có số liệu nào. Hãy bật ESP32 và kiểm tra kết nối MQTT, hoặc bật chế độ mô phỏng.';
  }

  switch (intent) {
    case 'help':
      return [
        `Mình là ${LOCAL_ENGINE_LABEL}.`,
        'Mình đọc số liệu live của bình nhiệt lượng kế và trả lời về: tổng quan, nhiệt độ, công suất, PTC đang bật/tắt, dự đoán nhiệt độ,',
        'bất thường, nhiệt dung riêng, mực nước, khung thời gian lần đo, công thức tính, hiệu chuẩn bình, lỗi cảm biến và kết nối thiết bị.',
        'Ví dụ: "Khi nào nước đạt 60 °C?", "Trong bình còn bao nhiêu nước?", "Q = U·I·t tính thế nào?".',
      ].join(' ');

    case 'thanks':
      return 'Không có gì! Cần xem số liệu nào cứ hỏi mình nhé.';

    case 'unknown':
      return [
        'Mình chưa hiểu câu này.',
        'Mình là trợ lý nội bộ (trả lời theo từ khoá, chưa dùng mô hình AI ngôn ngữ) nên chỉ hiểu các câu về:',
        'nhiệt độ, công suất, PTC, dự đoán, bất thường, nhiệt dung riêng, mực nước, khung thời gian, công thức, hiệu chuẩn, lỗi cảm biến, kết nối.',
        'Bạn thử hỏi lại theo một trong các chủ đề đó, hoặc bấm một gợi ý bên dưới.',
      ].join(' ');

    case 'formula':
      return [
        'Các công thức dashboard dùng:',
        '• Q tỏa = ∫P·dt: cộng dồn công suất dây đốt theo thời gian (J).',
        '• Q = Ū·Ī·t: cách tính trong SGK, Ū và Ī là trung bình lúc PTC bật, t là thời gian PTC bật (s).',
        '• Q thu = m·c·(T − T₀): m là khối lượng nước nhập trên web (bắt buộc trước khi bật PTC), c = 4180 J/(kg·K).',
        '• Nhiệt dung riêng đo được: c đo = Q tỏa / (m·ΔT), so với chuẩn 4180 J/(kg·K) ra sai số. c đo lớn hơn chuẩn vì một phần nhiệt thất thoát ra vỏ bình và không khí.',
        `Hiện tại: Q tỏa = ${f(kJ(energy?.qeJ), 2)} kJ, c đo = ${f(energy?.specificHeat, 0)} J/(kg·K), sai số ${f(energy?.specificHeatErrPct, 1)} %${tag}.`,
      ].join('\n');

    case 'level': {
      const lv = ctx.insights?.level;
      if (!lv?.available || !isNum(live?.v ?? lv.v)) {
        return 'Chưa đo được mực nước. Kiểm tra RCWL-9610A: VCC 3V3, TRIG → GPIO13, ECHO nối thẳng GPIO12, ' +
          'mặt cảm biến hướng thẳng xuống và cách mặt nước ít nhất 3 cm.';
      }
      const v = live?.v ?? lv.v;
      const change = lv.changes?.find((c) => c.minutes === 15);
      const trend = isNum(change?.ml) && Math.abs(change.ml) >= 5 ? ` So với 15 phút trước ${change.ml > 0 ? 'tăng' : 'giảm'} ${f(Math.abs(change.ml), 0)} ml.` : ' Mực nước đang ổn định.';
      return `Trong bình có khoảng ${Math.round(v)} ml nước (${f(live?.pct ?? lv.pct, 0)} % bình 1,5 L)${tag}. ` +
        `Cột nước cao ${f(live?.h ?? lv.h, 1)} cm, cảm biến cách mặt nước ${f(live?.d ?? lv.d, 1)} cm.${trend}`;
    }

    case 'run': {
      const run = ctx.run?.run;
      const pt = ctx.run?.point;
      if (!run || !pt) return 'Chưa có lần đo nào. Mỗi lần bật PTC là bắt đầu một lần đo mới (t = 0).';
      return `Lần đo hiện tại bắt đầu lúc ${clock(run.startTs)}, đã chạy ${duration(run.durationSec)}, PTC bật ${duration(run.onSec ?? pt.onSec)}${tag}. ` +
        `Ū = ${f(pt.avgU, 2)} V, Ī = ${f(pt.avgI, 3)} A → Q = Ū·Ī·t = ${f(kJ(pt.qUIt), 2)} kJ; Q tỏa = ${f(kJ(pt.qe), 2)} kJ; ` +
        `ΔT = ${f(pt.dT, 2)} °C. Muốn lấy số liệu tại một mốc cụ thể, mở trang Thí nghiệm → Khung thời gian chạy.`;
    }

    case 'control': {
      if (typeof live.heater !== 'boolean') {
        return `Thiết bị chưa báo trạng thái PTC${tag}. Bật/tắt PTC ở thẻ "Điều khiển PTC" trên trang Tổng quan (cần thiết bị gửi qua MQTT).`;
      }
      const target = isNum(live.target) ? ` Sẽ tự ngắt khi nước tới ${f(live.target, 0)} °C.` : '';
      const safety = live.safety ? ` Lần tự ngắt gần nhất: ${live.safety === 'target' ? 'đã tới nhiệt độ đặt' : live.safety}.` : '';
      return `PTC đang ${live.heater ? 'BẬT' : 'TẮT'}, P = ${f(live.p, 1)} W${tag}.${target}${safety} ` +
        'Bảo vệ tự động: ngắt khi nước ≥ 85 °C, khi mất cảm biến nhiệt, hoặc mất MQTT quá 60 giây.';
    }

    case 'calibrate':
      return [
        'Hiệu chuẩn mực nước (thẻ "Điều khiển PTC" → Hiệu chuẩn mực nước):',
        '1. Bình rỗng, cảm biến đã gắn cố định trên nắp → bấm "Bình rỗng".',
        '2. Đổ đúng 1,5 L nước, chờ mặt nước đứng yên → bấm "Đầy 1,5 L".',
        'Số liệu lưu vào flash của ESP32, mất điện không mất. Xê dịch cảm biến thì phải hiệu chuẩn lại.',
      ].join('\n');

    case 'hardware': {
      const err = live?.error;
      const tips = {
        ina219: 'INA219 không trả lời: đo VCC–GND tại chân module phải 3,3 V; SDA → GPIO17, SCL → GPIO18; ray breadboard không bị đứt giữa.',
        temp_sensor: 'Mất DS18B20: kiểm tra điện trở 4,7 kΩ giữa DQ và 3V3, dây vàng vào GPIO7, đỏ = VDD, đen = GND.',
        level_sensor: 'RCWL-9610A không có tiếng vọng: VCC 3V3, TRIG → GPIO13, ECHO nối thẳng GPIO12, cảm biến hướng thẳng xuống.',
        relay_stuck: 'Relay không nhả: PTC phải nối vào NO (không phải NC), DC+ của relay lấy 5 V, jumper H/L ở L.',
        no_current: 'PTC bật mà không có dòng: relay không đóng (nghe tiếng "tách"), hoặc dây COM/NO/VIN+ lỏng, hoặc PTC hở.',
      };
      const now = err && tips[err] ? `Thiết bị đang báo lỗi "${err}". ${tips[err]}` : 'Thiết bị hiện không báo lỗi cảm biến.';
      return `${now}\nNạp sketch test_wiring để kiểm tra từng cảm biến, và xem sơ đồ đấu dây đánh số từng sợi trong README.`;
    }

    case 'temperature': {
      const trend = reg?.status === 'ok'
        ? ` Xu hướng ${reg.slopePerMin >= 0 ? '+' : ''}${f(reg.slopePerMin, 3)} °C/phút.`
        : '';
      const delta = isNum(live.t) && isNum(live.t0) ? ` Đã tăng ${f(live.t - live.t0, 2)} °C so với lúc bắt đầu (${f(live.t0, 2)} °C).` : '';
      return `Nhiệt độ nước hiện là ${f(live.t, 2)} °C${tag}.${delta}${trend}`;
    }

    case 'power':
      return `Dây đốt đang nhận P = ${f(live.p, 1)} W (U = ${f(live.u, 2)} V, I = ${f(live.i, 3)} A)${tag}. ` +
        `Công suất trung bình 15 phút: ${f(energy?.avgPower15mW, 1)} W.${heaterSentence(live)}`;

    case 'forecast': {
      if (!reg || reg.status !== 'ok') return etaSentence(reg);
      const next = reg.forecast?.[reg.forecast.length - 1];
      return `${etaSentence(reg)} Độ dốc ${f(reg.slopePerMin, 3)} °C/phút, R² = ${f(reg.r2, 2)}, ` +
        `MAE = ${f(reg.mae, 2)} °C, độ tin cậy ${reg.confidenceLabel.toLowerCase()}. ` +
        `Sau 10 phút dự kiến ${f(next?.t, 1)} °C. Đây là ngoại suy xu hướng gần đây, không phải cam kết.`;
    }

    case 'anomaly': {
      const active = anomalies?.active ?? [];
      if (active.length === 0) {
        const total = anomalies?.counts?.last24h ?? 0;
        return `Hiện không có bất thường nào${tag}. Trong 24 giờ qua đã ghi nhận ${total} sự kiện.`;
      }
      const lines = active.slice(0, 3).map((a) => `• [${severityVi(a.severity)}] ${a.title}: ${a.description} → ${a.recommendation}`);
      return `Đang có ${active.length} bất thường${tag}:\n${lines.join('\n')}`;
    }

    case 'efficiency': {
      if (!energy) return 'Chưa có số liệu năng lượng.';
      const loss = isNum(energy.lossJ) ? ` Thất thoát khoảng ${f(energy.lossJ / 1000, 2)} kJ ra môi trường.` : '';
      return `Từ lần đặt lại gần nhất: Q tỏa = ${f(energy.qeJ / 1000, 2)} kJ, Q thu = ${f(energy.qwJ / 1000, 2)} kJ, ` +
        `nhiệt dung riêng đo được c = ${f(energy.specificHeat, 0)} J/(kg·K) (chuẩn ${energy.specificHeatRef ?? 4180}, ` +
        `sai số ${f(energy.specificHeatErrPct, 1)} %)${tag}.${loss} Điện năng 24 giờ: ${f(energy.kWh24h, 4)} kWh.`;
    }

    case 'connection': {
      const d = ctx.device ?? {};
      if (d.mode === 'simulation') {
        return 'Chưa nhận được mẫu nào từ ESP32, dashboard đang chạy chế độ MÔ PHỎNG. ' +
          'Khi ESP32 gửi mẫu thật đầu tiên lên /api/ingest, dữ liệu giả sẽ bị xoá và chuyển sang Live.';
      }
      if (d.mode === 'waiting') return 'Chưa có thiết bị nào gửi dữ liệu và chế độ mô phỏng đang tắt.';
      return `Thiết bị ${d.deviceId ?? 'ESP32'} ${d.online ? 'đang online' : 'đang OFFLINE'}, mẫu cuối cách đây ${Math.round(d.ageSec ?? 0)} giây` +
        `${isNum(d.rssi) ? `, RSSI ${d.rssi} dBm` : ''}. Tổng ${d.sampleCount ?? 0} mẫu trong 24 giờ.`;
    }

    case 'overview':
    default: {
      const active = anomalies?.active ?? [];
      const water = isNum(live.v) ? ` Nước ${Math.round(live.v)} ml (${f(live.pct, 0)} % bình 1,5 L).` : '';
      const trend = reg?.status === 'ok' ? ` ${etaSentence(reg)}` : '';
      const alert = active.length ? ` Cảnh báo: ${active.map((a) => a.title.toLowerCase()).join(', ')}.` : ' Không có bất thường.';
      return `Tổng quan${tag}: T = ${f(live.t, 2)} °C, P = ${f(live.p, 1)} W, c đo = ${f(energy?.specificHeat, 0)} J/(kg·K).${heaterSentence(live)}${water}${trend}${alert}`;
    }
  }
}

// Trạng thái relay PTC (chỉ có khi thiết bị gửi qua MQTT).
function heaterSentence(live) {
  if (typeof live?.heater !== 'boolean') return '';
  const target = isNum(live.target) ? `, mốc tự ngắt ${f(live.target, 0)} °C` : '';
  return ` PTC đang ${live.heater ? 'BẬT' : 'TẮT'}${target}.`;
}

function severityVi(severity) {
  return severity === 'critical' ? 'Nguy hiểm' : severity === 'warning' ? 'Cảnh báo' : 'Lưu ý';
}

export function buildSystemPrompt(ctx) {
  const compact = {
    mode: ctx.device?.mode,
    live: ctx.live,
    regression: ctx.insights?.regression && {
      status: ctx.insights.regression.status,
      slopePerMin: ctx.insights.regression.slopePerMin,
      r2: ctx.insights.regression.r2,
      mae: ctx.insights.regression.mae,
      eta: ctx.insights.regression.eta,
      confidence: ctx.insights.regression.confidence,
    },
    anomalies: (ctx.insights?.anomalies?.active ?? []).map((a) => ({ severity: a.severity, title: a.title, description: a.description, recommendation: a.recommendation })),
    energy: ctx.insights?.energy,
    level: ctx.insights?.level,
    run: ctx.run,
    device: ctx.device,
  };
  return [
    'Bạn là trợ lý AI của dashboard "Bình nhiệt lượng kế thông minh" (ESP32 + INA219 + DS18B20 + RCWL-9610A).',
    'Trả lời bằng tiếng Việt, ngắn gọn (tối đa 5 câu), chỉ dựa trên số liệu JSON bên dưới; không bịa số.',
    'Nếu mode là "simulation", phải nói rõ đây là dữ liệu MÔ PHỎNG. Dự đoán là hồi quy tuyến tính cục bộ 15 phút, không cam kết tuyệt đối.',
    'Đơn vị: t,t0 °C; u V; i A; p W; v ml; h,d cm; qe,qw J; cw J/(kg·K) (nhiệt dung riêng đo được, chuẩn 4180); sec giây.',
    `SỐ LIỆU: ${JSON.stringify(compact)}`,
  ].join('\n');
}

// Nhà cung cấp có API chuẩn OpenAI: nhận ra từ AI_BASE_URL hoặc từ đầu khoá API,
// để chỉ cần dán khoá (AI_API_KEY) là chạy; AI_BASE_URL và AI_MODEL không bắt buộc.
const PROVIDERS = [
  // Groq: llama-3.3-70b viết tiếng Việt tốt, nhanh, không có bước "suy nghĩ" ẩn ăn hết max_tokens.
  { name: 'Groq', host: 'api.groq.com', keyPrefix: 'gsk_', baseUrl: 'https://api.groq.com/openai/v1',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b'] },
  { name: 'OpenRouter', host: 'openrouter.ai', keyPrefix: 'sk-or-', baseUrl: 'https://openrouter.ai/api/v1', models: [] },
  { name: 'Google Gemini', host: 'generativelanguage.googleapis.com', keyPrefix: 'AIza',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', models: [] },
  { name: 'OpenAI', host: 'api.openai.com', keyPrefix: 'sk-', baseUrl: 'https://api.openai.com/v1', models: ['gpt-4o-mini'] },
];
// Model không dùng để chat (giọng nói, lọc an toàn, nhúng…).
const NOT_CHAT = /whisper|tts|orpheus|guard|safeguard|embed|moderation|vision-only|audio|image/i;

const OPENAI = PROVIDERS[PROVIDERS.length - 1];

export function resolveProvider(env) {
  const key = env.AI_API_KEY || '';
  const fromKey = PROVIDERS.find((p) => key.startsWith(p.keyPrefix));
  const fromUrl = env.AI_BASE_URL && PROVIDERS.find((p) => env.AI_BASE_URL.includes(p.host));
  // render.yaml cũ đặt sẵn AI_BASE_URL = OpenAI: nếu khoá rõ ràng của nơi khác (gsk_, sk-or-, AIza…)
  // thì tin khoá, không gửi khoá Groq sang OpenAI.
  const overrideUrl = fromUrl === OPENAI && fromKey && fromKey !== OPENAI;
  const provider = (overrideUrl ? fromKey : fromUrl) || fromKey || OPENAI;
  const baseUrl = ((overrideUrl ? null : env.AI_BASE_URL) || provider.baseUrl).replace(/\/+$/, '');
  return { ...provider, baseUrl };
}

// AI_MODEL người dùng đặt; bỏ qua giá trị mặc định cũ "gpt-4o-mini" khi nhà cung cấp không phải OpenAI.
function configuredModel(env) {
  const m = env.AI_MODEL?.trim();
  if (!m) return null;
  if (m === 'gpt-4o-mini' && resolveProvider(env).name !== OPENAI.name) return null;
  return m;
}

// Model dùng khi chưa hỏi được danh sách (hiện ở nhãn dashboard ngay lúc khởi động).
export function guessModel(env) {
  return configuredModel(env) || resolveProvider(env).models[0] || 'tự chọn';
}

// Chưa đặt AI_MODEL: hỏi nhà cung cấp danh sách model khoá này dùng được, chọn theo thứ tự ưu tiên.
// Lưu kết quả 30 phút để không hỏi lại mỗi câu chat.
const modelCache = new Map();
const MODEL_CACHE_MS = 30 * 60000;
const cacheKeyFor = (env) => `${resolveProvider(env).baseUrl}|${(env.AI_API_KEY || '').slice(-6)}`;

// Model đang thực sự dùng, cho nhãn trên dashboard: model đã chọn gần nhất, chưa chọn thì đoán.
export function currentModel(env) {
  return configuredModel(env) || modelCache.get(cacheKeyFor(env))?.model || guessModel(env);
}

export async function pickModel(env, fetchImpl, now = Date.now()) {
  const fixed = configuredModel(env);
  if (fixed) return fixed;
  const provider = resolveProvider(env);
  const cacheKey = cacheKeyFor(env);
  const hit = modelCache.get(cacheKey);
  if (hit && now - hit.at < MODEL_CACHE_MS) return hit.model;

  let model = provider.models[0] ?? null;
  try {
    const res = await fetchImpl(`${provider.baseUrl}/models`, {
      headers: { Authorization: `Bearer ${env.AI_API_KEY}` },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const body = await res.json();
      const ids = (body?.data ?? []).map((m) => m?.id).filter((id) => typeof id === 'string');
      model = provider.models.find((m) => ids.includes(m)) ?? ids.find((id) => !NOT_CHAT.test(id)) ?? model;
    }
  } catch {
    // Không hỏi được danh sách: dùng model ưu tiên của nhà cung cấp.
  }
  if (!model) throw new Error(`Chưa chọn được model cho ${provider.name}: hãy đặt AI_MODEL`);
  modelCache.set(cacheKey, { model, at: now });
  return model;
}

async function callLlm(messages, ctx, env, fetchImpl, model) {
  const { baseUrl } = resolveProvider(env);
  const response = await fetchImpl(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.AI_API_KEY}` },
    body: JSON.stringify({
      model,
      temperature: 0.3,
      max_tokens: 400,
      messages: [{ role: 'system', content: buildSystemPrompt(ctx) }, ...messages.slice(-12)],
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    // Ghi kèm lý do nhà cung cấp trả về (sai khoá, sai model, hết hạn mức…) để xem trong Logs của Render.
    const detail = await response.json().then((b) => b?.error?.message ?? '').catch(() => '');
    throw Object.assign(new Error(`LLM HTTP ${response.status}${detail ? `: ${String(detail).slice(0, 160)}` : ''}`), { status: response.status });
  }
  const data = await response.json();
  const reply = data?.choices?.[0]?.message?.content;
  if (typeof reply !== 'string' || !reply.trim()) throw new Error('LLM trả về rỗng');
  return reply.trim();
}

export async function answerChat(messages, ctx, { env = process.env, fetchImpl = fetch, logger = console } = {}) {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const intent = detectIntent(lastUser?.content ?? '');
  const suggestions = SUGGESTIONS[intent];

  if (env.AI_API_KEY) {
    try {
      const model = await pickModel(env, fetchImpl);
      let reply;
      try {
        reply = await callLlm(messages, ctx, env, fetchImpl, model);
      } catch (err) {
        // Model tự chọn bị gỡ hoặc đổi tên (404/400): bỏ lựa chọn đã lưu để lần sau chọn lại.
        if (!configuredModel(env) && (err.status === 404 || err.status === 400)) modelCache.clear();
        throw err;
      }
      return { reply, suggestions, mode: 'llm', engine: `LLM (${model})`, intent };
    } catch (err) {
      logger.warn?.(`[chat] LLM lỗi, chuyển sang trợ lý nội bộ: ${err.message}`);
      return {
        reply: localReply(intent, ctx),
        suggestions,
        mode: 'local',
        engine: LOCAL_ENGINE_LABEL,
        intent,
        notice: 'LLM tạm thời không phản hồi, câu trả lời đến từ trợ lý nội bộ.',
      };
    }
  }
  return { reply: localReply(intent, ctx), suggestions, mode: 'local', engine: LOCAL_ENGINE_LABEL, intent };
}
