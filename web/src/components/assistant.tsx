import { useEffect, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { fmt, fmtMinutes, isNum } from '../format';
import type { ChatMessage, Dashboard } from '../types';
import { Icon } from './Icon';

export interface ChatApi {
  messages: ChatMessage[];
  pending: boolean;
  suggestions: string[];
  send: (text: string) => void;
  clear: () => void;
}

function engineLabel(data: Dashboard | null) {
  return data?.meta.ai?.llm ? `LLM · ${data.meta.ai.model}` : 'Trợ lý nội bộ';
}

// Tóm tắt nhanh tự sinh từ số liệu (không gọi LLM).
export function insightsSummary(data: Dashboard): { tone: 'ok' | 'warn' | 'bad'; text: string }[] {
  const { live, insights, device } = data;
  const out: { tone: 'ok' | 'warn' | 'bad'; text: string }[] = [];
  const reg = insights.regression;
  if (reg.status === 'ok') {
    const eta60 = reg.eta?.find((e) => e.target === 60);
    const trend = reg.trend === 'tang' ? 'đang tăng' : reg.trend === 'giam' ? 'đang giảm' : 'ổn định';
    const etaText = eta60?.reached ? 'đã vượt 60 °C' : isNum(eta60?.minutes) ? `đạt 60 °C sau ~${fmtMinutes(eta60!.minutes)}` : 'chưa có ETA 60 °C';
    out.push({ tone: 'ok', text: `Nhiệt độ ${trend} ${fmt(Math.abs(reg.slopePerMin ?? 0), 2)} °C/phút, ${etaText}.` });
  } else {
    out.push({ tone: 'warn', text: 'Chưa đủ 30 mẫu trong 15 phút để dự đoán.' });
  }
  const active = insights.anomalies.active;
  if (active.length) {
    const worst = active[0];
    out.push({ tone: worst.severity === 'critical' ? 'bad' : 'warn', text: `${worst.title}: ${worst.recommendation}` });
  } else {
    out.push({ tone: 'ok', text: 'Không phát hiện bất thường.' });
  }
  if (isNum(insights.energy.specificHeat)) {
    const err = insights.energy.specificHeatErrPct;
    out.push({
      tone: isNum(err) && err > 100 ? 'warn' : 'ok',
      text: `Nhiệt dung riêng đo được ${fmt(insights.energy.specificHeat, 0)} J/(kg·K), sai số ${fmt(err, 1)} % so với 4180, nước ${isNum(live?.v) ? fmt(live!.v, 0) : '--'} ml.`,
    });
  }
  if (typeof live?.heater === 'boolean') {
    const target = isNum(live.target) ? `, giữ nhiệt ở ${fmt(live.target, 0)} °C` : '';
    out.push({ tone: 'ok', text: `PTC đang ${live.heater ? 'BẬT' : 'TẮT'}${target}.` });
  }
  if (device.mode === 'simulation') out.push({ tone: 'warn', text: 'Số liệu đang là MÔ PHỎNG cho tới khi ESP32 gửi mẫu thật.' });
  return out;
}

// LLM hay trả lời bằng markdown (**đậm**, `mã`, gạch đầu dòng "- " hoặc "* ").
// Dựng thẳng thành phần tử React, không dùng innerHTML, nên chữ từ máy chủ không chèn được HTML.
const INLINE_MD = /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`)/g;
export function RichText({ text }: { text: string }) {
  const lines = text.replace(/^[ \t]*[-*][ \t]+/gm, '• ').replace(/^#{1,6}[ \t]+/gm, '');
  return (
    <>
      {lines.split(INLINE_MD).map((part, k) => {
        if (/^\*\*[^*]+\*\*$/.test(part) || /^__[^_]+__$/.test(part)) return <strong key={k}>{part.slice(2, -2)}</strong>;
        if (/^`[^`]+`$/.test(part)) return <code key={k}>{part.slice(1, -1)}</code>;
        return part;
      })}
    </>
  );
}

function Thread({ chat, compact = false }: { chat: ChatApi; compact?: boolean }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const list = compact ? chat.messages.slice(-2) : chat.messages;
  // Tin có sẵn lúc mở khung thì hiện ngay; chỉ tin mới gửi/nhận mới có hiệu ứng bay vào.
  const firstCount = useRef(list.length);
  const firstScroll = useRef(true);
  // Chỉ cuộn khung hội thoại, không cuộn cả trang.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    box.scrollTo({ top: box.scrollHeight, behavior: firstScroll.current ? 'auto' : 'smooth' });
    firstScroll.current = false;
  }, [chat.messages.length, chat.pending]);
  // Bàn phím bật/tắt làm khung đổi cỡ: giữ tin mới nhất trong tầm nhìn.
  useEffect(() => {
    const onKb = () => {
      const box = boxRef.current;
      if (box) box.scrollTop = box.scrollHeight;
    };
    window.addEventListener('nlk:keyboard', onKb);
    return () => window.removeEventListener('nlk:keyboard', onKb);
  }, []);
  return (
    <div ref={boxRef} className={`thread ${compact ? 'thread--compact' : ''}`} role="log" aria-live="polite" aria-label="Hội thoại với trợ lý">
      {list.map((m, k) => (
        <div key={k} className={`msg msg--${m.role} ${m.error ? 'msg--error' : ''} ${k >= firstCount.current ? 'msg--new' : ''}`}>
          <p>{m.role === 'assistant' ? <RichText text={m.content} /> : m.content}</p>
          {m.role === 'assistant' && (m.engine || m.notice) && (
            <span className="msg__meta">{m.notice ?? (m.mode === 'llm' ? m.engine : 'Trợ lý nội bộ')}</span>
          )}
        </div>
      ))}
      {chat.pending && (
        <div className="msg msg--assistant msg--typing" aria-label="Trợ lý đang trả lời">
          <span /><span /><span />
        </div>
      )}
    </div>
  );
}

function Composer({ chat, inputId, autoFocus }: { chat: ChatApi; inputId: string; autoFocus?: boolean }) {
  const [text, setText] = useState('');
  const [sent, setSent] = useState(0); // đổi key để chạy lại hiệu ứng máy bay giấy của nút gửi
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    chat.send(text);
    setText('');
    setSent((n) => n + 1);
  };
  return (
    <>
      <div className="chips" aria-label="Câu hỏi gợi ý">
        {chat.suggestions.map((s) => (
          <button key={s} type="button" className="chip" onClick={() => chat.send(s)} disabled={chat.pending}>{s}</button>
        ))}
      </div>
      <form className="composer" onSubmit={submit}>
        <label htmlFor={inputId} className="sr-only">Câu hỏi cho trợ lý</label>
        <input id={inputId} value={text} onChange={(e) => setText(e.target.value)} placeholder="Hỏi về nhiệt độ, dự đoán, bất thường…"
          maxLength={2000} autoComplete="off" autoFocus={autoFocus} />
        <button type="submit" className={`icon-btn icon-btn--accent composer__send ${text.trim() ? 'is-ready' : ''}`} aria-label="Gửi câu hỏi"
          disabled={chat.pending || !text.trim()}>
          <span key={sent} className={sent ? 'composer__plane is-flying' : 'composer__plane'}><Icon name="send" size={18} /></span>
        </button>
      </form>
    </>
  );
}

const CLOSE_MS = 280;

export function ChatPanel({ open, onClose, chat, data }: { open: boolean; onClose: () => void; chat: ChatApi; data: Dashboard | null }) {
  const panelRef = useRef<HTMLDivElement>(null);
  // onClose đổi mỗi lần App vẽ lại (số liệu cập nhật mỗi giây). Giữ nó trong ref để effect dưới
  // chỉ chạy khi mở/đóng; nếu không, mỗi giây effect dọn dẹp lại trả con trỏ về nút AI
  // → ô nhập mất con trỏ → bàn phím điện thoại tự đóng rồi mở lại liên tục.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
      if (e.key === 'Tab' && panelRef.current) {
        const items = panelRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input, [tabindex="0"]');
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      prev?.focus?.({ preventScroll: true });
    };
  }, [open]);

  // Đóng có hiệu ứng: giữ khung thêm một nhịp để nó trượt xuống / thu nhỏ rồi mới gỡ.
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
      return;
    }
    if (!mounted) return;
    setClosing(true);
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const t = window.setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, reduce ? 0 : CLOSE_MS);
    return () => window.clearTimeout(t);
  }, [open, mounted]);

  // Kéo thanh nắm (điện thoại) xuống quá 90 px thì đóng, chưa đủ thì bật lại chỗ cũ.
  const drag = useRef<{ y: number; dy: number } | null>(null);
  const onGripDown = (e: ReactPointerEvent) => {
    if (e.pointerType === 'mouse') return;
    drag.current = { y: e.clientY, dy: 0 };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onGripMove = (e: ReactPointerEvent) => {
    if (!drag.current || !panelRef.current) return;
    drag.current.dy = Math.max(0, e.clientY - drag.current.y);
    panelRef.current.style.transform = `translateY(${drag.current.dy}px)`;
    panelRef.current.style.transition = 'none';
  };
  const onGripUp = () => {
    const d = drag.current;
    drag.current = null;
    const el = panelRef.current;
    if (!d || !el) return;
    el.style.transition = '';
    el.style.transform = '';
    if (d.dy > 90) onCloseRef.current();
  };

  if (!mounted) return null;
  return (
    <>
    {/* Nền tối phía sau, chỉ hiện trên điện thoại: chạm ra ngoài để đóng */}
    <div className={`chat-backdrop ${closing ? 'is-closing' : ''}`} onClick={onClose} aria-hidden="true" />
    <div className={`chat-panel ${closing ? 'is-closing' : ''}`} role="dialog" aria-modal="true" aria-labelledby="chat-title" ref={panelRef}
      onFocus={(e) => {
        // Bàn phím bật lên: đợi khung co lại rồi kéo tin mới nhất vào tầm nhìn.
        if ((e.target as HTMLElement).tagName === 'INPUT') window.setTimeout(() => window.dispatchEvent(new Event('nlk:keyboard')), 350);
      }}>
      <div className="chat-panel__grab" onPointerDown={onGripDown} onPointerMove={onGripMove} onPointerUp={onGripUp} onPointerCancel={onGripUp}>
        <span className="chat-panel__grip" aria-hidden="true" />
      </div>
      <div className="chat-panel__head">
        <div>
          <h2 id="chat-title"><Icon name="sparkle" size={18} /> Trợ lý AI</h2>
          <p>{engineLabel(data)} · trả lời dựa trên số liệu live{data?.meta.simulation ? ' (MÔ PHỎNG)' : ''}</p>
        </div>
        <div className="chat-panel__actions">
          <button type="button" className="icon-btn" onClick={chat.clear} aria-label="Xoá hội thoại"><Icon name="trash" size={18} /></button>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Đóng khung chat"><Icon name="close" size={18} /></button>
        </div>
      </div>
      <Thread chat={chat} />
      <Composer chat={chat} inputId="panel-chat-input" autoFocus={!window.matchMedia('(max-width: 768px)').matches} />
    </div>
    </>
  );
}

// Mỗi lần bấm: quả cầu lún xuống rồi bật lại, kèm một vòng sáng lan ra.
export function ChatOrb({ onClick, open }: { onClick: () => void; open: boolean }) {
  const [ripple, setRipple] = useState(0);
  return (
    <button type="button" className={`orb ${open ? 'orb--open' : ''}`} aria-label={open ? 'Đóng trợ lý AI' : 'Mở trợ lý AI'} aria-expanded={open}
      onClick={() => {
        setRipple((n) => n + 1);
        onClick();
      }}>
      {ripple > 0 && <span key={ripple} className="orb__ripple" aria-hidden="true" />}
      <span key={open ? 'x' : 'ai'} className="orb__icon"><Icon name={open ? 'close' : 'sparkle'} size={24} /></span>
    </button>
  );
}
