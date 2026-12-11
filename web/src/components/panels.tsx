import { useState } from 'react';
import { clamp, fmt, fmtClock, fmtDuration, fmtMinutes, fmtSigned, isNum } from '../format';
import type { Anomalies, Anomaly, Dashboard, Energy, Num, RangeMinutes, Regression, SeriesPoint, Severity } from '../types';
import { ForecastChart, LineChart, Sparkline } from './charts';
import { Icon, type IconName } from './Icon';
import { Card, Segmented } from './layout';

// --------------------------------------------------------------- KPI
function deltaOver(points: SeriesPoint[], key: keyof SeriesPoint, minutes = 15): Num {
  const valid = points.filter((p) => isNum(p[key]));
  if (valid.length < 2) return null;
  const last = valid[valid.length - 1];
  const target = last.ts - minutes * 60000;
  const ref = valid.find((p) => p.ts >= target) ?? valid[0];
  if (ref === last) return null;
  return (last[key] as number) - (ref[key] as number);
}

interface KpiProps {
  label: string;
  icon: IconName;
  value: string;
  unit: string;
  sub?: string;
  delta: Num;
  deltaUnit: string;
  deltaDigits?: number;
  spark: Num[];
  color?: string;
}

function Kpi({ label, icon, value, unit, sub, delta, deltaUnit, deltaDigits = 1, spark, color }: KpiProps) {
  const dir = !isNum(delta) || Math.abs(delta) < 1e-9 ? 'flat' : delta > 0 ? 'up' : 'down';
  return (
    <article className="kpi">
      <div className="kpi__head">
        <span className="kpi__icon" aria-hidden="true"><Icon name={icon} size={18} /></span>
        <h3>{label}</h3>
      </div>
      <p className="kpi__value">
        <span className="mono">{value}</span>
        <small>{unit}</small>
      </p>
      {sub && <p className="kpi__sub mono">{sub}</p>}
      <div className="kpi__foot">
        <span className={`delta delta--${dir}`}>
          <span aria-hidden="true">{dir === 'up' ? '▲' : dir === 'down' ? '▼' : '■'}</span>
          <span className="mono">{isNum(delta) ? `${fmtSigned(delta, deltaDigits)} ${deltaUnit}` : '--'}</span>
          <span className="sr-only"> so với 15 phút trước</span>
          <span className="delta__hint" aria-hidden="true"> /15 phút</span>
        </span>
        <Sparkline values={spark} color={color} label={`Xu hướng ${label.toLowerCase()}`} />
      </div>
    </article>
  );
}

export function KpiRow({ data }: { data: Dashboard }) {
  const live = data.live;
  const pts = data.series.points;
  const tail = pts.slice(-40);
  return (
    <div className="kpis" id="chi-so" tabIndex={-1} aria-label="Chỉ số chính" role="region">
      <Kpi label="Nhiệt độ nước" icon="thermo" value={fmt(live?.t, 2)} unit="°C"
        sub={isNum(live?.t) && isNum(live?.t0) ? `T₀ ${fmt(live?.t0, 1)} · ΔT ${fmtSigned((live!.t as number) - (live!.t0 as number), 2)}` : undefined}
        delta={deltaOver(pts, 't')} deltaUnit="°C" spark={tail.map((p) => p.t)} color="var(--accent)" />
      <Kpi label="Công suất" icon="bolt" value={fmt(live?.p, 1)} unit="W" sub={`TB 15 phút ${fmt(data.insights.energy.avgPower15mW, 1)} W`}
        delta={deltaOver(pts, 'p')} deltaUnit="W" spark={tail.map((p) => p.p)} color="var(--ink)" />
      <Kpi label="Điện áp / Dòng điện" icon="plug" value={fmt(live?.u, 2)} unit="V" sub={`I = ${fmt(live?.i, 3)} A`}
        delta={deltaOver(pts, 'u')} deltaUnit="V" deltaDigits={2} spark={tail.map((p) => p.u)} color="var(--warning)" />
      <Kpi label="Thể tích nước" icon="drop" value={isNum(live?.v) ? fmt(live!.v, 0) : '--'} unit="ml"
        sub={`${fmt(live?.pct, 0)} % bình 1,5 L · h ${fmt(live?.h, 1)} cm`}
        delta={deltaOver(pts, 'v')} deltaUnit="ml" deltaDigits={0} spark={tail.map((p) => p.v)} color="var(--success)" />
    </div>
  );
}

// --------------------------------------------------------------- Dự đoán
const CONF_TONE: Record<string, string> = { cao: 'success', trung_binh: 'warning', thap: 'danger' };

export function ForecastCard({ reg }: { reg: Regression }) {
  return (
    <Card id="du-doan" title="AI dự đoán nhiệt độ" icon="trend" className="span-7"
      actions={reg.status === 'ok' && reg.confidence && (
        <span className={`tag tag--${CONF_TONE[reg.confidence]}`}>Độ tin cậy: {reg.confidenceLabel}</span>
      )}>
      {reg.status !== 'ok' ? (
        <div className="empty"><Icon name="info" /> {reg.message}</div>
      ) : (
        <div className="forecast">
          <ForecastChart observed={reg.observed ?? []} forecast={reg.forecast ?? []} targets={[60, 80]} />
          <dl className="stats">
            <div><dt>Độ dốc</dt><dd className="mono">{fmtSigned(reg.slopePerMin, 3)} <small>°C/phút</small></dd></div>
            <div><dt>R²</dt><dd className="mono">{fmt(reg.r2, 3)}</dd></div>
            <div><dt>Sau 10 phút</dt><dd className="mono">{fmt(reg.forecast?.[reg.forecast.length - 1]?.t, 1)} <small>°C</small></dd></div>
            {reg.eta?.map((e) => (
              <div key={e.target}>
                <dt>ETA {e.target} °C</dt>
                <dd className="mono">
                  {e.reached ? 'Đã đạt' : e.minutes === null ? 'Không tăng' : fmtMinutes(e.minutes)}
                  {!e.reached && isNum(e.at) && <small> · {fmtClock(e.at)}</small>}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </Card>
  );
}

// --------------------------------------------------------------- Bất thường
const SEV: Record<Severity, { label: string; icon: IconName }> = {
  critical: { label: 'Nguy hiểm', icon: 'alert' },
  warning: { label: 'Cảnh báo', icon: 'alert' },
  info: { label: 'Lưu ý', icon: 'info' },
};

function AnomalyItem({ a }: { a: Anomaly }) {
  const [open, setOpen] = useState(a.active && a.severity !== 'info');
  return (
    <li className={`anomaly anomaly--${a.severity}`}>
      <button type="button" className="anomaly__head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className={`sev sev--${a.severity}`}><Icon name={SEV[a.severity].icon} size={14} /> {SEV[a.severity].label}</span>
        <span className="anomaly__title">{a.title}</span>
        <span className="anomaly__time mono">{a.active ? 'đang diễn ra' : fmtClock(a.lastSeen)}</span>
      </button>
      {open && (
        <div className="anomaly__body">
          <p>{a.description}</p>
          {a.evidence.length > 0 && (
            <ul className="evidence" aria-label="Bằng chứng">
              {a.evidence.map((ev) => <li key={ev} className="mono">{ev}</li>)}
            </ul>
          )}
          <p className="advice"><b>Khuyến nghị:</b> {a.recommendation}</p>
        </div>
      )}
    </li>
  );
}

export function AnomalyCard({ anomalies }: { anomalies: Anomalies }) {
  const activeRules = new Set(anomalies.active.map((a) => a.rule));
  const past = anomalies.recent.filter((a) => !activeRules.has(a.rule)).slice(0, 6);
  return (
    <Card id="bat-thuong" title="AI phát hiện bất thường" icon="alert" className="span-5"
      actions={<span className="tag">{anomalies.counts.last24h} sự kiện / 24h</span>}>
      {anomalies.active.length === 0 ? (
        <div className="all-clear"><Icon name="check" /> <span><b>Không có bất thường</b> ở thời điểm hiện tại.</span></div>
      ) : (
        <ul className="anomalies" aria-label="Bất thường đang diễn ra">
          {anomalies.active.map((a) => <AnomalyItem key={a.id} a={{ ...a, active: true }} />)}
        </ul>
      )}
      {past.length > 0 && (
        <>
          <h3 className="subhead">Gần đây</h3>
          <ul className="anomalies anomalies--past" aria-label="Sự kiện đã qua">
            {past.map((a) => <AnomalyItem key={a.id} a={a} />)}
          </ul>
        </>
      )}
    </Card>
  );
}

// --------------------------------------------------------------- Lịch sử
type Metric = 't' | 'p' | 'v';
const METRICS: Record<Metric, { label: string; unit: string; digits: number; color: string }> = {
  t: { label: 'Nhiệt độ', unit: '°C', digits: 2, color: 'var(--accent)' },
  p: { label: 'Công suất', unit: 'W', digits: 1, color: 'var(--ink)' },
  v: { label: 'Mực nước', unit: 'ml', digits: 0, color: 'var(--success)' },
};

export function HistoryCard({ data, range, onRange }: { data: Dashboard; range: RangeMinutes; onRange: (r: RangeMinutes) => void }) {
  const [metric, setMetric] = useState<Metric>('t');
  const m = METRICS[metric];
  const rangeLabel = range === 15 ? '15 phút' : range === 60 ? '1 giờ' : '6 giờ';
  return (
    <Card id="lich-su" title={`Diễn biến ${rangeLabel}`} icon="chart" className="span-8"
      actions={
        <>
          <Segmented label="Đại lượng" value={metric} onChange={setMetric}
            options={(Object.keys(METRICS) as Metric[]).map((k) => ({ value: k, label: METRICS[k].label }))} />
          <Segmented label="Khoảng thời gian" value={range} onChange={onRange}
            options={[{ value: 15 as RangeMinutes, label: '15 phút' }, { value: 60 as RangeMinutes, label: '1 giờ' }, { value: 360 as RangeMinutes, label: '6 giờ' }]} />
        </>
      }>
      <LineChart
        points={data.series.points.map((p) => ({ ts: p.ts, value: p[metric] }))}
        unit={m.unit}
        digits={m.digits}
        color={m.color}
        label={`Biểu đồ ${m.label.toLowerCase()} trong ${rangeLabel}`}
      />
    </Card>
  );
}

// --------------------------------------------------------------- Năng lượng
// Kim chỉ c đo trên thang 0 … 2 × c chuẩn; vạch giữa là giá trị chuẩn.
function Gauge({ value, reference }: { value: Num; reference: number }) {
  const v = isNum(value) ? clamp(value / (2 * reference), 0, 1) : 0;
  const r = 52;
  const c = Math.PI * r;
  return (
    <svg className="gauge" viewBox="0 0 140 84" role="img"
      aria-label={`Nhiệt dung riêng đo được ${fmt(value, 0)} J trên kg kelvin, chuẩn ${reference}`}>
      <path d="M18 74a52 52 0 0 1 104 0" fill="none" stroke="rgba(255,255,255,.12)" strokeWidth="12" strokeLinecap="round" />
      <path d="M18 74a52 52 0 0 1 104 0" fill="none" stroke="var(--accent)" strokeWidth="12" strokeLinecap="round"
        strokeDasharray={`${c * v} ${c}`} />
      <path d="M70 16v14" stroke="currentColor" strokeWidth="2" opacity=".55" />
      <text x="70" y="66" textAnchor="middle" className="gauge__value">{fmt(value, 0)}</text>
    </svg>
  );
}

export function EnergyCard({ energy }: { energy: Energy }) {
  const qe = energy.qeJ ?? 0;
  const qw = clamp(energy.qwJ ?? 0, 0, qe || 1);
  const pct = qe > 0 ? (qw / qe) * 100 : 0;
  return (
    <Card id="nang-luong" title="Cân bằng năng lượng" icon="bolt" className="span-4" dark>
      <Gauge value={energy.specificHeat} reference={energy.specificHeatRef ?? 4180} />
      <p className="gauge__label">
        c đo, J/(kg·K) · sai số {fmt(energy.specificHeatErrPct, 1)} %
      </p>
      <div className="balance" role="img" aria-label={`Q thu chiếm ${fmt(pct, 0)} phần trăm Q tỏa`}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <dl className="energy">
        <div><dt><i className="sw sw--accent" aria-hidden="true" />Q thu (nước)</dt><dd className="mono">{fmt(isNum(energy.qwJ) ? energy.qwJ / 1000 : null, 2)} kJ</dd></div>
        <div><dt><i className="sw" aria-hidden="true" />Q tỏa (điện)</dt><dd className="mono">{fmt(isNum(energy.qeJ) ? energy.qeJ / 1000 : null, 2)} kJ</dd></div>
        <div><dt>Thất thoát</dt><dd className="mono">{fmt(isNum(energy.lossJ) ? energy.lossJ / 1000 : null, 2)} kJ</dd></div>
        <div><dt>Nước{energy.massSource === 'manual' ? ' (nhập tay)' : ''}</dt><dd className="mono">{fmt(energy.massG, 0)} g</dd></div>
        <div><dt>Thời gian đo</dt><dd className="mono">{fmtDuration(energy.runSeconds)}</dd></div>
        <div><dt>Điện năng lần đo</dt><dd className="mono">{fmt(energy.kWhRun, 4)} kWh</dd></div>
      </dl>
    </Card>
  );
}
