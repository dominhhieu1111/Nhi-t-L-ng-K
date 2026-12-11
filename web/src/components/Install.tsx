// Nút "Cài ứng dụng": Android/Chrome/Edge cài bằng 1 lần bấm; iPhone/iPad hiện hướng dẫn thêm vào màn hình chính.
import { useEffect, useState } from 'react';
import { useInstall } from '../pwa';
import { Icon } from './Icon';

export function InstallButton({ variant = 'glass' }: { variant?: 'glass' | 'splash' }) {
  const { mode, install } = useInstall();
  const [sheet, setSheet] = useState(false);

  useEffect(() => {
    if (!sheet) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setSheet(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [sheet]);

  if (!mode) return null;
  return (
    <>
      <button type="button" className={`install-btn install-btn--${variant}`}
        onClick={() => (mode === 'prompt' ? install() : setSheet(true))}>
        <Icon name="download" size={16} />
        <span>Cài ứng dụng</span>
      </button>
      {sheet && (
        <div className="install-sheet" role="dialog" aria-modal="true" aria-labelledby="install-title" onClick={() => setSheet(false)}>
          <div className="install-sheet__card" onClick={(e) => e.stopPropagation()}>
            <img src="/icons/icon-192.png" alt="" width="56" height="56" />
            <h2 id="install-title">Cài lên iPhone / iPad</h2>
            <ol>
              <li>Bấm nút <b>Chia sẻ</b> <Icon name="share" size={16} /> trên thanh Safari.</li>
              <li>Chọn <b>Thêm vào MH chính</b> (Add to Home Screen).</li>
              <li>Bấm <b>Thêm</b>. Biểu tượng "Nhiệt lượng kế" sẽ nằm trên màn hình chính.</li>
            </ol>
            <button type="button" className="btn" onClick={() => setSheet(false)} autoFocus>Đã hiểu</button>
          </div>
        </div>
      )}
    </>
  );
}
