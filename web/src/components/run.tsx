import { useEffect, useState } from 'react';
import { ApiError, fetchRunPoint } from '../api';
import { fmt, fmtDuration, isNum } from '../format';
import type { Dashboard, Num, RunPoint, RunPointData } from '../types';
import { Icon } from './Icon';
import { Card } from './layout';
import { WaterForm } from './water';

const C_REF = 4180; // J/(kg·K), nhiệt dung riêng chuẩn của nước
const cErr = (c: Num) => (isNum(c) ? ((c - C_REF) / C_REF) * 100 : null);

const QUICK_SEC = [60, 120, 180, 300, 600];
const TABLE_KEY = 'nlk-run-points-v1';

interface SavedRow extends RunPointData {
  startTs: number;
}

const kJ = (j: Num) => (isNum(j) ? j / 1000 : null);

function clockSec(ts: number) {
  return new Date(ts).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function loadRows(): SavedRow[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(TABLE_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRows(rows: SavedRow[]) {
  try {
    localStorage.setItem(TABLE_KEY, JSON.stringify(rows));
  } catch {
    // localStorage có thể bị chặn (chế độ riêng tư): bảng chỉ còn trong phiên này.
  }
}

// CSV dùng dấu ; và dấu phẩy thập phân để Excel tiếng Việt mở đúng cột.
function downloadCsv(rows: SavedRow[]) {
  const num = (v: Num, d: number) => (isNum(v) ? v.toFixed(d).replace('.', ',') : '');
  const head = ['Lần đo bắt đầu', 'Mốc t (s)', 't PTC bật (s)', 'U (V)', 'I (A)', 'P (W)', 'T (°C)', 'ΔT (°C)',
    'Q tỏa ∫P·dt (J)', 'Q = U·I·t (J)', 'Q thu (J)', 'c đo (J/(kg·K))', 'Sai số c (%)'];
  const lines = rows.map((r) => [clockSec(r.startTs), r.sec, r.onSec, num(r.u, 3), num(r.i, 4), num(r.p, 3), num(r.t, 2),
    num(r.dT, 2), num(r.qe, 1), num(r.qUIt, 1), num(r.qw, 1), num(r.cw, 0), num(cErr(r.cw), 1)].join(';'));
  const blob = new Blob(['﻿' + [head.join(';'), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `moc-thoi-gian-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export function RunCard({ data }: { data: Dashboard }) {
  const [follow, setFollow] = useState(true); // true: luôn lấy mốc mới nhất
  const [sel, setSel] = useState(0);
  const [res, setRes] = useState<RunPoint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<SavedRow[]>(loadRows);
  const liveTs = data.live?.ts ?? 0;

  useEffect(() => {
    const ctl = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const next = await fetchRunPoint(follow ? null : sel, ctl.signal);
        setRes(next);
        setError(null);
      } catch (err) {
        if (!ctl.signal.aborted) setError(err instanceof ApiError ? err.message : 'Không tải được số liệu mốc thời gian.');
      }
    }, follow ? 0 : 200);
    return () => {
      window.clearTimeout(timer);
      ctl.abort();
    };
  }, [follow, sel, liveTs]);

  useEffect(() => saveRows(rows), [rows]);

  const run = res?.run ?? null;
  const pt = res?.point ?? null;
  const duration = run?.durationSec ?? 0;
  const shown = follow ? duration : Math.min(sel, duration);

  // Lần đo mới (PTC vừa bật lại): quay về theo dõi mốc mới nhất.
  const runKey = run ? Math.round(run.startTs / 1000) : null;
  useEffect(() => {
    setFollow(true);
  }, [runKey]);

  const pick = (sec: number) => {
    setSel(Math.max(0, Math.min(Math.round(sec), duration)));
    setFollow(false);
  };

  const addRow = () => {
    if (!run || !pt) return;
    setRows((prev) => [...prev.filter((r) => !(r.startTs === run.startTs && r.sec === pt.sec)), { ...pt, startTs: run.startTs }]
      .sort((a, b) => a.startTs - b.startTs || a.sec - b.sec));
  };

  const heaterLabel = run?.heater == null ? null : run.heater ? 'PTC ĐANG BẬT' : 'PTC ĐÃ TẮT';

  return (
    <Card id="khung-thoi-gian" title="Khung thời gian chạy" icon="target" className="span-12 run-card"
      actions={heaterLabel && <span className={`tag ${run?.heater ? 'tag--warning' : ''}`}>{heaterLabel}</span>}>
      <WaterForm data={data} className="water-row" />

      {!run ? (
        <div className="empty"><Icon name="info" /> {error ?? 'Chưa có lần đo nào. Bật PTC để bắt đầu.'}</div>
      ) : (
        <>
          <dl className="stats run-head">
            <div><dt>Bắt đầu lúc</dt><dd className="mono">{clockSec(run.startTs)}</dd></div>
            <div><dt>Đã chạy</dt><dd className="mono">{fmtDuration(run.durationSec)}</dd></div>
            <div><dt>Thời gian PTC bật</dt><dd className="mono">{fmtDuration(run.onSec)}</dd></div>
            <div><dt>T₀ ban đầu</dt><dd className="mono">{fmt(run.t0, 2)} <small>°C</small></dd></div>
          </dl>

          <div className="run-pick">
            <label htmlFor="run-slider">Mốc t</label>
            <input id="run-slider" type="range" min={0} max={Math.max(duration, 1)} step={1} value={shown}
              onChange={(e) => pick(Number(e.target.value))} aria-valuetext={fmtDuration(shown)} />
            <span className="run-pick__time mono">{fmtDuration(shown)}</span>
          </div>
          <div className="run-pick">
            <div className="run-quick" role="group" aria-label="Mốc nhanh">
              {QUICK_SEC.filter((s) => s <= duration).map((s) => (
                <button key={s} type="button" className={`chip ${!follow && shown === s ? 'is-active' : ''}`} onClick={() => pick(s)}>
                  {s / 60} phút
                </button>
              ))}
              <button type="button" className={`chip ${follow ? 'is-active' : ''}`} onClick={() => setFollow(true)}>Hiện tại</button>
            </div>
          </div>

          {pt ? (
            <>
              <dl className="stats run-stats" aria-live="polite">
                <div><dt>Mốc thực tế</dt><dd className="mono">{fmtDuration(pt.sec)}<small> · {clockSec(pt.ts)}</small></dd></div>
                <div><dt>U</dt><dd className="mono">{fmt(pt.u, 2)} <small>V</small></dd></div>
                <div><dt>I</dt><dd className="mono">{fmt(pt.i, 3)} <small>A</small></dd></div>
                <div><dt>P</dt><dd className="mono">{fmt(pt.p, 2)} <small>W</small></dd></div>
                <div><dt>Nhiệt độ T</dt><dd className="mono">{fmt(pt.t, 2)} <small>°C</small></dd></div>
                <div><dt>ΔT = T − T₀</dt><dd className="mono">{fmt(pt.dT, 2)} <small>°C</small></dd></div>
                <div><dt>Q = Ū·Ī·t</dt><dd className="mono">{fmt(kJ(pt.qUIt), 3)} <small>kJ</small></dd></div>
                <div><dt>Q tỏa</dt><dd className="mono">{fmt(kJ(pt.qe), 3)} <small>kJ</small></dd></div>
                <div><dt>Nước</dt><dd className="mono">{fmt(pt.massG ?? null, 0)} <small>g</small></dd></div>
                <div><dt>Q thu</dt><dd className="mono">{fmt(kJ(pt.qw), 3)} <small>kJ</small></dd></div>
                <div><dt>c đo</dt><dd className="mono">{fmt(pt.cw, 0)} <small>J/(kg·K)</small></dd></div>
                <div><dt>Sai số c</dt><dd className="mono">{fmt(cErr(pt.cw), 1)} <small>%</small></dd></div>
              </dl>
              <div className="run-actions">
                <button type="button" className="btn btn--small" onClick={addRow}><Icon name="check" size={14} /> Ghi mốc này vào bảng</button>
                {error && <span className="run-error" role="alert">{error}</span>}
              </div>
            </>
          ) : (
            <div className="empty"><Icon name="info" /> Chưa có mẫu nào trong lần đo này.</div>
          )}
        </>
      )}

      {rows.length > 0 && (
        <>
          <div className="run-actions">
            <h3 className="subhead">Bảng mốc đã ghi ({rows.length})</h3>
            <button type="button" className="btn btn--small" onClick={() => downloadCsv(rows)}><Icon name="chart" size={14} /> Tải CSV</button>
            <button type="button" className="btn btn--small btn--plain" onClick={() => setRows([])}><Icon name="trash" size={14} /> Xoá bảng</button>
          </div>
          <div className="run-table">
            <table>
              <thead>
                <tr>
                  <th scope="col">Lần đo</th><th scope="col">t</th><th scope="col">U (V)</th><th scope="col">I (A)</th>
                  <th scope="col">P (W)</th><th scope="col">T (°C)</th><th scope="col">ΔT</th>
                  <th scope="col">Q=U·I·t (kJ)</th><th scope="col">∫P·dt (kJ)</th><th scope="col">Q thu (kJ)</th><th scope="col">c đo</th><th scope="col">Sai số (%)</th>
                  <th scope="col"><span className="sr-only">Xoá</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.startTs}-${r.sec}`}>
                    <td className="mono">{clockSec(r.startTs)}</td>
                    <td className="mono">{fmtDuration(r.sec)}</td>
                    <td className="mono">{fmt(r.u, 2)}</td>
                    <td className="mono">{fmt(r.i, 3)}</td>
                    <td className="mono">{fmt(r.p, 2)}</td>
                    <td className="mono">{fmt(r.t, 2)}</td>
                    <td className="mono">{fmt(r.dT, 2)}</td>
                    <td className="mono">{fmt(kJ(r.qUIt), 3)}</td>
                    <td className="mono">{fmt(kJ(r.qe), 3)}</td>
                    <td className="mono">{fmt(kJ(r.qw), 3)}</td>
                    <td className="mono">{fmt(r.cw, 0)}</td>
                    <td className="mono">{fmt(cErr(r.cw), 1)}</td>
                    <td>
                      <button type="button" className="icon-btn" aria-label={`Xoá mốc ${fmtDuration(r.sec)}`}
                        onClick={() => setRows((prev) => prev.filter((x) => x !== r))}>
                        <Icon name="close" size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}
