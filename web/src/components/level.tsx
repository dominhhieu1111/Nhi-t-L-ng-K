// Mực nước đo bằng RCWL-9610A: khoảng cách tới mặt nước, chiều cao, thể tích và mức tăng/giảm.
import { useEffect, useRef, useState } from 'react';
import { clamp, fmt, fmtSigned, isNum } from '../format';
import type { Dashboard, LevelChange } from '../types';
import { LineChart } from './charts';
import { Icon } from './Icon';
import { Card } from './layout';

const TREND = {
  tang: { text: 'Đang tăng', cls: 'up', arrow: '▲' },
  giam: { text: 'Đang giảm', cls: 'down', arrow: '▼' },
  on_dinh: { text: 'Ổn định', cls: 'flat', arrow: '■' },
} as const;

function ChangeTile({ c }: { c: LevelChange }) {
  const dir = !isNum(c.mm) ? 'flat' : c.mm > 0.5 ? 'up' : c.mm < -0.5 ? 'down' : 'flat';
  const label = c.minutes < 60 ? `${c.minutes} phút` : `${c.minutes / 60} giờ`;
  return (
    <div className={`level-change level-change--${dir}`}>
      <dt>So với {label} trước</dt>
      <dd className="mono">
        <span aria-hidden="true">{dir === 'up' ? '▲' : dir === 'down' ? '▼' : '■'} </span>
        {isNum(c.mm) ? `${fmtSigned(c.mm, 1)} mm` : '--'}
      </dd>
      <dd className="level-change__ml mono">{isNum(c.ml) ? `${fmtSigned(c.ml, 0)} ml` : 'chưa đủ dữ liệu'}</dd>
    </div>
  );
}

const FLOW_MIN_ML_S = 3; // nhỏ hơn coi là nhiễu RCWL-9610A
const FLOW_HOLD_MS = 4000;

// Tốc độ đổ/rút nước (ml/s) từ các mẫu live liên tiếp, giữ hiển thị thêm vài giây sau lần đổi cuối.
function useFlow(ts: number | undefined, v: number | null) {
  const prev = useRef<{ ts: number; v: number } | null>(null);
  const [flow, setFlow] = useState<{ mlPerS: number; until: number } | null>(null);
  useEffect(() => {
    if (!isNum(ts) || !isNum(v)) return;
    const p = prev.current;
    prev.current = { ts, v };
    if (!p || ts <= p.ts) return;
    const rate = ((v - p.v) / (ts - p.ts)) * 1000;
    if (Math.abs(rate) >= FLOW_MIN_ML_S && ts - p.ts <= 10000) setFlow({ mlPerS: rate, until: Date.now() + FLOW_HOLD_MS });
  }, [ts, v]);
  useEffect(() => {
    if (!flow) return;
    const t = window.setTimeout(() => setFlow(null), Math.max(0, flow.until - Date.now()));
    return () => window.clearTimeout(t);
  }, [flow]);
  return flow?.mlPerS ?? null;
}

export function LevelCard({ data }: { data: Dashboard }) {
  const summary = data.insights.level;
  const live = data.live;
  // Số live (1 giây) mới hơn bản tổng hợp thì dùng để mực nước theo kịp lúc đang đổ.
  const fresh = live && isNum(live.h) && live.ts >= (summary?.ts ?? 0);
  const lv = fresh ? { ...summary, available: true, d: live.d, h: live.h, v: live.v, pct: live.pct } : summary;
  const vessel = data.device.vessel;
  const fullCm = vessel.capMl / vessel.areaCm2;
  const fill = isNum(lv?.h) ? clamp((lv.h / fullCm) * 100, 0, 100) : 0;
  const trend = lv?.trend ? TREND[lv.trend] : null;
  const flow = useFlow(fresh ? live.ts : undefined, fresh ? live.v : null);
  const points = data.series.points.map((p) => ({ ts: p.ts, value: isNum(p.h) ? p.h : null }));

  return (
    <Card id="muc-nuoc" title="Mực nước (RCWL-9610A)" icon="drop" className="span-12 level-card"
      actions={
        isNum(flow) ? (
          <span className={`flow-badge ${flow > 0 ? 'flow-badge--in' : 'flow-badge--out'}`} role="status">
            <span aria-hidden="true">{flow > 0 ? '▲' : '▼'}</span> {flow > 0 ? 'Nước đang dâng' : 'Nước đang rút'} {fmtSigned(flow, 0)} ml/s
          </span>
        ) : trend && <span className={`delta delta--${trend.cls}`}><span aria-hidden="true">{trend.arrow}</span> {trend.text} <span className="delta__hint">/15 phút</span></span>
      }>
      {!lv?.available ? (
        <div className="empty">
          <Icon name="info" /> Chưa đo được mực nước. Kiểm tra RCWL-9610A: VCC 3V3, TRIG → GPIO13, ECHO nối thẳng GPIO12.
        </div>
      ) : (
        <div className="level-grid">
          <div className={`level-tank ${isNum(flow) && flow > 0 ? 'is-filling' : ''}`} role="img" aria-label={`Mực nước ${fmt(lv.pct, 0)} phần trăm bình`}>
            <div className="level-tank__sensor" aria-hidden="true" />
            <div className="level-tank__gap"><span className="mono">d {fmt(lv.d, 1)} cm</span></div>
            <div className="level-tank__water" style={{ height: `${fill}%` }}>
              <svg className="level-tank__wave" viewBox="0 0 120 10" preserveAspectRatio="none" aria-hidden="true">
                <path d="M0 5 Q 15 0 30 5 T 60 5 T 90 5 T 120 5 V10 H0 Z" />
              </svg>
              <span className="mono">h {fmt(lv.h, 1)} cm</span>
            </div>
          </div>

          <div className="level-main">
            <dl className="level-stats">
              <div><dt>Cảm biến → mặt nước</dt><dd className="mono">{fmt(lv.d, 1)}<small> cm</small></dd></div>
              <div><dt>Chiều cao cột nước</dt><dd className="mono">{fmt(lv.h, 1)}<small> cm</small></dd></div>
              <div><dt>Thể tích</dt><dd className="mono">{isNum(lv.v) ? fmt(lv.v, 0) : '--'}<small> ml</small></dd></div>
              <div><dt>Mức đầy</dt><dd className="mono">{fmt(lv.pct, 0)}<small> % / 1,5 L</small></dd></div>
            </dl>
            <dl className="level-changes" aria-label="Mức nước tăng/giảm">
              {lv.changes.map((c) => <ChangeTile key={c.minutes} c={c} />)}
            </dl>
          </div>

          <div className="level-chart">
            <LineChart points={points} unit="cm" digits={1} color="#3E8FC9" height={190} label="Biểu đồ chiều cao cột nước theo thời gian" />
          </div>
        </div>
      )}
    </Card>
  );
}
