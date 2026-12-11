import type { ChatMessage, ChatResponse, Dashboard, Live, RunPoint } from './types';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
  } catch {
    throw new ApiError(0, 'network', 'Không kết nối được máy chủ.');
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const err = body?.error;
    throw new ApiError(res.status, err?.code ?? 'http_error', err?.message ?? `Lỗi HTTP ${res.status}`);
  }
  return body as T;
}

export function fetchDashboard(minutes: number, signal?: AbortSignal) {
  return request<Dashboard>(`/api/dashboard?minutes=${minutes}`, { signal });
}

export function fetchLive(signal?: AbortSignal) {
  return request<{ live: Live | null }>('/api/live', { signal });
}

export function fetchRunPoint(sec: number | null, signal?: AbortSignal) {
  return request<RunPoint>(sec === null ? '/api/run' : `/api/run?sec=${Math.round(sec)}`, { signal });
}

export type ControlCommand =
  | { cmd: 'on' | 'off' | 'cal_empty' | 'cal_full' | 'wifi_scan' }
  | { cmd: 'set_target'; value: number | null }
  | { cmd: 'wifi_connect'; value: string };

export function sendControl(command: ControlCommand, pin: string | null) {
  return request<{ ok: true; id: string }>('/api/control', {
    method: 'POST',
    body: JSON.stringify(command),
    headers: pin ? { 'X-Control-PIN': pin } : {},
  });
}

// Khối lượng nước nhập tay (g); null = dùng lại RCWL-9610A.
export function setWaterMass(g: number | null, pin: string | null) {
  return request<{ ok: true; water: { manualG: number | null; sensorMl: number | null } }>('/api/water', {
    method: 'POST',
    body: JSON.stringify({ g }),
    headers: pin ? { 'X-Control-PIN': pin } : {},
  });
}

export function sendChat(messages: ChatMessage[]) {
  return request<ChatResponse>('/api/chat', {
    method: 'POST',
    body: JSON.stringify({ messages: messages.map(({ role, content }) => ({ role, content })) }),
  });
}
