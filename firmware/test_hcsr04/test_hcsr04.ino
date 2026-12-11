/*
  ============================================================================
  TEST RIÊNG ESP32-S3 + HC-SR04, CHỈ DÙNG 1 ĐIỆN TRỞ 4,7 kΩ
  ============================================================================
  Không Wi-Fi, không MQTT, không cần thư viện. Tháo hết module khác ra khỏi ESP32,
  rút phích nguồn tổ ong, chỉ cấp điện bằng cáp USB.

  ĐẤU DÂY (4 dây + 1 điện trở):

    HC-SR04            ESP32-S3
    VCC  ------------> 3V3   (thử trước; không đo được thì chuyển sang 5V)
    TRIG ------------> GPIO13
    ECHO --[4,7 kΩ]--> GPIO12   (điện trở nối tiếp, vàng - tím - đỏ)
    GND  ------------> GND

  Vì sao thử 3V3 trước: ECHO ra đúng bằng VCC. Cấp 3,3 V thì ECHO chỉ 3,3 V, an toàn cho
  GPIO12. Nhiều HC-SR04 đời cũ chỉ chạy 5 V, khi đó mới chuyển VCC sang 5V: điện trở 4,7 kΩ
  hạn dòng vào GPIO12 còn dưới 0,5 mA nhưng KHÔNG hạ áp về 3,3 V như cầu chia, nên chỉ dùng
  để thử. Lắp chính thức thì dùng cầu chia 1 kΩ / 2 kΩ. Tuyệt đối không nối thẳng ECHO 5 V.

  NẠP: board "ESP32S3 Dev Module", USB CDC On Boot "Disabled", Port COM4.
  XEM: Serial Monitor 115200.
  ============================================================================
*/
#include <Arduino.h>

#define PIN_TRIG 13
#define PIN_ECHO 12

#define NHIET_DO_C 28.0f        // nhiệt độ không khí, để tính tốc độ âm
#define SO_LAN_DO 5             // mỗi lượt đo 5 lần, lấy trung vị
#define NGHI_GIUA_2_LAN_MS 70   // HC-SR04 cần >= 60 ms giữa hai lần phát
#define NGHI_GIUA_2_LUOT_MS 500
#define CHO_ECHO_LEN_US 10000   // bình thường ECHO lên sau khoảng 0,5 ms
#define CHO_ECHO_XUONG_US 250000  // không gặp vật: ECHO cao 38 ms, có bản tới 200 ms
#define GAN_NHAT_CM 2.0f
#define XA_NHAT_CM 400.0f

// Bật "USB CDC On Boot" thì Serial chuyển sang cổng USB; log vẫn ra cổng UART/COM.
#if ARDUINO_USB_CDC_ON_BOOT
#define LOG_PORT Serial0
#else
#define LOG_PORT Serial
#endif

enum KetQua : uint8_t { DO_DUOC, ECHO_CAO_SAN, ECHO_KHONG_LEN, ECHO_KHONG_XUONG, NGOAI_TAM, SO_KET_QUA };

static uint32_t tongLuot = 0, luotTot = 0, loiLienTiep = 0;

static KetQua doMotLan(float &cm) {
  if (digitalRead(PIN_ECHO) == HIGH) return ECHO_CAO_SAN;

  digitalWrite(PIN_TRIG, LOW);
  delayMicroseconds(4);
  digitalWrite(PIN_TRIG, HIGH);
  delayMicroseconds(12);
  digitalWrite(PIN_TRIG, LOW);

  const uint32_t batDau = micros();
  while (digitalRead(PIN_ECHO) == LOW) {
    if (micros() - batDau > CHO_ECHO_LEN_US) return ECHO_KHONG_LEN;
  }
  const uint32_t len = micros();
  while (digitalRead(PIN_ECHO) == HIGH) {
    if (micros() - len > CHO_ECHO_XUONG_US) return ECHO_KHONG_XUONG;
  }
  const uint32_t xungUs = micros() - len;

  const float vAmCmMoiUs = (331.3f + 0.606f * NHIET_DO_C) / 10000.0f;
  cm = xungUs * vAmCmMoiUs / 2.0f;
  return (cm < GAN_NHAT_CM || cm > XA_NHAT_CM) ? NGOAI_TAM : DO_DUOC;
}

// Tự kiểm tra dây thay cho đồng hồ đo. Điện trở kéo trong chip khoảng 45 kΩ, lớn hơn nhiều so với
// 4,7 kΩ: có HC-SR04 giữ ECHO ở mức thấp thì kéo lên vẫn đọc LOW, dây hở thì đọc HIGH.
static void kiemTraDay() {
  digitalWrite(PIN_TRIG, HIGH);
  delayMicroseconds(20);
  const bool trigCao = digitalRead(PIN_TRIG);
  digitalWrite(PIN_TRIG, LOW);
  delayMicroseconds(20);
  const bool trigThap = !digitalRead(PIN_TRIG);
  delay(300);  // xung vừa rồi làm HC-SR04 phát một lần: chờ nó xong

  pinMode(PIN_ECHO, INPUT_PULLUP);
  delay(5);
  const bool keoLen = digitalRead(PIN_ECHO);
  pinMode(PIN_ECHO, INPUT_PULLDOWN);
  delay(5);
  const bool keoXuong = digitalRead(PIN_ECHO);

  if (!trigCao) LOG_PORT.println("  [DAY] TRIG (GPIO13) khong len muc cao -> day TRIG cham GND hoac chan GPIO13 hong");
  else if (!trigThap) LOG_PORT.println("  [DAY] TRIG (GPIO13) khong xuong muc thap -> day TRIG cham 3V3/5V hoac chan GPIO13 hong");
  else LOG_PORT.println("  [DAY] TRIG (GPIO13): chan ESP32 tot");

  if (keoXuong) {
    LOG_PORT.println("  [DAY] ECHO (GPIO12) luon CAO -> cham 3V3/5V, HC-SR04 treo (rut VCC cam lai), hoac GPIO12 hong");
  } else if (keoLen) {
    LOG_PORT.println("  [DAY] ECHO (GPIO12) ho mach -> day ECHO / dien tro 4.7k chua noi toi GPIO12, hoac HC-SR04 thieu GND");
  } else {
    LOG_PORT.println("  [DAY] ECHO (GPIO12): co HC-SR04 (hoac day cham GND)");
  }
}

static void inNguyenNhan(KetQua kq) {
  switch (kq) {
    case ECHO_CAO_SAN:
      LOG_PORT.println("[LOI] ECHO dang CAO truoc khi phat -> HC-SR04 bi treo hoac ECHO cham nguon. Rut VCC cam lai.");
      break;
    case ECHO_KHONG_LEN:
      LOG_PORT.println("[LOI] Da phat TRIG nhung ECHO khong len -> VCC thieu (dang 3V3 thi thu 5V), day TRIG/ECHO sai, hoac HC-SR04 hong.");
      break;
    case ECHO_KHONG_XUONG:
      LOG_PORT.println("[LOI] ECHO len roi khong xuong -> HC-SR04 treo hoac nguon yeu.");
      break;
    case NGOAI_TAM:
      LOG_PORT.println("[LOI] Co xung nhung ngoai 2-400 cm -> day dau tot, dat vat phang cach 10-50 cm truoc cam bien.");
      break;
    default:
      break;
  }
}

void setup() {
  pinMode(PIN_TRIG, OUTPUT);
  digitalWrite(PIN_TRIG, LOW);
  pinMode(PIN_ECHO, INPUT_PULLDOWN);  // dây hở thì đọc LOW chắc chắn, không bắt nhiễu

  Serial.begin(115200);
#if ARDUINO_USB_CDC_ON_BOOT
  Serial0.begin(115200);
#endif
  delay(500);

  LOG_PORT.println();
  LOG_PORT.println("=== TEST HC-SR04, 1 dien tro 4.7k ===");
  LOG_PORT.println("VCC->3V3 (khong duoc thi 5V)  TRIG->GPIO13  ECHO->[4.7k]->GPIO12  GND->GND");
  kiemTraDay();
}

void loop() {
  float mau[SO_LAN_DO];
  uint8_t soMau = 0;
  uint8_t dem[SO_KET_QUA] = {0};

  for (uint8_t i = 0; i < SO_LAN_DO; i++) {
    float cm = 0;
    const KetQua kq = doMotLan(cm);
    dem[kq]++;
    if (kq == DO_DUOC) {
      uint8_t j = soMau++;
      while (j > 0 && mau[j - 1] > cm) {  // chèn theo thứ tự tăng dần
        mau[j] = mau[j - 1];
        j--;
      }
      mau[j] = cm;
    }
    delay(NGHI_GIUA_2_LAN_MS);
  }

  tongLuot++;
  if (soMau > SO_LAN_DO / 2) {
    luotTot++;
    loiLienTiep = 0;
    LOG_PORT.printf("[OK] %6.1f cm   (%u/%u lan, lech %.1f cm)   tot %lu/%lu luot\n", mau[soMau / 2], soMau, SO_LAN_DO,
                    mau[soMau - 1] - mau[0], (unsigned long)luotTot, (unsigned long)tongLuot);
  } else {
    uint8_t nhieuNhat = ECHO_CAO_SAN;
    for (uint8_t k = ECHO_CAO_SAN; k < SO_KET_QUA; k++) {
      if (dem[k] > dem[nhieuNhat]) nhieuNhat = k;
    }
    inNguyenNhan((KetQua)nhieuNhat);
    if (loiLienTiep++ % 5 == 0) kiemTraDay();  // lỗi kéo dài: kiểm tra dây lại sau mỗi 5 lượt
  }
  delay(NGHI_GIUA_2_LUOT_MS);
}
