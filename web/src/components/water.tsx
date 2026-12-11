// Ô nhập khối lượng nước (g), dùng ở thẻ Điều khiển PTC và trang Thí nghiệm.
import { useEffect, useId, useState, type FormEvent } from 'react';
import { ApiError, setWaterMass } from '../api';
import { fmt, isNum } from '../format';
import { readPin, savePin } from '../pin';
import type { Dashboard } from '../types';
import { Icon } from './Icon';

// Đơn vị để nhập; máy chủ luôn lưu bằng gam. Nước: 1 ml ≈ 1 g.
const UNITS = [
  { id: 'g', label: 'g', g: 1 },
  { id: 'kg', label: 'kg', g: 1000 },
  { id: 'lang', label: 'lạng', g: 100 },
  { id: 'ml', label: 'ml', g: 1 },
  { id: 'l', label: 'lít', g: 1000 },
];
const UNIT_KEY = 'nlk-water-unit';
const MIN_G = 50;
const MAX_G = 5000;

const unitById = (id: string | null) => UNITS.find((u) => u.id === id) ?? UNITS[0];
const inUnit = (g: number, unitG: number) => String(Number((g / unitG).toFixed(3)));

function loadUnit() {
  try {
    return unitById(localStorage.getItem(UNIT_KEY));
  } catch {
    return UNITS[0];
  }
}

// Máy dùng số nhập tay này thay cảm biến mực nước để tính Q thu và c đo. Bắt buộc có trước khi bật PTC.
export function WaterForm({ data, className = '', onSaved }: { data: Dashboard; className?: string; onSaved?: () => void }) {
  const id = useId();
  const water = data.meta.water;
  const manual = water?.manualG ?? null;
  const [unit, setUnit] = useState(loadUnit);
  const [draft, setDraft] = useState(manual !== null ? inUnit(manual, unit.g) : '');
  const [pinDraft, setPinDraft] = useState('');
  const [needPin, setNeedPin] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraft(manual !== null ? inUnit(manual, unit.g) : '');
    setMsg(null);
    // Chỉ chạy khi số đã lưu đổi; đổi đơn vị do changeUnit xử lý.
  }, [manual]);

  // Ô đang hiện đúng số đã lưu thì quy đổi sang đơn vị mới; số vừa gõ dở thì giữ nguyên.
  function changeUnit(nextId: string) {
    const next = unitById(nextId);
    if (manual !== null && draft === inUnit(manual, unit.g)) setDraft(inUnit(manual, next.g));
    setUnit(next);
    setMsg(null);
    try {
      localStorage.setItem(UNIT_KEY, next.id);
    } catch {
      // localStorage bị chặn: chỉ nhớ đơn vị trong phiên này
    }
  }

  async function save(g: number | null) {
    const pin = needPin && pinDraft.trim() ? pinDraft.trim() : readPin();
    if (data.meta.control.requiresPin && !pin) {
      setNeedPin(true);
      setMsg('Nhập mã PIN rồi bấm Lưu.');
      return;
    }
    setBusy(true);
    try {
      await setWaterMass(g, pin);
      if (pin) savePin(pin);
      setNeedPin(false);
      setPinDraft('');
      setMsg(g === null ? 'Đã xoá khối lượng nước.' : `Đã lưu ${g} g.`);
      onSaved?.();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_control_pin') {
        savePin(null);
        setNeedPin(true);
      }
      setMsg(err instanceof ApiError ? err.message : 'Không lưu được.');
    } finally {
      setBusy(false);
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const g = Number(draft.replace(',', '.')) * unit.g;
    if (!draft.trim() || !Number.isFinite(g) || g < MIN_G || g > MAX_G) {
      setMsg(`Nhập từ ${fmt(MIN_G / unit.g, unit.g === 1 ? 0 : unit.g === 100 ? 1 : 2)} đến ${fmt(MAX_G / unit.g, 0)} ${unit.label}.`);
      return;
    }
    save(Math.round(g));
  };

  return (
    <form className={`target-row water-form ${className}`} onSubmit={submit} noValidate>
      <label htmlFor={id}><Icon name="drop" size={16} /> Khối lượng nước</label>
      <input id={id} type="number" inputMode="decimal" min={MIN_G / unit.g} max={MAX_G / unit.g} step="any" value={draft}
        placeholder={isNum(water?.sensorMl) ? inUnit(water!.sensorMl!, unit.g) : ''} onChange={(e) => setDraft(e.target.value)} />
      <select aria-label="Đơn vị" value={unit.id} onChange={(e) => changeUnit(e.target.value)}>
        {UNITS.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
      </select>
      {needPin && (
        <input type="password" inputMode="numeric" autoComplete="off" aria-label="Mã PIN" placeholder="PIN"
          value={pinDraft} onChange={(e) => setPinDraft(e.target.value)} autoFocus />
      )}
      <button type="submit" className="btn btn--small" disabled={busy}>Lưu</button>
      {manual !== null && (
        <button type="button" className="btn btn--small btn--ghost" disabled={busy} onClick={() => save(null)}>Xoá</button>
      )}
      <span className="water-note" role="status" aria-live="polite">
        {msg ?? (manual !== null ? `Đang dùng ${manual} g` : 'Bắt buộc nhập để bật PTC')}
      </span>
    </form>
  );
}
