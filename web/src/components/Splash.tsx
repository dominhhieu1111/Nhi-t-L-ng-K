// Màn hình mở đầu: logo bình vẽ nét rồi rót nước, thanh tải chạy theo việc tải số liệu,
// xong thì hiện nút "Vào bảng điều khiển" ở trạng thái chờ.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dashboard } from '../types';
import { InstallButton } from './Install';

const INTRO_MS = 1900; // thời gian logo diễn xong trước khi cho vào
const APP_INTRO_MS = 1100; // app đã cài: không bắt bấm nút, tự vào khi có số liệu
const EXIT_MS = 750;
const TITLE = 'Bình nhiệt lượng kế';

export function BrandMark({ size = 26 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
      <path d="M11 6h10M13 6v6l-5 10.5A2 2 0 0 0 9.8 25h12.4a2 2 0 0 0 1.8-2.5L19 12V6" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" />
      <path d="M9.6 18.5h12.8l1.7 3.9a1 1 0 0 1-.9 1.4H8.8a1 1 0 0 1-.9-1.4z" fill="var(--accent)" />
    </svg>
  );
}

function statusText(data: Dashboard | null, failed: boolean) {
  if (failed) return 'Chưa kết nối được máy chủ, vẫn có thể vào xem';
  if (!data) return 'Đang kết nối máy chủ…';
  if (data.device.mode === 'live') return data.device.online ? 'ESP32 đang gửi số liệu trực tiếp' : 'ESP32 đang offline, xem số liệu gần nhất';
  if (data.device.mode === 'simulation') return 'Chưa có ESP32, đang chạy dữ liệu mô phỏng';
  return 'Đang chờ thiết bị';
}

export function Splash({ data, failed, onEnter, auto = false }: { data: Dashboard | null; failed: boolean; onEnter: () => void; auto?: boolean }) {
  const [introDone, setIntroDone] = useState(false);
  const [progress, setProgress] = useState(0);
  const [leaving, setLeaving] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const ready = introDone && (Boolean(data) || failed);

  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const t = window.setTimeout(() => setIntroDone(true), reduce ? 200 : auto ? APP_INTRO_MS : INTRO_MS);
    return () => window.clearTimeout(t);
  }, [auto]);

  // Thanh tải: chạy dần tới 88 % trong lúc chờ, về đích khi có số liệu.
  useEffect(() => {
    if (ready) {
      setProgress(100);
      return;
    }
    const t = window.setInterval(() => setProgress((p) => Math.min(88, p + (88 - p) * 0.08 + 0.4)), 60);
    return () => window.clearInterval(t);
  }, [ready]);

  const enter = useCallback(() => {
    if (!ready || leaving) return;
    setLeaving(true);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.setTimeout(onEnter, reduce ? 0 : EXIT_MS);
  }, [ready, leaving, onEnter]);

  useEffect(() => {
    if (!ready) return;
    if (auto) {
      const t = window.setTimeout(enter, 300);
      return () => window.clearTimeout(t);
    }
    buttonRef.current?.focus({ preventScroll: true });
  }, [ready, auto, enter]);

  return (
    <div className={`splash ${ready ? 'is-ready' : ''} ${leaving ? 'is-leaving' : ''} ${auto ? 'splash--auto' : ''}`} role="dialog" aria-modal="true" aria-labelledby="splash-title">
      <div className="splash__glow" aria-hidden="true" />
      <div className="splash__center">
        <div className="splash__logo" aria-hidden="true">
          <svg viewBox="0 0 120 120" width="132" height="132">
            <defs>
              <clipPath id="splash-flask">
                <path d="M47 24v26L26 92a8 8 0 0 0 7.2 11.5h53.6A8 8 0 0 0 94 92L73 50V24z" />
              </clipPath>
            </defs>
            <circle className="splash__ring" cx="60" cy="62" r="54" />
            <g clipPath="url(#splash-flask)">
              <g className="splash__liquid">
                <path className="splash__wave splash__wave--back" d="M-40 78 q15 -7 30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 V130 H-40z" />
                <path className="splash__wave" d="M-40 80 q15 -6 30 0 t30 0 t30 0 t30 0 t30 0 t30 0 t30 0 V130 H-40z" />
              </g>
              <circle className="splash__bubble" cx="52" cy="98" r="2.2" />
              <circle className="splash__bubble splash__bubble--2" cx="66" cy="100" r="1.6" />
              <circle className="splash__bubble splash__bubble--3" cx="59" cy="102" r="1.9" />
            </g>
            <path className="splash__outline" pathLength="1" d="M40 24h40M47 24v26L26 92a8 8 0 0 0 7.2 11.5h53.6A8 8 0 0 0 94 92L73 50V24" />
            <path className="splash__steam" pathLength="1" d="M54 16c-3-4 3-6 0-10M66 16c-3-4 3-6 0-10" />
          </svg>
        </div>

        <h1 id="splash-title" className="splash__title" aria-label={TITLE}>
          {TITLE.split('').map((ch, k) => (
            <span key={k} aria-hidden="true" style={{ animationDelay: `${0.75 + k * 0.035}s` }}>{ch === ' ' ? ' ' : ch}</span>
          ))}
        </h1>
        <p className="splash__sub">ESP32 · INA219 · DS18B20 · RCWL-9610A · AI dự đoán</p>

        <div className="splash__progress" role="progressbar" aria-label="Đang tải" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}>
          <span style={{ transform: `scaleX(${progress / 100})` }} />
        </div>
        <p className="splash__status" aria-live="polite">{statusText(data, failed)}</p>

        <button ref={buttonRef} type="button" className="splash__enter" onClick={enter} disabled={!ready} tabIndex={ready ? 0 : -1}>
          <span>Vào bảng điều khiển</span>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <p className="splash__hint">Bấm nút hoặc nhấn Enter</p>
        {!auto && <div className="splash__install"><InstallButton variant="splash" /></div>}
      </div>
    </div>
  );
}
