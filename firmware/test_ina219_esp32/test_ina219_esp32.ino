/*
  ============================================================================
  BÌNH NHIỆT LƯỢNG KẾ THÔNG MINH 3D - ESP32
  INA219 (U, I, P) + DS18B20 (nhiệt độ) + HC-SR04 (mực nước bình 1.5 L)
  + màn TFT ILI9341 2.4"/2.8" 240x320 + Web 3D (WiFi)
  ============================================================================

  SƠ ĐỒ NỐI DÂY
  ----------------------------------------------------------------------------
  I2C cho INA219:
    SDA  -> GPIO17
    SCL  -> GPIO18
    VCC  -> 3V3
    GND  -> GND

  Màn TFT ILI9341 (SPI):
    VCC -> 3V3   GND -> GND   CS -> GPIO42   RESET -> GPIO41   DC/RS -> GPIO40
    SDI(MOSI) -> GPIO39   SCK -> GPIO47   LED -> 3V3   SDO(MISO) để trống
    (chi tiết và cách đổi chân ở đầu file tft_ui.h)

  DS18B20:
    DQ   -> GPIO7
    VDD  -> 3V3
    GND  -> GND
    Điện trở 4.7 kΩ nối giữa DQ (GPIO7) và 3V3.

  HC-SR04 (gắn trên nắp bình, mặt cảm biến hướng thẳng xuống mặt nước):
    VCC  -> 5V (VBUS/5V của board ESP32)
    GND  -> GND
    TRIG -> GPIO13 (ESP32 xuất 3.3 V, HC-SR04 vẫn nhận được)
    ECHO -> cầu chia áp -> GPIO12   (ECHO ra 5 V, KHÔNG nối thẳng vào ESP32)

            ECHO ---[ 1 kΩ ]---+---> GPIO12
                               |
                            [ 2 kΩ ]   (hoặc 2 x 1 kΩ nối tiếp)
                               |
                              GND        => 5 V x 2/3 = 3.3 V

    Nếu dùng HC-SR04P / RCWL-1601 (bản chạy 3.3 V) thì cấp VCC 3V3 và nối
    ECHO thẳng vào GPIO12, không cần cầu chia áp.

  Nút BOOT (GPIO0, có sẵn trên board):
    Nhấn nhanh  -> đổi trang màn TFT (bảng chính / nhiệt lượng + kết nối)
    Giữ 1.5 s   -> reset thời gian, Q và nhiệt độ ban đầu

  Cảm ứng XPT2046 (nếu module có; nối dây xem đầu file tft_ui.h, hiệu chuẩn bằng test_tft):
    Chạm màn    -> đổi trang (giống nhấn nhanh BOOT)
    Giữ 1 s     -> reset thời gian, Q và nhiệt độ ban đầu (giống giữ BOOT)

  INA219 (đo phía cao):
    VIN+ -> nguồn dương cấp cho tải
    VIN- -> tải dương
    GND của nguồn/tải phải nối chung GND với ESP32.
    Không đấu tải vào chân VIN trên header của module.

  THƯ VIỆN CẦN CÀI (Arduino IDE -> Library Manager)
    - Adafruit INA219
    - Adafruit ILI9341
    - Adafruit GFX Library
    - OneWire
    - DallasTemperature
    (WiFi, WebServer, ESPmDNS, Preferences có sẵn trong core ESP32)

  WEB 3D
    - ESP32 luôn phát WiFi "NhietLuongKe-3D" (mật khẩu 12345678).
      Kết nối vào rồi mở http://192.168.4.1
    - Nếu điền WIFI_SSID/WIFI_PASSWORD, ESP32 vào thêm mạng LAN; IP hiện trên
      màn TFT (trang 2) và Serial. Có thể mở http://nhietluongke.local
    - API cho trang web khác:  GET /data  (JSON, có CORS)
                               POST /reset
                               POST /cal?m=empty | full | default

  LỆNH SERIAL (115200 baud)
    r : reset thời gian, Q và nhiệt độ ban đầu T0
    e : hiệu chuẩn BÌNH RỖNG (đo khoảng cách cảm biến -> đáy)
    f : hiệu chuẩn ĐẦY 1.5 L (đổ đúng 1.5 L nước rồi gõ f)
    d : xóa hiệu chuẩn, dùng thông số mặc định
    p : đổi trang màn TFT

  GHI CHÚ QUAN TRỌNG
    - Module INA219 thường dùng điện trở shunt R100 = 0.1 ohm. Nếu module của bạn
      là R050 = 0.05 ohm hoặc R010 = 0.01 ohm, hãy sửa SHUNT_RESISTANCE_OHMS.
    - Q điện = ∫P.dt là điện năng cấp cho dây đốt (nhiệt lượng tỏa ra).
      Q nước = (m.c + C_bình).ΔT, với m lấy từ thể tích HC-SR04 đo (1 ml ≈ 1 g).
      Nhiệt dung riêng đo được c = (Q điện − C_bình.ΔT) / (m.ΔT), so với 4180 J/(kg.K).
    - HC-SR04 có vùng mù ~2 cm: mặt cảm biến phải cách vạch 1.5 L ít nhất 3 cm.
      Miệng bình phải đủ rộng (>= 5 cm) để sóng âm không dội vào thành/cổ chai.
  ============================================================================
*/

#include <Wire.h>
#include <WiFi.h>
#include <WebServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <Adafruit_INA219.h>
#include <Adafruit_GFX.h>
#include "tft_ui.h"
#include <OneWire.h>
#include <DallasTemperature.h>

#include "web_page.h"

// ------------------------------- CHÂN KẾT NỐI -------------------------------
const int SDA_PIN = 17;
const int SCL_PIN = 18;
const int ONE_WIRE_BUS = 7;  // GPIO6 đã hỏng
const int US_TRIG_PIN = 13;   // HC-SR04 TRIG
const int US_ECHO_PIN = 12;   // HC-SR04 ECHO (qua cầu chia áp 1k/2k)
const int BUTTON_PIN = 0;     // Nút BOOT trên board

// ------------------------------- WIFI ---------------------------------------
// Để trống WIFI_SSID nếu chỉ dùng WiFi do ESP32 tự phát.
const char *WIFI_SSID = "";
const char *WIFI_PASSWORD = "";
const char *AP_SSID = "NhietLuongKe-3D";
const char *AP_PASSWORD = "12345678";    // Tối thiểu 8 ký tự
const char *MDNS_NAME = "nhietluongke";  // http://nhietluongke.local

// ------------------------------- THÔNG SỐ ĐO ---------------------------------
// Điện trở shunt trên module INA219:
//   R100 -> 0.1 ohm | R050 -> 0.05 ohm | R010 -> 0.01 ohm
const float SHUNT_RESISTANCE_OHMS = 0.1f;

const uint32_t I2C_FREQUENCY = 400000;   // Đổi thành 100000 nếu dây I2C dài/nhiễu
const uint8_t INA_AVERAGE_SAMPLES = 4;   // Số mẫu lấy trung bình mỗi lần đọc
const float VOLTAGE_FILTER_ALPHA = 0.30f;
const float CURRENT_FILTER_ALPHA = 0.30f;

// ------------------------------- BÌNH NƯỚC + HC-SR04 -------------------------
// Thông số mặc định khi chưa hiệu chuẩn (bình trụ đường kính trong 9 cm,
// mặt cảm biến cách đáy 30 cm). Nên hiệu chuẩn bằng lệnh 'e' và 'f'.
const float VESSEL_CAPACITY_ML = 1500.0f;
const float DEFAULT_SENSOR_TO_BOTTOM_CM = 30.0f;
const float DEFAULT_INNER_DIAMETER_CM = 9.0f;

const float WATER_SPECIFIC_HEAT = 4180.0f;          // J/(kg.K)
const float VESSEL_HEAT_CAPACITY_J_PER_K = 0.0f;    // Nhiệt dung bình + dây đốt, nếu biết

const float US_MIN_CM = 2.0f;             // Vùng mù của HC-SR04
const float US_MAX_CM = 120.0f;           // Bỏ các tiếng vọng xa bất thường
const uint32_t US_PING_PERIOD_MS = 70;    // Datasheet khuyên >= 60 ms giữa 2 lần phát
const uint32_t US_ECHO_TIMEOUT_MS = 40;
const uint8_t US_MEDIAN_SIZE = 5;         // Lọc trung vị chống gợn sóng mặt nước
const float DISTANCE_FILTER_ALPHA = 0.35f;
const uint8_t US_MAX_FAILS = 8;           // Số lần mất sóng liên tiếp trước khi báo lỗi

// ------------------------------- CHU KỲ -------------------------------------
const uint32_t SAMPLE_PERIOD_MS = 250;    // Đọc INA219 mỗi 250 ms
const uint32_t DISPLAY_PERIOD_MS = 300;   // Cập nhật màn TFT mỗi 300 ms
const uint32_t SERIAL_PERIOD_MS = 1000;   // In Serial mỗi 1 s
const uint32_t TEMP_CONVERSION_MS = 800;  // DS18B20 12 bit cần tối đa 750 ms
const uint32_t TEMP_IDLE_MS = 200;
const uint32_t I2C_RETRY_MS = 3000;
const uint32_t PAGE_HOLD_MS = 20000;      // Trang 2 tự quay về bảng chính sau 20 s
const uint32_t LONG_PRESS_MS = 1500;
const uint32_t NOTICE_MS = 1500;

// ------------------------------- ĐỐI TƯỢNG ---------------------------------
Adafruit_INA219 ina219;
OneWire oneWire(ONE_WIRE_BUS);
DallasTemperature ds18b20(&oneWire);
WebServer server(80);
Preferences prefs;

// ------------------------------- TRẠNG THÁI ---------------------------------
bool inaReady = false;
bool tftReady = false;

enum TempState : uint8_t {
  TEMP_IDLE,
  TEMP_CONVERTING
};
TempState tempState = TEMP_IDLE;
uint32_t tempTimerMs = 0;
bool tempValid = false;
float temperatureC = NAN;
float initialTempC = NAN;        // T0 lúc reset, dùng để tính ΔT
bool initialTempPending = true;

float busVoltageV = 0.0f;
float currentA = 0.0f;
float powerW = 0.0f;
bool firstInaSample = true;

double energyWh = 0.0;

// HC-SR04
enum UsState : uint8_t {
  US_IDLE,
  US_WAITING
};
UsState usState = US_IDLE;
volatile uint8_t echoEdges = 2;   // 0: chờ sườn lên, 1: chờ sườn xuống, 2: xong/không đo
volatile uint32_t echoRiseUs = 0;
volatile uint32_t echoFallUs = 0;
uint32_t usPingMs = 0;
float usSamples[US_MEDIAN_SIZE];
uint8_t usSampleCount = 0;
uint8_t usSampleIndex = 0;
uint8_t usFailCount = US_MAX_FAILS;
bool firstDistanceSample = true;
bool levelValid = false;
float distanceCm = NAN;
float waterHeightCm = 0.0f;
float waterVolumeMl = 0.0f;
float waterPercent = 0.0f;
float soundSpeedMs = 346.0f;
float sensorToBottomCm = DEFAULT_SENSOR_TO_BOTTOM_CM;
float vesselAreaCm2 = 0.0f;

// Màn TFT: trang 0 = bảng chính, trang 1 = nhiệt lượng + kết nối
uint32_t pageChangedMs = 0;
char noticeText[24] = "";
uint32_t noticeStartMs = 0;

// Nút BOOT
bool buttonDown = false;
bool buttonLongHandled = false;
uint32_t buttonChangedMs = 0;
uint32_t buttonDownMs = 0;

bool staConnected = false;

uint32_t timerStartMs = 0;
uint32_t lastSampleMs = 0;
uint32_t lastDisplayMs = 0;
uint32_t lastSerialMs = 0;
uint32_t lastInaRetryMs = 0;
uint32_t lastEnergyMicros = 0;

// ------------------------------- TIỆN ÍCH -----------------------------------
void scanI2C() {
  Serial.print("[I2C] Cac dia chi tim thay:");
  uint8_t found = 0;

  for (uint8_t address = 1; address < 127; address++) {
    Wire.beginTransmission(address);
    if (Wire.endTransmission() == 0) {
      Serial.printf(" 0x%02X", address);
      found++;
    }
  }

  if (found == 0) {
    Serial.print(" (khong co thiet bi nao)");
  }
  Serial.println();
}

bool initIna() {
  if (!ina219.begin()) {
    return false;
  }

  // Dải đo ±320 mV trên shunt. Dòng thực tế được tính từ điện áp shunt và
  // SHUNT_RESISTANCE_OHMS, nên thông số hiệu chuẩn này không làm sai giá trị I.
  ina219.setCalibration_32V_2A();
  return true;
}

uint32_t elapsedSeconds() {
  return (millis() - timerStartMs) / 1000UL;
}

void formatElapsed(char *buffer, size_t bufferSize) {
  uint32_t totalSeconds = elapsedSeconds();
  uint32_t hours = totalSeconds / 3600UL;
  uint32_t minutes = (totalSeconds % 3600UL) / 60UL;
  uint32_t seconds = totalSeconds % 60UL;

  snprintf(buffer, bufferSize, "%02lu:%02lu:%02lu",
           (unsigned long)hours, (unsigned long)minutes, (unsigned long)seconds);
}

// Giữ khoảng 4 chữ số có nghĩa để số không làm vỡ bố cục.
void formatAdaptive(char *buffer, size_t bufferSize, float value) {
  const float magnitude = fabsf(value);
  uint8_t decimals = 0;
  if (magnitude < 10.0f) {
    decimals = 3;
  } else if (magnitude < 100.0f) {
    decimals = 2;
  } else if (magnitude < 1000.0f) {
    decimals = 1;
  }
  snprintf(buffer, bufferSize, "%.*f", decimals, value);
}

void showNotice(const char *text) {
  strncpy(noticeText, text, sizeof(noticeText) - 1);
  noticeText[sizeof(noticeText) - 1] = '\0';
  noticeStartMs = millis();
  tftUiNotice(text, NOTICE_MS);
  lastDisplayMs = millis() - DISPLAY_PERIOD_MS;  // Vẽ ngay
}

void resetMeasurement() {
  timerStartMs = millis();
  energyWh = 0.0;
  lastEnergyMicros = micros();
  initialTempC = tempValid ? temperatureC : NAN;
  initialTempPending = !tempValid;

  Serial.println("[RESET] Da dua thoi gian, Q va T0 ve gia tri ban dau.");
  showNotice("DA RESET");
}

// ------------------------------- INA219 -------------------------------------
void readIna219() {
  float voltageSum = 0.0f;
  float shuntMvSum = 0.0f;

  for (uint8_t i = 0; i < INA_AVERAGE_SAMPLES; i++) {
    voltageSum += ina219.getBusVoltage_V();
    shuntMvSum += ina219.getShuntVoltage_mV();
  }

  if (!ina219.success()) {
    inaReady = false;
    Serial.println("[LOI] Mat ket noi INA219. Dang thu ket noi lai...");
    return;
  }

  const float rawVoltage = voltageSum / INA_AVERAGE_SAMPLES;
  // mV / ohm = mA; đổi tiếp sang A
  const float rawCurrent = (shuntMvSum / INA_AVERAGE_SAMPLES) /
                           SHUNT_RESISTANCE_OHMS / 1000.0f;

  if (firstInaSample) {
    busVoltageV = rawVoltage;
    currentA = rawCurrent;
    firstInaSample = false;
  } else {
    busVoltageV += VOLTAGE_FILTER_ALPHA * (rawVoltage - busVoltageV);
    currentA += CURRENT_FILTER_ALPHA * (rawCurrent - currentA);
  }

  powerW = busVoltageV * currentA;

  // Tích phân P.dt để tính điện năng/nhiệt lượng.
  const uint32_t nowMicros = micros();
  const float dtSeconds = (nowMicros - lastEnergyMicros) / 1000000.0f;
  lastEnergyMicros = nowMicros;

  // Bỏ qua khoảng thời gian bất thường (ví dụ I2C bị treo).
  if (dtSeconds > 0.0f && dtSeconds < 2.0f) {
    energyWh += (double)powerW * dtSeconds / 3600.0;
  }
}

// ------------------------------- DS18B20 ------------------------------------
void serviceTemperature() {
  const uint32_t now = millis();

  if (tempState == TEMP_CONVERTING) {
    if (now - tempTimerMs >= TEMP_CONVERSION_MS) {
      const float measured = ds18b20.getTempCByIndex(0);

      // DS18B20 hợp lệ trong khoảng -55..125 °C; -127 là mất kết nối.
      if (measured >= -55.0f && measured <= 125.0f) {
        temperatureC = measured;
        tempValid = true;
        if (initialTempPending) {
          initialTempC = measured;
          initialTempPending = false;
        }
      } else {
        tempValid = false;
      }

      tempState = TEMP_IDLE;
      tempTimerMs = now;
    }
  } else {
    if (now - tempTimerMs >= TEMP_IDLE_MS) {
      ds18b20.requestTemperatures();  // Không chờ vì đã tắt waitForConversion
      tempState = TEMP_CONVERTING;
      tempTimerMs = now;
    }
  }
}

// ------------------------------- HC-SR04 ------------------------------------
// Đo độ rộng xung ECHO bằng ngắt nên loop() không bị chặn như pulseIn().
void IRAM_ATTR onEchoChange() {
  const uint32_t t = micros();
  if (echoEdges == 0) {
    echoRiseUs = t;
    echoEdges = 1;
  } else if (echoEdges == 1) {
    echoFallUs = t;
    echoEdges = 2;
  }
}

float medianDistance() {
  float sorted[US_MEDIAN_SIZE];
  for (uint8_t i = 0; i < usSampleCount; i++) {
    sorted[i] = usSamples[i];
  }
  // Sắp xếp chèn: mảng chỉ có 5 phần tử.
  for (uint8_t i = 1; i < usSampleCount; i++) {
    const float key = sorted[i];
    int8_t j = i - 1;
    while (j >= 0 && sorted[j] > key) {
      sorted[j + 1] = sorted[j];
      j--;
    }
    sorted[j + 1] = key;
  }
  return sorted[usSampleCount / 2];
}

void updateWaterLevel() {
  waterHeightCm = sensorToBottomCm - distanceCm;
  if (waterHeightCm < 0.0f) {
    waterHeightCm = 0.0f;
  }
  // Bình trụ: V = S.h, 1 cm³ = 1 ml.
  waterVolumeMl = waterHeightCm * vesselAreaCm2;
  waterPercent = waterVolumeMl / VESSEL_CAPACITY_ML * 100.0f;
}

void registerUsFailure() {
  if (usFailCount < 255) {
    usFailCount++;
  }
  if (usFailCount >= US_MAX_FAILS && levelValid) {
    levelValid = false;
    usSampleCount = 0;
    usSampleIndex = 0;
    firstDistanceSample = true;
    Serial.println("[LOI] HC-SR04 khong nhan duoc song phan xa.");
  }
}

void handleEcho(uint32_t widthUs) {
  // Tốc độ âm phụ thuộc nhiệt độ không khí; lấy xấp xỉ bằng nhiệt độ DS18B20.
  const float airTempC = tempValid ? constrain(temperatureC, -20.0f, 80.0f) : 25.0f;
  soundSpeedMs = 331.3f + 0.606f * airTempC;

  // Quãng đường đi-về: d = t.v/2. t (µs) x v (m/s) / 20000 = cm.
  const float measuredCm = widthUs * soundSpeedMs / 20000.0f;
  if (measuredCm < US_MIN_CM || measuredCm > US_MAX_CM) {
    registerUsFailure();
    return;
  }

  usSamples[usSampleIndex] = measuredCm;
  usSampleIndex = (usSampleIndex + 1) % US_MEDIAN_SIZE;
  if (usSampleCount < US_MEDIAN_SIZE) {
    usSampleCount++;
  }

  const float median = medianDistance();
  if (firstDistanceSample) {
    distanceCm = median;
    firstDistanceSample = false;
  } else {
    distanceCm += DISTANCE_FILTER_ALPHA * (median - distanceCm);
  }

  usFailCount = 0;
  if (!levelValid && usSampleCount >= 3) {
    levelValid = true;
    Serial.println("[OK] HC-SR04 da nhan duoc song phan xa.");
  }
  updateWaterLevel();
}

void serviceUltrasonic() {
  const uint32_t now = millis();

  if (usState == US_WAITING) {
    if (echoEdges >= 2) {
      usState = US_IDLE;
      handleEcho(echoFallUs - echoRiseUs);
    } else if (now - usPingMs >= US_ECHO_TIMEOUT_MS) {
      echoEdges = 2;  // Ngừng nhận ngắt cho lần đo này
      usState = US_IDLE;
      registerUsFailure();
    }
    return;
  }

  if (now - usPingMs < US_PING_PERIOD_MS) {
    return;
  }
  usPingMs = now;

  // ECHO còn ở mức cao nghĩa là xung trước chưa kết thúc (không có vật phản xạ
  // trong tầm) hoặc chân ECHO bị chập lên nguồn.
  if (digitalRead(US_ECHO_PIN) == HIGH) {
    registerUsFailure();
    return;
  }

  echoEdges = 0;
  digitalWrite(US_TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(US_TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(US_TRIG_PIN, LOW);
  usState = US_WAITING;
}

// ------------------------------- HIỆU CHUẨN BÌNH -----------------------------
float defaultVesselArea() {
  const float radius = DEFAULT_INNER_DIAMETER_CM / 2.0f;
  return PI * radius * radius;
}

float fullHeightCm() {
  return VESSEL_CAPACITY_ML / vesselAreaCm2;
}

void loadCalibration() {
  sensorToBottomCm = prefs.getFloat("dEmpty", DEFAULT_SENSOR_TO_BOTTOM_CM);
  vesselAreaCm2 = prefs.getFloat("area", defaultVesselArea());

  Serial.printf("[BINH] Cam bien -> day: %.1f cm | Tiet dien: %.1f cm2 | Vach 1.5 L: %.1f cm\n",
                sensorToBottomCm, vesselAreaCm2, fullHeightCm());
}

bool calibrateEmpty(char *message, size_t messageSize) {
  if (!levelValid) {
    snprintf(message, messageSize, "Chưa đo được khoảng cách, kiểm tra HC-SR04.");
    return false;
  }

  sensorToBottomCm = distanceCm;
  prefs.putFloat("dEmpty", sensorToBottomCm);
  updateWaterLevel();
  snprintf(message, messageSize, "Đã hiệu chuẩn bình rỗng: cảm biến cách đáy %.1f cm.",
           sensorToBottomCm);
  return true;
}

bool calibrateFull(char *message, size_t messageSize) {
  if (!levelValid) {
    snprintf(message, messageSize, "Chưa đo được khoảng cách, kiểm tra HC-SR04.");
    return false;
  }

  const float heightCm = sensorToBottomCm - distanceCm;
  if (heightCm < 2.0f) {
    snprintf(message, messageSize,
             "Mực nước chỉ %.1f cm: hãy hiệu chuẩn bình rỗng trước, rồi đổ đủ 1.5 L.",
             heightCm);
    return false;
  }

  // Biết V = 1500 ml ứng với chiều cao h => tiết diện trung bình S = V/h.
  vesselAreaCm2 = VESSEL_CAPACITY_ML / heightCm;
  prefs.putFloat("area", vesselAreaCm2);
  updateWaterLevel();
  snprintf(message, messageSize,
           "Đã hiệu chuẩn 1.5 L: vạch đầy cao %.1f cm, tiết diện %.1f cm².",
           heightCm, vesselAreaCm2);
  return true;
}

void resetCalibration(char *message, size_t messageSize) {
  prefs.remove("dEmpty");
  prefs.remove("area");
  sensorToBottomCm = DEFAULT_SENSOR_TO_BOTTOM_CM;
  vesselAreaCm2 = defaultVesselArea();
  if (levelValid) {
    updateWaterLevel();
  }
  snprintf(message, messageSize, "Đã trả về thông số bình mặc định.");
}

// ------------------------------- NHIỆT LƯỢNG ---------------------------------
float electricHeatJ() {
  return (float)(energyWh * 3600.0);
}

// Q thu = (m.c + C_bình).ΔT ; m (kg) = V (ml) / 1000
float waterHeatJ() {
  if (!tempValid || isnan(initialTempC) || waterVolumeMl <= 0.0f) {
    return NAN;
  }
  const float massKg = waterVolumeMl / 1000.0f;
  return (massKg * WATER_SPECIFIC_HEAT + VESSEL_HEAT_CAPACITY_J_PER_K) *
         (temperatureC - initialTempC);
}

// Nhiệt dung riêng của nước đo được: c = (Q điện − C_bình.ΔT) / (m.ΔT), J/(kg.K).
// Coi mọi nhiệt dây đốt tỏa ra đều vào nước + bình, nên thất thoát làm c đo lớn hơn 4180.
// ΔT < 0,5 °C thì sai số DS18B20 lấn át kết quả: chưa tính.
float specificHeatMeasured() {
  const float electric = electricHeatJ();
  if (!tempValid || isnan(initialTempC) || waterVolumeMl < 50.0f || electric < 20.0f) {
    return NAN;
  }
  const float dT = temperatureC - initialTempC;
  if (dT < 0.5f) {
    return NAN;
  }
  return (electric - VESSEL_HEAT_CAPACITY_J_PER_K * dT) / ((waterVolumeMl / 1000.0f) * dT);
}

// ------------------------------- MÀN TFT -------------------------------------
// Giao diện nằm trong tft_ui.h: ở đây chỉ gom số liệu vào TftData.
void drawSplash(const char *line1, const char *line2, float progress) {
  tftUiSplash(line1, line2, progress);
}

void drawDisplay() {
  if (!tftReady) {
    return;
  }
  static bool splashCleared = false;
  if (!splashCleared) {
    splashCleared = true;
    tftui::tft.fillScreen(tftui::C_BG);  // xoá màn chào, các khối vẽ đè lên
  }

  static char ipText[20], apText[20];
  if (strlen(WIFI_SSID) == 0) {
    snprintf(ipText, sizeof(ipText), "tat");
  } else if (staConnected) {
    snprintf(ipText, sizeof(ipText), "%s", WiFi.localIP().toString().c_str());
  } else {
    snprintf(ipText, sizeof(ipText), "dang noi...");
  }
  snprintf(apText, sizeof(apText), "%s", WiFi.softAPIP().toString().c_str());

  TftData d;
  d.tempC = tempValid ? temperatureC : NAN;
  d.t0C = initialTempC;
  d.voltV = busVoltageV;
  d.currentA = currentA;
  d.powerW = powerW;
  d.levelPct = levelValid ? waterPercent : NAN;
  d.levelCm = levelValid ? waterHeightCm : NAN;
  d.volumeMl = levelValid ? waterVolumeMl : NAN;
  d.distanceCm = levelValid ? distanceCm : NAN;
  d.qElecJ = electricHeatJ();
  d.qWaterJ = waterHeatJ();
  d.cMeas = specificHeatMeasured();
  d.elapsedS = elapsedSeconds();
  d.showElapsed = true;
  d.hasHeater = false;
  d.wifiOk = staConnected;
  d.apMode = !staConnected;
  d.rssi = staConnected ? WiFi.RSSI() : 0;
  d.inaOk = inaReady;
  d.dsOk = tempValid;
  d.usOk = levelValid;
  d.error = !inaReady ? "Mat INA219" : !tempValid ? "Mat DS18B20 (GPIO7)" : !levelValid ? "HC-SR04 mat song" : "";
  d.ipText = ipText;
  d.apText = apText;
  tftUiDraw(d);
}

void nextPage(bool manual) {
  (void)manual;
  tftUiSetPage(tftUiPage() + 1);
  pageChangedMs = millis();
  lastDisplayMs = millis() - DISPLAY_PERIOD_MS;  // Vẽ ngay
}

// Trang 2 chỉ để xem nhanh: sau PAGE_HOLD_MS tự quay về bảng chính.
void servicePages() {
  if (tftUiPage() != 0 && millis() - pageChangedMs >= PAGE_HOLD_MS) {
    tftUiSetPage(0);
  }
}

// ------------------------------- NÚT BOOT -----------------------------------
void serviceButton() {
  const bool pressed = digitalRead(BUTTON_PIN) == LOW;
  const uint32_t now = millis();

  if (pressed != buttonDown && now - buttonChangedMs >= 30) {  // Chống dội 30 ms
    buttonChangedMs = now;
    buttonDown = pressed;
    if (pressed) {
      buttonDownMs = now;
      buttonLongHandled = false;
    } else if (!buttonLongHandled) {
      nextPage(true);
    }
  }

  if (buttonDown && !buttonLongHandled && now - buttonDownMs >= LONG_PRESS_MS) {
    buttonLongHandled = true;
    resetMeasurement();
  }
}

// ------------------------------- CẢM ỨNG ------------------------------------
void serviceTouch() {
  const TftTouch t = tftUiTouchPoll();
  if (t.ev == TOUCH_TAP) {
    nextPage(true);
  } else if (t.ev == TOUCH_LONG) {
    resetMeasurement();
  }
}

// ------------------------------- WEB SERVER ---------------------------------
void appendNumber(String &json, const char *key, float value, uint8_t decimals) {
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

void appendBool(String &json, const char *key, bool value) {
  json += '"';
  json += key;
  json += "\":";
  json += value ? "true" : "false";
  json += ',';
}

void appendText(String &json, const char *key, const String &value) {
  json += '"';
  json += key;
  json += "\":\"";
  json += value;
  json += "\",";
}

void sendCors() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Cache-Control", "no-store");
}

void sendResult(bool ok, const char *message) {
  String json = "{";
  appendBool(json, "ok", ok);
  appendText(json, "msg", message);
  json[json.length() - 1] = '}';
  sendCors();
  server.send(ok ? 200 : 409, "application/json; charset=utf-8", json);
}

void handleRoot() {
  server.send_P(200, "text/html; charset=utf-8", INDEX_HTML);
}

void handleData() {
  const float waterJ = waterHeatJ();
  const float deltaT = (tempValid && !isnan(initialTempC)) ? temperatureC - initialTempC : NAN;

  String json;
  json.reserve(640);
  json = "{";
  appendBool(json, "ina", inaReady);
  appendBool(json, "tOk", tempValid);
  appendBool(json, "lvlOk", levelValid);
  appendNumber(json, "u", inaReady ? busVoltageV : NAN, 3);
  appendNumber(json, "i", inaReady ? currentA : NAN, 4);
  appendNumber(json, "p", inaReady ? powerW : NAN, 3);
  appendNumber(json, "t", tempValid ? temperatureC : NAN, 2);
  appendNumber(json, "t0", initialTempC, 2);
  appendNumber(json, "dT", deltaT, 2);
  appendNumber(json, "d", levelValid ? distanceCm : NAN, 2);
  appendNumber(json, "h", levelValid ? waterHeightCm : NAN, 2);
  appendNumber(json, "v", levelValid ? waterVolumeMl : NAN, 1);
  appendNumber(json, "pct", levelValid ? waterPercent : NAN, 1);
  appendNumber(json, "cap", VESSEL_CAPACITY_ML, 0);
  appendNumber(json, "area", vesselAreaCm2, 2);
  appendNumber(json, "hFull", fullHeightCm(), 2);
  appendNumber(json, "dEmpty", sensorToBottomCm, 2);
  appendNumber(json, "sos", soundSpeedMs, 1);
  appendNumber(json, "sec", (float)elapsedSeconds(), 0);
  appendNumber(json, "qe", electricHeatJ(), 2);
  appendNumber(json, "qw", waterJ, 2);
  appendNumber(json, "cw", specificHeatMeasured(), 0);
  appendText(json, "sta", staConnected ? WiFi.localIP().toString() : String(""));
  appendText(json, "ap", WiFi.softAPIP().toString());
  json[json.length() - 1] = '}';

  sendCors();
  server.send(200, "application/json", json);
}

void handleResetRequest() {
  resetMeasurement();
  sendResult(true, "Đã đặt lại thời gian, nhiệt lượng và nhiệt độ ban đầu.");
}

void handleCalibrationRequest() {
  const String mode = server.arg("m");
  char message[128];
  bool ok = true;

  if (mode == "empty") {
    ok = calibrateEmpty(message, sizeof(message));
  } else if (mode == "full") {
    ok = calibrateFull(message, sizeof(message));
  } else if (mode == "default") {
    resetCalibration(message, sizeof(message));
  } else {
    ok = false;
    snprintf(message, sizeof(message), "Tham số m phải là empty, full hoặc default.");
  }

  Serial.printf("[HIEU CHUAN] %s\n", message);
  if (ok) {
    showNotice("DA HIEU CHUAN");
  }
  sendResult(ok, message);
}

void initWiFi() {
  const bool useSta = strlen(WIFI_SSID) > 0;
  WiFi.mode(useSta ? WIFI_AP_STA : WIFI_AP);
  WiFi.setSleep(false);  // Web phản hồi nhanh hơn
  WiFi.softAP(AP_SSID, AP_PASSWORD);
  if (useSta) {
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);  // Không chờ: loop() tự theo dõi
  }

  if (MDNS.begin(MDNS_NAME)) {
    MDNS.addService("http", "tcp", 80);
  }

  server.on("/", HTTP_GET, handleRoot);
  server.on("/data", HTTP_GET, handleData);
  server.on("/reset", HTTP_POST, handleResetRequest);
  server.on("/cal", HTTP_POST, handleCalibrationRequest);
  server.onNotFound([]() {
    server.send(404, "text/plain", "Not found");
  });
  server.begin();

  Serial.printf("[WIFI] Phat AP \"%s\" (mat khau %s) -> http://%s\n",
                AP_SSID, AP_PASSWORD, WiFi.softAPIP().toString().c_str());
}

void serviceWiFi() {
  const bool connected = WiFi.status() == WL_CONNECTED;
  if (connected != staConnected) {
    staConnected = connected;
    if (connected) {
      Serial.printf("[WIFI] Da vao mang \"%s\": http://%s  (hoac http://%s.local)\n",
                    WIFI_SSID, WiFi.localIP().toString().c_str(), MDNS_NAME);
    } else {
      Serial.println("[WIFI] Mat ket noi mang LAN, van phat AP.");
    }
  }
  server.handleClient();
}

// ------------------------------- SERIAL -------------------------------------
void printSerial() {
  char timeText[16];
  char tempText[12];
  char levelText[40];
  formatElapsed(timeText, sizeof(timeText));

  if (tempValid) {
    snprintf(tempText, sizeof(tempText), "%.2f", temperatureC);
  } else {
    strcpy(tempText, "--.--");
  }

  if (levelValid) {
    snprintf(levelText, sizeof(levelText), "d=%.1f cm | V=%.0f ml (%.0f%%)",
             distanceCm, waterVolumeMl, waterPercent);
  } else {
    strcpy(levelText, "d=-- cm | V=-- ml");
  }

  const float waterJ = waterHeatJ();
  Serial.printf("U=%.3f V | I=%.4f A | P=%.3f W | T=%s C | %s | t=%s | Qd=%.3f kJ | Qn=%s kJ\n",
                busVoltageV, currentA, powerW, tempText, levelText, timeText,
                electricHeatJ() / 1000.0f,
                isnan(waterJ) ? "--" : String(waterJ / 1000.0f, 3).c_str());
}

void handleSerial() {
  char message[128];

  while (Serial.available() > 0) {
    const char c = Serial.read();
    switch (c) {
      case 'r':
      case 'R':
        resetMeasurement();
        break;
      case 'e':
      case 'E':
        calibrateEmpty(message, sizeof(message));
        Serial.printf("[HIEU CHUAN] %s\n", message);
        break;
      case 'f':
      case 'F':
        calibrateFull(message, sizeof(message));
        Serial.printf("[HIEU CHUAN] %s\n", message);
        break;
      case 'd':
      case 'D':
        resetCalibration(message, sizeof(message));
        Serial.printf("[HIEU CHUAN] %s\n", message);
        break;
      case 'p':
      case 'P':
        nextPage(true);
        break;
      default:
        break;
    }
  }
}

// ------------------------------- CLOUD (AI DASHBOARD) -----------------------
// Sửa URL, DEVICE_KEY và WiFi ở đầu file cloud_upload.h (hoặc #define tại đây).
#include "cloud_upload.h"

// ------------------------------- SETUP / LOOP -------------------------------
void setup() {
  Serial.begin(115200);
  delay(300);

  Serial.println();
  Serial.println("==============================================");
  Serial.println("   BINH NHIET LUONG KE THONG MINH 3D - ESP32");
  Serial.println("   INA219 + DS18B20 + HC-SR04 + TFT + WEB");
  Serial.println("==============================================");

  pinMode(BUTTON_PIN, INPUT_PULLUP);
  pinMode(US_TRIG_PIN, OUTPUT);
  digitalWrite(US_TRIG_PIN, LOW);
  pinMode(US_ECHO_PIN, INPUT);
  attachInterrupt(digitalPinToInterrupt(US_ECHO_PIN), onEchoChange, CHANGE);

  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(I2C_FREQUENCY);
  Wire.setTimeOut(50);

  scanI2C();

  tftReady = tftUiBegin();
  if (tftReady) {
    Serial.println("[OK] Man TFT ILI9341.");
  } else {
    Serial.println("[LOI] Khong cap phat duoc bo dem man TFT.");
  }
  drawSplash("Dang khoi dong...", "INA219  DS18B20  SR04", 0.3f);

  inaReady = initIna();
  if (inaReady) {
    Serial.println("[OK] INA219.");
  } else {
    Serial.println("[LOI] Khong tim thay INA219. Kiem tra day va nguon 3V3.");
  }

  ds18b20.begin();
  ds18b20.setResolution(12);
  ds18b20.setWaitForConversion(false);
  ds18b20.requestTemperatures();
  tempState = TEMP_CONVERTING;
  tempTimerMs = millis();

  if (ds18b20.getDeviceCount() == 0) {
    Serial.println("[LOI] Khong tim thay DS18B20. Kiem tra GPIO7 va dien tro 4.7 kΩ.");
  } else {
    Serial.printf("[OK] DS18B20: %u cam bien.\n", ds18b20.getDeviceCount());
  }

  prefs.begin("nlk", false);
  loadCalibration();

  initWiFi();

  char apLine[24];
  snprintf(apLine, sizeof(apLine), "%s", WiFi.softAPIP().toString().c_str());
  drawSplash(AP_SSID, apLine, 1.0f);
  delay(1500);  // Cho người dùng kịp đọc tên WiFi và địa chỉ web

  const uint32_t now = millis();
  lastSampleMs = now;
  lastDisplayMs = now - DISPLAY_PERIOD_MS;
  lastSerialMs = now;
  lastInaRetryMs = now;
  lastEnergyMicros = micros();
  timerStartMs = now;
  pageChangedMs = now;
  usPingMs = now - US_PING_PERIOD_MS;

  Serial.println("----------------------------------------------");
  Serial.println("Lenh: r=reset  e=hieu chuan binh rong  f=hieu chuan day 1.5L");
  Serial.println("      d=thong so mac dinh  p=doi trang man TFT");
  Serial.println("Bat dau do...");

  cloudBegin();  // Gửi số liệu lên AI Dashboard mỗi 5 s
}

void loop() {
  handleSerial();
  serviceButton();
  serviceTouch();
  serviceTemperature();
  serviceUltrasonic();
  serviceWiFi();
  servicePages();
  cloudLoop();

  const uint32_t now = millis();

  // Tự thử lại nếu INA219 bị rút ra hoặc lỗi lúc khởi động.
  if (!inaReady && now - lastInaRetryMs >= I2C_RETRY_MS) {
    lastInaRetryMs = now;
    inaReady = initIna();
    if (inaReady) {
      firstInaSample = true;
      lastEnergyMicros = micros();
      Serial.println("[OK] Da ket noi lai INA219.");
    }
  }

  if (inaReady && now - lastSampleMs >= SAMPLE_PERIOD_MS) {
    lastSampleMs = now;
    readIna219();
  }

  if (now - lastDisplayMs >= DISPLAY_PERIOD_MS) {
    lastDisplayMs = now;
    drawDisplay();
  }

  if (now - lastSerialMs >= SERIAL_PERIOD_MS) {
    lastSerialMs = now;
    printSerial();
  }
}
