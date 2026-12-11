import '@fontsource/be-vietnam-pro/400.css';
import '@fontsource/be-vietnam-pro/500.css';
import '@fontsource/be-vietnam-pro/600.css';
import '@fontsource/be-vietnam-pro/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { isApp, registerServiceWorker } from './pwa';
import './styles.css';

// Chạy dạng app đã cài: đổi sang giao diện app (thanh tiêu đề cố định, tab dưới đáy).
if (isApp) {
  document.documentElement.classList.add('is-app');
  // App đã cài: khoá thu phóng như app điện thoại thật. Trang bị phóng to là thanh tab cố định
  // ở đáy "nhảy" theo, và giao diện lệch khỏi màn hình.
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (meta && !meta.content.includes('maximum-scale')) meta.content += ', maximum-scale=1, user-scalable=no';
}
registerServiceWorker();

// Bàn phím điện thoại: đo chiều cao bàn phím để khung chat luôn nằm ngay trên nó.
// --kb: phần bàn phím đang che; --vv-h: chiều cao màn hình còn nhìn thấy phía trên bàn phím.
// Android (Chrome, cả app đã cài): VirtualKeyboard API báo đúng cỡ bàn phím và trang không bị co giật.
// iPhone (Safari): không có API đó, đo bằng visualViewport.
interface VirtualKeyboard extends EventTarget { overlaysContent: boolean; boundingRect: DOMRect }
const vk = (navigator as Navigator & { virtualKeyboard?: VirtualKeyboard }).virtualKeyboard;
const vv = window.visualViewport;
let vkHeight = 0;
let lastKb = -1;
const updateKeyboard = () => {
  const root = document.documentElement.style;
  const kb = vk ? vkHeight : vv ? Math.max(0, window.innerHeight - vv.height - vv.offsetTop) : 0;
  const visible = vk ? window.innerHeight - vkHeight : vv ? vv.height : window.innerHeight;
  root.setProperty('--kb', `${Math.round(kb)}px`);
  root.setProperty('--vv-h', `${Math.round(visible)}px`);
  if (Math.abs(kb - lastKb) > 1) {
    lastKb = kb;
    window.dispatchEvent(new Event('nlk:keyboard'));
  }
};
if (vk) {
  vk.overlaysContent = true;
  vk.addEventListener('geometrychange', () => {
    vkHeight = vk.boundingRect.height;
    updateKeyboard();
  });
}
// Bàn phím nằm đè lên trang (overlaysContent) nên ô nhập ở giữa trang (giữ nhiệt, mốc phút/giây)
// phải tự cuộn lên trên mép bàn phím.
document.addEventListener('focusin', (e) => {
  const el = e.target as HTMLElement;
  if (!(el instanceof HTMLInputElement) || el.closest('.chat-panel')) return;
  window.setTimeout(() => {
    const visible = parseFloat(document.documentElement.style.getPropertyValue('--vv-h')) || window.innerHeight;
    const bottom = el.getBoundingClientRect().bottom;
    if (bottom > visible - 24) window.scrollBy({ top: bottom - visible + 96, behavior: 'smooth' });
  }, 350);
});
vv?.addEventListener('resize', updateKeyboard);
vv?.addEventListener('scroll', updateKeyboard);
window.addEventListener('resize', updateKeyboard);
updateKeyboard();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
