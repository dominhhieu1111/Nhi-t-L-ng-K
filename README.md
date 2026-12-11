# AI Dashboard – Bình nhiệt lượng kế thông minh

Dashboard 3D tiếng Việt cho bình nhiệt lượng kế dùng **ESP32 + INA219 + DS18B20 + RCWL-9610A**:

- Số liệu realtime: ESP32 tự đẩy lên cloud, trang web tự cập nhật mỗi 3 giây.
- Mô hình 3D (Three.js) đổi theo số liệu thật.
- Chatbot AI trả lời bằng số liệu live.
- AI phát hiện bất thường bằng luật, có giải thích và khuyến nghị.
- AI dự đoán nhiệt độ bằng hồi quy tuyến tính.
- Chạy được trên một Web Service duy nhất của Render.

| Desktop | Mobile |
|---|---|
| ![Dashboard desktop](docs/screenshots/desktop.png) | ![Dashboard mobile](docs/screenshots/mobile.png) |

> Ảnh chụp ở **chế độ MÔ PHỎNG** (chưa có thiết bị thật), nên toàn bộ số liệu trong ảnh là dữ liệu giả lập.

> **Dashboard này nhận dữ liệu qua MQTT và điều khiển được PTC.** Firmware ESP32-S3 nằm ở [`mqtt/firmware/binh_nuoc_mqtt/`](mqtt/firmware/binh_nuoc_mqtt/), cách đấu dây và tạo broker EMQX ở [`mqtt/README.md`](mqtt/README.md).
>
> Luồng dữ liệu: ESP32 → EMQX Serverless (TLS 8883) → dashboard (`server/lib/mqtt.js`) → web. Lệnh Bật/Tắt PTC đi ngược lại qua `POST /api/control` (cần `CONTROL_PIN`).
>
> Firmware MQTT chỉ gửi U, I, P, T, mức nước, nên server tự tính Q tỏa, Q thu, T₀ và nhiệt dung riêng đo được c = Q tỏa / (m·ΔT), bắt đầu lần đo mới mỗi khi PTC bật. Cách gửi qua HTTP `/api/ingest` (firmware `cloud_upload.h`) vẫn dùng được. Thư mục `mqtt/server/` là bản server MQTT riêng (Socket.io), chỉ giữ để tham khảo.

### Bật MQTT trên Render (service hiện có, không cần tạo mới)

Vào Render → service → **Environment**, thêm:

| Biến | Giá trị |
|---|---|
| `MQTT_URL` | `mqtts://<Address của EMQX>:8883` |
| `MQTT_USERNAME`, `MQTT_PASSWORD` | user của **server** trong EMQX (khác user của ESP32) |
| `CONTROL_PIN` | mã PIN tuỳ chọn, ≥ 6 ký tự; web hỏi PIN ở lần bấm Bật/Tắt đầu tiên |

Lưu lại thì Render tự deploy lại. Khi ESP32 đang chạy, nhãn trên trang đổi từ "MÔ PHỎNG" sang "Live · MQTT".

---

## 1. Kiến trúc

ESP32 nằm sau NAT của router WiFi nên **không ai gọi vào ESP32 được**. Vì vậy ESP32 chủ động gửi số liệu lên backend:

```text
┌──────────────────────────┐   HTTPS POST /api/ingest     ┌───────────────────────────────┐
│ ESP32                    │   X-Device-Key, JSON mỗi 5 s │ Render Web Service (Node.js)  │
│ INA219 · DS18B20 · SR04  │ ───────────────────────────► │ Express API                   │
│ cloud_upload.h (core 0)  │                              │ ├ lưu chuỗi thời gian 24 h    │
└──────────────────────────┘                              │ │  (RAM + data/*.ndjson)      │
                                                          │ ├ hồi quy 15 phút (OLS)       │
┌──────────────────────────┐   GET /api/dashboard (3 s)   │ ├ luật phát hiện bất thường   │
│ Trình duyệt              │ ◄──────────────────────────► │ ├ chatbot: LLM hoặc nội bộ    │
│ React + Three.js         │   POST /api/chat             │ └ phục vụ dist/ (React build) │
└──────────────────────────┘                              └───────────────────────────────┘
```

| Thành phần | Công nghệ |
|---|---|
| Frontend | React 18, TypeScript, Vite, Three.js (OrbitControls). Biểu đồ vẽ bằng SVG tự viết. Font Be Vietnam Pro + IBM Plex Mono tự host |
| Backend | Node.js ≥ 20, Express 4 (ESM), chỉ có 1 dependency khi chạy |
| Lưu trữ | RAM + file NDJSON append-only, tự cắt còn 24 giờ, đọc lại khi khởi động |
| Test | `node:test` (35 test: hồi quy, bất thường, chat, API) + GitHub Actions |

## 2. Sơ đồ đấu dây

| Thiết bị | Chân ESP32 |
|---|---|
| INA219 + OLED SDA / SCL | GPIO17 / GPIO18 (I2C dùng chung), VCC 3V3 |
| DS18B20 DQ | GPIO7, điện trở kéo lên 4.7 kΩ về 3V3 |
| RCWL-9610A TRIG / ECHO | GPIO13 / GPIO12 (nối thẳng), VCC **3V3** (không cấp 5V) |
| INA219 VIN+ / VIN− | Nguồn + → VIN+ → VIN− → dây đốt; nối chung GND nguồn với ESP32 |

Chi tiết và hình minh hoạ: [`firmware/README.md`](firmware/README.md).

## 3. Chạy local

Yêu cầu Node.js ≥ 20.

```bash
npm ci
```

```bash
npm test
```

```bash
npm run build
```

```bash
npm start
```

Mở http://localhost:3000. Chưa có thiết bị thì dashboard chạy **chế độ MÔ PHỎNG** với sẵn 6 giờ lịch sử.

Phát triển frontend có hot reload: chạy `npm run dev` (API, cổng 3000) và `npm run dev:web` (Vite, cổng 5173, tự proxy `/api`).

Giả lập một ESP32 gửi mẫu thật (khi `.env` có `DEVICE_KEY=abc`):

```bash
curl -X POST http://localhost:3000/api/ingest -H "Content-Type: application/json" -H "X-Device-Key: abc" -d '{"deviceId":"esp32-test","t":31.2,"t0":25,"u":12.01,"i":3.99,"p":47.9,"v":1190,"h":18.7,"d":11.3,"qe":1000,"qw":900,"sec":60}'
```

Ngay khi nhận mẫu thật đầu tiên, server **tắt mô phỏng và xoá sạch dữ liệu giả**. Nhãn trên giao diện chuyển từ "MÔ PHỎNG" sang "Live".

## 4. API

Mọi lỗi có dạng `{ "error": { "code": "...", "message": "..." } }`. Mã HTTP dùng đúng ngữ nghĩa: 400 (body/query sai), 401 (sai key), 404, 413 (body quá lớn), 422 (giá trị sai), 429 (quá nhanh), 500. Đơn vị: °C, V, A, W, ml, cm, %, giây, J, kWh. Giá trị không đo được là `null`.

| Method | Đường dẫn | Mô tả |
|---|---|---|
| GET | `/api/health` | `{ status, mode, samples, uptimeSec }`, dùng cho health check và cron ping |
| GET | `/api/dashboard?minutes=360` | `{ live, insights, series, device, meta }`. `minutes` từ 5 đến 1440 |
| GET | `/api/live` | Mẫu mới nhất + trạng thái thiết bị |
| GET | `/api/history?minutes=360&points=120` | Chuỗi đã gộp trung bình theo khung (`points` từ 10 đến 720) |
| GET | `/api/insights` | `{ regression, anomalies, energy }` |
| POST | `/api/ingest` | Header `X-Device-Key`. Body JSON ≤ 8 KB. Giới hạn 30 lần/phút |
| POST | `/api/control` | Header `X-Control-PIN`. Body `{"cmd":"on"\|"off"}` hoặc `{"cmd":"set_target","value":30–80\|null}`. Trả `202 {ok, id}` khi broker đã nhận lệnh. Thiết bị xác nhận qua `meta.control.lastAck` của `/api/dashboard`. Giới hạn 1 lệnh/giây; sai PIN 10 lần trong 15 phút thì bị khoá. Lỗi: 400, 401, 409 (thiết bị offline; hoặc `missing_inputs`: `on` khi chưa đủ khối lượng nước nhập tay, nhiệt độ, U/I), 429, 503 (chưa có MQTT/mất broker), 504 |
| POST | `/api/water` | Header `X-Control-PIN` (như `/api/control`). Body `{"g":50–5000}` để nhập tay khối lượng nước (gam), dùng thay thể tích RCWL-9610A khi tính Q thu và nhiệt dung riêng, **bắt buộc có trước khi bật PTC**; `{"g":null}` để xoá. Lưu trong `data/settings.json`. Trả `200 {ok, water:{manualG, sensorMl}}`. Lỗi: 400, 401, 422, 429 |
| POST | `/api/chat` | `{ messages: [{ role, content }] }` → `{ reply, suggestions, mode, engine }`. Giới hạn 20 lần/phút |

Các trường của `/api/ingest`: `deviceId`, `t`, `t0`, `u`, `i`, `p`, `v`, `h`, `d`, `pct`, `qe`, `qw`, `cw`, `sec`, `slope`, `r2`, `rssi`, `uptime`, `cap`, `area`, `dEmpty`. Mỗi trường được kiểm tra là số hữu hạn và nằm trong dải vật lý hợp lý (xem `server/lib/validate.js`). Mẫu phải có ít nhất một trong các trường `t`, `u`, `p`.

## 5. Các tính năng AI

### Dự đoán nhiệt độ (`server/lib/regression.js`)

1. **Cửa sổ dữ liệu:** 15 phút gần nhất, cần tối thiểu 30 mẫu.
2. **Lọc ngoại lai:** khớp sơ bộ, loại các điểm có phần dư nằm ngoài **median ± 3·MAD** (MAD có sàn 0,05 °C).
3. **Khớp OLS** `T = a·t + b` (t tính bằng phút), báo: độ dốc °C/phút, **R²**, **MAE trên 20 % cuối** (khớp trên 80 % đầu rồi kiểm tra trên phần còn lại).
4. **ETA đạt 60 °C và 80 °C:** chỉ tính khi độ dốc > 0,02 °C/phút. Kèm đường dự báo cho 10 phút tới.
5. **Độ tin cậy:**
   - Cao: R² ≥ 0,9 và ≥ 90 mẫu.
   - Trung bình: R² ≥ 0,6 và ≥ 45 mẫu.
   - Thấp: các trường hợp còn lại.
   - Khi nhiệt độ gần như phẳng, R² thấp là bình thường, nên lúc đó đánh giá theo MAE.

Giao diện ghi rõ đây là **"hồi quy tuyến tính cục bộ 15 phút"**: chỉ ngoại suy xu hướng gần đây, không cam kết tuyệt đối.

### Phát hiện bất thường (`server/lib/anomaly.js`)

| Luật | Điều kiện | Mức |
|---|---|---|
| Nhiệt độ cao | T ≥ 80 °C (cảnh báo), ≥ 90 °C (nguy hiểm) | warning / critical |
| Nghi lỗi cảm biến | Nhảy > 3 °C giữa 2 mẫu liên tiếp | warning |
| Bất thường điện | P > 60 W hoặc U > 15 V | warning (critical nếu P > 90 W, U > 20 V) |
| Dây đốt không làm nóng | P > 5 W suốt 3 phút nhưng T tăng < 0,2 °C | warning |
| Giảm nhiệt khi cấp điện | Độ dốc < −0,5 °C/phút khi P > 5 W | warning |
| Thiết bị offline | Không nhận mẫu > 30 s | critical |
| Thất thoát nhiệt | c đo > 2 × 4180 J/(kg·K) sau 5 phút gia nhiệt | info |

Mỗi sự kiện có **mức độ, tiêu đề, mô tả, bằng chứng (số liệu cụ thể) và khuyến nghị**. Cùng một luật lặp lại trong 5 phút được gộp thành một sự kiện. Giao diện thể hiện mức độ bằng cả icon lẫn chữ, không chỉ bằng màu.

### Chatbot (`server/lib/chat.js`)

- **Có `AI_API_KEY`:** gọi API OpenAI-compatible (`AI_BASE_URL`, `AI_MODEL`). System prompt chứa số liệu live dạng JSON.
- **Không có key, hoặc LLM lỗi/timeout 15 s:** dùng **Trợ lý nội bộ**.
  - Engine này phân loại ý định thành 8 loại: tổng quan, nhiệt độ, công suất, dự đoán, bất thường, nhiệt dung riêng, kết nối, trợ giúp.
  - Câu trả lời ghép từ số liệu thật.
  - Engine luôn tự xưng là "Trợ lý nội bộ", không giả làm LLM.
- **Giao diện:** có gợi ý câu hỏi, hiệu ứng đang trả lời, và lưu hội thoại trong `sessionStorage`.

### Mô phỏng (`server/lib/simulator.js`)

Mô phỏng dùng mô hình nhiệt 2 nút: dây đốt → nước → môi trường.

- Dây đốt 48 W (12 V, 3 Ω), 1,2 L nước. Nhiệt truyền từ dây đốt sang nước có độ trễ.
- Bộ điều nhiệt bật/tắt theo ngưỡng 45 °C ↔ 68 °C. Nước bay hơi rất chậm.
- Thỉnh thoảng cài lỗi (gai nhiễu cảm biến, điện áp vọt 15,4 V) để minh hoạ phát hiện bất thường.
- Dữ liệu mô phỏng **không bao giờ ghi xuống đĩa**.

## 6. Firmware

Xem [`firmware/README.md`](firmware/README.md). Tóm tắt:

1. Chép `firmware/cloud_upload.h` vào thư mục sketch. Điền `CLOUD_INGEST_URL`, `CLOUD_DEVICE_KEY` và WiFi.
2. Thêm `#include "cloud_upload.h"` ngay trên `void setup()`, thêm `cloudBegin();` cuối `setup()`, thêm `cloudLoop();` trong `loop()`.
3. Hoặc mở thẳng `firmware/test_ina219_esp32/`: sketch này đã gắn sẵn.

ESP32 gửi JSON mỗi 5 giây từ một task riêng trên core 0, nên `loop()` không bị chặn. ESP32 cũng tự tính độ dốc hồi quy trên ring buffer 5 phút.

## 7. Đẩy lên GitHub

Repo đích: `https://github.com/ngyenvy621-art/b-nh-nhi-t-l-ng-k-th-ng-minh`

```bash
git remote add origin https://github.com/ngyenvy621-art/b-nh-nhi-t-l-ng-k-th-ng-minh.git
```

```bash
git push -u origin main
```

GitHub Actions (`.github/workflows/ci.yml`) chạy `npm ci`, `npm test`, `npm run build` và smoke test server trên Node 20 và 22.

## 8. Deploy lên Render

1. Đăng nhập https://dashboard.render.com → **New → Blueprint** → chọn repo này. Render đọc [`render.yaml`](render.yaml):
   - build: `npm ci --include=dev && npm run build`
   - start: `npm start`
   - health check: `/api/health`
2. Render tự sinh `DEVICE_KEY`: vào **Environment** để copy. Nếu muốn dùng LLM thật, nhập `AI_API_KEY` (tuỳ chọn).
3. Sau khi deploy, mở `https://<ten-app>.onrender.com`. Dashboard sẽ ở chế độ MÔ PHỎNG cho tới khi ESP32 gửi mẫu đầu tiên.
4. Điền URL `https://<ten-app>.onrender.com/api/ingest` và `DEVICE_KEY` vào `cloud_upload.h`, rồi nạp lại ESP32.

Không dùng Blueprint thì tạo **Web Service** thủ công: Runtime Node, Build/Start command như trên, Health Check Path `/api/health`, rồi khai báo biến môi trường như mục 9.

## 9. Biến môi trường

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `PORT` | 3000 | Render tự đặt |
| `NODE_ENV` | development | `production`: bắt buộc `DEVICE_KEY`, bật HSTS |
| `DEVICE_KEY` | (trống) | Khoá thiết bị, so sánh an toàn (timing-safe). Trống ở production thì từ chối mọi lần ingest |
| `SIMULATE` | auto | `auto` / `on` / `off` |
| `DATA_DIR` | data | Thư mục lưu `samples.ndjson` |
| `AI_API_KEY` | (trống) | Khoá LLM OpenAI-compatible; trống thì dùng Trợ lý nội bộ |
| `AI_BASE_URL` | tự nhận theo khoá | Endpoint OpenAI-compatible. Bỏ trống: `gsk_…` → Groq, `sk-or-…` → OpenRouter, `AIza…` → Gemini, còn lại → OpenAI |
| `AI_MODEL` | tự chọn | Tên model. Bỏ trống: hỏi `/models` của nhà cung cấp rồi chọn model chat phù hợp (Groq: `llama-3.3-70b-versatile`) |
| `INGEST_RATE_PER_MIN` | 30 | Giới hạn ingest/phút |
| `CHAT_RATE_PER_MIN` | 20 | Giới hạn chat/phút cho mỗi IP |
| `CORS_READ_ORIGINS` | (trống) | Mở CORS cho các endpoint GET, ví dụ `https://site-khac.vn` hoặc `*` |
| `MQTT_URL` | (trống) | `mqtts://<Address EMQX>:8883`. Trống thì tắt MQTT |
| `MQTT_USERNAME` / `MQTT_PASSWORD` | (trống) | User của server trong EMQX; bắt buộc khi có `MQTT_URL` |
| `MQTT_CA_CERT` | (trống) | PEM của CA, tuỳ chọn |
| `CONTROL_PIN` | (trống) | PIN cho `/api/control`. Trống ở production thì từ chối mọi lệnh |

Không commit `.env`. Mẫu cấu hình nằm trong [`.env.example`](.env.example).

## 10. Giới hạn gói Free của Render (đọc kỹ trước khi nói "24/7")

- **Service ngủ** sau khoảng 15 phút không có request. Request đầu tiên sau đó mất khoảng 30–60 s để thức dậy.
  - Nếu ESP32 gửi đều đặn mỗi 5 s, chính các request này giữ service thức. Khi ESP32 tắt, service sẽ ngủ.
  - Có thể dùng cron ping (ví dụ cron-job.org gọi `GET /api/health` mỗi 10 phút). Lưu ý giờ chạy miễn phí mỗi tháng có giới hạn: xem bảng giá hiện hành của Render.
  - Muốn chạy 24/7 thật sự, nâng lên gói **Starter**.
- **Ổ đĩa không bền:** khi redeploy hoặc restart, `data/samples.ndjson` bị xoá trên gói Free. Muốn giữ lịch sử, gắn **Persistent Disk** (gói trả phí) rồi đặt `DATA_DIR` trỏ vào đó, hoặc chấp nhận dashboard bắt đầu lại từ mẫu kế tiếp.
- **Một instance:** rate limit và số liệu nằm trong RAM của instance đó. Không scale ngang được nếu chưa thêm DB dùng chung.

## 11. Bảo mật

- **Ingest:** `X-Device-Key` được so sánh bằng `crypto.timingSafeEqual` trên hash SHA-256. Có rate limit theo IP, body tối đa 8 KB (chat 32 KB), và validate từng trường số.
- **Header bảo mật:** CSP chỉ cho phép `'self'`, cùng `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, và HSTS ở production.
- **Lỗi:** không lộ stack trace; client chỉ nhận `code` và `message`.
- **CORS:** đóng mặc định, chỉ mở cho các endpoint đọc khi khai báo `CORS_READ_ORIGINS`.
- **Bí mật:** không hardcode key nào. `.gitignore` chặn `.env` và `data/`.

## 12. Xử lý lỗi thường gặp

| Hiện tượng | Cách xử lý |
|---|---|
| Dashboard mãi hiện "MÔ PHỎNG" | ESP32 chưa gửi thành công. Xem Serial: `[CLOUD] Gui that bai: HTTP …` |
| ESP32 báo HTTP 401 | Sai `CLOUD_DEVICE_KEY`, hoặc server production chưa đặt `DEVICE_KEY` |
| ESP32 báo HTTP 422 | Một trường nằm ngoài dải hợp lệ; thông báo lỗi nêu rõ trường nào |
| ESP32 báo timeout/-1 lúc đầu | Render Free đang thức dậy; chờ khoảng 1 phút |
| "Thiết bị mất kết nối" | Không có mẫu > 30 s: kiểm tra nguồn và WiFi của ESP32 |
| Build Render lỗi `vite: not found` | Build command phải là `npm ci --include=dev && npm run build` |
| Mô hình 3D trống | Trình duyệt tắt WebGL; trang tự chuyển sang hình tĩnh |
| Chat trả lời "Trợ lý nội bộ" dù đã có key | Xem log Render: `[chat] LLM lỗi…` (sai key/model/base URL) |

## 13. Cấu trúc thư mục

```text
server/            Express API (index.js khởi động, app.js định tuyến)
  lib/             store, simulator, regression, anomaly, energy, chat, validate, ratelimit, service
web/               Frontend React + Three.js (Vite root)
  src/components/  Rail, Topbar, thẻ KPI/dự đoán/bất thường/lịch sử/năng lượng, chat, command palette, 3D
  src/scene/       CalorimeterScene.ts (Three.js)
test/              node:test
firmware/          cloud_upload.h + sketch ESP32 đầy đủ
docs/screenshots/  Ảnh chụp giao diện
```

## 14. Giả định đã chọn

- Bình trụ 1,5 L, tiết diện mặc định 63,62 cm² (Ø 9 cm), cảm biến cách đáy 30 cm. ESP32 gửi `area`, `dEmpty` thật sau khi hiệu chuẩn.
- Ngưỡng bất thường lấy theo đề bài; có thể sửa trong `ANOMALY_LIMITS`.
- Một thiết bị cho mỗi dashboard (nhiều thiết bị cần thêm phân tách theo `deviceId`).
- Thời gian mẫu lấy theo giờ server lúc nhận, vì ESP32 không có RTC.

## Giấy phép

[MIT](LICENSE)
