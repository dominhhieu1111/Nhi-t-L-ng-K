import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOCAL_ENGINE_LABEL, answerChat, currentModel, detectIntent, guessModel, localReply, normalize, resolveProvider } from '../server/lib/chat.js';

const ctx = {
  live: { t: 52.34, t0: 25.1, u: 12.01, i: 3.998, p: 48.02, v: 1195, pct: 79.7, cw: 4740 },
  device: { mode: 'live', online: true, deviceId: 'esp32-lab', ageSec: 3, sampleCount: 1200, rssi: -61 },
  insights: {
    regression: {
      status: 'ok', slopePerMin: 0.55, r2: 0.98, mae: 0.04, confidence: 'cao', confidenceLabel: 'Cao',
      eta: [{ target: 60, reached: false, minutes: 13.9 }, { target: 80, reached: false, minutes: 50.3 }],
      forecast: [{ t: 52.3 }, { t: 57.8 }],
    },
    anomalies: { active: [], recent: [], counts: { last24h: 2 } },
    energy: { qeJ: 92000, qwJ: 81000, lossJ: 11000, specificHeat: 4740, specificHeatRef: 4180, specificHeatErrPct: 13.4, kWh24h: 0.312, avgPower15mW: 47.9 },
  },
};

test('chuẩn hoá tiếng Việt bỏ dấu', () => {
  assert.equal(normalize('Nhiệt ĐỘ đang bao nhiêu?'), 'nhiet do dang bao nhieu');
});

test('phân loại ý định', () => {
  const cases = {
    'Tóm tắt tình hình': 'overview',
    'Nhiệt độ hiện tại bao nhiêu?': 'temperature',
    'Công suất dây đốt?': 'power',
    'Khi nào nước đạt 60 độ?': 'forecast',
    'Có bất thường nào không?': 'anomaly',
    'Nhiệt dung riêng đo được bao nhiêu?': 'efficiency',
    'ESP32 có online không?': 'connection',
    'Bạn làm được gì?': 'help',
    'Trong bình còn bao nhiêu nước?': 'level',
    'Lần đo này chạy được bao lâu?': 'run',
    'Q = U·I·t tính thế nào?': 'formula',
    'Hiệu chuẩn mực nước thế nào?': 'calibrate',
    'PTC đang bật hay tắt?': 'control',
    'Nhiệt độ đang tăng nhanh không?': 'forecast',
    'Cảm biến không tìm thấy thì làm gì?': 'hardware',
    'Cảm ơn nhé': 'thanks',
    'xyz abc': 'unknown',
    'hhhhh': 'unknown',
  };
  for (const [text, intent] of Object.entries(cases)) assert.equal(detectIntent(text), intent, text);
});

test('trả lời dựa trên số liệu thật', () => {
  assert.match(localReply('temperature', ctx), /52,34 °C/);
  assert.match(localReply('power', ctx), /48,0 W/);
  assert.match(localReply('forecast', ctx), /60 °C sau khoảng 14 phút/);
  assert.match(localReply('forecast', ctx), /R² = 0,98/);
  assert.match(localReply('efficiency', ctx), /4740 J\/\(kg·K\).*13,4 %/);
  assert.match(localReply('connection', ctx), /esp32-lab đang online/);
  assert.match(localReply('help', ctx), /Trợ lý nội bộ/);
});

test('câu không hiểu thì nói rõ, chủ đề mới trả lời bằng số liệu', () => {
  assert.match(localReply('unknown', ctx), /chưa hiểu/);
  assert.doesNotMatch(localReply('unknown', ctx), /Tổng quan/);
  const withLevel = { ...ctx, insights: { ...ctx.insights, level: { available: true, v: 1195, pct: 79.7, h: 18.8, d: 11.2, changes: [] } } };
  assert.match(localReply('level', withLevel), /1195 ml/);
  assert.match(localReply('formula', ctx), /c đo = Q tỏa \/ \(m·ΔT\)/);
  assert.match(localReply('run', ctx), /Chưa có lần đo/);
});

test('ghi rõ dữ liệu mô phỏng', () => {
  const sim = { ...ctx, device: { ...ctx.device, mode: 'simulation' } };
  assert.match(localReply('overview', sim), /MÔ PHỎNG/);
});

test('không có AI_API_KEY: dùng trợ lý nội bộ', async () => {
  const r = await answerChat([{ role: 'user', content: 'Nhiệt độ?' }], ctx, { env: {} });
  assert.equal(r.mode, 'local');
  assert.equal(r.engine, LOCAL_ENGINE_LABEL);
  assert.ok(r.suggestions.length > 0);
});

test('có AI_API_KEY: gọi LLM OpenAI-compatible', async () => {
  let called;
  const fetchImpl = async (url, init) => {
    called = { url, body: JSON.parse(init.body), auth: init.headers.Authorization };
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'Nước đang 52 °C.' } }] }) };
  };
  const env = { AI_API_KEY: 'test-key', AI_BASE_URL: 'https://llm.example/v1/', AI_MODEL: 'demo' };
  const r = await answerChat([{ role: 'user', content: 'Nhiệt độ?' }], ctx, { env, fetchImpl });
  assert.equal(r.mode, 'llm');
  assert.equal(r.reply, 'Nước đang 52 °C.');
  assert.equal(called.url, 'https://llm.example/v1/chat/completions');
  assert.equal(called.auth, 'Bearer test-key');
  assert.equal(called.body.model, 'demo');
  assert.equal(called.body.messages[0].role, 'system');
  assert.match(called.body.messages[0].content, /52\.34/);
});

test('chỉ có khoá Groq: tự nhận Groq và tự chọn model trong danh sách khoá dùng được', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(url);
    if (url.endsWith('/models')) {
      return { ok: true, json: async () => ({ data: [{ id: 'whisper-large-v3' }, { id: 'openai/gpt-oss-20b' }, { id: 'llama-3.3-70b-versatile' }] }) };
    }
    calls.model = JSON.parse(init.body).model;
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'Xin chào.' } }] }) };
  };
  const env = { AI_API_KEY: 'gsk_testkey123456' };
  const r = await answerChat([{ role: 'user', content: 'Nhiệt độ?' }], ctx, { env, fetchImpl });
  assert.equal(r.mode, 'llm');
  assert.equal(calls[0], 'https://api.groq.com/openai/v1/models');
  assert.equal(calls[1], 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(calls.model, 'llama-3.3-70b-versatile');
  assert.equal(r.engine, 'LLM (llama-3.3-70b-versatile)');
  assert.equal(resolveProvider({ AI_API_KEY: 'sk-or-abc' }).name, 'OpenRouter');
  assert.equal(guessModel({ AI_API_KEY: 'gsk_x' }), 'llama-3.3-70b-versatile');
  // Giá trị mặc định cũ từ render.yaml (OpenAI + gpt-4o-mini) không được ghi đè khoá Groq.
  const legacy = { AI_API_KEY: 'gsk_x', AI_BASE_URL: 'https://api.openai.com/v1', AI_MODEL: 'gpt-4o-mini' };
  assert.equal(resolveProvider(legacy).baseUrl, 'https://api.groq.com/openai/v1');
  assert.equal(guessModel(legacy), 'llama-3.3-70b-versatile');
  assert.equal(guessModel({ AI_API_KEY: 'gsk_x', AI_MODEL: 'llama-3.1-8b-instant' }), 'llama-3.1-8b-instant');
});

test('nhãn model theo model thật đã chọn khi model ưu tiên không còn', async () => {
  const env = { AI_API_KEY: 'gsk_otherkey999999' };
  assert.equal(currentModel(env), 'llama-3.3-70b-versatile'); // chưa chọn: đoán
  const fetchImpl = async (url) => {
    if (url.endsWith('/models')) return { ok: true, json: async () => ({ data: [{ id: 'whisper-large-v3' }, { id: 'openai/gpt-oss-120b' }] }) };
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'Ok.' } }] }) };
  };
  const r = await answerChat([{ role: 'user', content: 'Nhiệt độ?' }], ctx, { env, fetchImpl });
  assert.equal(r.engine, 'LLM (openai/gpt-oss-120b)');
  assert.equal(currentModel(env), 'openai/gpt-oss-120b');
});

test('LLM lỗi: tự chuyển về trợ lý nội bộ', async () => {
  const fetchImpl = async () => ({ ok: false, status: 503, json: async () => ({}) });
  const r = await answerChat([{ role: 'user', content: 'Công suất?' }], ctx, {
    env: { AI_API_KEY: 'k' },
    fetchImpl,
    logger: { warn() {} },
  });
  assert.equal(r.mode, 'local');
  assert.ok(r.notice);
  assert.match(r.reply, /48,0 W/);
});
