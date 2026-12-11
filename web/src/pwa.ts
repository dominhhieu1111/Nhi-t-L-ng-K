// Cài web thành app (PWA): nhận biết đang chạy dạng app, đăng ký service worker, nút "Cài ứng dụng".
import { useCallback, useEffect, useState } from 'react';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

// Mở từ biểu tượng app trên màn hình chính (start_url có ?app=1) hoặc trình duyệt báo chế độ standalone.
export const isApp =
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true ||
  new URLSearchParams(window.location.search).has('app');

const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) && !/CriOS|FxiOS/.test(navigator.userAgent);

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Không đăng ký được (ví dụ trình duyệt chặn): web vẫn chạy bình thường.
    });
  });
}

// Bắt sự kiện cài đặt sớm, trước khi React vẽ xong.
let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferred = e as InstallPromptEvent;
  listeners.forEach((fn) => fn());
});
window.addEventListener('appinstalled', () => {
  deferred = null;
  listeners.forEach((fn) => fn());
});

// mode: 'prompt' = trình duyệt cho cài bằng 1 nút; 'ios' = hướng dẫn thêm vào màn hình chính; null = không cài được / đã là app.
export function useInstall() {
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => force((n) => n + 1);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);

  const mode: 'prompt' | 'ios' | null = isApp ? null : deferred ? 'prompt' : isIos ? 'ios' : null;
  const install = useCallback(async () => {
    if (!deferred) return false;
    const ev = deferred;
    await ev.prompt();
    const choice = await ev.userChoice;
    if (choice.outcome === 'accepted') deferred = null;
    force((n) => n + 1);
    return choice.outcome === 'accepted';
  }, []);
  return { mode, install };
}
