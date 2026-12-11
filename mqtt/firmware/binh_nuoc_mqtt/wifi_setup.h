zq// ============================================================================
//  wifi_setup.h — Nhớ tối đa 5 mạng Wi-Fi + trang cài Wi-Fi bằng điện thoại
// ============================================================================
//  • Mỗi lần cần kết nối: quét Wi-Fi xung quanh, thử các mạng ĐÃ NHỚ có mặt,
//    mạng sóng mạnh nhất trước. Mạng trong secrets.h (WIFI_SSID) cũng được thử.
//    Nhiều cục phát cùng tên: vào đúng cục phát mạnh nhất (theo BSSID).
//  • Đang có mạng vẫn quét lại mỗi 60 s: mạng đã nhớ nào mạnh hơn mạng đang dùng ít nhất
//    ROAM_MARGIN_DB trong 2 lần quét liên tiếp thì tự chuyển sang. Không tự chuyển khi
//    PTC đang bật mà sóng còn dùng được (kẻo đứt số liệu giữa lần đo), khi đang mở trang cài đặt,
//    hoặc khi người dùng tự chọn mạng trên web/app (giữ mạng đó tới khi rớt mạng).
//  • Không vào được mạng nào trong 30 s, hoặc giữ nút BOOT 3 s: ESP32 phát Wi-Fi
//    cài đặt "BinhNuoc-XXXX" (tên + mật khẩu hiện trên màn TFT). Điện thoại kết nối
//    vào sẽ tự mở trang cài đặt (hoặc mở http://192.168.4.1), chọn mạng, nhập mật
//    khẩu → ESP32 lưu vào bộ nhớ trong (NVS) và kết nối ngay. Không cần nạp lại code.
//  • Chạy trong task mạng (core 0), không chặn việc đọc cảm biến và luật an toàn.
//
//  Được #include từ binh_nuoc_mqtt.ino SAU các định nghĩa LOGI, nextBackoff,
//  WIFI_CONNECT_TIMEOUT_MS, WIFI_BACKOFF_MIN_MS, BACKOFF_MAX_MS, g_wifiUp, g_rssi.
// ============================================================================
#pragma once

#include <DNSServer.h>
#include <Preferences.h>
#include <esp_random.h>
#include <WebServer.h>

#define WIFI_SAVED_MAX 5
#define WIFI_PRESET_MAX 8                 // WIFI_SSID + WIFI_SSID_2 … WIFI_SSID_8 trong secrets.h
#define WIFI_KNOWN_MAX (WIFI_SAVED_MAX + WIFI_PRESET_MAX)
#define WIFI_SCAN_LIST_MAX 20

// secrets.h cũ chưa có mạng 2–8: coi như để trống.
#ifndef WIFI_SSID_2
#define WIFI_SSID_2 ""
#define WIFI_PASS_2 ""
#endif
#ifndef WIFI_SSID_3
#define WIFI_SSID_3 ""
#define WIFI_PASS_3 ""
#endif
#ifndef WIFI_SSID_4
#define WIFI_SSID_4 ""
#define WIFI_PASS_4 ""
#endif
#ifndef WIFI_SSID_5
#define WIFI_SSID_5 ""
#define WIFI_PASS_5 ""
#endif
#ifndef WIFI_SSID_6
#define WIFI_SSID_6 ""
#define WIFI_PASS_6 ""
#endif
#ifndef WIFI_SSID_7
#define WIFI_SSID_7 ""
#define WIFI_PASS_7 ""
#endif
#ifndef WIFI_SSID_8
#define WIFI_SSID_8 ""
#define WIFI_PASS_8 ""
#endif

// Mạng nạp sẵn trong secrets.h (bỏ qua ô trống và ô còn chữ TODO).
static const char *const kPresetNets[WIFI_PRESET_MAX][2] = {
  {WIFI_SSID, WIFI_PASS}, {WIFI_SSID_2, WIFI_PASS_2}, {WIFI_SSID_3, WIFI_PASS_3},
  {WIFI_SSID_4, WIFI_PASS_4}, {WIFI_SSID_5, WIFI_PASS_5}, {WIFI_SSID_6, WIFI_PASS_6},
  {WIFI_SSID_7, WIFI_PASS_7}, {WIFI_SSID_8, WIFI_PASS_8},
};
#define WIFI_SCAN_TIMEOUT_MS 12000
#define WIFI_PORTAL_AFTER_MS 30000        // offline 30 s → mở trang cài đặt
#define WIFI_PORTAL_CLOSE_DELAY_MS 15000  // vào mạng xong → đóng trang sau 15 s
#define WIFI_PORTAL_RETRY_MS 60000        // khi đang mở trang: thử lại mạng đã nhớ mỗi 60 s
#define ROAM_SCAN_MS 60000                // đang có mạng: quét tìm mạng mạnh hơn mỗi 60 s
#define ROAM_RECHECK_MS 10000             // thấy mạng mạnh hơn: quét lại sau 10 s cho chắc
#define ROAM_MARGIN_DB 10                 // phải mạnh hơn ít nhất 10 dB mới chuyển (chống nhảy qua nhảy lại)
#define ROAM_HITS 2                       // số lần quét liên tiếp cùng thấy
#define ROAM_COOLDOWN_MS 300000           // vừa chuyển mạng xong: 5 phút sau mới xét tiếp
#define ROAM_WEAK_DBM (-78)               // yếu hơn mức này thì chuyển cả khi PTC đang bật
#define PIN_SETUP_BUTTON 0                // nút BOOT trên bo ESP32-S3
#define SETUP_BUTTON_HOLD_MS 3000

struct WifiCred {
  char ssid[33];
  char pass[65];
};
struct WifiSeen {
  char ssid[33];
  int32_t rssi;
  bool open;
  uint8_t bssid[6];  // cục phát mạnh nhất mang tên mạng này
  int32_t channel;
};

static WifiCred savedNets[WIFI_SAVED_MAX];
static uint8_t savedCount = 0;
static WifiCred candidates[WIFI_KNOWN_MAX];
static uint8_t candCount = 0, candIdx = 0;
static WifiSeen seenNets[WIFI_SCAN_LIST_MAX];
static uint8_t seenCount = 0;

static Preferences wifiPrefs;
static WebServer portalServer(80);
static DNSServer portalDns;
// g_portalActive, portalSsid, portalPass khai báo trong .ino (màn TFT dùng trước chỗ #include).
static uint32_t portalCloseAtMs = 0;  // 0 = chưa hẹn đóng

enum class WifiState : uint8_t { Idle, Scanning, Connecting, Up };
static WifiState wifiState = WifiState::Idle;
static uint32_t wifiAttemptStartMs = 0, wifiNextAttemptMs = 0, wifiBackoffMs = 0;
static uint32_t wifiOfflineSinceMs = 0, scanStartMs = 0, buttonDownSinceMs = 0;
static bool scanListOnly = false;  // quét chỉ để cập nhật danh sách trên trang, không kết nối
static bool buttonHandled = false;
static char forceSsid[33] = "";    // mạng vừa lưu trên trang: thử trước, kể cả mạng ẩn
static char switchSsid[33] = "";   // mạng người dùng chọn trên web/app, chờ tới wifiSwitchAtMs mới chuyển
static uint32_t wifiSwitchAtMs = 0;
static bool wifiInfoDirty = true;  // danh sách Wi-Fi đổi (quét xong, vào mạng): task mạng gửi lại lên MQTT
static uint32_t wifiInfoAtMs = 0;
static char currentSsid[33] = "";
static char portalMessage[160] = "";
static bool wifiManualHold = false;    // người dùng tự chọn mạng: không tự chuyển cho tới khi rớt mạng
static uint32_t roamScanAtMs = 0;      // lần quét tìm mạng mạnh hơn kế tiếp
static char roamSsid[33] = "";         // mạng mạnh hơn thấy ở lần quét trước
static uint8_t roamHits = 0;

static bool wifiIsUp() { return wifiState == WifiState::Up; }
static int32_t seenRssi(const char *ssid);  // định nghĩa ở phần "kết nối" bên dưới

// ------------------------------------------------------------- lưu trữ (NVS)
static void loadSavedNets() {
  savedCount = 0;
  if (!wifiPrefs.begin("wifi", true)) return;  // chưa từng lưu
  const uint8_t n = wifiPrefs.getUChar("cnt", 0);
  for (uint8_t k = 0; k < n && k < WIFI_SAVED_MAX; k++) {
    char key[4];
    WifiCred &c = savedNets[savedCount];
    c.ssid[0] = c.pass[0] = '\0';
    snprintf(key, sizeof(key), "s%u", k);
    wifiPrefs.getString(key, c.ssid, sizeof(c.ssid));
    snprintf(key, sizeof(key), "p%u", k);
    wifiPrefs.getString(key, c.pass, sizeof(c.pass));
    if (c.ssid[0]) savedCount++;
  }
  wifiPrefs.end();
}

static void storeSavedNets() {
  if (!wifiPrefs.begin("wifi", false)) {
    LOGI("WIFI", "Khong mo duoc NVS de luu");
    return;
  }
  wifiPrefs.putUChar("cnt", savedCount);
  for (uint8_t k = 0; k < WIFI_SAVED_MAX; k++) {
    char ks[4], kp[4];
    snprintf(ks, sizeof(ks), "s%u", k);
    snprintf(kp, sizeof(kp), "p%u", k);
    if (k < savedCount) {
      wifiPrefs.putString(ks, savedNets[k].ssid);
      wifiPrefs.putString(kp, savedNets[k].pass);
    } else {
      wifiPrefs.remove(ks);
      wifiPrefs.remove(kp);
    }
  }
  wifiPrefs.end();
}

// Đưa mạng lên đầu danh sách; danh sách đầy thì bỏ mạng cũ nhất.
static void rememberNetwork(const char *ssid, const char *pass) {
  WifiCred list[WIFI_SAVED_MAX];
  uint8_t n = 0;
  copyText(list[n].ssid, sizeof(list[n].ssid), ssid);
  copyText(list[n].pass, sizeof(list[n].pass), pass);
  n++;
  for (uint8_t k = 0; k < savedCount && n < WIFI_SAVED_MAX; k++) {
    if (strcmp(savedNets[k].ssid, ssid) != 0) list[n++] = savedNets[k];
  }
  memcpy(savedNets, list, sizeof(WifiCred) * n);
  savedCount = n;
  storeSavedNets();
  LOGI("WIFI", "Da luu mang \"%s\" (%u/%u)", ssid, savedCount, WIFI_SAVED_MAX);
}

static void forgetNetwork(uint8_t idx) {
  if (idx >= savedCount) return;
  LOGI("WIFI", "Xoa mang \"%s\"", savedNets[idx].ssid);
  for (uint8_t k = idx; k + 1 < savedCount; k++) savedNets[k] = savedNets[k + 1];
  savedCount--;
  storeSavedNets();
}

// Mật khẩu Wi-Fi cài đặt: sinh ngẫu nhiên một lần, lưu NVS, hiện trên màn TFT.
static void preparePortalIdentity() {
  uint8_t mac[6];
  WiFi.macAddress(mac);
  snprintf(portalSsid, sizeof(portalSsid), "BinhNuoc-%02X%02X", mac[4], mac[5]);

  if (wifiPrefs.begin("wifi", false)) {
    wifiPrefs.getString("ap", portalPass, sizeof(portalPass));
    if (strlen(portalPass) < 8) {
      static const char alphabet[] = "abcdefghjkmnpqrstuvwxyz23456789";  // bỏ ký tự dễ nhầm
      for (uint8_t k = 0; k < 10; k++) portalPass[k] = alphabet[esp_random() % (sizeof(alphabet) - 1)];
      portalPass[10] = '\0';
      wifiPrefs.putString("ap", portalPass);
    }
    wifiPrefs.end();
  }
  if (strlen(portalPass) < 8) copyText(portalPass, sizeof(portalPass), "binhnuoc-setup");
}

// ------------------------------------------------------------- trang cài đặt
static String htmlEscape(const char *s) {
  String out;
  for (; *s; s++) {
    switch (*s) {
      case '&': out += F("&amp;"); break;
      case '<': out += F("&lt;"); break;
      case '>': out += F("&gt;"); break;
      case '"': out += F("&quot;"); break;
      case '\'': out += F("&#39;"); break;
      default: out += *s;
    }
  }
  return out;
}

// Chỉ phục vụ điện thoại nối vào Wi-Fi cài đặt, không phục vụ máy trong mạng LAN.
static bool fromPortalClient() {
  if (portalServer.client().localIP() == WiFi.softAPIP()) return true;
  portalServer.send(403, "text/plain", "Chi dung qua Wi-Fi cai dat");
  return false;
}

static void sendPortalPage() {
  String html;
  html.reserve(5000);
  html += F("<!doctype html><html lang=vi><head><meta charset=utf-8>"
            "<meta name=viewport content='width=device-width,initial-scale=1'><title>Cài Wi-Fi</title><style>"
            "body{font-family:system-ui,sans-serif;margin:0;background:#f2efe9;color:#161412}"
            "main{max-width:440px;margin:auto;padding:18px}h1{font-size:20px;margin:6px 0 2px}h2{font-size:15px;margin:22px 0 8px}"
            ".muted{color:#6b665d;font-size:13px}.box{background:#fff;border:1px solid #e4ded2;border-radius:14px;padding:14px;margin-top:12px}"
            ".msg{background:#fbe3d6;color:#5a2a10;border-radius:10px;padding:10px;font-size:14px;margin-top:10px}"
            ".net{display:flex;align-items:center;gap:8px;padding:10px;border-bottom:1px solid #eee;font-size:15px}"
            ".net:last-child{border-bottom:0}.net span{margin-left:auto;color:#6b665d;font-size:12px}"
            "label{display:block;font-size:13px;color:#6b665d;margin:12px 0 4px}"
            "input[type=text],input[type=password]{width:100%;box-sizing:border-box;padding:11px;border:1px solid #d6cfc2;border-radius:10px;font-size:16px}"
            "button{width:100%;margin-top:14px;padding:13px;border:0;border-radius:12px;background:#f26722;color:#fff;font-size:16px;font-weight:600}"
            ".row{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid #eee}"
            ".row button{width:auto;margin:0;padding:7px 12px;font-size:13px;background:#171513}a{color:#a8431a}"
            "</style></head><body><main><h1>Cài Wi-Fi cho bình nhiệt lượng kế</h1><p class=muted>");
  if (wifiIsUp()) {
    html += F("Đang kết nối: <b>");
    html += htmlEscape(currentSsid);
    html += F("</b>");
  } else {
    html += F("Chưa vào được Wi-Fi nào");
  }
  html += F("</p>");
  if (portalMessage[0]) {
    html += F("<p class=msg>");
    html += htmlEscape(portalMessage);
    html += F("</p>");
  }

  html += F("<form class=box method=post action=/save><b>Chọn mạng</b>");
  if (seenCount == 0) html += F("<p class=muted>Chưa có danh sách, bấm \"Quét lại\".</p>");
  for (uint8_t k = 0; k < seenCount; k++) {
    const int32_t r = seenNets[k].rssi;
    html += F("<label class=net><input type=radio name=ssid value=\"");
    html += htmlEscape(seenNets[k].ssid);
    html += F("\">");
    html += htmlEscape(seenNets[k].ssid);
    html += F("<span>");
    html += r > -60 ? F("mạnh") : r > -72 ? F("khá") : F("yếu");
    if (seenNets[k].open) html += F(" · không mật khẩu");
    html += F("</span></label>");
  }
  html += F("<label for=manual>Hoặc gõ tên mạng (mạng ở nơi khác, mạng ẩn)</label><input type=text id=manual name=manual maxlength=32 autocomplete=off>"
            "<label for=pass>Mật khẩu Wi-Fi</label><input type=password id=pass name=pass maxlength=63 autocomplete=off>"
            "<button>Lưu và kết nối</button></form>"
            "<p class=muted><a href=/scan>Quét lại danh sách</a></p>");

  html += F("<div class=box><b>Mạng đã nhớ (");
  html += savedCount;
  html += F("/" "5" ")</b>");
  if (savedCount == 0) html += F("<p class=muted>Chưa có.</p>");
  for (uint8_t k = 0; k < savedCount; k++) {
    html += F("<form class=row method=post action=/forget><span>");
    html += htmlEscape(savedNets[k].ssid);
    html += F("</span><input type=hidden name=i value=");
    html += k;
    html += F("><button>Xoá</button></form>");
  }
  html += F("<p class=muted>Nhớ tối đa 5 mạng; lưu mạng thứ 6 sẽ bỏ mạng cũ nhất. "
            "Có thể thêm trước mạng ở nơi khác bằng ô gõ tên mạng ở trên.</p></div>"
            "<p class=muted>Sau khi lưu, Wi-Fi cài đặt có thể ngắt vài giây. Khi màn TFT hiện vạch WiFi và chấm MQTT xanh là xong.</p>"
            "</main></body></html>");
  portalServer.sendHeader("Cache-Control", "no-store");
  portalServer.send(200, "text/html; charset=utf-8", html);
}

static void redirectHome(const char *note = nullptr) {
  if (note) copyText(portalMessage, sizeof(portalMessage), note);
  portalServer.sendHeader("Location", String("http://") + WiFi.softAPIP().toString() + "/");
  portalServer.send(302, "text/plain", "");
}

static void handleSave() {
  if (!fromPortalClient()) return;
  String ssid = portalServer.arg("manual");
  ssid.trim();
  if (ssid.isEmpty()) ssid = portalServer.arg("ssid");
  const String pass = portalServer.arg("pass");
  if (ssid.isEmpty() || ssid.length() > 32) return redirectHome("Chưa chọn mạng hoặc tên mạng dài quá 32 ký tự.");
  if (!pass.isEmpty() && (pass.length() < 8 || pass.length() > 63)) return redirectHome("Mật khẩu Wi-Fi phải từ 8 đến 63 ký tự (hoặc để trống nếu mạng không có mật khẩu).");

  rememberNetwork(ssid.c_str(), pass.c_str());

  // Mạng ở nơi khác (không thấy quanh đây): chỉ lưu, tự vào khi mang bình tới đó.
  // Mạng chọn trong danh sách vừa quét (hoặc đang chưa có mạng nào): thử kết nối ngay.
  const bool visible = seenRssi(ssid.c_str()) != INT32_MIN;
  if (!visible && wifiIsUp()) {
    snprintf(portalMessage, sizeof(portalMessage), "Đã lưu \"%s\". Mạng này không có ở đây; ESP32 sẽ tự vào khi mang bình tới nơi có mạng.", ssid.c_str());
    return redirectHome();
  }
  copyText(forceSsid, sizeof(forceSsid), ssid.c_str());
  wifiManualHold = true;
  snprintf(portalMessage, sizeof(portalMessage), visible
           ? "Đã lưu \"%s\". Đang kết nối, xem màn TFT để biết kết quả."
           : "Đã lưu \"%s\". Không thấy mạng này quanh đây, vẫn thử kết nối (có thể là mạng ẩn).", ssid.c_str());
  redirectHome();

  // Kết nối ngay ở vòng lặp kế tiếp (sau khi đã trả trang cho điện thoại).
  if (wifiState == WifiState::Up) WiFi.disconnect(false, false);
  g_wifiUp = false;
  wifiState = WifiState::Idle;
  wifiBackoffMs = 0;
  wifiNextAttemptMs = millis() + 500;
}

static void handleForget() {
  if (!fromPortalClient()) return;
  const int idx = portalServer.arg("i").toInt();
  if (idx >= 0 && idx < savedCount) {
    snprintf(portalMessage, sizeof(portalMessage), "Đã xoá \"%s\".", savedNets[idx].ssid);
    forgetNetwork((uint8_t)idx);
  }
  redirectHome();
}

static void handleScan() {
  if (!fromPortalClient()) return;
  if (wifiState == WifiState::Idle || wifiState == WifiState::Up) {
    if (WiFi.scanNetworks(true, false) == WIFI_SCAN_FAILED) LOGI("WIFI", "Khong bat dau quet duoc");
    scanListOnly = true;
    scanStartMs = millis();
    if (wifiState == WifiState::Idle) wifiState = WifiState::Scanning;
  }
  portalServer.sendHeader("Cache-Control", "no-store");
  portalServer.send(200, "text/html; charset=utf-8",
                    F("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'>"
                      "<meta http-equiv=refresh content='5;url=/'><p style='font-family:sans-serif;padding:20px'>Đang quét Wi-Fi…</p>"));
}

static void startPortal(const char *reason) {
  if (g_portalActive.load()) return;
  WiFi.mode(WIFI_AP_STA);
  if (!WiFi.softAP(portalSsid, portalPass)) {
    LOGI("WIFI", "Khong mo duoc Wi-Fi cai dat");
    return;
  }
  portalDns.setErrorReplyCode(DNSReplyCode::NoError);
  portalDns.start(53, "*", WiFi.softAPIP());  // mọi tên miền → ESP32: điện thoại tự bật trang
  portalServer.begin();
  portalCloseAtMs = 0;
  portalMessage[0] = '\0';
  g_portalActive = true;
  LOGI("WIFI", "Mo Wi-Fi cai dat \"%s\" (%s), trang http://%s", portalSsid, reason, WiFi.softAPIP().toString().c_str());
}

static void stopPortal() {
  if (!g_portalActive.load()) return;
  portalServer.stop();
  portalDns.stop();
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_STA);
  g_portalActive = false;
  LOGI("WIFI", "Dong Wi-Fi cai dat");
}

// ------------------------------------------------------------- kết nối
// Lưu danh sách quét cho trang cài đặt (mỗi tên mạng giữ bản sóng mạnh nhất).
static void cacheScan(int n) {
  seenCount = 0;
  for (int i = 0; i < n; i++) {
    const String s = WiFi.SSID(i);
    if (s.isEmpty() || s.length() > 32) continue;
    const int32_t rssi = WiFi.RSSI(i);
    int found = -1;
    for (uint8_t k = 0; k < seenCount; k++) if (s == seenNets[k].ssid) found = k;
    if (found >= 0) {
      if (rssi > seenNets[found].rssi) {
        seenNets[found].rssi = rssi;
        memcpy(seenNets[found].bssid, WiFi.BSSID(i), 6);
        seenNets[found].channel = WiFi.channel(i);
      }
      continue;
    }
    if (seenCount >= WIFI_SCAN_LIST_MAX) continue;
    copyText(seenNets[seenCount].ssid, sizeof(seenNets[seenCount].ssid), s.c_str());
    seenNets[seenCount].rssi = rssi;
    seenNets[seenCount].open = WiFi.encryptionType(i) == WIFI_AUTH_OPEN;
    memcpy(seenNets[seenCount].bssid, WiFi.BSSID(i), 6);
    seenNets[seenCount].channel = WiFi.channel(i);
    seenCount++;
  }
  // Sắp xếp sóng mạnh trước.
  for (uint8_t a = 0; a < seenCount; a++)
    for (uint8_t b = a + 1; b < seenCount; b++)
      if (seenNets[b].rssi > seenNets[a].rssi) {
        const WifiSeen t = seenNets[a];
        seenNets[a] = seenNets[b];
        seenNets[b] = t;
      }
}

static const WifiSeen *seenFind(const char *ssid) {
  for (uint8_t k = 0; k < seenCount; k++) if (strcmp(seenNets[k].ssid, ssid) == 0) return &seenNets[k];
  return nullptr;
}

static int32_t seenRssi(const char *ssid) {
  for (uint8_t k = 0; k < seenCount; k++) if (strcmp(seenNets[k].ssid, ssid) == 0) return seenNets[k].rssi;
  return INT32_MIN;
}

static void addCandidate(const char *ssid, const char *pass) {
  if (!ssid[0] || candCount >= WIFI_KNOWN_MAX) return;
  for (uint8_t k = 0; k < candCount; k++) if (strcmp(candidates[k].ssid, ssid) == 0) return;
  copyText(candidates[candCount].ssid, sizeof(candidates[candCount].ssid), ssid);
  copyText(candidates[candCount].pass, sizeof(candidates[candCount].pass), pass);
  candCount++;
}

// Mạng vừa lưu trên trang (thử kể cả khi không thấy, vì có thể là mạng ẩn),
// rồi các mạng đã nhớ + mạng trong secrets.h đang có mặt, sóng mạnh trước.
static void buildCandidates() {
  candCount = candIdx = 0;
  if (forceSsid[0]) {
    for (uint8_t k = 0; k < savedCount; k++) if (strcmp(savedNets[k].ssid, forceSsid) == 0) addCandidate(forceSsid, savedNets[k].pass);
    for (uint8_t k = 0; k < WIFI_PRESET_MAX; k++) if (strcmp(kPresetNets[k][0], forceSsid) == 0) addCandidate(forceSsid, kPresetNets[k][1]);
    forceSsid[0] = '\0';
  }
  // Mạng đã lưu bằng điện thoại trước (mật khẩu mới nhất), rồi mạng nạp sẵn trong secrets.h.
  WifiCred known[WIFI_KNOWN_MAX];
  uint8_t nk = 0;
  for (uint8_t k = 0; k < savedCount; k++) known[nk++] = savedNets[k];
  for (uint8_t k = 0; k < WIFI_PRESET_MAX; k++) {
    const char *ssid = kPresetNets[k][0];
    if (!ssid[0] || strstr(ssid, "TODO") != nullptr || strlen(ssid) > 32) continue;
    bool dup = false;
    for (uint8_t j = 0; j < nk; j++) dup |= strcmp(known[j].ssid, ssid) == 0;
    if (dup) continue;
    copyText(known[nk].ssid, sizeof(known[nk].ssid), ssid);
    copyText(known[nk].pass, sizeof(known[nk].pass), kPresetNets[k][1]);
    nk++;
  }
  // Chọn lần lượt mạng có sóng mạnh nhất trong số mạng đã biết đang có mặt.
  bool used[WIFI_KNOWN_MAX] = {false};
  for (;;) {
    int best = -1;
    int32_t bestRssi = INT32_MIN;
    for (uint8_t k = 0; k < nk; k++) {
      const int32_t r = seenRssi(known[k].ssid);
      if (!used[k] && r != INT32_MIN && r > bestRssi) {
        best = k;
        bestRssi = r;
      }
    }
    if (best < 0) break;
    used[best] = true;
    addCandidate(known[best].ssid, known[best].pass);
  }
}

// Mạng đã lưu bằng điện thoại hoặc nạp sẵn trong secrets.h (chỉ những mạng này mới có mật khẩu để vào).
static bool wifiIsKnown(const char *ssid) {
  if (!ssid[0]) return false;
  for (uint8_t k = 0; k < savedCount; k++) if (strcmp(savedNets[k].ssid, ssid) == 0) return true;
  for (uint8_t k = 0; k < WIFI_PRESET_MAX; k++) if (strcmp(kPresetNets[k][0], ssid) == 0) return true;
  return false;
}

// Lệnh từ web/app (g_wifiCmd do loop() đặt). Chuyển mạng trễ 1,5 s để kịp gửi xác nhận lệnh lên web trước khi rớt mạng.
static void serviceWifiCommand(uint32_t now) {
  const uint8_t req = g_wifiCmd.exchange(0);
  if (req == 1) {
    if (wifiState == WifiState::Up && !scanListOnly && WiFi.scanNetworks(true, false) != WIFI_SCAN_FAILED) scanListOnly = true;
    wifiInfoDirty = true;
  } else if (req == 2) {
    char target[33];
    copyText(target, sizeof(target), g_wifiTarget);
    if (!wifiIsKnown(target)) {
      LOGI("WIFI", "Khong co mat khau cho \"%s\": chi chuyen duoc sang mang da luu", target);
    } else if (wifiState == WifiState::Up && strcmp(currentSsid, target) == 0) {
      LOGI("WIFI", "Dang dung \"%s\" roi", target);
    } else {
      copyText(switchSsid, sizeof(switchSsid), target);
      wifiSwitchAtMs = now + 1500;
      if (wifiSwitchAtMs == 0) wifiSwitchAtMs = 1;
    }
    wifiInfoDirty = true;
  }
  if (wifiSwitchAtMs && (int32_t)(now - wifiSwitchAtMs) >= 0) {
    wifiSwitchAtMs = 0;
    LOGI("WIFI", "Chuyen sang \"%s\" theo yeu cau tu web/app", switchSsid);
    wifiManualHold = true;
    copyText(forceSsid, sizeof(forceSsid), switchSsid);
    if (scanListOnly) {
      WiFi.scanDelete();
      scanListOnly = false;
    }
    WiFi.disconnect(false, false);
    g_wifiUp = false;
    wifiOfflineSinceMs = now;
    wifiBackoffMs = 0;
    wifiNextAttemptMs = now;
    wifiState = WifiState::Idle;  // quét lại rồi thử mạng đã chọn trước; không vào được thì quay về mạng mạnh nhất
  }
}

static void beginCandidate(uint32_t now) {
  const WifiCred &c = candidates[candIdx];
  LOGI("WIFI", "Ket noi \"%s\" (%u/%u)...", c.ssid, candIdx + 1, candCount);
  WiFi.disconnect(false, false);
  // Thấy mạng trong lần quét vừa rồi: vào thẳng cục phát mạnh nhất (nhanh hơn, không phải dò kênh).
  const WifiSeen *ap = seenFind(c.ssid);
  if (ap) WiFi.begin(c.ssid, c.pass[0] ? c.pass : nullptr, ap->channel, ap->bssid);
  else WiFi.begin(c.ssid, c.pass[0] ? c.pass : nullptr);
  WiFi.setTxPower(wifiTxPower);  // core có thể đặt lại công suất khi begin()
  copyText(currentSsid, sizeof(currentSsid), c.ssid);
  wifiAttemptStartMs = now;
  wifiState = WifiState::Connecting;
}

// Bây giờ có nên tự chuyển mạng không.
static bool roamAllowed() {
  if (wifiManualHold || wifiSwitchAtMs || g_portalActive.load()) return false;
  return !heaterEnabled || WiFi.RSSI() < ROAM_WEAK_DBM;
}

// Gọi sau mỗi lần quét xong khi đang có mạng: mạng đã nhớ nào mạnh hơn hẳn thì chuyển sang.
static void considerRoam(uint32_t now) {
  const WifiSeen *best = nullptr;  // seenNets đã xếp mạnh trước
  for (uint8_t k = 0; k < seenCount && !best; k++) if (wifiIsKnown(seenNets[k].ssid)) best = &seenNets[k];
  const int32_t current = WiFi.RSSI();
  if (!best || !roamAllowed() || memcmp(best->bssid, WiFi.BSSID(), 6) == 0 || best->rssi < current + ROAM_MARGIN_DB) {
    roamHits = 0;
    return;
  }
  if (strcmp(best->ssid, roamSsid) != 0) {
    copyText(roamSsid, sizeof(roamSsid), best->ssid);
    roamHits = 0;
  }
  if (++roamHits < ROAM_HITS) {
    roamScanAtMs = now + ROAM_RECHECK_MS;
    return;
  }
  LOGI("WIFI", "Mang \"%s\" manh hon (%d dBm, dang dung \"%s\" %d dBm): tu chuyen sang", best->ssid, (int)best->rssi, currentSsid, (int)current);
  roamHits = 0;
  roamScanAtMs = now + ROAM_COOLDOWN_MS;
  mqtt.disconnect();  // báo broker đàng hoàng trong lúc còn mạng
  WiFi.disconnect(false, false, 1000);  // chờ ngắt hẳn, kẻo status() còn báo "đã nối" của mạng cũ
  g_wifiUp = false;
  wifiOfflineSinceMs = now;
  buildCandidates();    // mạnh nhất trước; không vào được thì thử mạng kế tiếp, kể cả mạng đang dùng
  beginCandidate(now);
}

// Hết lượt thử: chờ backoff; offline quá 30 s thì mở trang cài đặt.
static void failRound(uint32_t now) {
  wifiManualHold = false;
  wifiBackoffMs = nextBackoff(wifiBackoffMs, WIFI_BACKOFF_MIN_MS);
  if (g_portalActive.load() && wifiBackoffMs < WIFI_PORTAL_RETRY_MS) wifiBackoffMs = WIFI_PORTAL_RETRY_MS;
  wifiNextAttemptMs = now + wifiBackoffMs;
  wifiState = WifiState::Idle;
  if (!g_portalActive.load() && now - wifiOfflineSinceMs >= WIFI_PORTAL_AFTER_MS) startPortal("khong vao duoc mang da nho");
  LOGI("WIFI", "Chua ket noi duoc, thu lai sau %lu s", (unsigned long)(wifiBackoffMs / 1000));
}

// Gọi từ loop() (core 1, không bao giờ bị kẹt như task mạng khi đang bắt tay TLS).
// Chỉ đặt cờ; task mạng sẽ mở Wi-Fi cài đặt ngay khi rảnh.
static void serviceSetupButton(uint32_t now) {
  if (digitalRead(PIN_SETUP_BUTTON) == HIGH) {
    buttonDownSinceMs = 0;
    buttonHandled = false;
    return;
  }
  if (buttonDownSinceMs == 0) buttonDownSinceMs = now;
  if (!buttonHandled && now - buttonDownSinceMs >= SETUP_BUTTON_HOLD_MS) {
    buttonHandled = true;
    if (!g_portalActive.load()) {
      g_portalRequest = true;
      LOGI("WIFI", "Giu nut BOOT: yeu cau mo Wi-Fi cai dat");
    }
  }
}

// Gọi trong setup() sau WiFi.mode(WIFI_STA).
static void wifiSetupBegin() {
  pinMode(PIN_SETUP_BUTTON, INPUT_PULLUP);
  loadSavedNets();
  preparePortalIdentity();
  portalServer.on("/", HTTP_GET, []() {
    if (fromPortalClient()) sendPortalPage();
  });
  portalServer.on("/save", HTTP_POST, handleSave);
  portalServer.on("/forget", HTTP_POST, handleForget);
  portalServer.on("/scan", HTTP_GET, handleScan);
  // Mọi đường dẫn khác (kể cả trang kiểm tra Internet của Android/iOS) → trang cài đặt.
  portalServer.onNotFound([]() { redirectHome(); });
  wifiOfflineSinceMs = millis();
  LOGI("WIFI", "Da nho %u mang; Wi-Fi cai dat: \"%s\"", savedCount, portalSsid);
}

// Gọi liên tục trong task mạng.
static void wifiMaintain(uint32_t now) {
  if (g_portalActive.load()) {
    portalDns.processNextRequest();
    portalServer.handleClient();
    if (portalCloseAtMs && (int32_t)(now - portalCloseAtMs) >= 0) stopPortal();
  }
  if (g_portalRequest.exchange(false)) startPortal("giu nut BOOT");
  serviceWifiCommand(now);

  switch (wifiState) {
    case WifiState::Idle: {
      if ((int32_t)(now - wifiNextAttemptMs) < 0) return;
      // Đang có điện thoại ở trang cài đặt: không quét/kết nối kẻo làm rớt điện thoại.
      if (g_portalActive.load() && WiFi.softAPgetStationNum() > 0 && !forceSsid[0]) {
        wifiNextAttemptMs = now + 5000;
        return;
      }
      if (WiFi.scanNetworks(true, false) == WIFI_SCAN_FAILED) {
        failRound(now);
        return;
      }
      scanListOnly = false;
      scanStartMs = now;
      wifiState = WifiState::Scanning;
      return;
    }

    case WifiState::Scanning: {
      const int n = WiFi.scanComplete();
      if (n == WIFI_SCAN_RUNNING && now - scanStartMs < WIFI_SCAN_TIMEOUT_MS) return;
      cacheScan(n > 0 ? n : 0);
      WiFi.scanDelete();
      if (scanListOnly) {
        scanListOnly = false;
        wifiState = WifiState::Idle;
        return;
      }
      buildCandidates();
      if (candCount == 0) {
        LOGI("WIFI", "Khong thay mang nao da nho (%u mang xung quanh)", seenCount);
        failRound(now);
        return;
      }
      beginCandidate(now);
      return;
    }

    case WifiState::Connecting:
      if (WiFi.status() == WL_CONNECTED) {
        wifiState = WifiState::Up;
        wifiBackoffMs = 0;
        roamHits = 0;
        if (candIdx != 0) wifiManualHold = false;  // mạng người dùng chọn không vào được, đang dùng mạng khác
        if ((int32_t)(roamScanAtMs - now) < (int32_t)ROAM_SCAN_MS) roamScanAtMs = now + ROAM_SCAN_MS;
        g_wifiUp = true;
        wifiInfoDirty = true;
        LOGI("WIFI", "Da ket noi \"%s\", IP %s, RSSI %d dBm", currentSsid, WiFi.localIP().toString().c_str(), WiFi.RSSI());
        if (g_portalActive.load()) {
          portalCloseAtMs = now + WIFI_PORTAL_CLOSE_DELAY_MS;
          snprintf(portalMessage, sizeof(portalMessage), "Đã vào được \"%s\". Wi-Fi cài đặt sẽ tắt sau 15 giây.", currentSsid);
        }
        return;
      }
      if (now - wifiAttemptStartMs > WIFI_CONNECT_TIMEOUT_MS) {
        LOGI("WIFI", "\"%s\" khong vao duoc (status %d)", currentSsid, (int)WiFi.status());
        if (g_portalActive.load()) snprintf(portalMessage, sizeof(portalMessage), "Không vào được \"%s\": kiểm tra lại mật khẩu.", currentSsid);
        if (++candIdx < candCount) beginCandidate(now);
        else {
          WiFi.disconnect(false, false);
          failRound(now);
        }
      }
      return;

    case WifiState::Up:
      if (scanListOnly && WiFi.scanComplete() != WIFI_SCAN_RUNNING) {
        const int n = WiFi.scanComplete();
        cacheScan(n > 0 ? n : 0);
        WiFi.scanDelete();
        scanListOnly = false;
        wifiInfoDirty = true;
        if (n > 0 && WiFi.status() == WL_CONNECTED) considerRoam(now);
        if (wifiState != WifiState::Up) return;  // vừa quyết định chuyển mạng
      }
      if (WiFi.status() == WL_CONNECTED) {
        g_rssi = WiFi.RSSI();
        if (!scanListOnly && (int32_t)(now - roamScanAtMs) >= 0) {
          roamScanAtMs = now + ROAM_SCAN_MS;
          if (roamAllowed() && WiFi.scanNetworks(true, false) != WIFI_SCAN_FAILED) scanListOnly = true;
        }
        return;
      }
      LOGI("WIFI", "Mat ket noi \"%s\" (status %d)", currentSsid, (int)WiFi.status());
      g_wifiUp = false;
      wifiManualHold = false;  // rớt mạng: quay về chọn mạng mạnh nhất
      scanListOnly = false;
      wifiOfflineSinceMs = now;
      wifiBackoffMs = WIFI_BACKOFF_MIN_MS;
      wifiNextAttemptMs = now + wifiBackoffMs;
      wifiState = WifiState::Idle;
      return;
  }
}
