// Điều khiển PTC qua MQTT + thẻ tình trạng (thiết bị, an toàn, tóm tắt AI).
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, sendControl, type ControlCommand } from '../api';
import { fmt, fmtAgo, isNum } from '../format';
import { readPin, savePin } from '../pin';
import type { Dashboard, MissingInput } from '../types';
import { insightsSummary } from './assistant';
import { Icon } from './Icon';
import { Card } from './layout';
import { WaterForm } from './water';

const LOCK_MS = 1000;
const CONFIRM_MS = 6000;
const FAST_POLL_MS = 700;

const SERVER_ERRORS: Record<string, string> = {
  rate_limited: 'Bấm quá nhanh, đợi 1 giây rồi thử lại.',
  device_offline: 'Thiết bị đang offline nên lệnh chưa được gửi.',
  broker_offline: 'Máy chủ đang mất kết nối broker MQTT.',
  mqtt_disabled: 'Máy chủ chưa cấu hình MQTT.',
  invalid_control_pin: 'Sai mã PIN điều khiển.',
  too_many_pin_attempts: 'Nhập sai PIN quá nhiều lần, thử lại sau 15 phút.',
  control_pin_not_configured: 'Máy chủ chưa đặt CONTROL_PIN nên chưa cho điều khiển.',
  publish_timeout: 'Broker không xác nhận lệnh trong 5 giây.',
  publish_failed: 'Broker từ chối lệnh.',
};
const DEVICE_REASONS: Record<string, string> = {
  too_hot: 'nước đang ≥ 80 °C nên không cho bật',
  at_target: 'nước đã tới nhiệt độ tự ngắt, muốn đun tiếp hãy tăng hoặc bỏ mốc',
  temp_sensor: 'mất cảm biến nhiệt DS18B20',
  expired: 'lệnh đến quá trễ (> 30 giây)',
  bad_value: 'giá trị không hợp lệ',
  no_level: 'RCWL-9610A chưa đo được khoảng cách',
  too_low: 'cột nước quá thấp, hãy hiệu chuẩn bình rỗng trước',
};
const MISSING: Record<MissingInput, string> = {
  mass: 'khối lượng nước',
  temp: 'nhiệt độ (DS18B20)',
  power: 'U, I (INA219)',
};
const NOT_READY: Record<string, string> = {
  mqtt_disabled: 'Máy chủ chưa nối MQTT: thêm MQTT_URL, MQTT_USERNAME, MQTT_PASSWORD trên Render.',
  broker_offline: 'Máy chủ đang mất kết nối broker MQTT, tự thử lại mỗi 5 giây.',
  device_offline: 'ESP32 chưa gửi số liệu qua MQTT trong 10 giây qua.',
};

type Tone = 'ok' | 'wait' | 'bad';

export function ControlCard({ data, refresh }: { data: Dashboard; refresh: () => void }) {
  const control = data.meta.control;
  const live = data.live;
  // Công tắc theo heater_enabled (PTC được phép chạy, bật từ web, app hay màn cảm ứng),
  // không theo relay.
  const heaterOn = typeof live?.heaterEnabled === 'boolean' ? live.heaterEnabled : live?.heater === true;
  const heaterKnown = typeof live?.heaterEnabled === 'boolean' || typeof live?.heater === 'boolean';
  const [pin, setPin] = useState<string | null>(readPin);
  const [pinDraft, setPinDraft] = useState('');
  const [askPin, setAskPin] = useState(false);
  const [locked, setLocked] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; tone: Tone } | null>(null);
  const [pending, setPending] = useState<{ id: string; cmd: ControlCommand; since: number } | null>(null);
  const savedTarget = isNum(live?.target) ? live!.target! : null; // mốc tự ngắt đang lưu trên thiết bị
  const [targetDraft, setTargetDraft] = useState(savedTarget !== null ? String(savedTarget) : '');
  const queued = useRef<ControlCommand | null>(null);

  // Thiết bị báo mốc mới thì ô hiện theo; đang gõ dở thì không bị ghi đè vì mốc không đổi.
  useEffect(() => {
    setTargetDraft(savedTarget !== null ? String(savedTarget) : '');
  }, [savedTarget]);

  // Tới mốc, thiết bị tự ngắt: thay dòng "đã BẬT" còn lại từ lúc bấm.
  const targetCut = !heaterOn && live?.safety === 'target';
  useEffect(() => {
    if (targetCut) setFeedback({ text: 'Nước đã tới nhiệt độ đặt, PTC đã tự ngắt.', tone: 'ok' });
  }, [targetCut]);

  // Thiết bị xác nhận lệnh qua meta.control.lastAck.
  useEffect(() => {
    const ack = control.lastAck;
    if (!pending || !ack || ack.id !== pending.id) return;
    setPending(null);
    if (ack.ok) {
      const c = pending.cmd;
      let text: string;
      if (c.cmd === 'on') text = 'Thiết bị xác nhận: PTC đã BẬT.';
      else if (c.cmd === 'off') text = 'Thiết bị xác nhận: PTC đã TẮT.';
      else if (c.cmd === 'cal_empty') text = 'Đã lưu hiệu chuẩn bình rỗng (khoảng cách cảm biến → đáy).';
      else if (c.cmd === 'cal_full') text = 'Đã lưu hiệu chuẩn bình đầy: mực nước hiện tại = 100 %.';
      else if ('value' in c && c.value !== null) text = `Thiết bị xác nhận: PTC sẽ tự ngắt ở ${c.value} °C.`;
      else text = 'Thiết bị xác nhận: đã bỏ mốc tự ngắt.';
      setFeedback({ text, tone: 'ok' });
    } else {
      setFeedback({ text: `Thiết bị từ chối: ${DEVICE_REASONS[ack.reason ?? ''] ?? ack.reason ?? 'không rõ lý do'}.`, tone: 'bad' });
    }
  }, [control.lastAck, pending]);

  // Trong lúc chờ xác nhận: hỏi lại server nhanh hơn chu kỳ 3 giây thông thường.
  useEffect(() => {
    if (!pending) return;
    const poll = window.setInterval(refresh, FAST_POLL_MS);
    const timeout = window.setTimeout(() => {
      setPending(null);
      setFeedback({ text: 'Thiết bị chưa xác nhận sau 6 giây. Xem trạng thái PTC ở trên để biết kết quả.', tone: 'bad' });
    }, CONFIRM_MS);
    return () => {
      window.clearInterval(poll);
      window.clearTimeout(timeout);
    };
  }, [pending, refresh]);

  async function send(command: ControlCommand, pinToUse = pin ?? readPin()) {
    if (locked) return;
    if (control.requiresPin && !pinToUse) {
      queued.current = command;
      setAskPin(true);
      return;
    }
    setLocked(true);
    window.setTimeout(() => setLocked(false), LOCK_MS);
    setFeedback({ text: 'Đang gửi lệnh…', tone: 'wait' });
    try {
      const res = await sendControl(command, pinToUse);
      setFeedback({ text: 'Broker đã nhận lệnh, chờ thiết bị xác nhận…', tone: 'wait' });
      setPending({ id: res.id, cmd: command, since: Date.now() });
      refresh();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : 'network';
      if (code === 'invalid_control_pin') {
        savePin(null);
        setPin(null);
        queued.current = command;
        setAskPin(true);
      }
      setFeedback({ text: SERVER_ERRORS[code] ?? (err instanceof Error ? err.message : 'Không gửi được lệnh.'), tone: 'bad' });
    }
  }

  function submitPin(e: FormEvent) {
    e.preventDefault();
    const value = pinDraft.trim();
    if (!value) return;
    savePin(value);
    setPin(value);
    setPinDraft('');
    setAskPin(false);
    const next = queued.current;
    queued.current = null;
    if (next) send(next, value);
  }

  // Chỉ kiểm tra khi bấm Đặt, không sửa số trong lúc đang gõ (trước đây gõ "60" bị ép thành 80).
  function submitTarget(e: FormEvent) {
    e.preventDefault();
    const value = Number(targetDraft.replace(',', '.'));
    if (!targetDraft.trim() || !Number.isFinite(value) || value < 30 || value > 80) {
      setFeedback({ text: 'Nhập nhiệt độ tự ngắt từ 30 đến 80 °C.', tone: 'bad' });
      return;
    }
    send({ cmd: 'set_target', value });
  }

  const disabled = locked || !control.ready || Boolean(pending);
  // Thiếu chỉ số để tính c đo thì không cho bật (máy chủ cũng chặn); tắt thì lúc nào cũng được.
  const missing = control.missing ?? [];
  const cannotStart = !heaterOn && missing.length > 0;
  const reason = !control.available ? NOT_READY.mqtt_disabled : !control.ready && control.reason ? NOT_READY[control.reason] : null;

  return (
    <Card id="dieu-khien" title="Điều khiển PTC" icon="power" className={`control-card ${heaterOn ? 'is-on' : ''}`}
      actions={<span className={`state-chip ${heaterOn ? 'state-chip--on' : ''}`}>{!heaterKnown ? 'Chưa rõ' : heaterOn ? 'ĐANG BẬT' : 'ĐANG TẮT'}</span>}>
      <div className="control-hero">
        <button
          type="button"
          role="switch"
          aria-checked={heaterOn}
          aria-label={heaterOn ? 'Tắt PTC' : 'Bật PTC'}
          className="power-switch"
          disabled={disabled || cannotStart}
          onClick={() => send({ cmd: heaterOn ? 'off' : 'on' })}
        >
          <Icon name="power" size={34} />
        </button>
        <div>
          <p className="control-value mono">{fmt(live?.p, 1)}<small> W</small></p>
          <p className="control-sub">
            {savedTarget === null ? 'Chưa đặt nhiệt độ tự ngắt'
              : targetCut ? `Đã tự ngắt ở mốc ${fmt(savedTarget, 0)} °C` : `Tự ngắt ở ${fmt(savedTarget, 0)} °C`}
          </p>
        </div>
      </div>

      <WaterForm data={data} onSaved={refresh} />

      <div className="control-buttons">
        <button type="button" className="btn btn--on" disabled={disabled || heaterOn || cannotStart} onClick={() => send({ cmd: 'on' })}>Bật PTC</button>
        <button type="button" className="btn btn--ghost" disabled={disabled || (heaterKnown && !heaterOn)} onClick={() => send({ cmd: 'off' })}>Tắt PTC</button>
      </div>

      <form className="target-row" noValidate onSubmit={submitTarget}>
        <label htmlFor="target-input"><Icon name="target" size={16} /> Tự ngắt ở</label>
        <input id="target-input" type="number" inputMode="numeric" min={30} max={80} step={1} value={targetDraft} placeholder="60"
          onChange={(e) => setTargetDraft(e.target.value)} />
        <span>°C</span>
        <button type="submit" className="btn btn--small" disabled={disabled}>Đặt</button>
        <button type="button" className="btn btn--small btn--ghost" disabled={disabled || savedTarget === null}
          onClick={() => send({ cmd: 'set_target', value: null })}>Bỏ</button>
      </form>

      <div className="target-row cal-row">
        <span className="cal-row__label"><Icon name="drop" size={16} /> Hiệu chuẩn mực nước</span>
        <button type="button" className="btn btn--small" disabled={disabled} title="Bình chưa có nước"
          onClick={() => send({ cmd: 'cal_empty' })}>Bình rỗng</button>
        <button type="button" className="btn btn--small" disabled={disabled} title="Đã đổ đúng 1,5 L nước"
          onClick={() => send({ cmd: 'cal_full' })}>Đầy 1,5 L</button>
      </div>

      {askPin && (
        <form className="pin-row" onSubmit={submitPin}>
          <label htmlFor="pin-input"><Icon name="lock" size={16} /> Mã PIN điều khiển</label>
          <input id="pin-input" type="password" inputMode="numeric" autoComplete="off" value={pinDraft}
            onChange={(e) => setPinDraft(e.target.value)} autoFocus />
          <button type="submit" className="btn btn--small">Xác nhận</button>
        </form>
      )}

      <p className={`control-feedback control-feedback--${feedback?.tone ?? 'idle'}`} role="status" aria-live="polite">
        {feedback?.text ?? reason ?? (cannotStart ? `Chưa bật được PTC, còn thiếu: ${missing.map((k) => MISSING[k]).join(', ')}.`
          : control.requiresPin && !(pin ?? readPin()) ? 'Cần mã PIN cho lần bấm đầu tiên.' : 'Sẵn sàng nhận lệnh.')}
      </p>
    </Card>
  );
}

const SAFETY_TEXT: Record<string, string> = {
  over_temp: 'quá nhiệt ≥ 85 °C',
  temp_sensor: 'mất cảm biến nhiệt',
  mqtt_lost: 'mất MQTT quá 60 giây',
  target: 'đã tới nhiệt độ đặt',
};

// Gộp thẻ Thiết bị + Bảo vệ an toàn + tóm tắt AI thành một thẻ "Tình trạng".
export function StatusCard({ data, onAsk }: { data: Dashboard; onAsk: () => void }) {
  const d = data.device;
  const live = data.live;
  const t = live?.t;
  const transport = d.transport === 'mqtt' ? 'MQTT' : d.transport === 'http' ? 'HTTP' : d.transport === 'simulation' ? 'Mô phỏng' : 'Chưa có';
  const state = d.mode === 'simulation' ? 'Mô phỏng' : d.online ? 'Online' : 'Offline';
  const checks: { ok: boolean; label: string; title: string }[] = [
    { ok: !(isNum(t) && t >= 80), label: 'Nhiệt độ', title: isNum(t) ? `Ngắt PTC khi ≥ 85 °C, hiện ${fmt(t, 1)} °C` : 'Chưa có nhiệt độ' },
    { ok: live?.error !== 'temp_sensor' && isNum(t), label: 'DS18B20', title: isNum(t) ? 'Cảm biến nhiệt đọc bình thường' : 'Không đọc được, PTC bị khoá' },
    { ok: d.online, label: 'Kết nối', title: d.online ? 'Kết nối ổn định' : 'Thiết bị offline: PTC tự tắt sau 60 s mất MQTT' },
  ];
  const last = live?.safety ? SAFETY_TEXT[live.safety] ?? live.safety : null;
  const summary = insightsSummary(data).slice(0, 3);

  return (
    <Card id="tinh-trang" title="Tình trạng" icon="shield" className="status-card"
      actions={<span className={`device-state device-state--${d.mode === 'simulation' ? 'sim' : d.online ? 'on' : 'off'}`}><i aria-hidden="true" />{state}</span>}>
      <div className="status-device">
        <span className="device-avatar" aria-hidden="true"><Icon name="chip" size={20} /></span>
        <div>
          <p className="device-name">{d.deviceId ?? 'ESP32-S3'}</p>
          <p className="device-meta mono">
            {transport} · {isNum(d.rssi) ? `${d.rssi} dBm` : '-- dBm'} · mẫu cuối {fmtAgo(d.ageSec)}
          </p>
        </div>
      </div>
      <ul className="status-checks" aria-label="Bảo vệ an toàn">
        {checks.map((c) => (
          <li key={c.label} className={c.ok ? 'is-ok' : 'is-bad'} title={c.title}>
            <Icon name={c.ok ? 'check' : 'alert'} size={14} />
            {c.label}<span className="sr-only">{c.ok ? ': ổn' : `: ${c.title}`}</span>
          </li>
        ))}
      </ul>
      <ul className="summary" aria-label="Tóm tắt nhanh của trợ lý AI">
        {summary.map((s, k) => (
          <li key={k} className={`summary__item summary__item--${s.tone}`}>
            <span className="sr-only">{s.tone === 'ok' ? 'Ổn: ' : s.tone === 'warn' ? 'Lưu ý: ' : 'Nguy hiểm: '}</span>
            {s.text}
          </li>
        ))}
      </ul>
      <div className="status-foot">
        <p>{last ? `Lần tự ngắt gần nhất: ${last}.` : ''}</p>
        <button type="button" className="btn btn--small btn--glass" onClick={onAsk}><Icon name="sparkle" size={14} /> Hỏi trợ lý AI</button>
      </div>
    </Card>
  );
}
