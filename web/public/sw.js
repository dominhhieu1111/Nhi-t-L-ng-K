// Service worker: giữ sẵn khung giao diện để app mở nhanh, mở được cả khi mất mạng.
// Số liệu /api luôn lấy mới từ máy chủ, không bao giờ lấy từ bộ nhớ đệm.
const VERSION = 'nlk-v2'; // đổi số khi cần app đã cài bỏ toàn bộ bộ nhớ đệm cũ
const SHELL = ['/', '/manifest.webmanifest', '/favicon.svg', '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  // Trang: lấy bản mới nhất, mất mạng thì dùng bản đã lưu.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(VERSION).then((cache) => cache.put('/', copy));
          return res;
        })
        .catch(() => caches.match('/')),
    );
    return;
  }

  // File build có mã băm trong tên (/assets/...) không bao giờ đổi: lấy từ bộ nhớ đệm trước.
  // File khác (icon, manifest): trả bản đã lưu ngay rồi cập nhật ngầm.
  event.respondWith(
    caches.match(req).then((hit) => {
      if (hit && url.pathname.startsWith('/assets/')) return hit;
      const network = fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(VERSION).then((cache) => cache.put(req, copy));
        }
        return res;
      });
      if (!hit) return network;
      network.catch(() => {});
      return hit;
    }),
  );
});
