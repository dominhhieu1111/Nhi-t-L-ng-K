# Bình nhiệt lượng kế thông minh (AIoT) — ghi chú cho Claude

Dự án KHKT (lĩnh vực Vật lí): bình đo nhiệt lượng tự đo U, I, P, nhiệt độ, lượng nước; tự tính nhiệt lượng
và **nhiệt dung riêng của nước**; theo dõi, điều khiển qua web/app; có trợ lý AI. Giao diện, tài liệu, log
đều bằng **tiếng Việt** (log Serial viết không dấu).

## Quy ước làm việc

- Làm xong thì **commit và push thẳng lên `main`**, không cần hỏi. Commit message tiếng Việt.
- **Không bao giờ commit**: `mqtt/firmware/binh_nuoc_mqtt/secrets.h`, `emqxsl-ca.crt`, `mqtt/server/.env`,
  `data/`. Không dán khoá/mật khẩu (MQTT, Groq, CONTROL_PIN) vào code, commit hay tài liệu.
- Không bịa số liệu đo trong báo cáo/slide. Số liệu thật đã có ở mục "Số liệu đo thật" bên dưới.
- Sửa `tft_ui.h` thì chép cùng nội dung sang `firmware/test_ina219_esp32/tft_ui.h` (hai bản phải giống nhau).
- Sau khi sửa: `npm test`, `npm run typecheck`, biên dịch firmware (lệnh ở dưới).

## Cấu trúc

| Đường dẫn | Nội dung |
|---|---|
| `mqtt/firmware/binh_nuoc_mqtt/` | **Firmware chính** ESP32-S3: `binh_nuoc_mqtt.ino`, `tft_ui.h` (màn hình), `wifi_setup.h` (Wi-Fi), `secrets.h` (bí mật, không có trong git; mẫu: `secrets.h.example`) |
| `firmware/test_ina219_esp32/` | Firmware độc lập cũ (tự phát web, gửi HTTP `/api/ingest`), dùng chung `tft_ui.h` |
| `server/` | Máy chủ Node.js 22 + Express: `index.js`, `app.js` (API), `lib/*` |
| `web/src/` | Giao diện React + Vite, cài được thành app (PWA) |
| `test/` | Test `node --test` |
| `docs/so-do-dau-day.html` | Sơ đồ đấu dây (cũng đăng làm artifact "Sơ đồ đấu dây bình nhiệt lượng kế") |
| `mqtt/README.md` | Tài liệu chi tiết firmware MQTT, lệnh, cách đổi Wi-Fi, cấu hình Arduino |
| `render.yaml` | Blueprint Render (`autoDeploy: true`) |

## Phần cứng và chân (ESP32-S3 DevKitC-1, PSRAM 8 MB loại AP_3v3)

| Linh kiện | Chân | Ghi chú |
|---|---|---|
| INA219 (shunt 0,1 Ω, I2C 0x40) | SDA GPIO17, SCL GPIO18 | VCC 3V3; đo tối đa ±3,2 A; nối tiếp trên đường dây đốt |
| DS18B20 | DQ **GPIO7** | Điện trở 4,7 kΩ kéo DQ lên 3V3 |
| RCWL-9610A (thay HC-SR04) | TRIG GPIO13, ECHO **GPIO12** | VCC **3V3** (không cấp 5 V), ECHO nối thẳng, không cần điện trở |
| Relay 1 kênh | IN **GPIO5** | Kích mức thấp, open-drain (`HEATER_ACTIVE_HIGH 0`, jumper **L**); DC+ 5 V |
| Màn TFT ILI9341 2,4″ (SPI) | SCK 47, MOSI 39, CS 42, DC 40, RESET 41 | LED → 3V3; SDO để trống; **không dùng cảm ứng** (`TFT_TOUCH 0`, 5 chân T_* để trống) |
| Nút BOOT | GPIO0 | Giữ 3 s: mở Wi-Fi cài đặt `BinhNuoc-XXXX`, trang 192.168.4.1 |

Tránh chân: 0/45/46 (strapping), 19/20 (USB), 43/44 (UART nạp), 26–37 (flash/PSRAM), 38/48 (LED RGB),
**4, 6 và 14 (đã hỏng)**.

**Nguồn và mạch dây đốt:**
```
Nguồn tổ ong 12 V ─(cầu chì 5 A, nên có)─► Relay COM ─► NO ─► INA219 VIN+ ─► VIN− ─► PTC 12 V ─► nguồn V−
Nguồn tổ ong ─► LM2596 số 2 (5,0–5,1 V) ─► chân 5V của ESP32, relay DC+
GND chung bắt buộc: V− nguồn tổ ong = GND ESP32 (thiếu thì INA219 báo U ≈ 1 V khi PTC tắt)
```
- PTC 12 V 30 W loại tự giữ 80 °C, điện trở nguội khoảng 10 Ω (≈ 1,2 A ở 12 V); dòng tụt khi PTC nóng là bình thường.
  Bản PTC 220 V (~3 kΩ) không dùng được.
- Mạch dây đốt không đi qua breadboard (dòng 1–3 A làm rơi áp, nóng lỗ cắm).
- Ổn áp 3,3 V trên board ESP32 yếu: màn TFT (VCC + LED) lấy 3,3 V riêng: module AMS1117-3.3 từ ray 5 V, hoặc
  **tạm** LM2596 số 1 chỉnh 3,3 V lấy từ V+/V− tổ ong (chưa có AMS1117). Chỉ chung GND, không nối vào 3V3 của
  ESP32. Thêm tụ 470–1000 µF trên ray 5 V. Sơ đồ: `docs/so-do-dau-day.html` (bước 1c, 1c tạm).

## Firmware `binh_nuoc_mqtt`

- **2 task:** `loop()` (core 1) đọc cảm biến, luật an toàn, relay, vẽ màn 2 lần/giây; `networkTask` (core 0) Wi-Fi,
  NTP, MQTT TLS cổng 8883 (EMQX Serverless), có backoff khi mất mạng. Hai task trao đổi qua queue và biến atomic.
- **Gửi số liệu** mỗi `PUBLISH_INTERVAL_MS` = 2 s lên `binh_nuoc/data` (U, I, P, T, mực nước, heater_on/enabled,
  target, error, safety, rssi, ack). `binh_nuoc/status` retain + LWT online/offline.
- **`binh_nuoc/wifi`** (retain, khi vào broker, sau mỗi lần quét, mỗi 60 s): tên các mạng đã lưu/nạp sẵn + sóng +
  mạng đang dùng. **Không bao giờ gửi mật khẩu.**
- **Lệnh** `binh_nuoc/control` (JSON, có `id`, `ts`; lệch > 30 s thì bỏ): `on`, `off`, `set_target` (mốc tự ngắt 30–80 °C, lưu flash, null
  = bỏ; ngắt sớm theo quán tính nhiệt tự học để không vượt mốc, tắt hẳn chứ không giữ nhiệt), `cal_empty`, `cal_full`, `wifi_scan`, `wifi_connect` (`value` = tên mạng đã lưu; chờ 1,5 s rồi chuyển, không
  vào được thì quay về mạng mạnh nhất). Thiết bị trả `ack` trong bản tin data kế tiếp.
- **An toàn:** nước ≥ 85 °C tắt PTC, chỉ bật lại khi < 80 °C; mất DS18B20 thì khoá PTC; mất MQTT > 60 s thì tắt;
  relay tắt mà còn dòng > 0,1 A → `relay_stuck`, bật mà < 50 mA → `no_current`; khởi động PTC luôn tắt.
- **Wi-Fi:** tối đa 8 mạng nạp sẵn trong `secrets.h` (`WIFI_SSID`, `WIFI_SSID_2`…`_8`) + 5 mạng lưu bằng Wi-Fi cài
  đặt (NVS); tự vào mạng đã biết có sóng mạnh nhất, đang có mạng vẫn quét mỗi 60 s và tự chuyển sang mạng mạnh hơn
  ≥ 10 dB (không chuyển khi PTC bật mà sóng còn > −78 dBm, hoặc khi người dùng tự chọn mạng trên web).
- **Màn:** không màn chào; vẽ từng khối vào bộ đệm rồi đẩy ra (chống nháy); chờ 300 ms trước khi khởi tạo màn và
  khởi tạo lại màn ở 0,4 s / 1,5 s / 3 s sau mỗi lần relay đổi trạng thái (chống trắng màn do nhiễu nguồn). Báo lỗi "Mat DS18B20
  (GPIO7)", ô "c do … J/kgK" (chỉ firmware độc lập tính được trên máy).
- **RCWL-9610A:** mỗi lượt 3 lần đo lấy trung vị (cần 2 mẫu hợp lệ, hoặc 1 mẫu lệch số cũ ≤ 3 cm); mất tiếng vọng
  < 5 s thì giữ số cũ. Không phát TRIG khi ECHO còn mức cao. Mỗi 10 s in `[RCWL9610] 10s: ping ok khong_len mat_vong
  ket_cao sai -> <chẩn đoán>` khi có lỗi.
- **Log** ra UART0 (cổng UART/COM) qua `LOG_PORT`, kể cả khi bật "USB CDC On Boot". Serial **115200**.

**Arduino:** board `ESP32S3 Dev Module` (gói esp32 3.3.x), PSRAM **`OPI PSRAM`** (QSPI báo lỗi `quad_psram`), USB CDC On Boot `Disabled`
(cắm cổng UART/COM), Upload Speed 460800 nếu nạp hay lỗi. Thư viện: Adafruit INA219 1.2.3, Adafruit GFX 1.13.0,
Adafruit ILI9341 1.7.0, OneWire 2.3.8, DallasTemperature 4.0.6, PubSubClient 2.8, ArduinoJson 7.4.3
(XPT2046_Touchscreen chỉ cần nếu bật lại cảm ứng).

Biên dịch kiểm tra bằng arduino-cli (đặt build path ra ngoài ổ C nếu ổ C gần đầy):
```
arduino-cli compile --fqbn esp32:esp32:esp32s3 --build-path <thư mục build> mqtt/firmware/binh_nuoc_mqtt
```
Cần `secrets.h` thật mới biên dịch được (thiếu thì `#error "Chua co secrets.h…"`).

## Máy chủ (`server/`)

- `lib/mqtt.js`: nối EMQX, làm sạch bản tin data/status/wifi (chỉ giữ trường đã biết), `validateControl`
  (chỉ khoá `cmd`/`value`). `index.js` nối bridge → `service`.
- `lib/run.js`: mỗi lần PTC chuyển TẮT → BẬT là một **lần đo** mới; Q tỏa = ∫P·dt (bỏ qua khoảng mất dữ liệu > 30 s).
- `lib/heat.js`: **c đo = Q tỏa / (m·ΔT)**, `WATER_C = 4180`, chỉ tính khi ΔT ≥ 0,5 °C và nước ≥ 50 ml;
  sai số δ = (c − 4180)/4180. (Hiệu suất H đã bỏ, thay bằng c đo.)
- `lib/service.js`: kho mẫu 24 h, mô phỏng khi chưa có thiết bị, **khối lượng nước nhập tay** (`setWaterMass`, lưu
  `data/settings.json`, dùng thay thể tích cảm biến; **bắt buộc có mới bật được PTC**, xem `missingInputs`), `runPoint` (số liệu tại mốc t), `device().wifi`.
- `lib/energy.js` (Q, c đo, khối lượng đang dùng), `anomaly.js` (luật cảnh báo, có `heat_loss` khi c đo > 2 × 4180),
  `regression.js` (dự đoán: hồi quy tuyến tính 15 phút), `chat.js` (Groq: Llama 3.3, dự phòng GPT-OSS; lỗi thì trợ lý
  nội bộ), `validate.js`.
- API chính: `GET /api/dashboard`, `/api/live`, `/api/run?sec=`, `POST /api/control` và `POST /api/water`
  (header `X-Control-PIN` khi có `CONTROL_PIN`), `POST /api/chat`, `POST /api/ingest` (HTTP, `DEVICE_KEY`).

## Web/app (`web/src/`)

4 trang (`layout.tsx`): **Tổng quan** (chỉ số, mô hình 3D, `ControlCard` bật/tắt PTC + mốc tự ngắt + hiệu chuẩn,
`StatusCard`, `WifiCard` chọn mạng cho ESP32), **Thí nghiệm** (`run.tsx`: ô nhập khối lượng nước, khung thời gian,
bảng mốc, CSV; biểu đồ; `EnergyCard` c đo), **Mực nước**, **Phân tích AI**. Trợ lý AI: `assistant.tsx` (hiện
markdown đậm/mã). Giao diện đã lược bớt chữ thừa — giữ gọn khi sửa. Service worker cache tĩnh, không cache `/api`.

## Lệnh

```
npm ci            # cài
npm test          # 49 test
npm run typecheck
npm run build     # typecheck + vite build ra dist/
npm start         # chạy server (không có MQTT_URL thì chạy mô phỏng)
```

## Deploy Render

Blueprint từ `render.yaml`, tự deploy khi push `main`. Biến môi trường phải tự nhập trên Render: `MQTT_URL`,
`MQTT_USERNAME`, `MQTT_PASSWORD` (user riêng của server trên EMQX), `MQTT_CA_CERT` (tuỳ), `CONTROL_PIN`,
`AI_API_KEY` (+ `AI_BASE_URL`, `AI_MODEL` tuỳ chọn). `DEVICE_KEY` Render tự sinh. ESP32 không gọi thẳng Render nên
đổi Render không cần nạp lại firmware.

## Số liệu đo thật (đã dùng trong báo cáo)

Một lần đun: nhiệt độ ~31 °C (14:13–14:16) → 38,42 °C lúc 14:24 → 40,10 °C lúc 14:27 → ~41 °C lúc 14:28
(đã đo 18 phút 08 giây); Q tỏa 20,89 kJ; điện năng 0,0058 kWh; công suất TB ~19 W; tăng ~0,56 °C/phút.
AI dự đoán lúc 38,38 °C: độ dốc 0,522 °C/phút, còn ~3,1 phút tới 40 °C — thực tế ~3 phút. Lần đó HC-SR04 mất sóng
nên chưa tính được c đo (chưa biết khối lượng nước).

## Việc còn dở / lỗi phần cứng đang gặp

- Cảm biến mực nước: HC-SR04 không đo được, đã thay RCWL-9610A 3,3 V (GPIO14 hỏng, ECHO ở GPIO12); chưa xác nhận chạy
  trong cả hệ thống.
- Màn TFT chớp/tắt và INA219 mất I2C khi chạy nguồn tổ ong: nghi sụt nguồn 3,3 V/5 V, ray breadboard đứt giữa,
  thiếu GND chung → cấp 3,3 V riêng cho màn, thêm tụ, kiểm tra ESP32 có tự khởi động lại (log `[BOOT]` lặp).
- Relay không kêu: kiểm tra DC+ 5 V, DC− GND, IN đúng GPIO5, jumper L.
- Nạp code: máy này ESP32 là **COM4** (CH343); COM3 là Intel AMT. Mở đúng sketch trong repo này, không mở bản cũ
  `D:\khkt\binh_nuoc_mqtt` (IDE hay tự mở lại bản đó). Lỗi
  `Invalid head of packet` khi reset sau nạp thường vô hại.
