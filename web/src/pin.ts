// Mã PIN điều khiển, nhớ trong phiên trình duyệt.
const PIN_KEY = 'nlk-control-pin';

export function readPin() {
  try {
    return sessionStorage.getItem(PIN_KEY);
  } catch {
    return null;
  }
}

export function savePin(pin: string | null) {
  try {
    if (pin) sessionStorage.setItem(PIN_KEY, pin);
    else sessionStorage.removeItem(PIN_KEY);
  } catch {
    // sessionStorage bị chặn: PIN chỉ giữ trong bộ nhớ trang
  }
}
