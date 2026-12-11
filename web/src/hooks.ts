import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, fetchDashboard, fetchLive, sendChat } from './api';
import type { ChatMessage, Dashboard, Live } from './types';

const POLL_MS = 3000;

export function useDashboard(minutes: number) {
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [lastOk, setLastOk] = useState<number | null>(null);
  const [nonce, setNonce] = useState(0);
  const inflight = useRef<AbortController | null>(null);

  useEffect(() => {
    let timer: number | undefined;
    let stopped = false;

    const load = async () => {
      inflight.current?.abort();
      const ctl = new AbortController();
      inflight.current = ctl;
      try {
        const next = await fetchDashboard(minutes, ctl.signal);
        if (stopped) return;
        setData(next);
        setError(null);
        setLastOk(Date.now());
      } catch (err) {
        if (stopped || ctl.signal.aborted) return;
        setError(err instanceof ApiError ? err : new ApiError(0, 'unknown', 'Lỗi không xác định.'));
      } finally {
        if (!stopped) timer = window.setTimeout(load, POLL_MS);
      }
    };
    load();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      inflight.current?.abort();
    };
  }, [minutes, nonce]);

  const retry = useCallback(() => setNonce((n) => n + 1), []);
  return { data, error, lastOk, retry };
}

// Số liệu live nhẹ (không kèm lịch sử) mỗi giây: mực nước, mô hình 3D theo kịp lúc đổ nước.
export function useLive(intervalMs = 1000) {
  const [live, setLive] = useState<Live | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    let stopped = false;
    const ctl = new AbortController();
    const load = async () => {
      if (!document.hidden) {
        try {
          const res = await fetchLive(ctl.signal);
          if (!stopped) setLive(res.live);
        } catch {
          // Lỗi mạng đã được useDashboard báo; ở đây chỉ bỏ qua và thử lại.
        }
      }
      if (!stopped) timer = window.setTimeout(load, intervalMs);
    };
    load();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      ctl.abort();
    };
  }, [intervalMs]);
  return live;
}

const CHAT_KEY = 'nlk-chat-v1';
const WELCOME: ChatMessage = {
  role: 'assistant',
  content: 'Chào bạn! Mình đọc số liệu live của bình nhiệt lượng kế. Hỏi mình về nhiệt độ, công suất, dự đoán, bất thường hay hiệu suất nhé.',
};

function loadChat(): ChatMessage[] {
  try {
    const raw = sessionStorage.getItem(CHAT_KEY);
    const parsed = raw ? (JSON.parse(raw) as ChatMessage[]) : null;
    return Array.isArray(parsed) && parsed.length ? parsed : [WELCOME];
  } catch {
    return [WELCOME];
  }
}

export function useChat() {
  const [messages, setMessages] = useState<ChatMessage[]>(loadChat);
  const [pending, setPending] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([
    'Tóm tắt tình hình',
    'Khi nào nước đạt 60 °C?',
    'Có bất thường nào không?',
  ]);

  useEffect(() => {
    try {
      sessionStorage.setItem(CHAT_KEY, JSON.stringify(messages.slice(-40)));
    } catch {
      // sessionStorage có thể bị chặn (chế độ riêng tư): bỏ qua.
    }
  }, [messages]);

  const send = useCallback(
    async (text: string) => {
      const content = text.trim();
      if (!content || pending) return;
      const history = [...messages.filter((m) => !m.error), { role: 'user' as const, content }];
      setMessages((prev) => [...prev, { role: 'user', content }]);
      setPending(true);
      try {
        // Bỏ lời chào mặc định để tin đầu tiên gửi lên luôn là của người dùng.
        const payload = history.slice(history[0] === WELCOME || history[0]?.content === WELCOME.content ? 1 : 0).slice(-20);
        const res = await sendChat(payload);
        setMessages((prev) => [...prev, { role: 'assistant', content: res.reply, mode: res.mode, engine: res.engine, notice: res.notice }]);
        if (res.suggestions?.length) setSuggestions(res.suggestions);
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : 'Không gửi được câu hỏi.';
        setMessages((prev) => [...prev, { role: 'assistant', content: msg, error: true }]);
      } finally {
        setPending(false);
      }
    },
    [messages, pending],
  );

  const clear = useCallback(() => setMessages([WELCOME]), []);
  return { messages, pending, suggestions, send, clear };
}

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}
