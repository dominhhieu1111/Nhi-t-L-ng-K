# Backend MQTT ↔ Socket.io (Phần B)

| File | Vai trò |
|---|---|
| `config.js` | Đọc biến môi trường, kiểm tra, **fail-fast** nếu thiếu. Không đưa bí mật vào log |
| `mqtt.js` | Kết nối EMQX Serverless qua TLS (`reconnectPeriod` 5 s, `connectTimeout` 10 s, clientId ngẫu nhiên). Subscribe `binh_nuoc/data` và `binh_nuoc/status` (QoS 1), parse JSON an toàn, publish lệnh QoS 1 |
| `socket.js` | Socket.io: `sensor_data`, `device_status`, last state cho client mới. Nhận `control_device`: kiểm tra schema, giới hạn 1 lệnh/giây/socket, trả `ack({ok, error, id})` |
| `server.js` | Express: `/healthz`, file tĩnh `public/`, `/vendor/…`. Graceful shutdown khi nhận SIGTERM |
| `public/` | Frontend 3D (Phần C) |
| `scripts/fake-device.js` | Giả lập ESP32: cùng topic, JSON, LWT, luật an toàn |
| `scripts/local-broker.js` | Broker MQTT cục bộ không TLS, chỉ để thử |

## Biến môi trường

| Biến | Bắt buộc | Ví dụ / ghi chú |
|---|---|---|
| `MQTT_URL` | ✔ | `mqtts://xxxxxxxx.ala.ap-southeast-1.emqxsl.com:8883`. Không chứa user/mật khẩu. Production bắt buộc `mqtts://` |
| `MQTT_USERNAME` | ✔ | Credential **của server** (khác của ESP32) |
| `MQTT_PASSWORD` | ✔ | |
| `CORS_ORIGIN` | ✔ | `https://ten-app.onrender.com`. Nhiều origin cách nhau dấu phẩy. Trang do chính server phục vụ luôn được phép |
| `MQTT_CA_CERT` | | PEM, có thể viết `\n` trên 1 dòng. Bỏ trống thì dùng kho CA có sẵn của Node (đã tin CA công khai của EMQX Serverless) |
| `PORT` | | Render tự đặt; local mặc định 3000 |
| `NODE_ENV` | | `production` trên Render |

## Sự kiện Socket.io

| Hướng | Sự kiện | Dữ liệu |
|---|---|---|
| server → web | `sensor_data` | Bản tin đã làm sạch từ `binh_nuoc/data`, kèm `received_at` |
| server → web | `device_status` | `{device_id, online, stale, last_seen, fw, broker_connected}` |
| web → server | `control_device` | `{cmd:"on"\|"off"}` hoặc `{cmd:"set_target", value: 30–80 \| null}`; ack `{ok, error, id}` |

Mã lỗi có thể nhận trong ack: `rate_limited`, `invalid_payload`, `unexpected_field`, `invalid_cmd`, `invalid_value`, `broker_offline`, `device_offline`, `publish_failed`, `publish_timeout`.

## Chạy local

Không cần tài khoản EMQX: mở 3 terminal trong thư mục `mqtt/server`.

```bash
npm ci
```

```bash
npm run local-broker
```

Tạo `.env` từ `.env.example`, đặt `MQTT_URL=mqtt://localhost:1883`, `MQTT_USERNAME`/`MQTT_PASSWORD` tuỳ ý, `CORS_ORIGIN=http://localhost:3000`. Sau đó:

```bash
npm run dev
```

```bash
npm run fake-device
```

Mở http://localhost:3000. Với EMQX thật thì chỉ cần đổi `MQTT_URL` và credential trong `.env`. `fake-device` nên dùng credential thiết bị qua `FAKE_DEVICE_USERNAME`/`FAKE_DEVICE_PASSWORD`.

Chạy test (gồm end-to-end với broker trong tiến trình):

```bash
npm test
```

## Deploy lên Render

1. **EMQX Serverless** (https://www.emqx.com/en/cloud/serverless-mqtt, có quota miễn phí hằng tháng):
   - Tạo deployment **Serverless**, chọn region gần Việt Nam (ví dụ Singapore). Giữ **Spend Limit = 0** để hết quota thì dừng chứ không tính tiền.
   - **Deployment → Overview:** ghi lại **Address** và cổng **MQTT over TLS/SSL (8883)**, tải **CA Certificate** (`emqxsl-ca.crt`) để dán vào `secrets.h` của ESP32.
   - **Access Control → Authentication:** tạo 2 user: `esp32-binh-nuoc` (cho ESP32) và `server-binh-nuoc` (cho server).
   - (Nên làm) **Access Control → Authorization:** chỉ cho `esp32-binh-nuoc` publish `binh_nuoc/data`, `binh_nuoc/status` và subscribe `binh_nuoc/control`; chỉ cho `server-binh-nuoc` subscribe `binh_nuoc/data`, `binh_nuoc/status` và publish `binh_nuoc/control`.
2. **Render → New → Web Service**, chọn repo, rồi đặt:
   - **Root Directory:** `mqtt/server`
   - **Runtime:** Node
   - **Build Command:** `npm ci --omit=dev`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/healthz` (phần Advanced)
3. **Environment:**
   - `NODE_VERSION=22`, `NODE_ENV=production`
   - `MQTT_URL=mqtts://<Address của EMQX>:8883`
   - `MQTT_USERNAME`, `MQTT_PASSWORD` (user `server-binh-nuoc`)
   - `CORS_ORIGIN=https://<ten-app>.onrender.com`. **TODO:** điền domain thật sau khi Render cấp.
4. Deploy, rồi mở `https://<ten-app>.onrender.com/healthz`. Kỳ vọng `"mqtt":{"connected":true}`.
5. Nạp firmware ESP32 với credential của thiết bị. Web sẽ hiện "Thiết bị: online".

**Lưu ý gói Free của Render:**

- Service ngủ sau ~15 phút không có request HTTP. Kết nối MQTT đi ra ngoài **không** giữ service thức, nên khi không ai mở web thì server ngủ.
- ESP32 vẫn chạy bình thường lúc đó, vì nó nối thẳng vào EMQX chứ không qua server. Luật "mất MQTT > 60 s" không bị kích hoạt.
- Khi có người mở web, service thức dậy sau ~30–60 s và nhận ngay bản tin kế tiếp. Last state trong RAM bị mất khi service ngủ.
- Muốn luôn sẵn sàng thì dùng gói Starter.

**Graceful shutdown:** khi Render gửi SIGTERM (deploy mới), server đóng socket, ngắt MQTT gọn, rồi thoát. Tối đa 10 s.
