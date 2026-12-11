// ============================================================================
//  tft_ui.h — Giao diện màn TFT ILI9341 2.4"/2.8" (240x320, SPI) cho bình nhiệt lượng kế
//
//  Dùng chung cho 2 firmware (binh_nuoc_mqtt và test_ina219_esp32): sketch tự điền
//  struct TftData rồi gọi tftUiDraw(). Không phụ thuộc biến toàn cục của sketch.
//
//  Thư viện: Adafruit GFX >= 1.11, Adafruit ILI9341 >= 1.6 (Library Manager).
//
//  Màn chỉ hiện số đang đo; biểu đồ và lịch sử xem trên web/app.
//  Chống nháy: mỗi khối (thẻ nhiệt độ, bình nước, 3 ô U/I/P, dải trạng thái) được vẽ
//  trọn vào một bộ đệm RAM (GFXcanvas16) rồi đẩy ra màn một lần bằng drawRGBBitmap.
//  Bộ đệm lớn nhất 196x104 px (~40 KB); tổng ~95 KB, ESP32-S3 có PSRAM thì tự nằm ở PSRAM.
//
//  ĐẤU DÂY (ESP32-S3 DevKitC-1 ↔ module ILI9341 SPI, chân in trên module):
//    VCC  → 3V3 (module có ổn áp thì 5V cũng được)     GND → GND
//    CS   → GPIO42     RESET → GPIO41     DC/RS → GPIO40
//    SDI(MOSI) → GPIO39     SCK → GPIO47     LED → 3V3 (đèn nền luôn sáng)
//    Đèn nền ăn 50–100 mA, quá sức một chân GPIO (≤ 40 mA): KHÔNG nối LED thẳng vào GPIO.
//    Muốn tắt/mở đèn nền bằng code thì qua transistor rồi đặt TFT_PIN_BL = chân điều khiển.
//    SDO(MISO) → để trống (màn chỉ ghi).
//
//  CẢM ỨNG: mặc định TẮT (TFT_TOUCH 0). Không nối 5 chân T_* của module, không cần thư viện
//  XPT2046_Touchscreen; bật/tắt PTC trên web/app. Muốn dùng lại cảm ứng: đặt TFT_TOUCH 1,
//  nối T_CLK → GPIO47, T_DIN → GPIO39, T_DO → GPIO21, T_CS → GPIO2 (T_IRQ để trống).
//
//  5 chân màn nằm ở hàng chân bên phải bo (phía GPIO35–48): 42, 41, 40, 39 liền nhau và 47.
//  Né: flash/PSRAM octal (35–37), LED RGB trên bo (38 hoặc 48 tuỳ phiên bản), chân strapping
//  (0, 45, 46), UART nạp code (43/44), USB (19/20). Không trùng I2C (17/18), DS18B20 (7),
//  RCWL-9610A (13/12), relay (5).
//  Chân 39–42 kiêm JTAG nhưng ESP32-S3 debug qua USB nên dùng làm GPIO thường được.
//  SPI đi qua GPIO matrix (không phải chân IOMUX 10–13): hình nhoè/nháy thì hạ TFT_SPI_HZ xuống 20 MHz.
// ============================================================================
#pragma once

#include <Arduino.h>
#include <SPI.h>
#include <Adafruit_GFX.h>
#include <Adafruit_ILI9341.h>
#include <Fonts/FreeSans9pt7b.h>
#include <Fonts/FreeSansBold9pt7b.h>
#include <Fonts/FreeSansBold12pt7b.h>
#include <Fonts/FreeSansBold24pt7b.h>
#include <math.h>

#ifndef TFT_TOUCH
#define TFT_TOUCH 0  // 1: dùng cảm ứng XPT2046 (cần thêm thư viện XPT2046_Touchscreen và 4 dây T_*)
#endif
#if TFT_TOUCH
#include <XPT2046_Touchscreen.h>
#include <Preferences.h>
#include <driver/gpio.h>
#endif

#define TFT_UI_VERSION "giao dien v5 khong cam ung"  // hiện ở góc màn chào để biết đã nạp bản mới

#ifndef TFT_PIN_SCK
#define TFT_PIN_SCK 47
#endif
#ifndef TFT_PIN_MOSI
#define TFT_PIN_MOSI 39
#endif
#ifndef TFT_PIN_CS
#define TFT_PIN_CS 42
#endif
#ifndef TFT_PIN_DC
#define TFT_PIN_DC 40
#endif
#ifndef TFT_PIN_RST
#define TFT_PIN_RST 41
#endif
#ifndef TFT_PIN_BL
#define TFT_PIN_BL -1  // -1: chân LED nối thẳng 3V3. Đặt số GPIO nếu điều khiển đèn nền qua transistor
#endif
#ifndef TFT_SPI_HZ
#define TFT_SPI_HZ 40000000UL  // dây dài/nhiễu thì hạ xuống 20000000
#endif
#ifndef TFT_ROTATION
#define TFT_ROTATION 1  // 1 = nằm ngang, chân cắm bên trái; lật 180° thì đổi thành 3
#endif
#ifndef TOUCH_PIN_MISO
#define TOUCH_PIN_MISO 21  // T_DO
#endif
#ifndef TOUCH_PIN_CS
#define TOUCH_PIN_CS 2    // T_CS
#endif
#ifndef TOUCH_PIN_IRQ
#define TOUCH_PIN_IRQ -1   // -1: không dùng T_IRQ (để trống). Nối T_IRQ vào GPIO1 thì đặt 1
#endif
#ifndef TOUCH_LONG_MS
#define TOUCH_LONG_MS 1000  // giữ bấy lâu mới tính là "giữ" (bật/tắt PTC)
#endif

// Hiệu chuẩn cảm ứng: số thô (0..4095) ứng với mép trái/phải (x0/x1) và mép trên/dưới (y0/y1)
// của màn đã xoay. swap = trục thô X chạy theo chiều dọc màn. test_tft tự đo và lưu vào NVS.
struct TouchCal { int16_t x0 = 300, x1 = 3800, y0 = 300, y1 = 3800; bool swap = false; };

enum TftTouchEv : uint8_t { TOUCH_NONE = 0, TOUCH_TAP, TOUCH_LONG };
struct TftTouch { TftTouchEv ev = TOUCH_NONE; int16_t x = 0, y = 0; };

// Số liệu sketch đưa cho màn hình. NAN = chưa có / không hiển thị.
struct TftData {
  float tempC = NAN, t0C = NAN, targetC = NAN;
  float voltV = NAN, currentA = NAN, powerW = NAN;
  float levelPct = NAN, levelCm = NAN, volumeMl = NAN, distanceCm = NAN;
  float qElecJ = NAN, qWaterJ = NAN, cMeas = NAN;  // cMeas: nhiệt dung riêng đo được, J/(kg.K)
  uint32_t elapsedS = 0;          // thời gian của lần đo
  bool showElapsed = false;       // true: góc phải tiêu đề là thời gian đo; false: giờ thực (clockText)
  const char *clockText = "";     // "14:05" nếu có NTP
  bool heaterOn = false, heaterEnabled = false, hasHeater = false;
  bool wifiOk = false, cloudOk = false, apMode = false;
  const char *cloudLabel = "MQTT";  // (không còn vẽ chữ; giữ để sketch cũ biên dịch được)
  int rssi = 0;
  bool inaOk = false, dsOk = false, usOk = false;
  const char *error = "";         // lỗi nặng nhất, "" nếu không có
  const char *ipText = "";        // IP trong mạng LAN
  const char *apText = "";        // IP khi ESP32 tự phát WiFi
};

namespace tftui {

// --------------------------- bảng màu (RGB565) -------------------------------
constexpr uint16_t rgb(uint8_t r, uint8_t g, uint8_t b) { return ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3); }
constexpr uint16_t C_BG = rgb(18, 15, 12);
constexpr uint16_t C_CARD = rgb(36, 30, 25);
constexpr uint16_t C_CARD2 = rgb(48, 40, 33);
constexpr uint16_t C_LINE = rgb(70, 58, 48);
constexpr uint16_t C_TEXT = rgb(242, 239, 233);
constexpr uint16_t C_MUTED = rgb(168, 156, 142);
constexpr uint16_t C_ORANGE = rgb(242, 103, 34);
constexpr uint16_t C_PEACH = rgb(255, 176, 122);
constexpr uint16_t C_BLUE = rgb(61, 143, 214);
constexpr uint16_t C_BLUE2 = rgb(125, 187, 238);
constexpr uint16_t C_GREEN = rgb(76, 196, 139);
constexpr uint16_t C_RED = rgb(240, 106, 93);
constexpr uint16_t C_YELLOW = rgb(240, 181, 58);

constexpr int16_t W = 320, H = 240;

// --------------------------- vùng màn hình -----------------------------------
//  0..27  tiêu đề | 32..135 thẻ nhiệt độ (trái) + bình nước (phải)
//  140..191 ba ô U / I / P | 196..235 dải trạng thái
struct Box { int16_t x, y, w, h; };
constexpr Box B_HEAD{0, 0, 320, 28};
constexpr Box B_TEMP{8, 32, 196, 104};
constexpr Box B_TANK{210, 32, 102, 104};
constexpr Box B_TILE0{8, 140, 98, 52};
constexpr Box B_TILE1{111, 140, 98, 52};
constexpr Box B_TILE2{214, 140, 98, 52};
constexpr Box B_FOOT{8, 196, 304, 40};

static Adafruit_ILI9341 tft(&SPI, TFT_PIN_DC, TFT_PIN_CS, TFT_PIN_RST);
static GFXcanvas16 *cvHead = nullptr, *cvTemp = nullptr, *cvTank = nullptr, *cvTile = nullptr, *cvFoot = nullptr;
static bool ready = false;
static uint8_t page = 0;
static char noticeText[28] = "";
static uint32_t noticeUntil = 0;

#if TFT_TOUCH
static XPT2046_Touchscreen ts(TOUCH_PIN_CS, TOUCH_PIN_IRQ >= 0 ? TOUCH_PIN_IRQ : 255);
#endif
static bool touchReady = false;
static TouchCal cal;
// trạng thái nhận chạm/giữ
static bool tDown = false, tLongFired = false, tBlocked = false;
static uint8_t tOnCount = 0, tOffCount = 0;
static uint32_t tDownMs = 0, tLastPollMs = 0;
static int16_t tX = 0, tY = 0;
static int16_t tLastRx = 0, tLastRy = 0;  // mẫu thô trước, để bỏ mẫu nhảy lung tung (nhiễu)


// --------------------------- tiện ích vẽ -------------------------------------
static int16_t textW(Adafruit_GFX &g, const char *s) {
  int16_t x1, y1; uint16_t w, h;
  g.getTextBounds(s, 0, 0, &x1, &y1, &w, &h);
  return (int16_t)w + x1;
}

static void text(Adafruit_GFX &g, int16_t x, int16_t y, const char *s, const GFXfont *f, uint16_t c) {
  g.setFont(f); g.setTextColor(c); g.setTextSize(1); g.setCursor(x, y); g.print(s);
}

static void textRight(Adafruit_GFX &g, int16_t right, int16_t y, const char *s, const GFXfont *f, uint16_t c) {
  g.setFont(f); text(g, right - textW(g, s), y, s, f, c);
}

static void textCenter(Adafruit_GFX &g, int16_t cx, int16_t y, const char *s, const GFXfont *f, uint16_t c) {
  g.setFont(f); text(g, cx - textW(g, s) / 2, y, s, f, c);
}

// Font 7-bit không có ký tự "°": vẽ vòng tròn nhỏ.
static void degree(Adafruit_GFX &g, int16_t x, int16_t y, int16_t r, uint16_t c) {
  g.drawCircle(x, y, r, c);
  if (r > 2) g.drawCircle(x, y, r - 1, c);
}

static void fmt(char *buf, size_t n, float v, uint8_t dec, const char *dash = "--") {
  if (isnan(v) || isinf(v)) { snprintf(buf, n, "%s", dash); return; }
  snprintf(buf, n, "%.*f", dec, v);
}

static void push(GFXcanvas16 *cv, const Box &b) {
  if (cv) tft.drawRGBBitmap(b.x, b.y, cv->getBuffer(), b.w, b.h);
}

static void card(Adafruit_GFX &g, int16_t w, int16_t h, uint16_t fill = C_CARD) {
  g.fillScreen(C_BG);
  g.fillRoundRect(0, 0, w, h, 10, fill);
}

static void wifiIcon(Adafruit_GFX &g, int16_t x, int16_t y, int rssi, bool ok) {
  // 4 vạch, cao dần; vạch sáng theo RSSI
  int bars = !ok ? 0 : rssi >= -55 ? 4 : rssi >= -65 ? 3 : rssi >= -75 ? 2 : 1;
  for (int k = 0; k < 4; k++) {
    int16_t h = 4 + k * 3;
    g.fillRect(x + k * 5, y + 13 - h, 3, h, k < bars ? C_TEXT : C_LINE);
  }
}

// ============================================================================
//  CÁC KHỐI
// ============================================================================
static void drawHeader(const TftData &d) {
  GFXcanvas16 &g = *cvHead;
  g.fillScreen(C_BG);
  // logo bình nhỏ: ống nghiệm + nước cam
  g.drawRoundRect(10, 5, 12, 19, 4, C_TEXT);
  g.fillRoundRect(12, 14, 8, 8, 2, C_ORANGE);
  g.drawFastHLine(8, 5, 16, C_TEXT);
  text(g, 30, 20, "NHIET LUONG KE", &FreeSansBold9pt7b, C_TEXT);  // rộng ~150 px, kết thúc trước x = 185
  // góc phải, từ phải sang trái: đồng hồ, vạch WiFi, chấm đám mây (xanh = nối MQTT, đỏ = mất)
  char buf[16];
  if (d.showElapsed) {
    snprintf(buf, sizeof(buf), "%02lu:%02lu:%02lu", (unsigned long)(d.elapsedS / 3600), (unsigned long)((d.elapsedS / 60) % 60), (unsigned long)(d.elapsedS % 60));
  } else {
    snprintf(buf, sizeof(buf), "%s", d.clockText && d.clockText[0] ? d.clockText : "--:--");
  }
  textRight(g, 312, 19, buf, &FreeSansBold9pt7b, C_PEACH);
  const int16_t xr = 312 - textW(g, buf) - 8;   // mép trái đồng hồ
  wifiIcon(g, xr - 18, 6, d.rssi, d.wifiOk);
  if (d.apMode) g.fillRoundRect(xr - 30, 9, 8, 10, 2, C_YELLOW);         // chỉ phát WiFi riêng
  else g.fillCircle(xr - 26, 14, 4, d.cloudOk ? C_GREEN : C_RED);        // trạng thái MQTT/cloud
  g.drawFastHLine(8, 27, 304, C_LINE);
  push(cvHead, B_HEAD);
}

static void drawTempCard(const TftData &d) {
  GFXcanvas16 &g = *cvTemp;
  card(g, B_TEMP.w, B_TEMP.h);
  text(g, 12, 22, "NHIET DO NUOC", &FreeSans9pt7b, C_MUTED);
  char buf[16];
  fmt(buf, sizeof(buf), d.tempC, 1, "--.-");
  text(g, 10, 72, buf, &FreeSansBold24pt7b, C_TEXT);
  const int16_t ux = 10 + textW(g, buf) + 6;
  degree(g, ux + 4, 42, 4, C_ORANGE);
  text(g, ux + 11, 56, "C", &FreeSansBold12pt7b, C_ORANGE);
  // dòng phụ: T0 và ΔT, hoặc nhiệt độ đặt
  char line[32];
  if (!isnan(d.t0C) && !isnan(d.tempC)) {
    snprintf(line, sizeof(line), "T0 %.1f   dT %+.1f", d.t0C, d.tempC - d.t0C);
  } else if (!isnan(d.targetC)) {
    snprintf(line, sizeof(line), "Giu nhiet %.0f C", d.targetC);
  } else {
    line[0] = '\0';
  }
  text(g, 12, 92, line, &FreeSans9pt7b, C_PEACH);
  push(cvTemp, B_TEMP);
}

static void drawTankCard(const TftData &d) {
  GFXcanvas16 &g = *cvTank;
  card(g, B_TANK.w, B_TANK.h);
  // bình đứng bên trái, nước xanh dâng theo %
  const int16_t bx = 10, by = 12, bw = 28, bh = 82;
  const bool ok = d.usOk && !isnan(d.levelPct);
  const float pct = ok ? constrain(d.levelPct, 0.0f, 100.0f) : 0.0f;
  const int16_t wh = (int16_t)(pct / 100.0f * (bh - 4));
  g.fillRoundRect(bx, by, bw, bh, 6, C_CARD2);
  if (wh > 0) {
    g.fillRoundRect(bx + 2, by + bh - 2 - wh, bw - 4, wh, 4, C_BLUE);
    g.drawFastHLine(bx + 3, by + bh - 2 - wh, bw - 6, C_BLUE2);
  }
  g.drawRoundRect(bx, by, bw, bh, 6, C_LINE);
  // cột số bên phải (x 46..96): % lớn, ml bên dưới
  char buf[12];
  text(g, 46, 20, "NUOC", nullptr, C_MUTED);
  if (ok) snprintf(buf, sizeof(buf), "%.0f", pct); else snprintf(buf, sizeof(buf), "--");
  text(g, 46, 52, buf, &FreeSansBold12pt7b, ok ? C_TEXT : C_MUTED);
  text(g, 46 + textW(g, buf) + 3, 38, "%", nullptr, C_MUTED);
  if (ok && !isnan(d.volumeMl)) {
    snprintf(buf, sizeof(buf), "%.0f", d.volumeMl);
    text(g, 46, 78, buf, &FreeSansBold9pt7b, C_BLUE2);
    text(g, 46, 84, "ml", nullptr, C_MUTED);
  } else if (!d.usOk) {
    text(g, 46, 74, "MAT", nullptr, C_RED);
    text(g, 46, 86, "SONG", nullptr, C_RED);
  }
  push(cvTank, B_TANK);
}

static void drawTile(const Box &b, const char *label, float v, uint8_t dec, const char *unit, uint16_t accent, bool ok) {
  GFXcanvas16 &g = *cvTile;
  card(g, b.w, b.h);
  g.fillRoundRect(0, 0, 4, b.h, 2, accent);
  text(g, 12, 17, label, &FreeSans9pt7b, C_MUTED);
  char buf[16];
  fmt(buf, sizeof(buf), ok ? v : NAN, dec);
  text(g, 10, 43, buf, &FreeSansBold12pt7b, ok ? C_TEXT : C_MUTED);
  textRight(g, b.w - 8, 17, unit, &FreeSansBold9pt7b, accent);
  push(cvTile, b);
}

static void drawFooter(const TftData &d) {
  GFXcanvas16 &g = *cvFoot;
  g.fillScreen(C_BG);
  const uint32_t now = millis();
  // thông báo ngắn (ví dụ "Da reset do") đè lên cả dải
  if (noticeText[0] && (int32_t)(noticeUntil - now) > 0) {
    g.fillRoundRect(0, 2, B_FOOT.w, 36, 10, C_ORANGE);
    textCenter(g, B_FOOT.w / 2, 26, noticeText, &FreeSansBold9pt7b, C_BG);
    push(cvFoot, B_FOOT);
    return;
  }
  // lỗi: dải đỏ nhấp nháy viền
  if (d.error && d.error[0]) {
    bool blink = (now / 500) % 2;
    g.fillRoundRect(0, 2, B_FOOT.w, 36, 10, blink ? rgb(90, 28, 24) : rgb(60, 22, 20));
    text(g, 12, 25, "LOI", &FreeSansBold9pt7b, C_RED);
    text(g, 52, 25, d.error, &FreeSansBold9pt7b, C_TEXT);
    push(cvFoot, B_FOOT);
    return;
  }
  // trái: viên PTC BẬT/TẮT (núm tròn không đè lên chữ)
  int16_t mx = 0;
  if (d.hasHeater) {
    g.fillRoundRect(0, 4, 128, 32, 16, d.heaterOn ? C_ORANGE : C_CARD2);
    if (d.heaterOn) {
      text(g, 14, 26, "PTC BAT", &FreeSansBold9pt7b, C_BG);
      g.fillCircle(110, 20, 11, C_TEXT);
    } else {
      g.fillCircle(18, 20, 11, C_MUTED);
      text(g, 38, 26, "PTC TAT", &FreeSansBold9pt7b, C_MUTED);
    }
    mx = 144;
  }
  // phải: nhiệt dung riêng đo được, không có thì Q điện hoặc nhiệt độ đặt
  char buf[32];
  const int16_t right = B_FOOT.w - 4;
  if (!isnan(d.cMeas)) {
    text(g, mx, 26, "c do", &FreeSans9pt7b, C_MUTED);
    snprintf(buf, sizeof(buf), "%.0f J/kgK", d.cMeas);
    textRight(g, right, 30, buf, &FreeSansBold12pt7b, C_PEACH);
  } else if (!isnan(d.qElecJ)) {
    text(g, mx, 26, "Q dien", &FreeSans9pt7b, C_MUTED);
    snprintf(buf, sizeof(buf), "%.2f kJ", d.qElecJ / 1000.0f);
    textRight(g, right, 30, buf, &FreeSansBold12pt7b, C_PEACH);
  } else if (!isnan(d.targetC)) {
    text(g, mx, 26, "Giu nhiet", &FreeSans9pt7b, C_MUTED);
    snprintf(buf, sizeof(buf), "%.0f C", d.targetC);
    textRight(g, right, 30, buf, &FreeSansBold12pt7b, C_PEACH);
  }
  push(cvFoot, B_FOOT);
}

// Trang chi tiết (BOOT nhấn nhanh ở firmware độc lập): nhiệt lượng + mạng.
static void drawDetailPage(const TftData &d) {
  GFXcanvas16 &g = *cvTemp;  // tái dùng 2 bộ đệm thẻ lớn
  card(g, B_TEMP.w, B_TEMP.h);
  text(g, 12, 20, "NHIET LUONG", &FreeSans9pt7b, C_MUTED);
  char buf[24];
  g.setFont(nullptr); g.setTextSize(1);
  if (isnan(d.qElecJ)) snprintf(buf, sizeof(buf), "-- kJ"); else snprintf(buf, sizeof(buf), "%.2f kJ", d.qElecJ / 1000.0f);
  g.setTextColor(C_MUTED); g.setCursor(12, 32); g.print("Q dien");  textRight(g, 184, 44, buf, &FreeSansBold9pt7b, C_TEXT);
  if (isnan(d.qWaterJ)) snprintf(buf, sizeof(buf), "-- kJ"); else snprintf(buf, sizeof(buf), "%.2f kJ", d.qWaterJ / 1000.0f);
  g.setFont(nullptr); g.setTextColor(C_MUTED); g.setCursor(12, 54); g.print("Q nuoc"); textRight(g, 184, 66, buf, &FreeSansBold9pt7b, C_TEXT);
  if (isnan(d.cMeas)) snprintf(buf, sizeof(buf), "c -- J/kgK"); else snprintf(buf, sizeof(buf), "c %.0f J/kgK", d.cMeas);
  text(g, 12, 92, buf, &FreeSansBold12pt7b, C_ORANGE);
  push(cvTemp, B_TEMP);

  GFXcanvas16 &n = *cvTank;
  card(n, B_TANK.w, B_TANK.h);
  text(n, 10, 20, "KET NOI", &FreeSans9pt7b, C_MUTED);
  n.setFont(nullptr); n.setTextSize(1);
  n.setTextColor(C_MUTED); n.setCursor(10, 34); n.print("WiFi");
  n.setTextColor(d.wifiOk ? C_TEXT : C_MUTED); n.setCursor(10, 46); n.print(d.ipText && d.ipText[0] ? d.ipText : "--");
  n.setTextColor(C_MUTED); n.setCursor(10, 62); n.print("AP");
  n.setTextColor(C_YELLOW); n.setCursor(10, 74); n.print(d.apText && d.apText[0] ? d.apText : "--");
  if (d.wifiOk) { snprintf(buf, sizeof(buf), "%d dBm", d.rssi); n.setTextColor(C_MUTED); n.setCursor(10, 90); n.print(buf); }
  push(cvTank, B_TANK);
}

}  // namespace tftui

// ============================================================================
//  API cho sketch
// ============================================================================
// Khởi động SPI + màn. Trả false nếu không cấp phát được bộ đệm.
static bool tftUiBegin() {
  using namespace tftui;
  if (TFT_PIN_BL >= 0) { pinMode(TFT_PIN_BL, OUTPUT); digitalWrite(TFT_PIN_BL, HIGH); }
#if TFT_TOUCH
  pinMode(TOUCH_PIN_CS, OUTPUT);
  digitalWrite(TOUCH_PIN_CS, HIGH);  // nhả T_CS trước khi màn dùng bus
  SPI.begin(TFT_PIN_SCK, TOUCH_PIN_MISO, TFT_PIN_MOSI, TFT_PIN_CS);
#else
  SPI.begin(TFT_PIN_SCK, -1, TFT_PIN_MOSI, TFT_PIN_CS);
#endif
  tft.begin(TFT_SPI_HZ);
#if TFT_TOUCH
  touchReady = ts.begin(SPI);
  // T_DO hở (chưa nối, module không có XPT2046) thì kéo xuống → đọc toàn 0 → bị lọc ở tftUiTouchRaw.
  gpio_pulldown_en((gpio_num_t)TOUCH_PIN_MISO);
  // Có dùng T_IRQ thì kéo lên (không đụng tới ngắt mà thư viện vừa gắn).
  if (TOUCH_PIN_IRQ >= 0) gpio_pullup_en((gpio_num_t)TOUCH_PIN_IRQ);
  ts.setRotation(TFT_ROTATION);
  Preferences p;
  if (p.begin("tftouch", true)) {
    if (p.isKey("x0")) {
      cal.x0 = p.getShort("x0", cal.x0); cal.x1 = p.getShort("x1", cal.x1);
      cal.y0 = p.getShort("y0", cal.y0); cal.y1 = p.getShort("y1", cal.y1);
      cal.swap = p.getBool("sw", cal.swap);
    }
    p.end();
  }
#endif
  tft.setRotation(TFT_ROTATION);
  tft.fillScreen(C_BG);
  cvHead = new GFXcanvas16(B_HEAD.w, B_HEAD.h);
  cvTemp = new GFXcanvas16(B_TEMP.w, B_TEMP.h);
  cvTank = new GFXcanvas16(B_TANK.w, B_TANK.h);
  cvTile = new GFXcanvas16(B_TILE0.w, B_TILE0.h);
  cvFoot = new GFXcanvas16(B_FOOT.w, B_FOOT.h);
  ready = cvHead && cvHead->getBuffer() && cvTemp && cvTemp->getBuffer() && cvTank && cvTank->getBuffer() &&
          cvTile && cvTile->getBuffer() && cvFoot && cvFoot->getBuffer();
  return ready;
}

// Khởi tạo lại chip màn (reset cứng qua chân RST + gửi lại chuỗi lệnh) mà không cấp phát lại bộ đệm.
// Dùng khi nhiễu nguồn (relay đóng/ngắt dòng PTC) làm ILI9341 tự reset và hiện trắng xoá;
// lần vẽ kế tiếp của tftUiDraw sẽ vẽ lại toàn bộ.
static void tftUiRecover() {
  using namespace tftui;
  if (!ready) return;
  tft.begin(TFT_SPI_HZ);
  tft.setRotation(TFT_ROTATION);
  tft.fillScreen(C_BG);
}

// Màn chờ lúc khởi động: logo bình rót nước + 2 dòng chữ + thanh tiến trình (0..1).
static void tftUiSplash(const char *line1, const char *line2, float progress) {
  using namespace tftui;
  if (!ready) return;
  tft.fillScreen(C_BG);
  const int16_t cx = W / 2;
  // bình hình nón (giống logo trên web)
  tft.fillTriangle(cx - 34, 120, cx + 34, 120, cx, 60, C_CARD);
  tft.fillRect(cx - 10, 44, 20, 30, C_CARD);
  tft.fillTriangle(cx - 26, 116, cx + 26, 116, cx, 92, C_ORANGE);
  tft.fillRect(cx - 26, 106, 52, 11, C_ORANGE);
  tft.drawFastHLine(cx - 16, 44, 32, C_TEXT);
  tft.drawLine(cx - 10, 44, cx - 10, 72, C_TEXT); tft.drawLine(cx + 10, 44, cx + 10, 72, C_TEXT);
  tft.drawLine(cx - 10, 72, cx - 36, 120, C_TEXT); tft.drawLine(cx + 10, 72, cx + 36, 120, C_TEXT);
  tft.drawFastHLine(cx - 36, 120, 72, C_TEXT);
  textCenter(tft, cx, 156, "NHIET LUONG KE", &FreeSansBold12pt7b, C_TEXT);
  textCenter(tft, cx, 178, line1, &FreeSans9pt7b, C_PEACH);
  textCenter(tft, cx, 198, line2, &FreeSans9pt7b, C_MUTED);
  tft.setFont(nullptr); tft.setTextSize(1); tft.setTextColor(C_MUTED); tft.setCursor(4, 4); tft.print(TFT_UI_VERSION);
  tft.fillRoundRect(60, 214, 200, 8, 4, C_CARD2);
  tft.fillRoundRect(60, 214, (int16_t)(200 * constrain(progress, 0.0f, 1.0f)), 8, 4, C_ORANGE);
}

// Màn hướng dẫn toàn màn (ví dụ cài WiFi bằng điện thoại). lines có thể chứa "" để bỏ trống.
static void tftUiMessage(const char *title, const char *l1, const char *l2, const char *l3, const char *foot) {
  using namespace tftui;
  if (!ready) return;
  tft.fillScreen(C_BG);
  tft.fillRoundRect(8, 8, 304, 40, 10, C_ORANGE);
  textCenter(tft, W / 2, 34, title, &FreeSansBold12pt7b, C_BG);
  const char *lines[3] = {l1, l2, l3};
  for (int k = 0; k < 3; k++) {
    if (!lines[k] || !lines[k][0]) continue;
    tft.fillRoundRect(8, 58 + k * 50, 304, 42, 10, C_CARD);
    text(tft, 20, 86 + k * 50, lines[k], &FreeSansBold12pt7b, C_TEXT);
  }
  if (foot && foot[0]) textCenter(tft, W / 2, 230, foot, &FreeSans9pt7b, C_MUTED);
}

// Giữ cho sketch cũ biên dịch được: màn không còn vẽ biểu đồ nhiệt độ (xem trên web/app).
static void tftUiPushTemp(float) {}
static void tftUiClearHistory() {}

static void tftUiNotice(const char *s, uint32_t ms = 1500) {
  strncpy(tftui::noticeText, s, sizeof(tftui::noticeText) - 1);
  tftui::noticeText[sizeof(tftui::noticeText) - 1] = '\0';
  tftui::noticeUntil = millis() + ms;
}

// 0 = bảng chính, 1 = nhiệt lượng + kết nối
static void tftUiSetPage(uint8_t p) { tftui::page = p % 2; }
static uint8_t tftUiPage() { return tftui::page; }

// ------------------------------- CẢM ỨNG -------------------------------------
static bool tftUiTouchOk() { return tftui::touchReady; }

// Đọc số thô. Trả true khi đang có chạm thật: lực ép đủ, toạ độ không dính mép 0/4095 (dấu hiệu
// chân T_DO hở), và T_IRQ ở mức LOW nếu có dùng T_IRQ. rx/ry đã theo TFT_ROTATION của thư viện.
static bool tftUiTouchRaw(int16_t &rx, int16_t &ry, int16_t &rz) {
#if TFT_TOUCH
  using namespace tftui;
  if (!touchReady) return false;
  if (TOUCH_PIN_IRQ >= 0 && digitalRead(TOUCH_PIN_IRQ) != LOW) return false;
  const TS_Point pt = ts.getPoint();
  rx = pt.x; ry = pt.y; rz = pt.z;
  if (pt.z < 400) return false;
  if (pt.x < 30 || pt.x > 4065 || pt.y < 30 || pt.y > 4065) return false;
  return true;
#else
  (void)rx; (void)ry; (void)rz;
  return false;
#endif
}

// Số thô → toạ độ điểm ảnh trên màn (0..319, 0..239) theo bảng hiệu chuẩn.
static void tftUiTouchMap(int16_t rx, int16_t ry, int16_t &x, int16_t &y) {
  using namespace tftui;
  const int16_t ax = cal.swap ? ry : rx, ay = cal.swap ? rx : ry;
  x = cal.x1 == cal.x0 ? 0 : (int16_t)constrain((int32_t)(ax - cal.x0) * W / (cal.x1 - cal.x0), 0, W - 1);
  y = cal.y1 == cal.y0 ? 0 : (int16_t)constrain((int32_t)(ay - cal.y0) * H / (cal.y1 - cal.y0), 0, H - 1);
}

static TouchCal tftUiTouchGetCal() { return tftui::cal; }

// Đặt bảng hiệu chuẩn; save = true thì lưu NVS để firmware khác trên cùng board dùng lại.
static void tftUiTouchSetCal(const TouchCal &c, bool save) {
  tftui::cal = c;
#if TFT_TOUCH
  if (save) {
    Preferences p;
    if (p.begin("tftouch", false)) {
      p.putShort("x0", c.x0); p.putShort("x1", c.x1);
      p.putShort("y0", c.y0); p.putShort("y1", c.y1);
      p.putBool("sw", c.swap);
      p.end();
    }
  }
#endif
}

// Gọi thường xuyên trong loop() (cùng task với lệnh vẽ, vì chung bus SPI).
// TOUCH_TAP: chạm rồi nhả nhanh. TOUCH_LONG: giữ >= TOUCH_LONG_MS (báo một lần, lúc đủ thời gian;
// nhả ra sau đó không sinh TAP). Toạ độ là điểm bắt đầu chạm.
// Chạm liên tục > 15 s bị coi là kẹt/nhiễu và bỏ qua cho tới khi nhả hẳn.
static TftTouch tftUiTouchPoll() {
  using namespace tftui;
  TftTouch out;
  if (!touchReady) return out;
  const uint32_t now = millis();
  if (now - tLastPollMs < 15) return out;
  tLastPollMs = now;

  int16_t rx, ry, rz;
  bool on = tftUiTouchRaw(rx, ry, rz);
  // Mẫu thật liền nhau (15 ms) gần như trùng chỗ; nhiễu thì nhảy xa → tính lại từ đầu.
  if (on && tOnCount > 0 && (abs(rx - tLastRx) > 300 || abs(ry - tLastRy) > 300)) tOnCount = 0;
  if (on) { tLastRx = rx; tLastRy = ry; }
  if (on) { tOffCount = 0; if (tOnCount < 255) tOnCount++; }
  else    { tOnCount = 0;  if (tOffCount < 255) tOffCount++; }

  if (!tDown) {
    if (tOnCount >= 2) {  // 2 mẫu liên tiếp (~30 ms) mới tính là bắt đầu chạm
      tDown = true; tLongFired = false; tDownMs = now;
      tftUiTouchMap(rx, ry, tX, tY);
    }
    return out;
  }
  if (tOffCount >= 3) {  // nhả: 3 mẫu không chạm liên tiếp (lực ép XPT2046 hay chập chờn)
    tDown = false;
    const bool wasBlocked = tBlocked;
    tBlocked = false;
    if (!tLongFired && !wasBlocked) { out.ev = TOUCH_TAP; out.x = tX; out.y = tY; }
    return out;
  }
  if (tBlocked) return out;
  if (now - tDownMs > 15000) { tBlocked = true; return out; }
  if (!tLongFired && now - tDownMs >= TOUCH_LONG_MS) {
    tLongFired = true;
    out.ev = TOUCH_LONG; out.x = tX; out.y = tY;
  }
  return out;
}

// Đang giữ tay trên màn (để vẽ phản hồi trong lúc chờ đủ thời gian giữ).
static bool tftUiTouchHeld() { return tftui::tDown && !tftui::tBlocked && !tftui::tLongFired; }

// Điểm (x, y) có nằm trên viên "PTC BAT/TAT" ở dải dưới không (nới rộng cho dễ chạm).
static bool tftUiHitPtc(int16_t x, int16_t y) {
  using namespace tftui;
  return x >= 0 && x < B_FOOT.x + 150 && y >= B_FOOT.y - 6;
}

// Vẽ lại toàn bộ bảng (gọi 2–4 lần/giây). Mỗi khối đẩy ra màn một lần, không xoá màn → không nháy.
static void tftUiDraw(const TftData &d) {
  using namespace tftui;
  if (!ready) return;
  drawHeader(d);
  if (page == 0) {
    drawTempCard(d);
    drawTankCard(d);
  } else {
    drawDetailPage(d);
  }
  // P hiện trên màn = U × I của đúng hai số đang hiện (U làm tròn 0,01 V, I làm tròn 0,001 A),
  // nên bấm máy tính U × I ra đúng số này. Thanh ghi công suất của INA219 và tích U·I chưa làm tròn
  // có thể lệch ở chữ số cuối.
  const float uShown = isnan(d.voltV) ? NAN : roundf(d.voltV * 100.0f) / 100.0f;
  const float iShown = isnan(d.currentA) ? NAN : roundf(d.currentA * 1000.0f) / 1000.0f;
  const float pShown = (isnan(uShown) || isnan(iShown)) ? d.powerW : uShown * iShown;
  drawTile(B_TILE0, "U", uShown, 2, "V", C_BLUE2, d.inaOk);
  drawTile(B_TILE1, "I", iShown, 3, "A", C_YELLOW, d.inaOk);
  drawTile(B_TILE2, "P", pShown, isnan(pShown) || fabsf(pShown) < 100 ? 2 : 1, "W", C_ORANGE, d.inaOk);
  drawFooter(d);
}
