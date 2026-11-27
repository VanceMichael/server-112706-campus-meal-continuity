// 业务时间统一使用 'YYYY-MM-DDTHH:mm' 字符串，餐点窗口为含起点、不含终点。
const HH_MM = /^(\d{2}):([0-5]\d)$/;

export function toMinutes(hhmm) {
  const m = HH_MM.exec(hhmm);
  if (!m) throw new Error(`时间格式应为 HH:mm，收到 ${hhmm}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export function dayOf(at) {
  return at.slice(0, 10);
}

export function timeOf(at) {
  return at.slice(11, 16);
}

export function stamp(dayId, hhmm) {
  return `${dayId}T${hhmm}`;
}

// 窗口 [start, end)：at 落在起点（含）到终点（不含）之间才算有效。
export function inWindow(at, window) {
  const now = toMinutes(timeOf(at));
  return now >= toMinutes(window[0]) && now < toMinutes(window[1]);
}

// 下单/接续时窗口尚未结束即可（备餐可能早于窗口起点，见档案 O1）。
export function windowStillOpen(at, window) {
  return toMinutes(timeOf(at)) < toMinutes(window[1]);
}

export function assertChronology(dayId, at) {
  if (dayOf(at) !== dayId) {
    throw new Error(`时间 ${at} 不属于业务日期 ${dayId}`);
  }
}

export function defaultClock() {
  return new Date().toISOString().slice(0, 16);
}
