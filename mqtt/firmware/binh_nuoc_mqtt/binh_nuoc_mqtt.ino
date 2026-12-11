// ============================================================================
//  BÌNH NHIỆT LƯỢNG KẾ THÔNG MINH — ESP32-S3 → MQTT (EMQX Serverless, TLS 8883)
// ============================================================================
//  Phần cứng : INA219 (I2C: SDA 17, SCL 18), DS18B20 (GPIO7), RCWL-9610A (VCC 3V3, TRIG 13,
//              ECHO 12 nối thẳng), PTC 12 V qua module relay (GPIO5), màn TFT ILI9341 2.4"/2.8"
//              240x320 SPI (SCK 47, MOSI 39, CS 42, DC 40, RST 41) — sơ đồ trong tft_ui.h.
//              Màn lấy 3,3 V riêng (AMS1117, hoặc tạm LM2596 số 1 chỉnh 3,3 V), không lấy 3V3 của ESP32.
//              GPIO4, GPIO6 và GPIO14 đã hỏng: để trống.
//  Phiên bản : ESP32 Arduino core >= 3.0, PubSubClient >= 2.8, ArduinoJson >= 7,
//              Adafruit INA219 >= 1.2, DallasTemperature >= 3.9, Adafruit GFX >= 1.11,
//              Adafruit ILI9341 >= 1.6.
//  Board     : "ESP32S3 Dev Module".
//
//  Kiến trúc 2 task (không block việc đọc cảm biến):
//    • Core 1 — loop(): đọc cảm biến (máy trạng thái, không delay), màn TFT, an toàn,
//      điều khiển PTC, xử lý lệnh. Mọi thao tác I2C/OneWire/GPIO nằm ở đây.
//    • Core 0 — networkTask(): Wi-Fi + NTP + MQTT (connect TLS có thể mất vài giây,
//      nên tách riêng). Hai task trao đổi qua 2 hàng đợi FreeRTOS:
//        telemetryQueue  (loop → mạng)  : ảnh chụp số liệu cần publish
//        commandQueue    (mạng → loop)  : payload thô nhận từ binh_nuoc/control
//
//  LƯU Ý QoS: PubSubClient chỉ PUBLISH được QoS 0 (giới hạn của thư viện). Thiết bị
//  subscribe binh_nuoc/control ở QoS 1 và LWT dùng QoS 1. Xem README mục "QoS".
// ============================================================================

#include <Arduino.h>
#include <esp_arduino_version.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Wire.h>
#include <Adafruit_INA219.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <Adafruit_GFX.h>
#include <Preferences.h>
#include <esp_mac.h>
#include <esp_system.h>
#include <atomic>
#include <math.h>
#include <sys/time.h>
#include <time.h>

#if !defined(ESP_ARDUINO_VERSION_MAJOR) || ESP_ARDUINO_VERSION_MAJOR < 3
#error "Can ESP32 Arduino core >= 3.0 (Boards Manager -> esp32 by Espressif)"
#endif
#if ARDUINOJSON_VERSION_MAJOR < 7
#error "Can ArduinoJson >= 7"
#endif

#if __has_include("secrets.h")
#include "secrets.h"
// Chạy nguồn tổ ong: nhiễu nguồn/GND làm lệnh khởi tạo ILI9341 ở 40 MHz (qua GPIO matrix) bị hỏng → màn trắng.
// 10 MHz chịu nhiễu tốt hơn; vẽ chậm hơn chút (~80 ms/lần, 2 lần/giây) vẫn ổn.
#define TFT_SPI_HZ 10000000UL
#include "tft_ui.h"
#else
#error "Chua co secrets.h: copy secrets.h.example thanh secrets.h roi dien thong tin."
#endif

// ------------------------------- CHÂN GPIO ----------------------------------
#define PIN_I2C_SDA 17
#define PIN_I2C_SCL 18
#define PIN_DS18B20 7  // GPIO6 đã hỏng
#define PIN_US_TRIG 13
// RCWL-9610A (chế độ GPIO, dùng như HC-SR04) cấp VCC 3V3: ECHO ra đúng 3,3 V nên nối thẳng GPIO12.
// Cấp 5 V thì ECHO ra 5 V, có thể làm hỏng GPIO12 → CHỈ cấp 3V3.
#define PIN_US_ECHO 12

// TODO: xác nhận GPIO điều khiển PTC (nối chân IN của module relay). GPIO5 được chọn vì:
// không phải chân strapping (0/3/45/46), không dùng cho USB (19/20), flash/PSRAM (26–37),
// không trùng chân trên. Luôn dùng tiếp điểm NO của relay để PTC TẮT khi ESP32 mất điện/reset.
#define PIN_HEATER 5
// TODO: xác nhận kiểu kích của module relay.
// 0: relay kích mức THẤP (đa số module relay 5 V có optocoupler, jumper ở L).
// 1: relay kích mức CAO (jumper H/L đặt ở H) hoặc dùng MOSFET thay relay.
// Với 0, chân chạy open-drain: TẮT = thả nổi để module tự kéo IN lên VCC của nó. Nếu
// xuất HIGH 3,3 V vào module cấp 5 V, optocoupler vẫn sáng mờ và relay KHÔNG nhả.
#define HEATER_ACTIVE_HIGH 0

#define I2C_FREQ_HZ 400000
#define INA219_ADDR 0x40

// ------------------------------- MQTT ---------------------------------------
#define TOPIC_DATA "binh_nuoc/data"
#define TOPIC_CONTROL "binh_nuoc/control"
#define TOPIC_STATUS "binh_nuoc/status"
#define TOPIC_WIFI "binh_nuoc/wifi"  // danh sách Wi-Fi đã biết (chỉ tên mạng, retain) cho mục Kết nối mạng
#define WIFI_INFO_INTERVAL_MS 60000
#define FW_VERSION "1.2.0"
#define MQTT_KEEPALIVE_S 30
#define MQTT_SOCKET_TIMEOUT_S 10
#define MQTT_BUFFER_SIZE 1024  // JSON telemetry ~400 byte > mặc định 256 của PubSubClient
#define TLS_HANDSHAKE_TIMEOUT_S 15
#define MAX_COMMAND_LEN 255
#define COMMAND_MAX_AGE_MS 30000  // lệnh có "ts" lệch quá 30 s → bỏ (tránh lệnh bị giao trễ)

// ------------------------------- THỜI GIAN ----------------------------------
#define PUBLISH_INTERVAL_MS 2000
#define DISPLAY_INTERVAL_MS 500
#define INA_READ_INTERVAL_MS 250
#define SENSOR_RETRY_MS 5000
#define DS18B20_CONVERSION_MS 800  // 12 bit cần 750 ms
#define US_PING_INTERVAL_MS 70     // cảm biến siêu âm cần chu kỳ >= 60 ms
#define US_ECHO_TIMEOUT_US 25000   // 25 ms ≈ 4,3 m
#define US_ECHO_STUCK_US 300000    // ECHO cao liên tục > 300 ms: coi là kẹt (bản clone giữ tới ~200 ms khi mất vọng)
#define US_LOST_HOLD_MS 5000       // mất tiếng vọng < 5 s: giữ số đo cũ, chưa báo mất sóng
#define US_JUMP_MAX_CM 3.0f        // lượt chỉ có 1 mẫu hợp lệ: nhận nếu lệch số cũ <= 3 cm
#define WIFI_CONNECT_TIMEOUT_MS 15000
#define WIFI_BACKOFF_MIN_MS 1000
#define MQTT_BACKOFF_MIN_MS 2000
#define BACKOFF_MAX_MS 30000
#define NTP_RETRY_MS 30000
#define STATUS_LOG_INTERVAL_MS 10000

// Nguồn tổ ong/LM2596 qua dây dài, breadboard: Wi-Fi phát (dòng đỉnh ~300–500 mA) kéo sụt 3,3 V
// → brownout reset → mất kết nối. Đã từng brownout thì lưu NVS và phát Wi-Fi công suất thấp hơn.
#define WIFI_TX_POWER_NORMAL WIFI_POWER_19_5dBm
#define WIFI_TX_POWER_LOW WIFI_POWER_11dBm
#define BOOT_NOTE_SHOW_MS 300000  // màn TFT báo "sụt nguồn" 5 phút sau khi khởi động lại vì brownout

// ------------------------------- AN TOÀN ------------------------------------
#define TEMP_CUTOFF_C 85.0f          // >= 85 °C: tắt PTC ngay
#define TEMP_RESUME_MAX_C 80.0f      // chỉ cho bật lại khi < 80 °C
#define TEMP_FAULT_READS 3           // 3 lần đọc DS18B20 lỗi liên tiếp → coi là mất cảm biến
#define MQTT_LOST_HEATER_OFF_MS 60000
#define TARGET_MIN_C 30.0f
#define TARGET_MAX_C 80.0f
// Tự ngắt ở nhiệt độ đặt: tắt PTC rồi nước còn nóng thêm (nhiệt còn trong PTC, đầu dò đọc trễ) một đoạn
// xấp xỉ "tốc độ tăng × quán tính". Vì vậy ngắt SỚM hơn đúng đoạn đó để đỉnh nhiệt độ không vượt mốc.
// Quán tính tự học lại sau mỗi lần ngắt và lưu vào flash.
#define TARGET_COAST_DEFAULT_S 90.0f
#define TARGET_COAST_MIN_S 10.0f
#define TARGET_COAST_MAX_S 300.0f
#define TARGET_LEAD_MIN_C 0.3f        // luôn ngắt sớm ít nhất 0,3 °C
#define TARGET_LEAD_MAX_C 3.0f        // và không sớm quá 3 °C
#define TREND_STEP_MS 5000            // đo tốc độ tăng nhiệt trên 12 bước × 5 s = 1 phút
#define TREND_POINTS 13
#define LEARN_MIN_SLOPE 0.0017f       // °C/s (0,1 °C/phút): chậm hơn thì không học quán tính
#define LEARN_QUIET_MS 90000          // 90 s không lập đỉnh mới → nước hết nóng thêm
#define LEARN_MAX_MS 600000
// Đối chiếu dòng INA219 với trạng thái relay (INA219 nằm trên đường cấp cho PTC).
#define RELAY_CHECK_DELAY_MS 1500  // chờ tiếp điểm đóng/nhả và số đo ổn định
#define RELAY_OFF_MAX_A 0.10f      // PTC TẮT mà dòng > 0,1 A → relay không nhả / dính / đấu NC
#define RELAY_ON_MIN_A 0.05f       // PTC BẬT mà dòng < 50 mA → relay không đóng / hở PTC

// ------------------------------- BÌNH CHỨA ----------------------------------
// Mặc định khi chưa hiệu chuẩn: bình 1,5 L, Ø 9 cm. Hiệu chuẩn trên web (lệnh cal_empty khi bình
// rỗng, cal_full khi đã đổ đúng 1,5 L) thì giá trị đo thật được lưu vào flash.
#define SENSOR_TO_BOTTOM_CM 30.0f  // mặt cảm biến siêu âm → đáy bình khi bình rỗng
#define TANK_HEIGHT_CM 23.6f       // chiều cao cột nước ứng với 100 %
#define MIN_TANK_HEIGHT_CM 2.0f
#define LEVEL_PUBLISH_DELTA_PCT 0.5f  // mực nước đổi >= 0,5 % → gửi ngay, web thấy nước dâng
#define LEVEL_PUBLISH_MIN_MS 500      // nhưng không quá 2 bản tin/giây
#define SOUND_SPEED_CM_PER_US 0.0343f  // ~20 °C

// ------------------------------- NHẬT KÝ ------------------------------------
// Serial của ESP32 có khoá nội bộ nên gọi từ 2 task vẫn an toàn.
// Log luôn ra UART0 = cổng "UART/COM" của board (chip USB-serial), kể cả khi Tools -> "USB CDC On Boot"
// đang Enabled (lúc đó Serial là cổng USB gốc của chip, cắm cổng UART/COM sẽ không thấy gì).
#if ARDUINO_USB_CDC_ON_BOOT
#define LOG_PORT Serial0
#else
#define LOG_PORT Serial
#endif
#define LOGI(tag, fmt, ...) LOG_PORT.printf("[%8lu][%s] " fmt "\n", (unsigned long)millis(), tag, ##__VA_ARGS__)

// ============================================================================
//  KIỂU DỮ LIỆU DÙNG CHUNG GIỮA 2 TASK
// ============================================================================
struct Telemetry {
  uint32_t seq;
  float voltageV, currentA, powerW;
  float temperatureC, levelPct, distanceCm;
  float levelCm, tankCm, emptyCm;
  float targetC;
  bool heaterOn, heaterEnabled;
  char error[20];   // "" = không lỗi
  char safety[20];  // lý do lần tắt an toàn gần nhất, "" = không có
  bool hasAck, ackOk;
  char ackId[33];
  char ackReason[24];
};

struct RawCommand {
  uint16_t len;
  char json[MAX_COMMAND_LEN + 1];
};

static QueueHandle_t telemetryQueue = nullptr;
static QueueHandle_t commandQueue = nullptr;

// Trạng thái mạng: task mạng ghi, loop() đọc.
static std::atomic<bool> g_wifiUp{false};
// Wi-Fi cài đặt (wifi_setup.h): tên/mật khẩu ghi một lần trong setup(), màn TFT đọc để hiển thị.
static std::atomic<bool> g_portalActive{false};
static std::atomic<bool> g_portalRequest{false};  // loop() phát hiện giữ BOOT → task mạng mở trang
// Lệnh Wi-Fi từ web/app: loop() đặt, task mạng xử lý. 1 = quét lại danh sách, 2 = chuyển sang mạng g_wifiTarget.
static std::atomic<uint8_t> g_wifiCmd{0};
static char g_wifiTarget[33] = "";
static char portalSsid[24] = "";
static char portalPass[16] = "";
static std::atomic<bool> g_mqttUp{false};
static std::atomic<uint32_t> g_mqttLastUpMs{0};
static std::atomic<int32_t> g_rssi{0};

// Lý do khởi động lần này + công suất phát Wi-Fi (task mạng đặt lại sau mỗi WiFi.begin).
static const char *resetReasonText = "";
static bool bootBrownout = false;
static wifi_power_t wifiTxPower = WIFI_TX_POWER_NORMAL;

// ============================================================================
//  PHẦN CỨNG (chỉ loop() trên core 1 truy cập)
// ============================================================================
static Adafruit_INA219 ina219(INA219_ADDR);
static OneWire oneWire(PIN_DS18B20);
static DallasTemperature ds18b20(&oneWire);

// --- INA219 ---
static bool inaOk = false;
static uint32_t inaLastReadMs = 0, inaLastRetryMs = 0;
static float voltageV = NAN, currentA = NAN, powerW = NAN;  // giá trị mới nhất (màn TFT)
static double sumV = 0, sumI = 0, sumP = 0;                 // cộng dồn để lấy trung bình mỗi bản tin
static uint16_t sumCount = 0;

// --- DS18B20 ---
static DeviceAddress dsAddr;
static bool dsFound = false, dsConverting = false;
static uint32_t dsConvStartMs = 0, dsLastRetryMs = 0;
static float temperatureC = NAN;
static uint8_t tempFailCount = TEMP_FAULT_READS;  // coi như lỗi cho tới lần đọc hợp lệ đầu tiên
// Nhiệt độ dùng để tự ngắt: trung vị 5 lần đọc, một số đọc nhảy bậy không làm ngắt nhầm.
static float tempRecent[5];
static uint8_t tempRecentCount = 0, tempRecentPos = 0;
static float ctrlTempC = NAN;
static float trend[TREND_POINTS];  // ctrlTempC mỗi 5 s, cũ → mới
static uint8_t trendCount = 0;
static uint32_t trendAtMs = 0;
static float tempSlope = 0;        // tốc độ tăng nhiệt, °C/s

// --- RCWL-9610A (đo độ rộng xung ECHO bằng ngắt) ---
static volatile uint32_t echoRiseUs = 0, echoWidthUs = 0;
static volatile bool echoReady = false;
static bool usWaiting = false;
static uint32_t usPingStartUs = 0, usLastPingMs = 0;
static float usSamples[3];
static uint8_t usSampleCount = 0;
static float distanceCm = NAN, levelPct = NAN, levelCm = NAN;
static float sensorToBottomCm = SENSOR_TO_BOTTOM_CM, tankHeightCm = TANK_HEIGHT_CM;
static float lastSentLevelPct = NAN;
static Preferences tankPrefs;
static bool usLost = false;        // đã báo mất sóng (số đo đang là NAN)
static uint32_t usLastGoodMs = 0;  // lần cuối đo được
// Đếm trong mỗi chu kỳ STAT (10 s) để chẩn đoán vì sao mất sóng; in kèm dòng STAT.
static uint16_t usStatPing = 0, usStatOk = 0, usStatNoRise = 0, usStatNoEcho = 0, usStatStuck = 0, usStatBad = 0;

// --- Màn TFT ---
static bool tftOk = false;
static uint8_t tftScreen = 0;  // 0 bảng số liệu, 1 đang mở WiFi, 2 hướng dẫn cài WiFi
static uint32_t lastDisplayMs = 0;

// --- PTC & điều khiển ---
static bool heaterOn = false;       // trạng thái chân ra thực tế
static bool heaterEnabled = false;  // người dùng muốn bật (lệnh "on")
static float targetC = NAN;         // nhiệt độ tự ngắt (NAN = không đặt)
static char safetyReason[20] = "";
static float coastS = TARGET_COAST_DEFAULT_S;  // quán tính nhiệt đã học, giây
static bool learning = false;                  // đang theo dõi đỉnh sau khi tự ngắt
static uint32_t cutAtMs = 0, peakAtMs = 0;
static float cutTempC = NAN, cutSlope = 0, peakTempC = NAN;
static uint32_t heaterChangedMs = 0;
// Relay đổi trạng thái → khởi tạo lại màn nhiều lần: lúc TẮT PTC, ngắt dòng DC 1–3 A tạo nhiễu
// kéo dài/đến trễ, một lần ở 0,4 s không đủ (màn trắng tới lần BẬT kế tiếp).
static const uint16_t TFT_RECOVER_AT_MS[] = {400, 1500, 3000};  // tính từ lúc relay đổi trạng thái
#define TFT_RECOVER_STEPS (sizeof(TFT_RECOVER_AT_MS) / sizeof(TFT_RECOVER_AT_MS[0]))
static uint8_t tftRecoverStep = TFT_RECOVER_STEPS;  // == STEPS: không có lần khởi tạo lại nào đang chờ
static char relayFault[20] = "";    // "relay_stuck" | "no_current" | ""

// --- Publish ---
static uint32_t lastPublishMs = 0, lastSentMs = 0, publishSeq = 0, lastStatusLogMs = 0;
static bool publishNow = false;
static bool pendingAck = false, pendingAckOk = false;
static char pendingAckId[33] = "";
static char pendingAckReason[24] = "";

// ============================================================================
//  TIỆN ÍCH
// ============================================================================
static inline bool isValidNumber(float v) { return !isnan(v) && !isinf(v); }

static uint32_t nextBackoff(uint32_t current, uint32_t minMs) {
  if (current < minMs) return minMs;
  return current >= BACKOFF_MAX_MS / 2 ? BACKOFF_MAX_MS : current * 2;
}

static void copyText(char *dst, size_t size, const char *src) {
  strncpy(dst, src ? src : "", size - 1);
  dst[size - 1] = '\0';
}

// Giờ Unix (ms) theo NTP. gettimeofday an toàn khi gọi từ cả 2 task.
static const char *resetText(esp_reset_reason_t r) {
  switch (r) {
    case ESP_RST_POWERON: return "poweron";
    case ESP_RST_EXT: return "ext";
    case ESP_RST_SW: return "software";
    case ESP_RST_PANIC: return "panic";
    case ESP_RST_INT_WDT: return "int_wdt";
    case ESP_RST_TASK_WDT: return "task_wdt";
    case ESP_RST_WDT: return "wdt";
    case ESP_RST_DEEPSLEEP: return "deepsleep";
    case ESP_RST_BROWNOUT: return "brownout";
    case ESP_RST_SDIO: return "sdio";
    default: return "unknown";
  }
}

static int64_t epochMs() {
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  return (int64_t)tv.tv_sec * 1000 + tv.tv_usec / 1000;
}

// ============================================================================
//  ĐIỀU KHIỂN PTC
// ============================================================================
// Đặt chân ra PTC. Khi trạng thái THỰC SỰ đổi → publish ngay để web thấy phản hồi.
void applyHeater(bool on) {
  if (on == heaterOn) return;
  digitalWrite(PIN_HEATER, (on == (HEATER_ACTIVE_HIGH == 1)) ? HIGH : LOW);
  heaterOn = on;
  heaterChangedMs = millis();
  tftRecoverStep = 0;
  relayFault[0] = '\0';  // kiểm tra lại sau RELAY_CHECK_DELAY_MS
  LOGI("PTC", "%s", on ? "BAT" : "TAT");
  publishNow = true;
}

// Relay có làm đúng lệnh không: so dòng thật qua PTC với trạng thái chân ra.
static void checkRelay(uint32_t now) {
  if (now - heaterChangedMs < RELAY_CHECK_DELAY_MS) return;
  const char *fault = "";
  if (inaOk && isValidNumber(currentA)) {
    if (!heaterOn && currentA > RELAY_OFF_MAX_A) fault = "relay_stuck";
    else if (heaterOn && currentA < RELAY_ON_MIN_A) fault = "no_current";
  }
  if (strcmp(fault, relayFault) == 0) return;
  copyText(relayFault, sizeof(relayFault), fault);
  if (strcmp(fault, "relay_stuck") == 0) {
    LOGI("RELAY", "PTC TAT nhung van co dong %.2f A: relay khong nha (VCC 5V + IN 3.3V), tiep diem dinh, hoac PTC dau vao NC", currentA);
  } else if (strcmp(fault, "no_current") == 0) {
    LOGI("RELAY", "PTC BAT nhung dong chi %.3f A: relay khong dong, PTC ho mach, hoac INA219 khong nam tren duong PTC", currentA);
  } else {
    LOGI("RELAY", "Dong dien khop trang thai PTC");
  }
  publishNow = true;
}

// Tắt khẩn cấp: bỏ ý định bật của người dùng, ghi lý do để báo lên web/màn TFT.
static void safetyShutdown(const char *reason) {
  if (!heaterEnabled && !heaterOn && strcmp(safetyReason, reason) == 0) return;
  heaterEnabled = false;
  copyText(safetyReason, sizeof(safetyReason), reason);
  LOGI("SAFETY", "Tat PTC: %s", reason);
  applyHeater(false);
  publishNow = true;
}

static bool tempFault() { return tempFailCount >= TEMP_FAULT_READS; }

// Kiểm tra an toàn mỗi vòng loop, độc lập hoàn toàn với mạng.
static void enforceSafety(uint32_t now) {
  if (isValidNumber(temperatureC) && temperatureC >= TEMP_CUTOFF_C) {
    if (heaterEnabled || heaterOn) safetyShutdown("over_temp");
  }
  if (tempFault() && (heaterEnabled || heaterOn)) safetyShutdown("temp_sensor");
  // Đọc millis() SAU mốc của task mạng và so sánh có dấu: tránh tràn số khi task mạng
  // vừa ghi mốc mới hơn biến `now` của vòng loop này.
  const uint32_t lastUp = g_mqttLastUpMs.load();
  if (!g_mqttUp.load() && (int32_t)(millis() - lastUp) > MQTT_LOST_HEATER_OFF_MS && (heaterEnabled || heaterOn)) {
    safetyShutdown("mqtt_lost");
  }
}

// Phải ngắt sớm bao nhiêu độ để nước không nóng quá mốc.
static float targetLeadC() {
  return constrain(fmaxf(tempSlope, 0.0f) * coastS, TARGET_LEAD_MIN_C, TARGET_LEAD_MAX_C);
}

static bool targetReached() {
  return isValidNumber(targetC) && isValidNumber(ctrlTempC) && ctrlTempC >= targetC - targetLeadC();
}

// Quyết định chân ra từ ý định người dùng + nhiệt độ đặt. Tới mốc thì ngắt HẲN, không tự đốt lại:
// muốn đun tiếp phải bấm Bật PTC (mỗi lần đốt lại là một lần đo mới trên web, sẽ xoá mốc T0).
static void controlHeater() {
  if (!heaterEnabled || tempFault()) {
    applyHeater(false);
    return;
  }
  if (targetReached()) {
    LOGI("PTC", "Tu ngat o %.2f C (dat %.1f C, tang %.2f C/phut, ngat som %.2f C)", ctrlTempC, targetC, tempSlope * 60.0f, targetLeadC());
    learning = heaterOn && tempSlope >= LEARN_MIN_SLOPE;
    cutTempC = peakTempC = ctrlTempC;
    cutSlope = tempSlope;
    cutAtMs = peakAtMs = millis();
    heaterEnabled = false;
    copyText(safetyReason, sizeof(safetyReason), "target");
    applyHeater(false);
    publishNow = true;
    return;
  }
  applyHeater(true);
}

// Sau khi tự ngắt: xem nước còn nóng thêm bao nhiêu để lần sau ngắt cho đúng.
static void serviceTargetLearning(uint32_t now) {
  if (!learning) return;
  if (heaterOn || tempFault()) {  // đun lại giữa chừng hoặc mất cảm biến: bỏ lần học này
    learning = false;
    return;
  }
  if (ctrlTempC > peakTempC) {
    peakTempC = ctrlTempC;
    peakAtMs = now;
  }
  if (now - peakAtMs < LEARN_QUIET_MS && now - cutAtMs < LEARN_MAX_MS) return;
  learning = false;
  const float measured = (peakTempC - cutTempC) / cutSlope;
  // Nóng thêm nhiều hơn dự tính: tăng ngay (kẻo lần sau lại vượt). Ít hơn: giảm từ từ.
  const float next = measured > coastS ? measured * 1.1f : coastS * 0.7f + measured * 0.3f;
  coastS = constrain(next, TARGET_COAST_MIN_S, TARGET_COAST_MAX_S);
  tankPrefs.putFloat("coast", coastS);
  LOGI("PTC", "Sau khi ngat nuoc nong them %.2f C, dinh %.2f C; quan tinh moi %.0f s", peakTempC - cutTempC, peakTempC, coastS);
}

// ============================================================================
//  CẢM BIẾN
// ============================================================================
static bool i2cPresent(uint8_t addr) {
  Wire.beginTransmission(addr);
  return Wire.endTransmission() == 0;
}

// INA219: hiệu chuẩn setCalibration_32V_2A() của Adafruit cho shunt 0,1 Ω (R100):
//   dải bus 32 V, PGA ÷8 (±320 mV), Current_LSB = 0,1 mA, Power_LSB = 2 mW,
//   đo tới ±3,2 A. PTC lạnh có dòng khởi động lớn: nếu vượt 3,2 A phải đổi shunt.
static bool initIna219() {
  if (!i2cPresent(INA219_ADDR) || !ina219.begin(&Wire)) return false;
  ina219.setCalibration_32V_2A();
  return true;
}

static void serviceIna219(uint32_t now) {
  if (!inaOk) {
    if (now - inaLastRetryMs < SENSOR_RETRY_MS) return;
    inaLastRetryMs = now;
    inaOk = initIna219();
    LOGI("INA219", "%s", inaOk ? "Da ket noi" : "Khong tim thay (0x40), thu lai sau 5 s");
    return;
  }
  if (now - inaLastReadMs < INA_READ_INTERVAL_MS) return;
  inaLastReadMs = now;

  const float v = ina219.getBusVoltage_V();
  const float i = ina219.getCurrent_mA() / 1000.0f;
  const float p = ina219.getPower_mW() / 1000.0f;
  if (!ina219.success()) {
    inaOk = false;
    inaLastRetryMs = now;
    voltageV = currentA = powerW = NAN;
    LOGI("INA219", "Mat ket noi I2C");
    return;
  }
  voltageV = v;
  currentA = i;
  powerW = p;
  sumV += v;
  sumI += i;
  sumP += p;
  sumCount++;
}

// Cập nhật nhiệt độ trung vị và tốc độ tăng (hồi quy đường thẳng trên 1 phút gần nhất).
static void pushTemperature(float c, uint32_t now) {
  tempRecent[tempRecentPos] = c;
  tempRecentPos = (tempRecentPos + 1) % 5;
  if (tempRecentCount < 5) tempRecentCount++;
  float s[5];
  for (uint8_t k = 0; k < tempRecentCount; k++) {
    uint8_t j = k;
    while (j > 0 && s[j - 1] > tempRecent[k]) {
      s[j] = s[j - 1];
      j--;
    }
    s[j] = tempRecent[k];
  }
  ctrlTempC = s[tempRecentCount / 2];

  if (trendCount > 0 && now - trendAtMs < TREND_STEP_MS) return;
  trendAtMs = now;
  if (trendCount == TREND_POINTS) memmove(trend, trend + 1, sizeof(float) * (TREND_POINTS - 1));
  else trendCount++;
  trend[trendCount - 1] = ctrlTempC;
  if (trendCount < 4) {
    tempSlope = 0;
    return;
  }
  const float mid = (trendCount - 1) / 2.0f;
  float num = 0, den = 0;
  for (uint8_t k = 0; k < trendCount; k++) {
    num += (k - mid) * trend[k];
    den += (k - mid) * (k - mid);
  }
  tempSlope = num / den / (TREND_STEP_MS / 1000.0f);
}

static void resetTemperature() {
  tempRecentCount = tempRecentPos = trendCount = 0;
  ctrlTempC = NAN;
  tempSlope = 0;
}

// DS18B20 chạy bất đồng bộ: gửi lệnh chuyển đổi, 800 ms sau mới đọc.
static void serviceDs18b20(uint32_t now) {
  if (!dsFound) {
    if (now - dsLastRetryMs < SENSOR_RETRY_MS && dsLastRetryMs != 0) return;
    dsLastRetryMs = now;
    ds18b20.begin();
    dsFound = ds18b20.getAddress(dsAddr, 0);
    if (dsFound) {
      ds18b20.setResolution(dsAddr, 12);
      ds18b20.setWaitForConversion(false);
      dsConverting = false;
      LOGI("DS18B20", "Da tim thay cam bien");
    } else {
      temperatureC = NAN;
      tempFailCount = TEMP_FAULT_READS;
      // Tự chẩn đoán thay đồng hồ đo: mức DQ lúc nghỉ (trở kéo lên) + cảm biến có đáp xung presence không.
      pinMode(PIN_DS18B20, INPUT);
      delayMicroseconds(50);
      const int idle = digitalRead(PIN_DS18B20);
      const uint8_t presence = oneWire.reset();
      if (!idle) {
        LOGI("DS18B20", "Khong tim thay: DQ (GPIO7) dang o muc THAP -> thieu tro 4.7k len 3V3, DQ cham GND, "
                        "dau do tham nuoc/hong, hoac dau nham day");
      } else if (!presence) {
        LOGI("DS18B20", "Khong tim thay: DQ muc cao (tro keo OK) nhung cam bien khong tra loi -> kiem tra day do "
                        "(VDD 3V3), day den (GND), day vang dung GPIO7; con loi thi dau do hong");
      } else {
        LOGI("DS18B20", "Co cam bien tra loi nhung doc dia chi loi (CRC) -> day dai/nhieu, tro keo yeu, tach day xa PTC");
      }
    }
    return;
  }

  if (!dsConverting) {
    ds18b20.requestTemperaturesByAddress(dsAddr);
    dsConvStartMs = now;
    dsConverting = true;
    return;
  }
  if (now - dsConvStartMs < DS18B20_CONVERSION_MS) return;
  dsConverting = false;

  const float c = ds18b20.getTempC(dsAddr);
  // -127 = mất kết nối; 85,0 đúng tuyệt đối thường là giá trị reset khi mất nguồn,
  // chỉ chấp nhận nếu gần với lần đọc trước.
  bool valid = c != DEVICE_DISCONNECTED_C && c > -55.0f && c < 125.0f;
  if (valid && c == 85.0f && !(isValidNumber(temperatureC) && fabsf(temperatureC - 85.0f) < 3.0f)) valid = false;

  if (valid) {
    temperatureC = c;
    tempFailCount = 0;
    pushTemperature(c, now);
    return;
  }
  temperatureC = NAN;  // không gửi giá trị rác
  if (tempFailCount < 255) tempFailCount++;
  LOGI("DS18B20", "Doc loi (%.2f), lan %u", c, tempFailCount);
  if (tempFailCount >= TEMP_FAULT_READS) {
    dsFound = false;  // dò lại cảm biến
    resetTemperature();
  }
}

void IRAM_ATTR onEchoChange() {
  const uint32_t t = micros();
  if (digitalRead(PIN_US_ECHO)) {
    echoRiseUs = t;
  } else if (echoRiseUs != 0) {
    echoWidthUs = t - echoRiseUs;
    echoReady = true;
  }
}

static float median3(float a, float b, float c) {
  return fmaxf(fminf(a, b), fminf(fmaxf(a, b), c));
}

// Đoán nguyên nhân mất sóng từ số đếm của chu kỳ hiện tại (lỗi nào nhiều nhất).
static const char *usDiagnosis() {
  const uint16_t worst = max(max(usStatNoRise, usStatNoEcho), max(usStatStuck, usStatBad));
  if (worst == 0) return "chua du so lieu";
  if (worst == usStatNoRise)
    return "ECHO khong len muc cao (loi dien): do VCC-GND tai RCWL-9610A phai ~3,3V, GND chung GND ESP32, "
           "TRIG vao GPIO13, ECHO noi thang GPIO12 (khong lap nguoc)";
  if (worst == usStatStuck) return "ECHO ket muc cao: rut nguon RCWL-9610A roi cam lai, con loi thi thay cam bien";
  if (worst == usStatNoEcho)
    return "Co xung ECHO nhung khong co tieng vong: huong cam bien thang xuong mat nuoc, cach >= 3 cm, khong bi che";
  return "Tieng vong qua gan (< 2 cm) hoac nhieu: nang cam bien len, tach xa day nguon";
}

// Kết thúc 1 lượt 3 lần đo: lấy trung vị (cần >= 2 mẫu hợp lệ, hoặc 1 mẫu sát số cũ).
// Mất tiếng vọng thoáng qua thì giữ số cũ; quá US_LOST_HOLD_MS mới báo mất sóng.
static void finishUltrasonicRound() {
  float valid[3];
  uint8_t n = 0;
  for (uint8_t k = 0; k < 3; k++) if (isValidNumber(usSamples[k])) valid[n++] = usSamples[k];
  usSampleCount = 0;

  const uint32_t nowMs = millis();
  float d = NAN;
  if (n == 3) d = median3(valid[0], valid[1], valid[2]);
  else if (n == 2) d = (valid[0] + valid[1]) / 2.0f;
  else if (n == 1 && isValidNumber(distanceCm) && fabsf(valid[0] - distanceCm) <= US_JUMP_MAX_CM) d = valid[0];

  if (!isValidNumber(d)) {
    if (!usLost && nowMs - usLastGoodMs >= US_LOST_HOLD_MS) {
      usLost = true;
      distanceCm = levelPct = levelCm = NAN;
      LOGI("RCWL9610", "Mat song: %s", usDiagnosis());
    }
    return;
  }
  if (usLost) LOGI("RCWL9610", "Do lai duoc: d=%.1fcm", d);
  usLost = false;
  usLastGoodMs = nowMs;
  distanceCm = d;
  levelCm = constrain(sensorToBottomCm - distanceCm, 0.0f, sensorToBottomCm);
  levelPct = constrain(levelCm / tankHeightCm * 100.0f, 0.0f, 100.0f);
  // Đang đổ/rút nước: gửi ngay thay vì đợi nhịp 2 s.
  const uint32_t now = millis();
  if ((!isValidNumber(lastSentLevelPct) || fabsf(levelPct - lastSentLevelPct) >= LEVEL_PUBLISH_DELTA_PCT) &&
      now - lastSentMs >= LEVEL_PUBLISH_MIN_MS) {
    publishNow = true;
  }
}

static void serviceUltrasonic(uint32_t now) {
  if (usWaiting) {
    float sample = NAN;
    bool done = false;
    if (echoReady) {
      const uint32_t width = echoWidthUs;
      if (width >= 116 && width <= US_ECHO_TIMEOUT_US) {
        sample = width * SOUND_SPEED_CM_PER_US / 2.0f;  // >= 2 cm
        usStatOk++;
      } else {
        usStatBad++;
      }
      done = true;
    } else if (micros() - usPingStartUs > US_ECHO_TIMEOUT_US + 2000) {
      // Timeout. ECHO có lên mà không xuống: không có tiếng vọng. ECHO không hề lên: lỗi dây/nguồn.
      if (echoRiseUs != 0) usStatNoEcho++;
      else usStatNoRise++;
      done = true;
    }
    if (!done) return;
    usWaiting = false;
    usSamples[usSampleCount++] = sample;
    if (usSampleCount >= 3) finishUltrasonicRound();
    return;
  }
  if (now - usLastPingMs < US_PING_INTERVAL_MS) return;
  usLastPingMs = now;
  usStatPing++;
  if (digitalRead(PIN_US_ECHO)) {
    // ECHO còn ở mức cao từ lần trước: cảm biến sẽ bỏ qua TRIG, tính là 1 mẫu hỏng rồi chờ lần sau.
    // Cao chưa lâu: module đang chờ tiếng vọng không về. Cao quá US_ECHO_STUCK_US: ECHO bị kẹt.
    const uint32_t rise = echoRiseUs;
    if (rise != 0 && micros() - rise < US_ECHO_STUCK_US) usStatNoEcho++;
    else usStatStuck++;
    usSamples[usSampleCount++] = NAN;
    if (usSampleCount >= 3) finishUltrasonicRound();
    return;
  }
  echoReady = false;
  echoRiseUs = 0;
  digitalWrite(PIN_US_TRIG, HIGH);
  delayMicroseconds(20);
  digitalWrite(PIN_US_TRIG, LOW);
  usPingStartUs = micros();
  usWaiting = true;
}

// Gọi mỗi vòng loop; mỗi cảm biến tự quản lý chu kỳ, không có delay dài.
void readSensors() {
  const uint32_t now = millis();
  serviceIna219(now);
  serviceDs18b20(now);
  serviceUltrasonic(now);
}

// ============================================================================
//  MÀN TFT — mỗi khối vẽ vào bộ đệm rồi đẩy 1 lần → không nháy (xem tft_ui.h)
// ============================================================================
static const char *currentError();

// Mã lỗi nội bộ → câu ngắn không dấu (font của màn không có dấu tiếng Việt).
static const char *errorText(const char *code) {
  if (!code[0]) return "";
  if (strcmp(code, "over_temp") == 0) return "Qua nhiet, da tat PTC";
  if (strcmp(code, "relay_stuck") == 0) return "Relay bi dinh";
  if (strcmp(code, "no_current") == 0) return "Bat PTC nhung khong co dong";
  if (strcmp(code, "temp_sensor") == 0) return "Mat DS18B20 (GPIO7)";
  if (strcmp(code, "ina219") == 0) return "Mat INA219";
  if (strcmp(code, "level_sensor") == 0) return "RCWL-9610A mat song";
  return code;
}

void updateDisplay() {
  if (!tftOk) return;

  // Vừa giữ BOOT, task mạng chưa kịp mở (có thể đang bận kết nối MQTT vài giây).
  if (g_portalRequest.load() && !g_portalActive.load()) {
    if (tftScreen != 1) {
      tftScreen = 1;
      tftUiMessage("CAI WIFI", "Dang mo WiFi cai dat", "Vui long cho...", "", "");
    }
    return;
  }
  // Đang mở Wi-Fi cài đặt: hướng dẫn cho điện thoại thay cho bảng số liệu.
  if (g_portalActive.load()) {
    if (tftScreen != 2) {
      tftScreen = 2;
      char l1[40], l2[40];
      snprintf(l1, sizeof(l1), "WiFi: %s", portalSsid);
      snprintf(l2, sizeof(l2), "MK: %s", portalPass);
      tftUiMessage("CAI WIFI BANG DIEN THOAI", l1, l2, "Mo: 192.168.4.1", "Ket noi WiFi tren roi mo dia chi bang trinh duyet");
    }
    return;
  }
  if (tftScreen != 0) {
    tftScreen = 0;
    tftui::tft.fillScreen(tftui::C_BG);  // xoá màn hướng dẫn, các khối sẽ vẽ đè lại
  }

  TftData d;
  d.tempC = isValidNumber(temperatureC) ? temperatureC : NAN;
  d.targetC = targetC;
  d.voltV = voltageV;
  d.currentA = currentA;
  d.powerW = powerW;
  d.levelPct = levelPct;
  d.levelCm = levelCm;
  d.distanceCm = distanceCm;
  d.volumeMl = isValidNumber(levelPct) ? levelPct / 100.0f * 1500.0f : NAN;  // bình 1,5 L ứng với 100 %
  d.hasHeater = true;
  d.heaterOn = heaterOn;
  d.heaterEnabled = heaterEnabled;
  d.wifiOk = g_wifiUp.load();
  d.cloudOk = g_mqttUp.load();
  d.cloudLabel = "MQTT";
  d.rssi = g_rssi.load();
  d.inaOk = inaOk;
  d.dsOk = !tempFault();
  d.usOk = isValidNumber(levelPct);
  const char *err = currentError();
  // Vừa khởi động lại vì sụt nguồn: báo trên màn (chỉ nhường chỗ cho lỗi an toàn/cảm biến chính).
  if (bootBrownout && millis() < BOOT_NOTE_SHOW_MS && (!err[0] || strcmp(err, "level_sensor") == 0)) {
    d.error = "Sut nguon, ESP khoi dong lai";
  } else {
    d.error = errorText(err);
  }
  // Giờ Việt Nam (UTC+7) khi NTP đã đồng bộ.
  static char clock[8];
  const time_t t = time(nullptr);
  if (t > 1700000000) {
    const time_t vn = t + 7 * 3600;
    struct tm tmv;
    gmtime_r(&vn, &tmv);
    snprintf(clock, sizeof(clock), "%02d:%02d", tmv.tm_hour, tmv.tm_min);
  } else {
    snprintf(clock, sizeof(clock), "--:--");
  }
  d.clockText = clock;
  tftUiDraw(d);
}

// Bật PTC theo yêu cầu (lệnh MQTT hoặc giữ tay trên màn). Trả nullptr nếu bật được,
// ngược lại là mã lý do từ chối ("temp_sensor", "too_hot", "at_target") dùng làm ack.
static const char *enableHeater(const char *tag) {
  if (tempFault()) {
    LOGI(tag, "Tu choi bat: chua doc duoc DS18B20");
    return "temp_sensor";
  }
  if (temperatureC >= TEMP_RESUME_MAX_C) {
    LOGI(tag, "Tu choi bat: nuoc %.1f C >= %.0f C", temperatureC, TEMP_RESUME_MAX_C);
    return "too_hot";
  }
  if (targetReached()) {
    LOGI(tag, "Tu choi bat: nuoc %.1f C da toi moc dat %.1f C", temperatureC, targetC);
    return "at_target";
  }
  heaterEnabled = true;
  safetyReason[0] = '\0';
  LOGI(tag, "Bat PTC");
  return nullptr;
}

// ------------------------------- CẢM ỨNG -------------------------------------
//  Chỉ chạy khi tft_ui.h đặt TFT_TOUCH 1 (mặc định tắt: bật/tắt PTC trên web/app).
//  Chạm vào số liệu  : đổi trang (bảng chính ↔ nhiệt lượng + kết nối), 20 s tự quay về.
//  Chạm viên PTC     : nhắc "Giu 1 giay..." (chạm nhầm không bật được dây đốt).
//  Giữ viên PTC 1 s  : bật/tắt PTC, qua đúng các kiểm tra an toàn như lệnh "on" từ web.
#define TOUCH_PAGE_HOLD_MS 20000
static uint32_t touchPageMs = 0;

void serviceTouch(uint32_t now) {
#if !TFT_TOUCH
  (void)now;
  return;
#endif
  if (!tftOk) return;
  const TftTouch t = tftUiTouchPoll();
  if (tftUiPage() != 0 && now - touchPageMs >= TOUCH_PAGE_HOLD_MS) {
    tftUiSetPage(0);
    lastDisplayMs = now - DISPLAY_INTERVAL_MS;
  }
  if (t.ev == TOUCH_NONE || tftScreen != 0) return;  // đang hiện màn cài WiFi: bỏ qua chạm

  if (tftUiHitPtc(t.x, t.y)) {
    if (t.ev == TOUCH_TAP) {
      tftUiNotice(heaterEnabled ? "Giu 1 giay de TAT PTC" : "Giu 1 giay de BAT PTC", 1800);
    } else if (heaterEnabled) {
      heaterEnabled = false;
      LOGI("TOUCH", "Tat PTC");
      tftUiNotice("Da TAT PTC");
    } else {
      const char *why = enableHeater("TOUCH");
      tftUiNotice(why == nullptr ? "Da BAT PTC" : strcmp(why, "too_hot") == 0 ? "Khong bat: nuoc qua nong" : strcmp(why, "at_target") == 0 ? "Khong bat: da toi moc dat" : "Khong bat: mat DS18B20", 2500);
    }
    if (t.ev == TOUCH_LONG) {
      controlHeater();
      publishNow = true;  // web thấy trạng thái mới ngay
    }
  } else if (t.ev == TOUCH_TAP) {
    tftUiSetPage(tftUiPage() + 1);
    touchPageMs = now;
  }
  lastDisplayMs = now - DISPLAY_INTERVAL_MS;  // vẽ lại ngay để thấy phản hồi
}

// ============================================================================
//  LỆNH TỪ binh_nuoc/control
// ============================================================================
static void setAck(const char *id, bool ok, const char *reason) {
  if (!id || !id[0]) return;  // lệnh không kèm id thì không cần ack riêng
  pendingAck = true;
  pendingAckOk = ok;
  copyText(pendingAckId, sizeof(pendingAckId), id);
  copyText(pendingAckReason, sizeof(pendingAckReason), reason ? reason : "");
}

static bool validCommandId(const char *id) {
  const size_t len = strlen(id);
  if (len == 0 || len > 32) return false;
  for (size_t k = 0; k < len; k++) {
    const char c = id[k];
    if (!isalnum((unsigned char)c) && c != '-' && c != '_') return false;
  }
  return true;
}

// Schema: {"cmd":"on"|"off"|"set_target"|"cal_empty"|"cal_full"|"wifi_scan"|"wifi_connect",
//          "value": số|null (set_target) hoặc tên mạng (wifi_connect),
//          "id": chuỗi ≤ 32 ký tự (tuỳ chọn), "ts": giờ Unix ms lúc server gửi (tuỳ chọn)}
void handleCommand(const char *json, size_t len) {
  JsonDocument doc;
  const DeserializationError err = deserializeJson(doc, json, len);
  if (err) {
    LOGI("CMD", "Bo qua: JSON loi (%s)", err.c_str());
    return;
  }
  if (!doc.is<JsonObject>() || !doc["cmd"].is<const char *>()) {
    LOGI("CMD", "Bo qua: thieu truong \"cmd\" kieu chuoi");
    return;
  }
  const char *cmd = doc["cmd"];
  const char *id = "";
  if (!doc["id"].isNull()) {
    if (!doc["id"].is<const char *>() || !validCommandId(doc["id"].as<const char *>())) {
      LOGI("CMD", "Bo qua: \"id\" khong hop le");
      return;
    }
    id = doc["id"];
  }

  if (!doc["ts"].isNull()) {
    if (!doc["ts"].is<int64_t>() && !doc["ts"].is<double>()) {
      LOGI("CMD", "Bo qua: \"ts\" khong phai so");
      return;
    }
    const int64_t ageMs = epochMs() - doc["ts"].as<int64_t>();
    if (ageMs > COMMAND_MAX_AGE_MS || ageMs < -COMMAND_MAX_AGE_MS) {
      LOGI("CMD", "Tu choi lenh \"%s\": qua han %lld ms", cmd, (long long)ageMs);
      setAck(id, false, "expired");
      publishNow = true;
      return;
    }
  }

  if (strcmp(cmd, "on") == 0) {
    const char *why = enableHeater("CMD");
    setAck(id, why == nullptr, why);
  } else if (strcmp(cmd, "off") == 0) {
    heaterEnabled = false;
    LOGI("CMD", "Tat PTC");
    setAck(id, true, nullptr);
  } else if (strcmp(cmd, "set_target") == 0) {
    JsonVariantConst value = doc["value"];
    if (value.isNull()) {
      targetC = NAN;
      tankPrefs.remove("target");
      LOGI("CMD", "Bo nhiet do tu ngat");
      setAck(id, true, nullptr);
    } else if ((value.is<float>() || value.is<int>()) && value.as<float>() >= TARGET_MIN_C && value.as<float>() <= TARGET_MAX_C) {
      targetC = value.as<float>();
      tankPrefs.putFloat("target", targetC);  // nhớ qua lần khởi động lại, kẻo bật lại thì đun không có mốc
      LOGI("CMD", "Tu ngat o %.1f C", targetC);
      setAck(id, true, nullptr);
    } else {
      LOGI("CMD", "Tu choi set_target: value phai trong [%.0f, %.0f]", TARGET_MIN_C, TARGET_MAX_C);
      setAck(id, false, "bad_value");
    }
  } else if (strcmp(cmd, "cal_empty") == 0) {
    // Bình rỗng: khoảng cách đo được chính là mặt cảm biến → đáy.
    if (!isValidNumber(distanceCm)) {
      LOGI("CMD", "Tu choi cal_empty: RCWL-9610A chua do duoc");
      setAck(id, false, "no_level");
    } else {
      sensorToBottomCm = distanceCm;
      tankPrefs.putFloat("empty", sensorToBottomCm);
      LOGI("CMD", "Hieu chuan binh rong: cam bien -> day %.1f cm", sensorToBottomCm);
      setAck(id, true, nullptr);
    }
  } else if (strcmp(cmd, "cal_full") == 0) {
    // Đã đổ đúng dung tích bình: chiều cao cột nước lúc này ứng với 100 %.
    const float h = isValidNumber(distanceCm) ? sensorToBottomCm - distanceCm : NAN;
    if (!isValidNumber(h)) {
      LOGI("CMD", "Tu choi cal_full: RCWL-9610A chua do duoc");
      setAck(id, false, "no_level");
    } else if (h < MIN_TANK_HEIGHT_CM) {
      LOGI("CMD", "Tu choi cal_full: cot nuoc chi %.1f cm, hay hieu chuan binh rong truoc", h);
      setAck(id, false, "too_low");
    } else {
      tankHeightCm = h;
      tankPrefs.putFloat("full", tankHeightCm);
      LOGI("CMD", "Hieu chuan day binh: cot nuoc 100%% = %.1f cm", tankHeightCm);
      setAck(id, true, nullptr);
    }
  } else if (strcmp(cmd, "wifi_scan") == 0) {
    g_wifiCmd = 1;
    LOGI("CMD", "Quet lai danh sach Wi-Fi");
    setAck(id, true, nullptr);
  } else if (strcmp(cmd, "wifi_connect") == 0) {
    // Chỉ nhận tên mạng; mật khẩu lấy từ mạng đã lưu/nạp sẵn trên thiết bị, không đi qua Internet.
    const char *ssid = doc["value"].is<const char *>() ? doc["value"].as<const char *>() : "";
    if (!ssid[0] || strlen(ssid) > 32) {
      LOGI("CMD", "Tu choi wifi_connect: ten mang khong hop le");
      setAck(id, false, "bad_value");
    } else {
      copyText(g_wifiTarget, sizeof(g_wifiTarget), ssid);
      g_wifiCmd = 2;
      LOGI("CMD", "Yeu cau chuyen sang Wi-Fi \"%s\"", ssid);
      setAck(id, true, nullptr);
    }
  } else {
    LOGI("CMD", "Bo qua lenh la: \"%s\"", cmd);
    return;
  }

  controlHeater();
  publishNow = true;  // phản hồi ngay, kể cả khi trạng thái PTC không đổi
}

static void processCommands() {
  RawCommand raw;
  while (xQueueReceive(commandQueue, &raw, 0) == pdTRUE) handleCommand(raw.json, raw.len);
}

// ============================================================================
//  PUBLISH (loop() chụp số liệu → task mạng gửi)
// ============================================================================
static const char *currentError() {
  if (isValidNumber(temperatureC) && temperatureC >= TEMP_CUTOFF_C) return "over_temp";
  if (strcmp(relayFault, "relay_stuck") == 0) return relayFault;
  if (tempFault()) return "temp_sensor";
  if (!inaOk) return "ina219";
  if (relayFault[0]) return relayFault;
  if (!isValidNumber(levelPct)) return "level_sensor";
  return "";
}

static float takeAverage(double sum, float latest) {
  return sumCount > 0 ? (float)(sum / sumCount) : latest;
}

void publishData() {
  // Luôn chốt trung bình của chu kỳ này (kể cả khi offline) để bộ cộng dồn không tràn.
  const float avgV = inaOk ? takeAverage(sumV, voltageV) : NAN;
  const float avgI = inaOk ? takeAverage(sumI, currentA) : NAN;
  const float avgP = inaOk ? takeAverage(sumP, powerW) : NAN;
  sumV = sumI = sumP = 0;
  sumCount = 0;
  lastSentMs = millis();
  lastSentLevelPct = levelPct;
  if (!g_mqttUp.load()) {
    pendingAck = false;  // offline: không xếp hàng số liệu cũ, ack cũ cũng bỏ
    return;
  }

  Telemetry t = {};
  t.seq = ++publishSeq;
  t.voltageV = avgV;
  t.currentA = avgI;
  t.powerW = avgP;
  t.temperatureC = temperatureC;
  t.levelPct = levelPct;
  t.levelCm = levelCm;
  t.tankCm = tankHeightCm;
  t.emptyCm = sensorToBottomCm;
  t.distanceCm = distanceCm;
  t.targetC = targetC;
  t.heaterOn = heaterOn;
  t.heaterEnabled = heaterEnabled;
  copyText(t.error, sizeof(t.error), currentError());
  copyText(t.safety, sizeof(t.safety), safetyReason);
  if (pendingAck) {
    t.hasAck = true;
    t.ackOk = pendingAckOk;
    copyText(t.ackId, sizeof(t.ackId), pendingAckId);
    copyText(t.ackReason, sizeof(t.ackReason), pendingAckReason);
    pendingAck = false;
  }

  // Hàng đợi đầy (mạng chậm): bỏ bản cũ nhất, giữ bản mới nhất.
  if (xQueueSend(telemetryQueue, &t, 0) != pdTRUE) {
    Telemetry dropped;
    xQueueReceive(telemetryQueue, &dropped, 0);
    xQueueSend(telemetryQueue, &t, 0);
  }
}

// ============================================================================
//  TASK MẠNG (core 0): Wi-Fi, NTP, MQTT
// ============================================================================
static WiFiClientSecure tlsClient;
static PubSubClient mqtt(tlsClient);
static char clientId[64];

// Wi-Fi: nhớ tối đa 5 mạng, luôn ưu tiên mạng sóng mạnh nhất (kể cả khi đang có mạng), trang cài Wi-Fi bằng điện thoại.
#include "wifi_setup.h"

static uint32_t mqttNextAttemptMs = 0, mqttBackoffMs = 0;
static bool ntpStarted = false, timeSynced = false;
static uint32_t ntpStartMs = 0;

static bool timeIsValid() { return time(nullptr) > 1700000000; }  // sau 11/2023

// NTP bắt buộc trước TLS: chứng chỉ được kiểm tra hạn dùng theo đồng hồ hệ thống.
static void timeMaintain(uint32_t now) {
  if (timeSynced) return;
  if (!ntpStarted || now - ntpStartMs > NTP_RETRY_MS) {
    if (ntpStarted) LOGI("NTP", "Chua dong bo duoc gio, thu lai");
    configTime(0, 0, "pool.ntp.org", "time.google.com", "time.cloudflare.com");
    ntpStarted = true;
    ntpStartMs = now;
  }
  if (timeIsValid()) {
    timeSynced = true;
    LOGI("NTP", "Da dong bo gio (epoch %lld)", (long long)(epochMs() / 1000));
  }
}

static const char *mqttStateText(int state) {
  switch (state) {
    case MQTT_CONNECTION_TIMEOUT: return "timeout";
    case MQTT_CONNECTION_LOST: return "mat ket noi";
    case MQTT_CONNECT_FAILED: return "khong mo duoc socket/TLS";
    case MQTT_DISCONNECTED: return "da ngat";
    case MQTT_CONNECT_BAD_PROTOCOL: return "sai giao thuc";
    case MQTT_CONNECT_BAD_CLIENT_ID: return "clientId bi tu choi";
    case MQTT_CONNECT_UNAVAILABLE: return "broker ban";
    case MQTT_CONNECT_BAD_CREDENTIALS: return "sai user/mat khau";
    case MQTT_CONNECT_UNAUTHORIZED: return "khong co quyen";
    default: return "khong ro";
  }
}

// Nhận tin từ broker (chạy trong mqtt.loop() của task mạng): chỉ sao chép vào hàng đợi.
static void onMqttMessage(char *topic, byte *payload, unsigned int length) {
  if (strcmp(topic, TOPIC_CONTROL) != 0) return;
  if (length == 0 || length > MAX_COMMAND_LEN) {
    LOGI("MQTT", "Bo qua lenh: do dai %u byte khong hop le", length);
    return;
  }
  RawCommand raw;
  raw.len = length;
  memcpy(raw.json, payload, length);
  raw.json[length] = '\0';
  if (xQueueSend(commandQueue, &raw, 0) != pdTRUE) LOGI("MQTT", "Hang doi lenh day, bo qua");
}

// Danh sách Wi-Fi đã biết cho mục Kết nối mạng trên web/app: CHỈ tên mạng, nguồn (đã lưu bằng điện thoại /
// nạp sẵn trong secrets.h) và sóng lần quét gần nhất. Không bao giờ gửi mật khẩu. Retain để server mới bật vẫn có.
static void publishWifiInfo() {
  JsonDocument doc;
  doc["device_id"] = DEVICE_ID;
  doc["current"] = wifiIsUp() ? currentSsid : "";
  doc["rssi"] = g_rssi.load();
  doc["ts"] = epochMs();
  JsonArray known = doc["known"].to<JsonArray>();
  auto add = [&known](const char *ssid, const char *src) {
    for (JsonVariant v : known) if (strcmp(v["ssid"].as<const char *>(), ssid) == 0) return;
    JsonObject o = known.add<JsonObject>();
    o["ssid"] = ssid;
    o["src"] = src;
    const int32_t r = seenRssi(ssid);
    if (r == INT32_MIN) o["rssi"] = nullptr;
    else o["rssi"] = r;
  };
  for (uint8_t k = 0; k < savedCount; k++) add(savedNets[k].ssid, "saved");
  for (uint8_t k = 0; k < WIFI_PRESET_MAX; k++) {
    const char *s = kPresetNets[k][0];
    if (s[0] && strstr(s, "TODO") == nullptr && strlen(s) <= 32) add(s, "preset");
  }
  char buf[MQTT_BUFFER_SIZE - 64];
  const size_t n = serializeJson(doc, buf, sizeof(buf));
  if (n == 0 || n >= sizeof(buf) - 1) {
    LOGI("MQTT", "Danh sach Wi-Fi qua lon, bo ban tin");
    return;
  }
  if (!mqtt.publish(TOPIC_WIFI, (const uint8_t *)buf, n, true)) LOGI("MQTT", "Publish danh sach Wi-Fi that bai");
}

// Gọi mỗi lần kết nối thành công: đăng ký lại control và báo online (retain).
static void onConnect() {
  g_mqttUp = true;
  g_mqttLastUpMs = millis();
  mqttBackoffMs = 0;
  LOGI("MQTT", "Da ket noi broker (clientId %s)", clientId);

  if (!mqtt.subscribe(TOPIC_CONTROL, 1)) LOGI("MQTT", "Subscribe %s that bai", TOPIC_CONTROL);

  JsonDocument doc;
  doc["device_id"] = DEVICE_ID;
  doc["state"] = "online";
  doc["fw"] = FW_VERSION;
  doc["ip"] = WiFi.localIP().toString();
  doc["reset"] = resetReasonText;
  doc["ts"] = epochMs();
  char buf[192];
  const size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(TOPIC_STATUS, (const uint8_t *)buf, n, true);
  wifiInfoDirty = true;  // gửi lại danh sách Wi-Fi ngay sau khi vào broker
}

void mqttReconnect() {
  if (strstr(MQTT_CA_CERT, "TODO") != nullptr) {
    LOGI("MQTT", "Chua dan CA cert vao secrets.h (MQTT_CA_CERT), khong ket noi");
    mqttBackoffMs = BACKOFF_MAX_MS;
    mqttNextAttemptMs = millis() + mqttBackoffMs;
    return;
  }

  // LWT: broker tự phát bản tin này (retain) nếu thiết bị mất kết nối bất thường.
  char willPayload[96];
  snprintf(willPayload, sizeof(willPayload), "{\"device_id\":\"%s\",\"state\":\"offline\"}", DEVICE_ID);

  LOGI("MQTT", "Ket noi %s:%d ...", MQTT_HOST, MQTT_PORT);
  const bool ok = mqtt.connect(clientId, MQTT_USER, MQTT_PASS, TOPIC_STATUS, 1, true, willPayload, true);
  if (ok) {
    onConnect();
    return;
  }

  char tlsError[100] = "";
  tlsClient.lastError(tlsError, sizeof(tlsError));
  tlsClient.stop();
  mqttBackoffMs = nextBackoff(mqttBackoffMs, MQTT_BACKOFF_MIN_MS);
  mqttNextAttemptMs = millis() + mqttBackoffMs;
  LOGI("MQTT", "That bai: %s (%d)%s%s, thu lai sau %lu ms", mqttStateText(mqtt.state()), mqtt.state(),
       tlsError[0] ? ", TLS: " : "", tlsError, (unsigned long)mqttBackoffMs);
}

static void mqttPublishTelemetry(const Telemetry &t) {
  JsonDocument doc;
  auto putNumber = [&doc](const char *key, float value, uint8_t decimals) {
    if (!isValidNumber(value)) {
      doc[key] = nullptr;
      return;
    }
    char buf[20];
    snprintf(buf, sizeof(buf), "%.*f", decimals, value);
    doc[key] = serialized(String(buf));
  };

  doc["device_id"] = DEVICE_ID;
  doc["ts"] = epochMs();
  doc["seq"] = t.seq;
  putNumber("voltage_v", t.voltageV, 3);
  putNumber("current_a", t.currentA, 4);
  putNumber("power_w", t.powerW, 3);
  putNumber("temperature_c", t.temperatureC, 2);
  putNumber("level_pct", t.levelPct, 1);
  putNumber("level_cm", t.levelCm, 2);
  putNumber("tank_cm", t.tankCm, 2);
  putNumber("empty_cm", t.emptyCm, 2);
  putNumber("distance_cm", t.distanceCm, 1);
  doc["heater_on"] = t.heaterOn;
  doc["heater_enabled"] = t.heaterEnabled;
  putNumber("target_c", t.targetC, 1);
  if (t.error[0]) doc["error"] = t.error;
  else doc["error"] = nullptr;
  if (t.safety[0]) doc["safety"] = t.safety;
  else doc["safety"] = nullptr;
  doc["rssi"] = g_rssi.load();
  doc["uptime_s"] = millis() / 1000;
  if (t.hasAck) {
    JsonObject ack = doc["ack"].to<JsonObject>();
    ack["id"] = t.ackId;
    ack["ok"] = t.ackOk;
    if (t.ackReason[0]) ack["reason"] = t.ackReason;
    else ack["reason"] = nullptr;
  }

  char buf[MQTT_BUFFER_SIZE - 64];
  const size_t n = serializeJson(doc, buf, sizeof(buf));
  if (n == 0 || n >= sizeof(buf) - 1) {
    LOGI("MQTT", "JSON qua lon, bo ban tin");
    return;
  }
  // QoS 0, không retain (PubSubClient không hỗ trợ publish QoS 1).
  if (!mqtt.publish(TOPIC_DATA, (const uint8_t *)buf, n, false)) LOGI("MQTT", "Publish that bai");
}

static void networkTask(void *) {
  for (;;) {
    const uint32_t now = millis();
    wifiMaintain(now);

    // Vừa rớt Wi-Fi: bỏ ngay phiên TLS cũ, nếu không mqtt.connected() còn báo "đang nối" tới hết keepalive.
    // Vừa vào được Wi-Fi: nối MQTT ngay, không chờ hết thời gian lùi của lần hỏng trước.
    static bool wasUp = false;
    const bool up = wifiIsUp();
    if (wasUp && !up) tlsClient.stop();
    if (!wasUp && up) {
      mqttBackoffMs = 0;
      mqttNextAttemptMs = now;
    }
    wasUp = up;

    if (up) timeMaintain(now);

    if (mqtt.connected()) {
      mqtt.loop();  // nhận lệnh, gửi PINGREQ giữ kết nối
      g_mqttLastUpMs = millis();
      Telemetry t;
      while (xQueueReceive(telemetryQueue, &t, 0) == pdTRUE) mqttPublishTelemetry(t);
      if (wifiInfoDirty || now - wifiInfoAtMs >= WIFI_INFO_INTERVAL_MS) {
        wifiInfoDirty = false;
        wifiInfoAtMs = now;
        publishWifiInfo();
      }
    } else {
      if (g_mqttUp.load()) {
        g_mqttUp = false;
        mqttBackoffMs = MQTT_BACKOFF_MIN_MS;
        mqttNextAttemptMs = now + mqttBackoffMs;
        LOGI("MQTT", "Mat ket noi (%s), thu lai sau %lu ms", mqttStateText(mqtt.state()), (unsigned long)mqttBackoffMs);
      }
      xQueueReset(telemetryQueue);  // số liệu cũ không còn giá trị
      if (wifiIsUp() && timeSynced && (int32_t)(now - mqttNextAttemptMs) >= 0) mqttReconnect();
    }
    vTaskDelay(pdMS_TO_TICKS(10));
  }
}

// ============================================================================
//  SETUP / LOOP
// ============================================================================
void setup() {
  // Việc ĐẦU TIÊN: chốt PTC ở trạng thái TẮT.
  digitalWrite(PIN_HEATER, HEATER_ACTIVE_HIGH ? LOW : HIGH);
  pinMode(PIN_HEATER, HEATER_ACTIVE_HIGH ? OUTPUT : OUTPUT_OPEN_DRAIN);
  digitalWrite(PIN_HEATER, HEATER_ACTIVE_HIGH ? LOW : HIGH);

  Serial.begin(115200);
#if ARDUINO_USB_CDC_ON_BOOT
  Serial0.begin(115200);  // log ra cổng UART/COM (xem LOG_PORT)
#endif
  delay(200);
  LOGI("BOOT", "Binh nhiet luong ke MQTT v%s, thiet bi %s", FW_VERSION, DEVICE_ID);

  const esp_reset_reason_t rst = esp_reset_reason();
  resetReasonText = resetText(rst);
  bootBrownout = (rst == ESP_RST_BROWNOUT);
  {
    Preferences sys;
    if (sys.begin("sys", false)) {
      if (bootBrownout) sys.putBool("lowtx", true);  // nhớ qua cả lần rút điện
      if (sys.getBool("lowtx", false)) wifiTxPower = WIFI_TX_POWER_LOW;
      sys.end();
    }
  }
  LOGI("BOOT", "Ly do khoi dong: %s%s; WiFi phat %s", resetReasonText,
       bootBrownout ? " (SUT NGUON 3.3V: kiem tra nguon to ong/LM2596, day 5V, tu 470-1000uF)" : "",
       wifiTxPower == WIFI_TX_POWER_LOW ? "11 dBm (giam do tung sut nguon)" : "19.5 dBm");

  pinMode(PIN_US_TRIG, OUTPUT);
  digitalWrite(PIN_US_TRIG, LOW);
  pinMode(PIN_US_ECHO, INPUT_PULLDOWN);  // dây hở thì đọc LOW chắc chắn, không bắt nhiễu thành xung giả
  attachInterrupt(digitalPinToInterrupt(PIN_US_ECHO), onEchoChange, CHANGE);

  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL, I2C_FREQ_HZ);
  Wire.setTimeOut(50);  // không treo bus I2C nếu module lỗi

  // Nguồn tổ ong qua LM2596 lên chậm hơn cổng USB: chờ màn ổn định điện rồi mới khởi tạo, nếu không ILI9341 bỏ lỡ lệnh và trắng xoá.
  delay(300);
  tftOk = tftUiBegin();
  LOGI("TFT", "%s", tftOk ? "ILI9341 OK" : "Khong cap phat duoc bo dem man hinh");
  // Không có màn chào: loop() vẽ ngay bảng số liệu ở lần đầu (≤ DISPLAY_INTERVAL_MS).
  inaOk = initIna219();
  LOGI("INA219", "%s", inaOk ? "OK (0x40), hieu chuan 32V_2A" : "Khong tim thay 0x40");

  tankPrefs.begin("tank", false);
  sensorToBottomCm = tankPrefs.getFloat("empty", SENSOR_TO_BOTTOM_CM);
  tankHeightCm = tankPrefs.getFloat("full", TANK_HEIGHT_CM);
  coastS = constrain(tankPrefs.getFloat("coast", TARGET_COAST_DEFAULT_S), TARGET_COAST_MIN_S, TARGET_COAST_MAX_S);
  targetC = tankPrefs.getFloat("target", NAN);
  if (!(targetC >= TARGET_MIN_C && targetC <= TARGET_MAX_C)) targetC = NAN;
  if (isValidNumber(targetC)) LOGI("PTC", "Tu ngat o %.1f C (dat tu truoc)", targetC);
  if (tankHeightCm < MIN_TANK_HEIGHT_CM) tankHeightCm = TANK_HEIGHT_CM;
  LOGI("BINH", "Cam bien -> day %.1f cm, cot nuoc 100%% = %.1f cm", sensorToBottomCm, tankHeightCm);

  telemetryQueue = xQueueCreate(4, sizeof(Telemetry));
  commandQueue = xQueueCreate(4, sizeof(RawCommand));

  // Wi-Fi do networkTask tự quản lý (tắt auto-reconnect của core để không xung đột).
  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(false);
  WiFi.setSleep(false);
  WiFi.setTxPower(wifiTxPower);
  // Mã lý do rớt Wi-Fi (vd 200 beacon timeout, 15 sai mật khẩu): phân biệt lỗi sóng/nguồn với lỗi cấu hình.
  WiFi.onEvent([](WiFiEvent_t, WiFiEventInfo_t info) {
    LOGI("WIFI", "Roi mang, ma ly do %u", (unsigned)info.wifi_sta_disconnected.reason);
  }, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  uint8_t mac[6];
  esp_read_mac(mac, ESP_MAC_WIFI_STA);  // WiFi.macAddress() lúc này còn trả về 00:00:…: clientId sẽ trùng nhau
  snprintf(clientId, sizeof(clientId), "%s-%02X%02X%02X%02X%02X%02X", DEVICE_ID, mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  wifiSetupBegin();  // nạp các mạng đã nhớ, chuẩn bị Wi-Fi cài đặt + nút BOOT

  tlsClient.setCACert(MQTT_CA_CERT);
  tlsClient.setHandshakeTimeout(TLS_HANDSHAKE_TIMEOUT_S);
  mqtt.setServer(MQTT_HOST, MQTT_PORT);
  mqtt.setCallback(onMqttMessage);
  mqtt.setKeepAlive(MQTT_KEEPALIVE_S);
  mqtt.setSocketTimeout(MQTT_SOCKET_TIMEOUT_S);
  if (!mqtt.setBufferSize(MQTT_BUFFER_SIZE)) LOGI("MQTT", "Khong cap phat duoc bo dem %d byte", MQTT_BUFFER_SIZE);

  g_mqttLastUpMs = millis();
  xTaskCreatePinnedToCore(networkTask, "network", 8192, nullptr, 1, nullptr, 0);

  enableLoopWDT();  // loop() treo > 5 s → reset; lúc reset GPIO thả nổi nên relay nhả, PTC tắt
  lastPublishMs = millis();
}

void loop() {
  const uint32_t now = millis();

  serviceSetupButton(now);  // giữ BOOT 3 s → mở Wi-Fi cài đặt
  serviceTouch(now);        // chạm: đổi trang; giữ viên PTC 1 s: bật/tắt
  processCommands();
  readSensors();
  enforceSafety(now);
  controlHeater();
  serviceTargetLearning(now);
  checkRelay(now);

  if (tftOk && tftRecoverStep < TFT_RECOVER_STEPS && now - heaterChangedMs >= TFT_RECOVER_AT_MS[tftRecoverStep]) {
    // Bỏ qua các mốc đã trễ (loop bận) để không khởi tạo lại dồn dập.
    while (tftRecoverStep < TFT_RECOVER_STEPS && now - heaterChangedMs >= TFT_RECOVER_AT_MS[tftRecoverStep]) tftRecoverStep++;
    LOGI("TFT", "Khoi tao lai man sau khi PTC %s (lan %u/%u)", heaterOn ? "BAT" : "TAT", tftRecoverStep, (unsigned)TFT_RECOVER_STEPS);
    tftUiRecover();
    lastDisplayMs = now - DISPLAY_INTERVAL_MS;  // vẽ lại ngay
  }
  if (now - lastDisplayMs >= DISPLAY_INTERVAL_MS) {
    lastDisplayMs = now;
    updateDisplay();
  }

  if (publishNow || now - lastPublishMs >= PUBLISH_INTERVAL_MS) {
    // Giữ nhịp 2 s đều (không trôi) trừ khi bị trễ quá một chu kỳ.
    if (now - lastPublishMs >= PUBLISH_INTERVAL_MS) {
      lastPublishMs = (now - lastPublishMs >= 2 * PUBLISH_INTERVAL_MS) ? now : lastPublishMs + PUBLISH_INTERVAL_MS;
    }
    publishNow = false;
    publishData();
  }

  if (now - lastStatusLogMs >= STATUS_LOG_INTERVAL_MS) {
    lastStatusLogMs = now;
    LOGI("STAT", "U=%.2fV I=%.3fA P=%.2fW T=%.2fC d=%.1fcm muc=%.0f%% PTC=%s wifi=%d mqtt=%d heap=%u",
         voltageV, currentA, powerW, temperatureC, distanceCm, levelPct, heaterOn ? "BAT" : "TAT",
         (int)g_wifiUp.load(), (int)g_mqttUp.load(), (unsigned)ESP.getFreeHeap());
    if (usStatOk < usStatPing) {
      LOGI("RCWL9610", "10s: ping=%u ok=%u khong_len=%u mat_vong=%u ket_cao=%u sai=%u -> %s", usStatPing, usStatOk,
           usStatNoRise, usStatNoEcho, usStatStuck, usStatBad, usStatOk * 2 >= usStatPing ? "van do duoc (chap chon)" : usDiagnosis());
    }
    usStatPing = usStatOk = usStatNoRise = usStatNoEcho = usStatStuck = usStatBad = 0;
  }
  delay(1);  // nhường CPU cho idle task (watchdog)
}
