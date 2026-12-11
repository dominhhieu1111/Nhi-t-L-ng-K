// Mục Kết nối mạng: danh sách Wi-Fi ESP32 đã biết (chỉ tên mạng), bấm để chuyển mạng.
import { useState } from 'react';
import { ApiError, sendControl, type ControlCommand } from '../api';
import { fmtAgo, isNum } from '../format';
import { readPin, savePin } from '../pin';
import type { Dashboard, WifiNet } from '../types';
import { Icon } from './Icon';
import { Card } from './layout';

function bars(rssi: number | null) {
  if (!isNum(rssi)) return 0;
  return rssi >= -60 ? 4 : rssi >= -70 ? 3 : rssi >= -80 ? 2 : 1;
}

function Signal({ rssi }: { rssi: number | null }) {
  const n = bars(rssi);
  return (
    <span className="wifi-bars" aria-hidden="true">
      {[1, 2, 3, 4].map((k) => <i key={k} className={k <= n ? 'is-on' : ''} style={{ height: `${k * 3 + 2}px` }} />)}
    </span>
  );
}

export function WifiCard({ data }: { data: Dashboard }) {
  const wifi = data.device.wifi ?? null;
  const control = data.meta.control;
  const [pinDraft, setPinDraft] = useState('');
  const [needPin, setNeedPin] = useState(false);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function send(command: ControlCommand, done: string) {
    const pin = needPin && pinDraft.trim() ? pinDraft.trim() : readPin();
    if (control.requiresPin && !pin) {
      setNeedPin(true);
      setMsg('Nhập mã PIN rồi bấm lại.');
      return;
    }
    setBusy(true);
    try {
      await sendControl(command, pin);
      if (pin) savePin(pin);
      setNeedPin(false);
      setPinDraft('');
      setMsg(done);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_control_pin') {
        savePin(null);
        setNeedPin(true);
      }
      setMsg(err instanceof ApiError ? err.message : 'Không gửi được lệnh.');
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  const connect = (net: WifiNet) => {
    if (confirm !== net.ssid) {
      setConfirm(net.ssid);
      setMsg(`Bấm lần nữa để chuyển sang "${net.ssid}". Thiết bị mất kết nối vài giây.`);
      return;
    }
    send({ cmd: 'wifi_connect', value: net.ssid }, `Đã gửi lệnh. Thiết bị đang chuyển sang "${net.ssid}"…`);
  };

  // Đang dùng lên đầu, rồi mạng có sóng (mạnh trước), cuối cùng là mạng không thấy sóng.
  const list = [...(wifi?.known ?? [])].sort((a, b) => {
    if (a.ssid === wifi?.current) return -1;
    if (b.ssid === wifi?.current) return 1;
    return (b.rssi ?? -999) - (a.rssi ?? -999);
  });
  const disabled = busy || !control.ready;

  return (
    <Card id="ket-noi-mang" title="Kết nối mạng" icon="wifi" className="wifi-card"
      actions={
        <button type="button" className="btn btn--small" disabled={disabled} onClick={() => send({ cmd: 'wifi_scan' }, 'Đang quét lại, danh sách cập nhật sau vài giây.')}>
          <Icon name="refresh" size={14} /> Quét lại
        </button>
      }>
      {!wifi ? (
        <div className="empty"><Icon name="info" /> Thiết bị chưa gửi danh sách Wi-Fi.</div>
      ) : (
        <ul className="wifi-list" aria-label="Mạng Wi-Fi đã lưu trên thiết bị">
          {list.map((n) => {
            const current = n.ssid === wifi.current;
            const rssi = current && isNum(wifi.rssi) && wifi.rssi !== 0 ? wifi.rssi : n.rssi;
            return (
              <li key={n.ssid} className={current ? 'is-current' : ''}>
                <Signal rssi={rssi} />
                <span className="wifi-list__name">{n.ssid}</span>
                <span className="wifi-list__meta mono">{isNum(rssi) ? `${rssi} dBm` : 'không thấy sóng'}</span>
                {current ? (
                  <span className="tag tag--success">Đang dùng</span>
                ) : (
                  <button type="button" className={`btn btn--small ${confirm === n.ssid ? '' : 'btn--ghost'}`} disabled={disabled}
                    onClick={() => connect(n)}>
                    {confirm === n.ssid ? 'Chắc chắn?' : 'Kết nối'}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {needPin && (
        <form className="pin-row wifi-pin" onSubmit={(e) => e.preventDefault()}>
          <label htmlFor="wifi-pin"><Icon name="lock" size={16} /> Mã PIN</label>
          <input id="wifi-pin" type="password" inputMode="numeric" autoComplete="off" value={pinDraft}
            onChange={(e) => setPinDraft(e.target.value)} autoFocus />
        </form>
      )}
      <p className="muted wifi-note" role="status" aria-live="polite">
        {msg ?? (!control.ready ? 'Thiết bị đang offline.' : wifi ? `Cập nhật ${fmtAgo((Date.now() - wifi.at) / 1000)}` : '')}
      </p>
    </Card>
  );
}
