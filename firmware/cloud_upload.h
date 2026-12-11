// ============================================================================
//  cloud_upload.h - Gửi số liệu ESP32 lên AI Dashboard (Render) mỗi 5 giây
// ============================================================================
//  ESP32 nằm sau NAT của WiFi nên server không gọi vào ESP32 được. Thay vào đó
//  ESP32 chủ động HTTPS POST JSON lên  <URL>/api/ingest  kèm header X-Device-Key.
//
//  Việc gửi chạy trong một FreeRTOS task riêng (core 0), nên loop() không bị
//  chặn khi mạng chậm hoặc khi Render đang "thức dậy" (cold start ~30-60 s).
//  Tích phân năng lượng Q = ∫P.dt trong sketch vì thế không bị mất mẫu.
//
//  ESP32 tự tính độ dốc nhiệt độ (°C/phút) bằng hồi quy tuyến tính OLS trên
//  ring buffer 60 mẫu gần nhất (5 phút) và gửi kèm trường "slope", "r2".
//
//  CÁCH DÙNG (sketch test_ina219_esp32.ino):
//    1) Chép file này vào cùng thư mục với sketch.
//    2) Sửa 4 dòng CẤU HÌNH bên dưới (URL, DEVICE_KEY, WiFi).
//    3) Thêm  #include "cloud_upload.h"  ngay TRÊN dòng  void setup() {
//    4) Cuối setup():   cloudBegin();
//       Trong loop():   cloudLoop();
// ============================================================================
#pragma once

#include <Arduino.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>

// ------------------------------- CẤU HÌNH -----------------------------------
// Có thể định nghĩa các macro này trong sketch TRƯỚC khi #include để ghi đè.
#ifndef CLOUD_INGEST_URL
#define CLOUD_INGEST_URL "https://ten-app-cua-ban.onrender.com/api/ingest"
#endif
#ifndef CLOUD_DEVICE_KEY
#define CLOUD_DEVICE_KEY "dan-DEVICE_KEY-tu-Render-vao-day"
#endif
// Để trống nếu sketch đã tự vào WiFi (WIFI_SSID trong sketch không rỗng).
#ifndef CLOUD_WIFI_SSID
#define CLOUD_WIFI_SSID ""
#endif
#ifndef CLOUD_WIFI_PASSWORD
#define CLOUD_WIFI_PASSWORD ""
#endif
#ifndef CLOUD_DEVICE_ID
#define CLOUD_DEVICE_ID "esp32-binh-nhiet"
#endif
#ifndef CLOUD_UPLOAD_PERIOD_MS
#define CLOUD_UPLOAD_PERIOD_MS 5000
#endif
#ifndef CLOUD_SLOPE_WINDOW
#define CLOUD_SLOPE_WINDOW 60  // 60 mẫu x 5 s = 5 phút
#endif
#ifndef CLOUD_HTTP_TIMEOUT_MS
#define CLOUD_HTTP_TIMEOUT_MS 15000  // Đủ dài để chờ Render free thức dậy
#endif

// ------------------------- BIẾN / HÀM CỦA SKETCH CHÍNH -----------------------
// Khai báo extern để file này dùng được dù được #include ở đầu hay giữa sketch.
extern float busVoltageV;
extern float currentA;
extern float powerW;
extern float temperatureC;
extern float initialTempC;
extern float distanceCm;
extern float waterHeightCm;
extern float waterVolumeMl;
extern float waterPercent;
extern float sensorToBottomCm;
extern float vesselAreaCm2;
extern bool inaReady;
extern bool tempValid;
extern bool levelValid;
extern const float VESSEL_CAPACITY_ML;
float electricHeatJ();
float waterHeatJ();
float specificHeatMeasured();
uint32_t elapsedSeconds();

// ------------------------------- NỘI BỘ -------------------------------------
struct CloudSample {
  bool ina, tOk, lvlOk;
  float u, i, p, t, t0, v, h, d, pct, qe, qw, cw, slope, r2, area, dEmpty;
  uint32_t sec, uptime;
  int32_t rssi;
};

static QueueHandle_t cloudQueue = nullptr;
static float cloudRingT[CLOUD_SLOPE_WINDOW];
static float cloudRingMin[CLOUD_SLOPE_WINDOW];
static uint8_t cloudRingCount = 0;
static uint8_t cloudRingIndex = 0;
static uint32_t cloudLastPushMs = 0;
static volatile int cloudLastHttpCode = 0;
static volatile uint32_t cloudOkCount = 0;
static volatile uint32_t cloudFailCount = 0;

// Hồi quy tuyến tính T = a.t + b trên ring buffer; t tính bằng phút.
static void cloudRegression(float &slope, float &r2) {
  slope = NAN;
  r2 = NAN;
  if (cloudRingCount < 6) return;
  double mx = 0, my = 0;
  for (uint8_t k = 0; k < cloudRingCount; k++) {
    mx += cloudRingMin[k];
    my += cloudRingT[k];
  }
  mx /= cloudRingCount;
  my /= cloudRingCount;
  double sxx = 0, sxy = 0, syy = 0;
  for (uint8_t k = 0; k < cloudRingCount; k++) {
    const double dx = cloudRingMin[k] - mx;
    const double dy = cloudRingT[k] - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx <= 0) return;
  slope = (float)(sxy / sxx);
  r2 = syy > 0 ? (float)((sxy * sxy) / (sxx * syy)) : 1.0f;
}

static void cloudAppendNumber(String &json, const char *key, float value, uint8_t decimals) {
  json += '"';
  json += key;
  json += "\":";
  if (isnan(value) || isinf(value)) {
    json += "null";
  } else {
    json += String(value, (unsigned int)decimals);
  }
  json += ',';
}

static String cloudBuildJson(const CloudSample &s) {
  String json;
  json.reserve(520);
  json = "{\"deviceId\":\"" CLOUD_DEVICE_ID "\",";
  cloudAppendNumber(json, "u", s.ina ? s.u : NAN, 3);
  cloudAppendNumber(json, "i", s.ina ? s.i : NAN, 4);
  cloudAppendNumber(json, "p", s.ina ? s.p : NAN, 3);
  cloudAppendNumber(json, "t", s.tOk ? s.t : NAN, 2);
  cloudAppendNumber(json, "t0", s.t0, 2);
  cloudAppendNumber(json, "v", s.lvlOk ? s.v : NAN, 1);
  cloudAppendNumber(json, "h", s.lvlOk ? s.h : NAN, 2);
  cloudAppendNumber(json, "d", s.lvlOk ? s.d : NAN, 2);
  cloudAppendNumber(json, "pct", s.lvlOk ? s.pct : NAN, 1);
  cloudAppendNumber(json, "qe", s.qe, 1);
  cloudAppendNumber(json, "qw", s.qw, 1);
  cloudAppendNumber(json, "cw", s.cw, 0);
  cloudAppendNumber(json, "slope", s.slope, 4);
  cloudAppendNumber(json, "r2", s.r2, 3);
  cloudAppendNumber(json, "cap", VESSEL_CAPACITY_ML, 0);
  cloudAppendNumber(json, "area", s.area, 2);
  cloudAppendNumber(json, "dEmpty", s.dEmpty, 2);
  cloudAppendNumber(json, "sec", (float)s.sec, 0);
  cloudAppendNumber(json, "uptime", (float)s.uptime, 0);
  cloudAppendNumber(json, "rssi", s.rssi == 0 ? NAN : (float)s.rssi, 0);
  json[json.length() - 1] = '}';
  return json;
}

static void cloudPost(const CloudSample &s) {
  const String body = cloudBuildJson(s);
  const bool https = strncmp(CLOUD_INGEST_URL, "https", 5) == 0;

  WiFiClientSecure secureClient;
  WiFiClient plainClient;
  HTTPClient http;
  bool started;
  if (https) {
    // Bỏ qua kiểm tra chứng chỉ cho đơn giản (dữ liệu vẫn được mã hoá TLS).
    // Muốn chặt chẽ hơn: secureClient.setCACert(<root CA của Render>).
    secureClient.setInsecure();
    started = http.begin(secureClient, CLOUD_INGEST_URL);
  } else {
    started = http.begin(plainClient, CLOUD_INGEST_URL);
  }
  if (!started) {
    cloudLastHttpCode = -100;
    cloudFailCount++;
    return;
  }

  http.setTimeout(CLOUD_HTTP_TIMEOUT_MS);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Key", CLOUD_DEVICE_KEY);
  const int code = http.POST(body);
  cloudLastHttpCode = code;
  if (code == 201) {
    cloudOkCount++;
  } else {
    cloudFailCount++;
    Serial.printf("[CLOUD] Gui that bai: HTTP %d %s\n", code,
                  code > 0 ? http.getString().c_str() : http.errorToString(code).c_str());
  }
  http.end();
}

static void cloudTask(void *) {
  CloudSample sample;
  for (;;) {
    if (xQueueReceive(cloudQueue, &sample, portMAX_DELAY) != pdTRUE) continue;
    if (WiFi.status() != WL_CONNECTED) {
      cloudLastHttpCode = -1;
      continue;  // Mẫu mới sẽ đến sau 5 s, không cần xếp hàng mẫu cũ
    }
    sample.rssi = WiFi.RSSI();
    cloudPost(sample);
  }
}

// ------------------------------- API ----------------------------------------
inline void cloudBegin() {
  if (strlen(CLOUD_WIFI_SSID) > 0) {
    const wifi_mode_t mode = WiFi.getMode();
    WiFi.mode((mode == WIFI_AP || mode == WIFI_AP_STA) ? WIFI_AP_STA : WIFI_STA);
    WiFi.begin(CLOUD_WIFI_SSID, CLOUD_WIFI_PASSWORD);
  }
  WiFi.setAutoReconnect(true);

  cloudQueue = xQueueCreate(1, sizeof(CloudSample));
  xTaskCreatePinnedToCore(cloudTask, "cloudUpload", 10240, nullptr, 1, nullptr, 0);
  cloudLastPushMs = millis() - CLOUD_UPLOAD_PERIOD_MS;
  Serial.printf("[CLOUD] Gui len %s moi %u ms\n", CLOUD_INGEST_URL, (unsigned)CLOUD_UPLOAD_PERIOD_MS);
}

inline void cloudLoop() {
  const uint32_t now = millis();
  if (cloudQueue == nullptr || now - cloudLastPushMs < CLOUD_UPLOAD_PERIOD_MS) return;
  cloudLastPushMs = now;

  if (tempValid) {
    cloudRingT[cloudRingIndex] = temperatureC;
    cloudRingMin[cloudRingIndex] = now / 60000.0f;
    cloudRingIndex = (cloudRingIndex + 1) % CLOUD_SLOPE_WINDOW;
    if (cloudRingCount < CLOUD_SLOPE_WINDOW) cloudRingCount++;
  }

  CloudSample s;
  s.ina = inaReady;
  s.tOk = tempValid;
  s.lvlOk = levelValid;
  s.u = busVoltageV;
  s.i = currentA;
  s.p = powerW;
  s.t = temperatureC;
  s.t0 = initialTempC;
  s.v = waterVolumeMl;
  s.h = waterHeightCm;
  s.d = distanceCm;
  s.pct = waterPercent;
  s.qe = electricHeatJ();
  s.qw = waterHeatJ();
  s.cw = specificHeatMeasured();
  cloudRegression(s.slope, s.r2);
  s.area = vesselAreaCm2;
  s.dEmpty = sensorToBottomCm;
  s.sec = elapsedSeconds();
  s.uptime = now / 1000;
  s.rssi = 0;

  // Hàng đợi 1 phần tử: nếu lần gửi trước chưa xong thì thay bằng mẫu mới nhất.
  xQueueOverwrite(cloudQueue, &s);
}

// Trạng thái để in lên Serial/màn TFT nếu muốn.
inline int cloudLastStatus() { return cloudLastHttpCode; }
inline uint32_t cloudSuccessCount() { return cloudOkCount; }
inline uint32_t cloudErrorCount() { return cloudFailCount; }
