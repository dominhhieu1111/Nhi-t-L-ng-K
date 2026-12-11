# Firmware ESP32: gửi số liệu lên AI Dashboard

| File | Vai trò |
|---|---|
| [`cloud_upload.h`](cloud_upload.h) | Thư viện gửi số liệu lên `/api/ingest`. Chép vào thư mục sketch của bạn. |
| [`test_ina219_esp32/`](test_ina219_esp32/) | Sketch đầy đủ đã gắn sẵn `cloud_upload.h`: INA219, DS18B20, RCWL-9610A, màn TFT ILI9341, web 3D cục bộ. Mở thư mục này bằng Arduino IDE. |

## 1. Vì sao ESP32 phải tự gửi lên?

ESP32 nằm trong mạng WiFi (sau NAT) nên Render và trình duyệt không gọi vào IP của nó được. Vì vậy luồng dữ liệu đi một chiều:

```text
ESP32 ──HTTPS POST /api/ingest (X-Device-Key)──> Render (Node.js) <──GET /api/dashboard── Trình duyệt
```

## 2. Đấu dây

| Thiết bị | Chân ESP32 | Ghi chú |
|---|---|---|
| INA219 SDA | GPIO17 | I2C |
| INA219 SCL | GPIO18 | |
| INA219 VCC, GND | 3V3, GND | |
| TFT ILI9341 CS / DC / RESET | GPIO42 / GPIO40 / GPIO41 | SPI, sơ đồ đầy đủ ở đầu `tft_ui.h` |
| TFT ILI9341 SDI(MOSI) / SCK | GPIO39 / GPIO47 | LED → 3V3, SDO(MISO) để trống |
| Cảm ứng T_* | để trống | Không dùng cảm ứng (`TFT_TOUCH 0` trong `tft_ui.h`) |
| DS18B20 DQ | GPIO7 | Điện trở kéo lên 4.7 kΩ về 3V3 |
| RCWL-9610A VCC / GND | **3V3** / GND | Không cấp 5 V |
| RCWL-9610A TRIG | GPIO13 | |
| RCWL-9610A ECHO | GPIO12 | Nối thẳng, không cần điện trở |
| Nút BOOT | GPIO0 | Nhấn để đổi trang màn TFT, giữ 1,5 s để reset |

```text
Nguồn + ──> INA219 VIN+ ──> INA219 VIN− ──> Dây đốt + ;  Dây đốt − ──> Nguồn −
Nguồn − ──> GND ESP32 (bắt buộc nối chung GND)
```

## 3. Cấu hình

Sửa đầu file `cloud_upload.h`, hoặc `#define` các macro này trong sketch **trước** dòng `#include "cloud_upload.h"`:

```cpp
#define CLOUD_INGEST_URL     "https://<ten-app>.onrender.com/api/ingest"
#define CLOUD_DEVICE_KEY     "<DEVICE_KEY lấy trong Render → Environment>"
#define CLOUD_WIFI_SSID      "TenWiFi"      // để "" nếu WIFI_SSID trong sketch đã điền
#define CLOUD_WIFI_PASSWORD  "MatKhauWiFi"
#define CLOUD_DEVICE_ID      "esp32-lab-1"  // tuỳ chọn
```

> Thử với server chạy trên máy tính trong cùng mạng LAN: dùng `http://<IP-máy-tính>:3000/api/ingest` (không có `s`). Khi chạy local mà để trống `DEVICE_KEY` trong `.env`, server nhận mọi thiết bị.

## 4. Gắn vào sketch có sẵn: 1 dòng include + 2 dòng gọi hàm

```cpp
#include "cloud_upload.h"     // đặt ngay TRÊN dòng: void setup() {

void setup() {
  // ... code cũ ...
  cloudBegin();               // dòng 1: cuối setup()
}

void loop() {
  // ... code cũ ...
  cloudLoop();                // dòng 2: trong loop()
}
```

`cloud_upload.h` đọc trực tiếp các biến của sketch hiện có: `busVoltageV`, `currentA`, `powerW`, `temperatureC`, `initialTempC`, `waterVolumeMl`, `distanceCm`, `inaReady`, `tempValid`, `levelValid`… và các hàm `electricHeatJ()`, `waterHeatJ()`, `specificHeatMeasured()`, `elapsedSeconds()`. Nếu sketch của bạn đặt tên khác thì đổi các khai báo `extern` ở đầu file cho khớp.

## 5. Hoạt động bên trong

- **Mỗi 5 giây** `cloudLoop()` chụp một mẫu số liệu và đưa vào hàng đợi 1 phần tử (`xQueueOverwrite`): nếu lần gửi trước chưa xong thì mẫu cũ bị thay bằng mẫu mới nhất.
- **Task `cloudUpload` chạy trên core 0** làm HTTPS POST, timeout 15 s. `loop()` không bao giờ bị chặn, nên màn TFT, web cục bộ và tích phân `Q = ∫P·dt` vẫn chạy đều.
- **Hồi quy trên ESP32:** ring buffer 60 mẫu nhiệt độ (5 phút), OLS `T = a·t + b`, gửi `slope` (°C/phút) và `r2`. Server tự tính thêm hồi quy 15 phút có lọc ngoại lai.
- **TLS:** mặc định `setInsecure()` (vẫn mã hoá nhưng không kiểm chứng chỉ) cho đơn giản. Muốn chặt chẽ hơn, dùng `setCACert()` với root CA của Render.

JSON gửi đi (giá trị không đo được là `null`):

```json
{"deviceId":"esp32-binh-nhiet","u":12.012,"i":3.9954,"p":47.993,"t":52.31,"t0":25.06,
 "v":1195.2,"h":18.79,"d":11.21,"pct":79.7,"qe":92011.4,"qw":81022.7,"cw":4740,
 "slope":0.5523,"r2":0.998,"cap":1500,"area":63.62,"dEmpty":30.00,"sec":1920,"uptime":2004,"rssi":-61}
```

## 6. Serial Monitor

| Dòng | Ý nghĩa |
|---|---|
| `[CLOUD] Gui len https://… moi 5000 ms` | Đã khởi động task gửi |
| `[CLOUD] Gui that bai: HTTP 401 …` | Sai `CLOUD_DEVICE_KEY` |
| `HTTP 422` | Số liệu ngoài dải hợp lệ (xem thông báo đi kèm) |
| `HTTP 429` | Gửi quá nhanh: giữ chu kỳ ≥ 2 s |
| `HTTP -1 / connection refused / read Timeout` | Sai URL, mất WiFi, hoặc Render đang thức dậy (chờ khoảng 1 phút) |

## 7. Biên dịch

- Board: **ESP32S3 Dev Module** (hoặc ESP32 Dev Module).
- Thư viện: Adafruit INA219, Adafruit ILI9341, Adafruit GFX, OneWire, DallasTemperature.
- Đã biên dịch thử với core ESP32 3.3.4 cho ESP32-S3: chương trình dùng ~1,18 MB (89 % phân vùng mặc định 1,25 MB), RAM 15 %.
- Nếu thêm tính năng mà báo *Sketch too big*: **Tools → Partition Scheme → Huge APP (3MB No OTA)**, hoặc chọn đúng dung lượng flash của board (ví dụ 8MB/16MB).
