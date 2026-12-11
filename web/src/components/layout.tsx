import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { fmtAgo } from '../format';
import type { Dashboard } from '../types';
import { Icon, type IconName } from './Icon';
import { InstallButton } from './Install';
import { BrandMark } from './Splash';

export type ViewId = 'tong-quan' | 'thi-nghiem' | 'muc-nuoc' | 'phan-tich';

// Bốn trang thay cho một trang dài: mỗi trang chỉ vài thẻ.
export const VIEWS: { id: ViewId; label: string; icon: IconName; hint: string }[] = [
  { id: 'tong-quan', label: 'Tổng quan', icon: 'cube', hint: 'Mô hình 3D, chỉ số, điều khiển PTC' },
  { id: 'thi-nghiem', label: 'Thí nghiệm', icon: 'bolt', hint: 'Khung thời gian, nhiệt lượng, biểu đồ' },
  { id: 'muc-nuoc', label: 'Mực nước', icon: 'drop', hint: 'RCWL-9610A, thể tích, hiệu chuẩn' },
  { id: 'phan-tich', label: 'Phân tích AI', icon: 'trend', hint: 'Dự đoán nhiệt độ, bất thường' },
];

export function isViewId(v: string): v is ViewId {
  return VIEWS.some((x) => x.id === v);
}

// Thanh tab nổi ở đáy màn hình; nền sáng trượt theo tab đang chọn.
export function TabBar({ view, onChange, alertCount }: { view: ViewId; onChange: (v: ViewId) => void; alertCount: number }) {
  const listRef = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);

  useLayoutEffect(() => {
    const measure = () => {
      const el = listRef.current?.querySelector<HTMLButtonElement>(`[data-view="${view}"]`);
      if (el) setPill({ x: el.offsetLeft, w: el.offsetWidth });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [view]);

  return (
    <nav className="tabbar" aria-label="Chuyển trang">
      <div className="tabbar__list" role="tablist" ref={listRef}>
        {pill && <span className="tabbar__pill" aria-hidden="true" style={{ transform: `translateX(${pill.x}px)`, width: pill.w }} />}
        {VIEWS.map((v, k) => (
          <button
            key={v.id}
            type="button"
            role="tab"
            id={`tab-${v.id}`}
            data-view={v.id}
            aria-selected={view === v.id}
            aria-controls="noi-dung"
            tabIndex={view === v.id ? 0 : -1}
            className={`tabbar__btn ${view === v.id ? 'is-active' : ''}`}
            title={v.hint}
            onClick={() => onChange(v.id)}
            onKeyDown={(e) => {
              if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
              e.preventDefault();
              const next = VIEWS[(k + (e.key === 'ArrowRight' ? 1 : VIEWS.length - 1)) % VIEWS.length];
              onChange(next.id);
              listRef.current?.querySelector<HTMLButtonElement>(`[data-view="${next.id}"]`)?.focus();
            }}
          >
            <Icon name={v.icon} size={18} />
            <span>{v.label}</span>
            {v.id === 'phan-tich' && alertCount > 0 && <span className="tabbar__badge" aria-label={`${alertCount} bất thường`}>{alertCount}</span>}
          </button>
        ))}
      </div>
    </nav>
  );
}

export function StatusPill({ data, stale }: { data: Dashboard | null; stale: boolean }) {
  if (!data) return <span className="pill pill--muted">Đang tải…</span>;
  if (stale) return <span className="pill pill--danger"><Icon name="wifi" size={14} /> Mất kết nối máy chủ</span>;
  const { device } = data;
  if (device.mode === 'simulation') {
    return (
      <span className="pill pill--warning" title="Chưa nhận dữ liệu từ ESP32, đang dùng dữ liệu giả lập">
        <span className="dot" aria-hidden="true" /> MÔ PHỎNG
      </span>
    );
  }
  if (device.mode === 'waiting') return <span className="pill pill--muted">Chờ thiết bị</span>;
  return device.online ? (
    <span className="pill pill--success">
      <span className="dot dot--pulse" aria-hidden="true" /> Live{device.transport === 'mqtt' ? ' · MQTT' : ''}
    </span>
  ) : (
    <span className="pill pill--danger"><span className="dot" aria-hidden="true" /> Offline</span>
  );
}

function greeting() {
  const h = new Date().getHours();
  return h < 11 ? 'Chào buổi sáng' : h < 14 ? 'Chào buổi trưa' : h < 18 ? 'Chào buổi chiều' : 'Chào buổi tối';
}

// Thanh kính trên cùng: lời chào, ô hỏi AI ở giữa, trạng thái thiết bị.
// Trong app đã cài (appTitle có giá trị): thành thanh tiêu đề gọn, hiện tên trang đang mở.
export function Topbar({ data, stale, onSearch, appTitle }: { data: Dashboard | null; stale: boolean; onSearch: () => void; appTitle?: string }) {
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <header className="topbar glass">
      <div className="topbar__brand">
        <span className="topbar__logo"><BrandMark size={22} /></span>
        <div className="topbar__hello">
          <p className="topbar__title">{appTitle ?? `${greeting()}, SETTIGATION`}</p>
          <p className="topbar__sub">{data?.live ? `Cập nhật ${fmtAgo(data.live.ageSec)}` : 'Đang chờ số liệu'}</p>
        </div>
      </div>
      {appTitle ? (
        <button type="button" className="icon-btn topbar__ai" onClick={onSearch} aria-label="Hỏi trợ lý AI hoặc tìm chức năng">
          <span className="search__orb" aria-hidden="true" />
        </button>
      ) : (
        <button type="button" className="search" onClick={onSearch} aria-label="Mở bảng lệnh và hỏi trợ lý AI" aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}>
          <span className="search__orb" aria-hidden="true" />
          <span>Hỏi AI hoặc tìm chức năng…</span>
          <kbd>{isMac ? '⌘' : 'Ctrl'} K</kbd>
        </button>
      )}
      <div className="topbar__right">
        {!appTitle && <InstallButton />}
        <StatusPill data={data} stale={stale} />
        {!appTitle && <span className="avatar" aria-label="Tài khoản SETTIGATION" role="img">ST</span>}
      </div>
    </header>
  );
}

interface CardProps {
  id?: string;
  title: string;
  icon?: IconName;
  className?: string;
  dark?: boolean;
  actions?: ReactNode;
  children: ReactNode;
}

export function Card({ id, title, icon, className = '', dark, actions, children }: CardProps) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <section id={id} tabIndex={id ? -1 : undefined} aria-labelledby={headingId} className={`card ${dark ? 'card--dark' : ''} ${className}`}>
      <div className="card__head">
        <h2 id={headingId}>
          {icon && <Icon name={icon} size={18} />}
          {title}
        </h2>
        {actions && <div className="card__actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`skeleton ${className}`} aria-hidden="true" />;
}

export function Segmented<T extends string | number>({
  label, value, options, onChange,
}: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={o.value === value ? 'is-active' : ''}
          onClick={() => onChange(o.value)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
            e.preventDefault();
            const idx = options.findIndex((x) => x.value === value);
            const next = options[(idx + (e.key === 'ArrowRight' ? 1 : options.length - 1)) % options.length];
            onChange(next.value);
            (e.currentTarget.parentElement?.querySelectorAll('button')[options.indexOf(next)] as HTMLButtonElement | undefined)?.focus();
          }}
          tabIndex={o.value === value ? 0 : -1}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
