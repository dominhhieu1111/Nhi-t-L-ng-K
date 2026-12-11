// Đọc và kiểm tra cấu hình từ biến môi trường. Thiếu biến bắt buộc → ném lỗi ngay (fail-fast).
// Không bao giờ đưa giá trị bí mật vào thông báo lỗi hay log.

export class ConfigError extends Error {}

const REQUIRED = ['MQTT_URL', 'MQTT_USERNAME', 'MQTT_PASSWORD', 'CORS_ORIGIN'];

// Biến môi trường trên Render không giữ được xuống dòng tuỳ ý: chấp nhận "\n" dạng chữ.
export function normalizePem(value) {
  const pem = value.replace(/\\n/g, '\n').trim();
  if (!/-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----/.test(pem)) {
    throw new ConfigError('MQTT_CA_CERT phải là chứng chỉ PEM (-----BEGIN CERTIFICATE----- ... -----END CERTIFICATE-----).');
  }
  return pem + '\n';
}

function parseOrigins(raw) {
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length === 0) throw new ConfigError('CORS_ORIGIN rỗng.');
  for (const origin of list) {
    if (origin === '*') continue;
    let url;
    try {
      url = new URL(origin);
    } catch {
      throw new ConfigError(`CORS_ORIGIN có giá trị không phải URL: "${origin}".`);
    }
    if (url.origin !== origin.replace(/\/$/, '')) {
      throw new ConfigError(`CORS_ORIGIN chỉ gồm scheme://host[:port], không có đường dẫn: "${origin}".`);
    }
  }
  return list.map((o) => o.replace(/\/$/, ''));
}

export function loadConfig(env = process.env) {
  const missing = REQUIRED.filter((name) => !env[name] || !env[name].trim());
  if (missing.length) throw new ConfigError(`Thiếu biến môi trường bắt buộc: ${missing.join(', ')}.`);

  const production = env.NODE_ENV === 'production';
  const warnings = [];

  let url;
  try {
    url = new URL(env.MQTT_URL.trim());
  } catch {
    throw new ConfigError('MQTT_URL không hợp lệ, ví dụ đúng: mqtts://xxxxxxxx.ala.ap-southeast-1.emqxsl.com:8883');
  }
  if (url.username || url.password) {
    throw new ConfigError('Không đặt user/mật khẩu trong MQTT_URL; dùng MQTT_USERNAME và MQTT_PASSWORD.');
  }
  if (!['mqtts:', 'mqtt:', 'wss:'].includes(url.protocol)) {
    throw new ConfigError(`MQTT_URL phải dùng mqtts:// (TLS), nhận được "${url.protocol}//".`);
  }
  if (url.protocol === 'mqtt:') {
    // Chỉ cho phép không mã hoá khi phát triển với broker cục bộ.
    if (production) throw new ConfigError('Production bắt buộc MQTT_URL dạng mqtts:// (TLS cổng 8883).');
    warnings.push('MQTT_URL không dùng TLS: chỉ chấp nhận khi chạy thử với broker cục bộ.');
  }
  if (url.protocol === 'mqtts:' && url.port && url.port !== '8883') {
    warnings.push(`MQTT_URL dùng cổng ${url.port}; MQTT over TLS thường dùng 8883 (EMQX Serverless: 8883).`);
  }

  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError('PORT phải là số nguyên 1–65535.');

  const corsOrigins = parseOrigins(env.CORS_ORIGIN);
  if (corsOrigins.includes('*')) warnings.push('CORS_ORIGIN="*": mọi website đều mở được Socket.io và gửi lệnh bật/tắt PTC.');

  // Broker có chứng chỉ do CA công khai cấp (như EMQX Serverless) thì Node.js đã tin sẵn.
  // MQTT_CA_CERT chỉ cần khi muốn ghim CA cụ thể hoặc dùng broker có CA riêng.
  const ca = env.MQTT_CA_CERT && env.MQTT_CA_CERT.trim() ? normalizePem(env.MQTT_CA_CERT) : undefined;

  return Object.freeze({
    production,
    port,
    corsOrigins,
    mqtt: Object.freeze({
      url: url.toString(),
      host: url.host, // dùng cho log, không chứa bí mật
      username: env.MQTT_USERNAME.trim(),
      password: env.MQTT_PASSWORD,
      ca,
    }),
    warnings,
  });
}
