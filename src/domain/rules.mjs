import { toMinutes, windowStillOpen } from './time.mjs';
import { fail } from './errors.mjs';

// 餐点 tags 是厨房可满足的约束；学生 diet 中的每一项都必须在 tags 中出现。
export function satisfiesDiet(station, diet) {
  return diet.every((tag) => station.tags.includes(tag));
}

export function assertZone(profile, station) {
  if (!profile.zones.includes(station.zone)) {
    fail('OUT_OF_ZONE', `餐点 ${station.id} 位于 ${station.zone}，不在学生取餐范围`, 422);
  }
}

export function assertDiet(profile, station) {
  const missing = profile.diet.filter((tag) => !station.tags.includes(tag));
  if (missing.length) {
    fail('DIET_MISMATCH', `餐点 ${station.id} 无法满足忌口：${missing.join('、')}`, 422);
  }
}

// 接续候选：同范围、同忌口、窗口仍开。默认只返回仍有余量的开张餐点；
// includeUnavailable 时保留零余量/停供餐点，由调用方标记状态。
export function candidateStations(day, profile, excludeStationId, at, options = {}) {
  return [...day.stations.values()]
    .filter((s) => s.id !== excludeStationId)
    .filter((s) => options.includeUnavailable || s.status === 'open')
    .filter((s) => profile.zones.includes(s.zone))
    .filter((s) => satisfiesDiet(s, profile.diet))
    .filter((s) => options.includeUnavailable || s.remaining > 0)
    .filter((s) => options.includeUnavailable || windowStillOpen(at, s.window))
    .sort((a, b) => {
      // 窗口更早结束的优先，避免快关窗的名额浪费；再按编号保证确定性。
      const close = toMinutes(a.window[1]) - toMinutes(b.window[1]);
      return close !== 0 ? close : a.id.localeCompare(b.id);
    });
}
