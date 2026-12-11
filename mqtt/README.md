# Bình nhiệt lượng kế thông minh — ESP32-S3 → MQTT (EMQX Serverless) → Node.js (Render) → Web 3D

```text
┌──────────────── ESP32-S3 ────────────────┐                    ┌──── Render Web Service (Node.js) ────┐
│ core 1: cảm biến, TFT, an toàn, PTC      │  TLS 8883          │ mqtt.js ──► socket.io ──► trình duyệt │
│ core 0: Wi-Fi + NTP + PubSubClient       │ ─────────────────► │   ▲ last state trong RAM              │
└──────────────────────────────────────────┘  EMQX Serverless   │   └── control_device (đã kiểm tra)    │
      ▲   binh_nuoc/control (QoS 1)          ◄──────────────────┤ /healthz · phục vụ web 3D (public/)    │
      └──────────────────────────────────────────────────────── └────────────────────────────────────────┘
```

| Thư mục | Nội dung |
|---|---|
| [`firmware/binh_nuoc_mqtt/`](firmware/binh_nuoc_mqtt/) | **Phần A** — `binh_nuoc_mqtt.ino`, `secrets.h.example` |
| [`server/`](server/) | **Phần B** — `server.js`, `mqtt.js`, `socket.js`, `config.js`, `package.json`, `.env.example`, [`README.md`](server/README.md) (deploy Render) |
| [`server/public/`](server/public/) | **Phần C** — `index.html`, `style.css`, `js/app.js`, `js/scene.js`, `js/config.js` |
| `server/scripts/` | `fake-device.js` (giả lập ESP32), `local-broker.js` (broker thử trên máy) |
| `server/test/` | 14 test `node:test`, gồm test end-to-end với broker trong tiến trình |

**Phiên bản khuyến nghị:** ESP32 Arduino core ≥ 3.0 (đã biên dịch với 3.3.4), PubSubClient ≥ 2.8, ArduinoJson ≥ 7 (đã dùng 7.4), Adafruit INA219 ≥ 1.2, DallasTemperature ≥ 3.9, Adafruit GFX ≥ 1.11, Adafruit ILI9341 ≥ 1.6. Node.js ≥ 20.12, mqtt.js ≥ 5 (5.16), socket.io ≥ 4.7 (4.8), three 0.169.

---

## 1. Đấu dây

### 1.1 Bảng đấu dây

| Module | Chân module | Nối tới | Ghi chú |
|---|---|---|---|
| INA219 | VCC / GND | ESP32 **3V3** / GND | |
| INA219 | SDA / SCL | **GPIO17 / GPIO18** | Địa chỉ 0x40 |
| TFT ILI9341 2.4"/2.8" | VCC / GND | 3V3 / GND | SPI, 240x320 |
| TFT ILI9341 | CS / DC(RS) / RESET | **GPIO42 / GPIO40 / GPIO41** | |
| TFT ILI9341 | SDI(MOSI) / SCK | **GPIO39 / GPIO47** | LED → 3V3 (không nối GPIO). SDO(MISO) để trống. Đổi chân ở đầu `tft_ui.h` |
| Cảm ứng XPT2046 | T_CLK / T_DIN / T_DO / T_CS / T_IRQ | **để trống** | Không dùng cảm ứng (`TFT_TOUCH 0` trong `tft_ui.h`); bật/tắt PTC trên web/app |
| DS18B20 | VDD / GND | 3V3 / GND | |
| DS18B20 | DQ | **GPIO7** | Điện trở **4,7 kΩ** từ DQ lên 3V3 |
| RCWL-9610A | VCC / GND | ESP32 **3V3** / GND | Không cấp 5 V: ECHO sẽ ra 5 V |
| RCWL-9610A | TRIG | **GPIO13** | |
| RCWL-9610A | ECHO | **GPIO12** | Nối thẳng, không cần điện trở |
| Module relay 1 kênh (có jumper JD-VCC) | Rút jumper; VCC · JD-VCC · GND · IN | **3V3** · **5V** · GND · **GPIO5** | Optocoupler chạy 3,3 V, cuộn relay chạy 5 V |
| Module relay 1 kênh (không có JD-VCC) | VCC · GND · IN | 5V · GND · **GPIO5** | Xem "bẫy 3,3 V" bên dưới |
| Nguồn tổ ong 24 V | V+ / V− | LM2596 IN+ / IN− | **24 V DC, ≥ 3 A**. Cọc L, N, ⏚ là 220 V (xem cảnh báo) |
| LM2596 | OUT+ | Relay **COM** | Chỉnh **12,0 V** bằng đồng hồ **trước** khi nối tải |
| Relay | **NO** (thường hở) | INA219 **VIN+** | Dùng NO: ESP32 mất điện/reset thì PTC tắt. Không dùng NC |
| INA219 | VIN− | PTC cực (+) | INA219 nằm **sau** relay: relay TẮT thì U, I, P đều về 0 |
| PTC | cực (−) | LM2596 **OUT−** | |
| GND chung | | LM2596 OUT− ↔ ESP32 GND | **Bắt buộc** để INA219 đo đúng điện áp |

```text
 ① MẠCH CÔNG SUẤT (dây to ≥ 0,75 mm², dòng ~2–3 A)

 Nguồn tổ ong 24 V  V+ ──► LM2596 IN+      LM2596 OUT+ = 12,0 V
 Nguồn tổ ong 24 V  V− ──► LM2596 IN−
                  ┌────── RELAY ──────┐          ┌──────────┐
 LM2596 OUT+ ───► │ COM          NO ──┼───► VIN+ │  INA219  │ VIN− ───► PTC (+)
                  │   (NC bỏ trống)   │          └──────────┘             [PTC]
                  └───────────────────┘
 LM2596 OUT− ◄───────────────────────────────────────────────────────── PTC (−)
      │
      └──────────────────────────────► GND ESP32   (GND CHUNG, bắt buộc)

 Relay TẮT → NO hở → INA219 và PTC không có điện → U = I = P = 0.
 Relay BẬT → 12 V qua INA219 vào PTC → U ≈ 12 V, I ≈ 1–3 A.
 Chỉ cần 1 relay 1 kênh. Chân VCC/GND/SDA/SCL của INA219 vẫn nối ESP32 như cũ.

 ② MẠCH ĐIỀU KHIỂN RELAY (dây nhỏ)

   Module CÓ jumper JD-VCC (khuyên dùng):  rút jumper ra
      JD-VCC ◄── 5V ESP32      (cuộn relay)
      VCC    ◄── 3V3 ESP32     (đèn optocoupler)
      GND    ◄── GND ESP32
      IN     ◄── GPIO5

   Module KHÔNG có JD-VCC: VCC ◄── 5V, GND ◄── GND, IN ◄── GPIO5
      (firmware chạy GPIO5 kiểu open-drain để relay nhả được)

 ③ CẢM BIẾN

   INA219  VCC→3V3  GND→GND  SDA→GPIO17  SCL→GPIO18
   TFT     VCC→3V3  GND→GND  CS→GPIO42  DC→GPIO40  RESET→GPIO41  SDI→GPIO39  SCK→GPIO47  LED→3V3
   DS18B20 VDD→3V3  GND→GND  DQ→GPIO7  + 4,7 kΩ giữa DQ và 3V3
   RCWL-9610A VCC→3V3  GND→GND  TRIG→GPIO13  ECHO→GPIO12
```

**Đọc số liệu:** INA219 đặt **sau** relay nên khi PTC TẮT, màn TFT và web hiện `U ≈ 0 V, I ≈ 0 A, P ≈ 0 W`. Khi BẬT, `U` phải khoảng 12 V. Nếu `U` chỉ khoảng 5 V thì VIN+ đang lấy nhầm đường 5V của ESP32, hoặc LM2596 chưa chỉnh lên 12 V. Nếu TẮT mà `U` vẫn còn vài volt thì PTC đang đấu vào NC thay vì NO.

**Module relay và firmware:**
- Firmware mặc định `HEATER_ACTIVE_HIGH 0`, đúng cho module relay kích mức **thấp** (đa số module 5 V có optocoupler). Lúc này GPIO5 chạy **open-drain**: BẬT = kéo xuống 0 V, TẮT = thả nổi. Nếu module có jumper H/L và bạn đặt ở **H**, đổi thành `1`.
- Firmware tự đối chiếu dòng INA219 với trạng thái relay: TẮT mà còn > 0,1 A thì báo `relay_stuck`; BẬT mà < 50 mA thì báo `no_current` (Serial `[RELAY]`, dải đỏ `LOI` trên màn TFT, web).
- **Bẫy 3,3 V:** module relay 5 V kích mức thấp, cấp VCC = 5 V, có thể **không nhả** khi ESP32 xuất mức cao 3,3 V. Cách xử lý, chọn một: rút jumper JD-VCC và cấp VCC = 3V3 như bảng trên; hoặc gạt jumper sang H (và đặt `HEATER_ACTIVE_HIGH 1`); hoặc dùng module relay 3,3 V.
- Tiếp điểm relay thông dụng ghi 10 A / 30 VDC, dư cho PTC 12 V khoảng 3 A. Relay cơ bền khoảng 100.000 lần đóng ngắt, đủ cho bật/tắt bằng tay. Không dùng PWM qua relay.

**Thay relay bằng MOSFET (tuỳ chọn):** MOSFET kênh N logic-level (AO3400A, IRLB8721, module D4184) mắc phía âm: PTC (−) → Drain, Source → LM2596 OUT−, GPIO5 → 100 Ω → Gate, 10 kΩ từ Gate xuống Source. Đặt `HEATER_ACTIVE_HIGH 1`. **Không dùng IRLZ44N, IRF520** vì chúng không mở hết ở 3,3 V.

### 1.2 Cảnh báo an toàn

- **LM2596 là mạch hạ áp:** đầu vào phải cao hơn đầu ra khoảng 2 V. Nguồn 12 V **không** cho ra 12 V ổn định; dùng nguồn tổ ong 24 V. LM2596 chịu tối đa 3 A (nên ≤ 2 A nếu không tản nhiệt). PTC lạnh có **dòng khởi động lớn**: đo trước, chọn PTC phù hợp.
- **Nguồn tổ ong cắm thẳng 220 V:** cọc **L, N, ⏚** là đầu vào 220 V, cọc **V+, V−** là đầu ra 24 V DC. Mạch chỉ nối vào V+ và V−. Đấu dây 220 V khi đã rút phích, che kín cọc L/N, đặt nguồn xa nước.
- **Chỉnh LM2596 ra 12,0 V bằng đồng hồ khi chưa nối tải.** Biến trở xuất xưởng có thể đang ở mức khác.
- **Không có cầu chì:** phía sau LM2596 vẫn được bảo vệ nhờ mạch giới hạn dòng và tự ngắt khi quá nhiệt của LM2596. Đoạn từ nguồn tổ ong tới LM2596 thì không có gì bảo vệ, nên dùng nguồn tổ ong có bảo vệ quá dòng/ngắn mạch (loại thông dụng đều có) và đấu đúng cực. PTC và nước nóng gây bỏng: không chạm khi đang chạy.
- **Thử relay trước khi nối PTC:** bấm Bật/Tắt trên web, nghe relay kêu "tách" và đo thông mạch COM–NO bằng đồng hồ.
- **RCWL-9610A chỉ cấp 3,3 V:** ECHO ra bằng đúng VCC, GPIO ESP32-S3 không chịu 5 V.
- **Nối chung GND** giữa nguồn 12 V và ESP32. Không nối 12 V vào bất kỳ chân nào của ESP32.
- INA219 với shunt 0,1 Ω (calibration `32V_2A`) đo tới **3,2 A**. Dòng lớn hơn thì phải đổi shunt và calibration.
- Firmware **không thay thế** cầu chì nhiệt/rơ-le nhiệt phần cứng. Với thiết bị chạy không người trông, nên thêm một cầu chì nhiệt (thermal cutoff) nối tiếp PTC.

---

## 2. Phần A — Firmware ESP32-S3

1. Cài thư viện (Library Manager): **PubSubClient**, **ArduinoJson**, **Adafruit INA219**, **OneWire**, **DallasTemperature**, **Adafruit ILI9341**, **Adafruit GFX**.
2. Copy `secrets.h.example` thành `secrets.h` (đã có trong `.gitignore`), điền Wi-Fi, địa chỉ/user/mật khẩu EMQX và **dán CA** (xem mục 7).
3. Board **ESP32S3 Dev Module**, mở Serial Monitor 115200. Cấu hình trong menu **Tools**:
   - **PSRAM**: `QSPI PSRAM` (chip ghi "Embedded PSRAM 8MB (AP_3v3)"); không chọn OPI.
   - **USB CDC On Boot**: `Disabled` khi cắm cáp vào cổng **UART/COM** của board. Firmware vẫn in log ra cổng này dù mục này đang Enabled.
   - **Upload Speed**: nạp hay lỗi `Invalid head of packet` hoặc `No serial data received` thì hạ xuống `460800` hoặc `115200`; đóng Serial Monitor trước khi nạp.
   - Không thấy cổng COM của ESP32 (chỉ có cổng "Standard Serial over Bluetooth link") là cáp chỉ sạc hoặc thiếu driver CH343: đổi cáp có truyền dữ liệu, cài driver CH343.

### Đổi Wi-Fi khi mang bình đi nơi khác (không cần nạp lại code)

ESP32 biết mạng Wi-Fi theo **2 cách**, dùng được cùng lúc. Mỗi lần cần kết nối, nó quét xung quanh và vào **mạng đã biết có sóng mạnh nhất**. Đang có mạng, nó vẫn quét lại mỗi 60 s và tự chuyển sang mạng đã biết mạnh hơn ít nhất 10 dB (thấy trong 2 lần quét liên tiếp). Không tự chuyển khi PTC đang bật mà sóng còn trên −78 dBm, khi đang mở Wi-Fi cài đặt, hoặc khi bạn vừa tự chọn mạng trên web/app (giữ tới khi rớt mạng).

| Cách | Số mạng | Khi nào dùng |
|---|---|---|
| **Nạp sẵn trong `secrets.h`**: `WIFI_SSID`/`WIFI_PASS` và `WIFI_SSID_2`…`WIFI_SSID_5` | 5 | Biết trước các nơi hay mang tới (nhà, trường, hotspot). Đổi danh sách này thì phải nạp lại code |
| **Lưu bằng điện thoại** qua Wi-Fi cài đặt (bên dưới) | 5 | Đến chỗ mới. Lưu trong bộ nhớ của ESP32, mất điện không mất, **không cần nạp lại code** |

Trên trang cài đặt, ô **"Hoặc gõ tên mạng"** cho phép thêm trước mạng ở **nơi khác** (không có quanh đây). Mạng đó được lưu lại, và ESP32 tự vào khi bạn mang bình tới nơi.

**Thêm mạng ở chỗ mới:**
1. Bật bình. Nếu sau **30 giây** không vào được mạng nào đã nhớ, ESP32 tự phát Wi-Fi cài đặt **`BinhNuoc-XXXX`**. Muốn mở ngay thì **giữ nút BOOT 3 giây**.
2. Màn TFT hiện tên Wi-Fi cài đặt, **mật khẩu** (sinh ngẫu nhiên lần đầu, cố định từ đó về sau) và địa chỉ `192.168.4.1`.
3. Dùng điện thoại kết nối vào `BinhNuoc-XXXX`. Trang cài đặt tự bật lên; nếu không, mở trình duyệt vào `http://192.168.4.1`.
4. Chọn mạng (mạng ẩn thì gõ tên), nhập mật khẩu, bấm **Lưu và kết nối**.
5. Khi màn TFT hiện vạch sóng WiFi và chấm `MQTT` xanh là xong. Wi-Fi cài đặt tự tắt sau 15 giây.

Trên cùng trang có mục **Mạng đã nhớ** để xoá mạng không dùng nữa. Lưu mạng thứ 6 sẽ tự bỏ mạng cũ nhất.

**Cần biết:**
- ESP32-S3 chỉ dùng Wi-Fi **2,4 GHz**. Mạng chỉ có 5 GHz sẽ không hiện trong danh sách.
- Wi-Fi có trang đăng nhập (khách sạn, quán cà phê, Wi-Fi trường cần đăng nhập web) **không dùng được**, vì ESP32 không tự điền trang đăng nhập. Dùng hotspot điện thoại thay thế.
- Trong lúc cài Wi-Fi, cảm biến, màn TFT và các luật an toàn vẫn chạy. PTC sẽ tự tắt nếu mất MQTT quá 60 giây.
- Mật khẩu Wi-Fi được lưu trong bộ nhớ của ESP32 (không mã hoá). Trang cài đặt không bao giờ hiện lại mật khẩu, và chỉ mở được khi điện thoại nối vào Wi-Fi cài đặt.

Code chia đúng các hàm theo đặc tả: `readSensors()`, `updateDisplay()`, `publishData()`, `handleCommand()`, `mqttReconnect()`, `applyHeater(bool)`, cộng thêm `onConnect()`, `wifiMaintain()`, `enforceSafety()`, `controlHeater()`.

### Bản tin `binh_nuoc/data` (mỗi 2 s, không retain)

```json
{"device_id":"binh-nuoc-01","ts":1793424000123,"seq":42,
 "voltage_v":11.982,"current_a":3.6021,"power_w":43.162,"temperature_c":45.31,
 "level_pct":78.4,"distance_cm":11.5,"level_cm":18.5,"tank_cm":23.6,"empty_cm":30.0,"heater_on":true,"heater_enabled":true,
 "target_c":null,"error":null,"safety":null,"rssi":-61,"uptime_s":5230,
 "ack":{"id":"a1b2c3d4e5f6","ok":true,"reason":null}}
```

- Giá trị không đo được là `null` (không gửi -127 hay số rác).
- `voltage_v`, `current_a`, `power_w` là trung bình các lần đọc INA219 (250 ms/lần) trong 2 s.
- `error`: `over_temp` | `relay_stuck` | `temp_sensor` | `ina219` | `no_current` | `level_sensor` | `null`. `relay_stuck`: PTC tắt mà dòng > 0,1 A; `no_current`: PTC bật mà dòng < 50 mA.
- `safety`: lý do lần tắt an toàn gần nhất (`over_temp` | `temp_sensor` | `mqtt_lost`).
- `ack`: chỉ xuất hiện trong bản tin phản hồi ngay sau một lệnh có `id`.

### Danh sách Wi-Fi `binh_nuoc/wifi`

Thiết bị publish (QoS 0, retain) khi vào broker, sau mỗi lần quét và mỗi 60 s. **Chỉ có tên mạng, không có mật khẩu**:

```json
{"device_id":"esp32-lab","current":"Siro","rssi":-55,"ts":1793424000000,
 "known":[{"ssid":"Siro","src":"preset","rssi":-55},{"ssid":"Minh Hiếu","src":"saved","rssi":null}]}
```

`src`: `saved` = lưu bằng Wi-Fi cài đặt trên điện thoại, `preset` = nạp sẵn trong `secrets.h`. `rssi: null` = lần quét gần nhất không thấy sóng. Server giữ bản mới nhất ở `device.wifi` của `/api/dashboard`.

### Lệnh `binh_nuoc/control`

```json
{"cmd":"on","id":"a1b2c3d4e5f6","ts":1793424000000}
{"cmd":"off"}
{"cmd":"set_target","value":60}
{"cmd":"set_target","value":null}
{"cmd":"cal_empty"}
{"cmd":"cal_full"}
{"cmd":"wifi_scan"}
{"cmd":"wifi_connect","value":"Siro"}
```

- `id` và `ts` là tuỳ chọn (server luôn gửi kèm). Thiết bị bỏ lệnh có `ts` lệch quá 30 s.
- `cmd` lạ hoặc JSON sai thì bị bỏ qua và ghi log.
- `on` bị từ chối khi nước ≥ 80 °C hoặc khi không đọc được DS18B20.
- `set_target` (30–80 °C) đặt mốc tự ngắt, lưu vào flash. Gần tới mốc, thiết bị ngắt PTC **sớm hơn** một đoạn (tốc độ tăng × quán tính nhiệt tự học) để nước không nóng quá mốc, rồi tắt hẳn (`safety: "target"`), không tự đun lại. `value: null` = bỏ mốc. Nước đã tới mốc thì `on` bị từ chối với `at_target`.
- `cal_empty`: bình **rỗng**, lưu khoảng cách cảm biến → đáy. `cal_full`: đã đổ **đúng 1,5 L**, lưu chiều cao cột nước ứng với 100 %. Lưu vào flash, mất điện không mất. Bấm trên web ở thẻ Điều khiển → "Hiệu chuẩn mực nước". Từ chối với `no_level` (RCWL-9610A chưa đo được) hoặc `too_low` (cột nước < 2 cm).
- `wifi_scan`: quét lại sóng Wi-Fi rồi gửi lại danh sách. `wifi_connect`: chuyển sang một mạng **đã lưu** (bằng Wi-Fi cài đặt hoặc nạp sẵn trong `secrets.h`); lệnh chỉ mang tên mạng, mật khẩu nằm sẵn trên thiết bị. Thiết bị chờ 1,5 s để kịp gửi xác nhận, rồi thử mạng đó trước; không vào được thì quay về mạng mạnh nhất đã biết. Tên mạng lạ thì bỏ qua. Bấm trên web/app ở thẻ **Kết nối mạng**.
- Khi mực nước đổi ≥ 0,5 %, thiết bị gửi bản tin ngay (tối đa 2 bản tin/giây) thay vì đợi nhịp 2 giây, nên web thấy nước dâng gần như tức thời.

---

## 3. Phần B — Backend Node.js

Xem [`server/README.md`](server/README.md): biến môi trường, chạy local, deploy Render, healthcheck.

## 4. Phần C — Frontend

Server phục vụ luôn web tại `/` (`server/public/`). `three` và `socket.io-client` được phục vụ từ `node_modules` của server qua `/vendor/…`, không dùng CDN. Muốn đặt frontend ở nơi khác: sửa `SERVER_URL` trong `public/js/config.js`, chép kèm thư mục `vendor`, và thêm origin của trang vào `CORS_ORIGIN`.

---

## 5. Giải thích

### 5.1 Luồng dữ liệu

1. ESP32 đọc cảm biến liên tục bằng máy trạng thái (không `delay`). Cứ 2 s nó chụp một bản số liệu, đưa vào hàng đợi FreeRTOS. Task mạng trên core 0 publish bản đó lên `binh_nuoc/data`.
2. EMQX chuyển bản tin tới server (server subscribe QoS 1).
3. Server kiểm tra và làm sạch JSON, lưu **last state**, rồi `emit('sensor_data')` cho mọi trình duyệt.
4. Trình duyệt cập nhật mô hình 3D: màu nước theo nhiệt độ, độ sáng dây đốt theo công suất, chiều cao nước theo `level_pct`.

### 5.2 Vì sao dùng QoS 1 và LWT, và giới hạn của PubSubClient

- **Lệnh điều khiển (server → thiết bị) dùng QoS 1 trên cả hai chặng.** Server publish QoS 1 và chờ PUBACK của broker rồi mới trả ack; thiết bị subscribe QoS 1. Lệnh bật/tắt không được mất lặng lẽ.
- **QoS 1 có thể giao trùng.** Lệnh `on`/`off` lặp lại vô hại vì là lệnh đặt trạng thái, không phải đảo trạng thái. Lệnh bị giao trễ (ví dụ sau khi broker gửi lại) bị thiết bị loại nhờ trường `ts`.
- **`clean session`** được bật ở cả hai phía. Lệnh gửi lúc thiết bị offline **không** bị xếp hàng để chạy về sau. Server cũng từ chối gửi lệnh (`device_offline`) khi thiết bị offline hoặc ngừng gửi số liệu quá 10 s.
- **Giới hạn của PubSubClient:** thư viện này **chỉ publish được QoS 0**; nó subscribe được QoS 1 và đặt được LWT QoS 1. Vì vậy `binh_nuoc/data` thực tế đi **QoS 0**. Với số liệu đo 2 s/lần, mất một bản tin chỉ làm thiếu một điểm, và bản tin sau đã thay thế. Nếu bắt buộc QoS 1 cho số liệu, cần đổi sang thư viện khác (ví dụ client `esp-mqtt` có sẵn trong ESP-IDF/Arduino core 3.x).
- **LWT** (`binh_nuoc/status`, QoS 1, retain): khi thiết bị rớt mạng đột ngột, broker tự phát `{"state":"offline"}` sau khoảng 1,5 × keepAlive (≈ 45 s). Khi kết nối lại, thiết bị publish `{"state":"online"}` (retain), nên server khởi động sau vẫn biết trạng thái. Server còn đánh dấu `stale` nếu 10 s không có số liệu, để báo sớm hơn LWT.

### 5.3 Xử lý mất mạng

| Sự cố | Thiết bị | Server / Web |
|---|---|---|
| Mất Wi-Fi | Máy trạng thái tự thử lại: timeout 15 s/lần, backoff 1 → 2 → 4 … → 30 s. Cảm biến, màn TFT, an toàn vẫn chạy (task riêng) | Hết số liệu → `stale` sau 10 s, LWT → offline sau ~45 s |
| Mất broker | Backoff 2 → 4 → 8 → 16 → 30 s. Hàng đợi số liệu bị xoá (không gửi số liệu cũ). Sau kết nối lại: subscribe lại control, publish online | mqtt.js thử lại mỗi 5 s; `device_status.broker_connected = false` |
| Mất MQTT > 60 s | **Tắt PTC**, ghi `safety = mqtt_lost`. Khi có mạng lại, PTC vẫn TẮT cho tới khi có lệnh `on` mới | |
| Trình duyệt mất server | | socket.io tự kết nối lại vô hạn (1 → 10 s); khi nối lại nhận ngay last state |
| `loop()` bị treo | Watchdog reset sau 5 s; lúc reset GPIO5 thả nổi nên relay nhả, PTC TẮT | |

### 5.4 Phản hồi lệnh

1. Người dùng bấm **Bật PTC**. Cả hai nút bị khoá 1 s. Web gửi `control_device {cmd:"on"}` kèm timeout 5 s.
2. Server kiểm tra lần lượt:
   - giới hạn 1 lệnh/giây/socket;
   - schema (chỉ chấp nhận `cmd`/`value`, client không chọn được topic);
   - broker đang kết nối và thiết bị online.
3. Server publish QoS 1 `{"cmd":"on","id","ts"}` lên `binh_nuoc/control`. Khi broker trả PUBACK, server gọi `ack({ok:true, error:null, id})`. Web hiện "Broker đã nhận lệnh, chờ thiết bị xác nhận…".
4. Thiết bị áp lệnh, đổi chân PTC, rồi **publish ngay** một bản tin `binh_nuoc/data` có `heater_on` mới và `ack:{id, ok, reason}`.
5. Web khớp `ack.id` và hiện "Thiết bị xác nhận: PTC đã BẬT", hoặc lý do bị từ chối. Nếu sau 6 s chưa có xác nhận, web báo để người dùng xem trạng thái thật.

---

## 6. Checklist kiểm thử

Chạy thử không cần phần cứng: `npm run local-broker` và `npm run fake-device` (mục "Chạy local" trong `server/README.md`). Các dòng có đánh dấu ✅ đã được kiểm tra tự động hoặc trên máy với thiết bị giả lập. Các dòng còn lại cần phần cứng thật.

| # | Kiểm tra | Cách làm | Kỳ vọng |
|---|---|---|---|
| 1 | 2 s/bản tin | Dùng MQTTX (client MQTT miễn phí của EMQX) subscribe `binh_nuoc/#`, hoặc xem `seq` trên web | `seq` tăng 1, `ts` cách nhau ≈ 2000 ms |
| 2 | Màn TFT đúng | So với đồng hồ vạn năng và nhiệt kế | V/I/P, °C, mức nước, `PTC BAT/TAT`, vạch WiFi + chấm MQTT xanh; cập nhật 0,5 s, không nháy |
| 3 | Lệnh on/off có phản hồi ✅ | Bấm Bật/Tắt PTC trên web | Trong ≤ 1 s web hiện "Thiết bị xác nhận…", PTC đổi trạng thái, màn TFT đổi theo |
| 4 | Chống bấm liên tục ✅ | Bấm 2 lần trong 1 s | Nút bị khoá 1 s; server trả `rate_limited` nếu gửi bằng tay |
| 5 | Rút Wi-Fi tự nối lại ≤ 30 s | Tắt router 1 phút rồi bật lại | Serial: `WIFI Mat ket noi` → … → `WIFI Da ket noi` và `MQTT Da ket noi` trong ≤ 30 s sau khi router lên |
| 6 | Tắt broker → PTC tắt sau 60 s | Bật PTC, rồi chặn mạng ra Internet (hoặc xoá/đổi mật khẩu user thiết bị trong EMQX) | Sau 60 s: Serial `SAFETY Tat PTC: mqtt_lost`, relay nhả (đo áp trên PTC = 0) |
| 7 | Mở tab mới nhận last state ✅ | Mở thêm một tab | Số liệu và trạng thái thiết bị hiện ngay, không chờ 2 s |
| 8 | LWT ✅ | Rút điện ESP32 | ~45 s sau web hiện "Thiết bị: offline", nút điều khiển bị khoá |
| 9 | Quá nhiệt | Đặt `TEMP_CUTOFF_C` thấp (ví dụ 35) để thử | PTC tắt ngay, web hiện "Quá nhiệt", lệnh `on` bị từ chối khi ≥ 80 °C |
| 10 | Mất DS18B20 | Rút dây DQ | `temperature_c: null`, `error: temp_sensor`, PTC tắt sau 3 lần đọc lỗi |
| 11 | Lệnh rác | Publish `{"cmd":"xyz"}` và `abc` lên `binh_nuoc/control` bằng MQTTX | Serial ghi "Bo qua", PTC không đổi |
| 12 | RCWL-9610A mất sóng | Xem dòng `[RCWL9610] 10s: ping=… ok=…` in kèm `STAT` | `khong_len` nhiều: lỗi điện (VCC 3,3 V, GND chung, dây TRIG/ECHO). `mat_vong` nhiều: cảm biến không thấy mặt nước. `ket_cao` nhiều: rút nguồn cảm biến. Mất < 5 s thì giữ số cũ, chưa báo mất sóng |

## 7. Các chỗ cần điền (`TODO:`)

| Ở đâu | Điền gì |
|---|---|
| `binh_nuoc_mqtt.ino` → `PIN_HEATER`, `HEATER_ACTIVE_HIGH` | Xác nhận GPIO nối chân IN của relay (mặc định **GPIO5**) và kiểu kích: `0` relay mức thấp (mặc định), `1` relay mức cao hoặc MOSFET |
| `binh_nuoc_mqtt.ino` → `SENSOR_TO_BOTTOM_CM`, `TANK_HEIGHT_CM` | Đo bình thật |
| `secrets.h` | Wi-Fi, `MQTT_HOST`, `MQTT_USER`, `MQTT_PASS` của **thiết bị**, `DEVICE_ID` |
| `secrets.h` → `MQTT_CA_CERT` | Dán file `emqxsl-ca.crt` tải ở EMQX → Deployment → Overview. Xác minh bằng lệnh `openssl s_client` ghi trong file. Firmware không kết nối khi chuỗi còn chữ `TODO` |
| Render → Environment | `MQTT_URL`, `MQTT_USERNAME`, `MQTT_PASSWORD` của **server**, `CORS_ORIGIN` = domain Render của bạn |
| `public/js/config.js` → `SERVER_URL` | Chỉ khi đặt frontend ngoài Render |

Không có giá trị bảo mật nào được điền sẵn; mọi bí mật nằm trong `secrets.h` / biến môi trường.

## 8. Ghi chú về các lựa chọn mặc định

- **GPIO5 cho PTC:** không phải chân strapping (0/3/45/46), không dùng cho USB (19/20) hay flash/PSRAM (26–37).
- **Broker là EMQX Serverless thay cho HiveMQ Cloud,** vì HiveMQ Cloud không còn gói miễn phí (chỉ có Starter dùng thử 15 ngày, sau đó trả theo giờ). Code không phụ thuộc hãng broker: đổi broker chỉ cần đổi địa chỉ, user/mật khẩu và CA.
- **Quota miễn phí của EMQX Serverless** (theo tài liệu EMQX, kiểm tra lại khi đăng ký): khoảng 1 triệu phút kết nối, 1 GB lưu lượng và 1 triệu lần thực thi rule mỗi tháng. Dự án dùng 2 kết nối (khoảng 87.000 phút/tháng nếu chạy liên tục). Lưu lượng là giới hạn thật: gửi mỗi 2 s hết khoảng **1,1 GB/tháng nếu chạy 24/7** (cả chiều vào lẫn ra). Nếu chỉ bật khi làm thí nghiệm thì nằm gọn trong quota. Nếu cần chạy liên tục, tăng `PUBLISH_INTERVAL_MS` lên 5000 (khoảng 0,45 GB/tháng). Giữ Spend Limit = 0 để không phát sinh phí.
- **Không dùng broker công cộng** (`broker.emqx.io`, `test.mosquitto.org`): ai cũng publish được vào `binh_nuoc/control`, tức là người lạ có thể bật PTC.
- **Hai user EMQX riêng** cho thiết bị và server, để thu hồi được từng cái độc lập. Nên thêm luật Authorization giới hạn topic cho từng user (xem `server/README.md`).
- **Dịch vụ ngoài thêm vào: máy chủ NTP** (`pool.ntp.org`, `time.google.com`, `time.cloudflare.com`). Bắt buộc vì TLS cần giờ đúng để kiểm hạn chứng chỉ. Không có dịch vụ nào khác ngoài EMQX Serverless và Render.
- **Một thiết bị cho mỗi bộ topic.** Nhiều bình cần thêm `DEVICE_ID` vào topic (ví dụ `binh_nuoc/<id>/data`).
- **`/healthz` luôn trả 200** khi tiến trình sống, kèm `mqtt.connected`. Broker gặp sự cố thì khởi động lại server cũng không giúp gì, còn mqtt.js tự kết nối lại.
