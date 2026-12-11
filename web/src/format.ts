import type { Num } from './types';

export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const nf = new Map<number, Intl.NumberFormat>();
export function fmt(v: Num | undefined, digits = 1): string {
  if (!isNum(v)) return '--';
  let f = nf.get(digits);
  if (!f) {
    f = new Intl.NumberFormat('vi-VN', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    nf.set(digits, f);
  }
  return f.format(v);
}

export const fmtSigned = (v: Num | undefined, digits = 1) => (isNum(v) ? `${v > 0 ? '+' : v < 0 ? '−' : '±'}${fmt(Math.abs(v), digits)}` : '--');

export function fmtDuration(seconds: Num | undefined): string {
  if (!isNum(seconds)) return '--';
  const s = Math.max(0, Math.floor(seconds));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

export function fmtMinutes(min: Num | undefined): string {
  if (!isNum(min)) return '--';
  if (min < 1) return '< 1 phút';
  if (min < 60) return `${Math.round(min)} phút`;
  return `${Math.floor(min / 60)} giờ ${Math.round(min % 60)} phút`;
}

export function fmtClock(ts: Num | undefined): string {
  if (!isNum(ts)) return '--:--';
  return new Date(ts).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

export function fmtAgo(seconds: Num | undefined): string {
  if (!isNum(seconds)) return 'chưa có dữ liệu';
  if (seconds < 5) return 'vừa xong';
  if (seconds < 60) return `${Math.round(seconds)} giây trước`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} phút trước`;
  return `${Math.round(seconds / 3600)} giờ trước`;
}

export function normalize(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
