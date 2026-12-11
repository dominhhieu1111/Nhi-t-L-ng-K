import { useId, useMemo, useState, type KeyboardEvent } from 'react';
import { fmt, fmtClock, isNum } from '../format';
import type { Num, TimePoint } from '../types';

// --------------------------------------------------------------- Sparkline
export function Sparkline({ values, color = 'var(--accent)', label }: { values: Num[]; color?: string; label: string }) {
  const pts = values.filter(isNum);
  if (pts.length < 2) return <div className="spark spark--empty" aria-hidden="true" />;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const w = 120;
  const h = 34;
  const d = pts.map((v, k) => `${k ? 'L' : 'M'}${((k / (pts.length - 1)) * w).toFixed(1)},${(h - 3 - ((v - min) / span) * (h - 6)).toFixed(1)}`).join('');
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <path d={`${d}L${w},${h}L0,${h}Z`} fill={color} opacity="0.1" />
      <path d={d} fill="none" stroke={color} strokeWidth="1.8" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

// --------------------------------------------------------------- Line chart
interface LineChartProps {
  points: { ts: number; value: Num }[];
  unit: string;
  digits?: number;
  color?: string;
  height?: number;
  label: string;
}

const PAD = { l: 44, r: 14, t: 12, b: 26 };

function niceTicks(min: number, max: number, count = 4) {
  const span = max - min || 1;
  const step = Math.pow(10, Math.floor(Math.log10(span / count)));
  const err = span / count / step;
  const nice = (err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1) * step;
  const lo = Math.floor(min / nice) * nice;
  const hi = Math.ceil(max / nice) * nice;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + nice / 2; v += nice) ticks.push(Number(v.toFixed(6)));
  return { lo, hi, ticks };
}

export function LineChart({ points, unit, digits = 1, color = 'var(--accent)', height = 240, label }: LineChartProps) {
  const [cursor, setCursor] = useState<number | null>(null);
  const gradId = useId();
  const W = 720;
  const H = height;
  const valid = points.filter((p) => isNum(p.value)) as { ts: number; value: number }[];

  const geo = useMemo(() => {
    if (valid.length < 2) return null;
    const t0 = valid[0].ts;
    const t1 = valid[valid.length - 1].ts;
    const values = valid.map((p) => p.value);
    const { lo, hi, ticks } = niceTicks(Math.min(...values), Math.max(...values));
    const x = (ts: number) => PAD.l + ((ts - t0) / (t1 - t0 || 1)) * (W - PAD.l - PAD.r);
    const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo || 1)) * (H - PAD.t - PAD.b);
    const path = valid.map((p, k) => `${k ? 'L' : 'M'}${x(p.ts).toFixed(1)},${y(p.value).toFixed(1)}`).join('');
    // Số chữ số thập phân của nhãn trục theo bước chia (0,2 cm → 1 chữ số, 0,05 → 2).
    const step = ticks.length > 1 ? Math.abs(ticks[1] - ticks[0]) : 1;
    const tickDigits = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
    return { t0, t1, ticks, x, y, path, tickDigits };
  }, [valid, H]);

  if (!geo) return <div className="chart-empty">Chưa đủ dữ liệu để vẽ biểu đồ.</div>;

  const active = cursor !== null ? valid[Math.min(cursor, valid.length - 1)] : null;
  const onMove = (clientX: number, rect: DOMRect) => {
    const ratio = (clientX - rect.left) / rect.width;
    const ts = geo.t0 + ((ratio * W - PAD.l) / (W - PAD.l - PAD.r)) * (geo.t1 - geo.t0);
    let best = 0;
    for (let k = 1; k < valid.length; k++) if (Math.abs(valid[k].ts - ts) < Math.abs(valid[best].ts - ts)) best = k;
    setCursor(best);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      setCursor((c) => {
        const cur = c ?? valid.length - 1;
        return Math.max(0, Math.min(valid.length - 1, cur + (e.key === 'ArrowLeft' ? -1 : 1)));
      });
    } else if (e.key === 'Escape') setCursor(null);
  };

  return (
    <div className="chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${label}. Dùng phím mũi tên trái/phải để xem từng điểm.`}
        tabIndex={0}
        onKeyDown={onKey}
        // Chuột: rê để xem. Ngón tay: chạm hoặc kéo ngang (touch-action: pan-y giữ được cuộn dọc trang).
        onPointerDown={(e) => onMove(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerMove={(e) => onMove(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={(e) => e.pointerType === 'mouse' && setCursor(null)}
        style={{ touchAction: 'pan-y' }}
        onBlur={() => setCursor(null)}
      >
        <defs>
          <linearGradient id={gradId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={color} stopOpacity="0.22" />
            <stop offset="1" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        {geo.ticks.map((v) => (
          <g key={v}>
            <line x1={PAD.l} x2={W - PAD.r} y1={geo.y(v)} y2={geo.y(v)} className="grid" />
            <text x={PAD.l - 8} y={geo.y(v)} className="axis" textAnchor="end" dominantBaseline="middle">
              {fmt(v, geo.tickDigits)}
            </text>
          </g>
        ))}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => {
          const ts = geo.t0 + (geo.t1 - geo.t0) * f;
          return (
            <text key={f} x={geo.x(ts)} y={H - 8} className="axis" textAnchor={f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}>
              {fmtClock(ts)}
            </text>
          );
        })}
        <path d={`${geo.path}L${geo.x(geo.t1)},${H - PAD.b}L${geo.x(geo.t0)},${H - PAD.b}Z`} fill={`url(#${gradId})`} />
        <path d={geo.path} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" />
        {active && (
          <g>
            <line x1={geo.x(active.ts)} x2={geo.x(active.ts)} y1={PAD.t} y2={H - PAD.b} className="crosshair" />
            <circle cx={geo.x(active.ts)} cy={geo.y(active.value)} r="4.5" fill="var(--surface)" stroke={color} strokeWidth="2" />
          </g>
        )}
      </svg>
      <div className="chart-readout" aria-live="polite">
        {active ? (
          <>
            <span className="mono">{fmtClock(active.ts)}</span>
            <b className="mono">
              {fmt(active.value, digits)} {unit}
            </b>
          </>
        ) : (
          <span className="muted">
            {window.matchMedia('(hover: none)').matches
              ? 'Chạm vào biểu đồ để xem giá trị'
              : 'Rê chuột lên biểu đồ để xem giá trị'}
          </span>
        )}
      </div>
    </div>
  );
}

// --------------------------------------------------------------- Forecast chart
interface ForecastChartProps {
  observed: TimePoint[];
  forecast: TimePoint[];
  targets: number[];
}

export function ForecastChart({ observed, forecast, targets }: ForecastChartProps) {
  const W = 640;
  const H = 230;
  const all = [...observed, ...forecast];
  if (all.length < 2) return <div className="chart-empty">Chưa đủ dữ liệu.</div>;
  const t0 = observed[0]?.ts ?? forecast[0].ts;
  const t1 = forecast[forecast.length - 1]?.ts ?? observed[observed.length - 1].ts;
  const values = all.map((p) => p.t);
  const near = targets.filter((tg) => tg > Math.min(...values) - 5 && tg < Math.max(...values) + 8);
  const { lo, hi, ticks } = niceTicks(Math.min(...values, ...near), Math.max(...values, ...near));
  const x = (ts: number) => PAD.l + ((ts - t0) / (t1 - t0 || 1)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo || 1)) * (H - PAD.t - PAD.b);
  const nowTs = forecast[0]?.ts ?? t1;
  const fc = forecast.map((p, k) => `${k ? 'L' : 'M'}${x(p.ts).toFixed(1)},${y(p.t).toFixed(1)}`).join('');
  const lastObs = observed.filter((p) => !p.outlier);

  return (
    <svg className="forecast-chart" viewBox={`0 0 ${W} ${H}`} role="img"
      aria-label={`Biểu đồ nhiệt độ 15 phút qua và đường dự báo 10 phút tới; ${observed.length} điểm quan sát.`}>
      {ticks.map((v) => (
        <g key={v}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} className="grid" />
          <text x={PAD.l - 8} y={y(v)} className="axis" textAnchor="end" dominantBaseline="middle">{fmt(v, 0)}</text>
        </g>
      ))}
      <rect x={x(nowTs)} y={PAD.t} width={W - PAD.r - x(nowTs)} height={H - PAD.t - PAD.b} fill="var(--accent-soft)" opacity="0.55" />
      <text x={x(nowTs) + 6} y={PAD.t + 12} className="axis">Dự báo</text>
      {near.map((tg) => (
        <g key={tg}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(tg)} y2={y(tg)} stroke="var(--danger)" strokeDasharray="4 4" strokeWidth="1" />
          <text x={W - PAD.r - 4} y={y(tg) - 5} className="axis" textAnchor="end">{tg} °C</text>
        </g>
      ))}
      {lastObs.map((p) => (
        <circle key={p.ts} cx={x(p.ts)} cy={y(p.t)} r="2.2" fill="var(--ink)" opacity="0.55" />
      ))}
      {observed.filter((p) => p.outlier).map((p) => (
        <g key={`o${p.ts}`}>
          <circle cx={x(p.ts)} cy={y(p.t)} r="4" fill="none" stroke="var(--danger)" strokeWidth="1.5" />
          <title>Điểm ngoại lai bị loại: {fmt(p.t, 2)} °C</title>
        </g>
      ))}
      <path d={fc} fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeDasharray="7 5" />
      <line x1={x(nowTs)} x2={x(nowTs)} y1={PAD.t} y2={H - PAD.b} className="crosshair" />
      {[t0, nowTs, t1].map((ts, k) => (
        <text key={k} x={x(ts)} y={H - 8} className="axis" textAnchor={k === 0 ? 'start' : k === 2 ? 'end' : 'middle'}>
          {k === 1 ? 'Bây giờ' : fmtClock(ts)}
        </text>
      ))}
    </svg>
  );
}
