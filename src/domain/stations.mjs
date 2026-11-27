import { fail, notFound } from './errors.mjs';
import { toMinutes } from './time.mjs';

export function assertWindow(window) {
  if (!Array.isArray(window) || window.length !== 2 ||
      typeof window[0] !== 'string' || typeof window[1] !== 'string') {
    fail('BAD_INPUT', 'window 必须是 [起, 止] 两个 HH:mm 时间');
  }
  if (!(toMinutes(window[0]) < toMinutes(window[1]))) {
    fail('BAD_INPUT', 'window 起点必须早于终点（含起点、不含终点）');
  }
}

// 餐点按时段申报菜品、忌口能力与考虑忌口后的可用数量。
export function declareStation(store, dayId, input) {
  const day = store.day(dayId);
  const { stationId, zone, menu, window, tags = [], remaining, feePerPortion } = input;
  if (!stationId || !zone || !menu) fail('BAD_INPUT', '缺少餐点编号、区域或菜品');
  assertWindow(window);
  if (!Array.isArray(tags)) fail('BAD_INPUT', 'tags 必须是数组');
  if (!Number.isInteger(remaining) || remaining < 0) {
    fail('BAD_INPUT', 'remaining 必须是非负整数');
  }
  if (feePerPortion !== undefined &&
      (typeof feePerPortion !== 'number' || feePerPortion < 0)) {
    fail('BAD_INPUT', 'feePerPortion 必须是非负数字');
  }
  const existing = day.stations.get(stationId);
  const station = {
    id: stationId,
    zone,
    menu,
    window,
    tags: [...new Set(tags)],
    remaining,
    feePerPortion: feePerPortion ?? existing?.feePerPortion ?? null,
    status: 'open',
    closedAt: null,
    declaredAt: input.at
  };
  day.stations.set(stationId, station);
  return station;
}

export function getStation(day, stationId) {
  const station = day.stations.get(stationId);
  if (!station) notFound('餐点', stationId);
  return station;
}

export function assertOpen(station) {
  if (station.status !== 'open') {
    fail('STATION_CLOSED', `餐点 ${station.id} 已停供，不再接受新订单`, 409);
  }
}

// 厨房进度：备餐与封餐。停供时据此判断能否释放或必须先说明交付能力。
export function markPreparation(store, dayId, stationId, orderId, stage, at) {
  const day = store.day(dayId);
  const station = getStation(day, stationId);
  const order = day.orders.get(orderId);
  if (!order || order.stationId !== stationId) notFound('本餐点订单', orderId);
  if (!['reserved', 'preparing', 'packed'].includes(order.status)) {
    fail('ORDER_STATE', `订单 ${orderId} 当前状态 ${order.status}，不能更新制作进度`, 409);
  }
  if (stage === 'prepared') {
    order.status = 'preparing';
    order.preparedAt = order.preparedAt ?? at;
  } else if (stage === 'packed') {
    if (!order.preparedAt) order.preparedAt = at;
    order.status = 'packed';
    order.packedAt = at;
  } else {
    fail('BAD_INPUT', `未知制作阶段 ${stage}`);
  }
  return order;
}
