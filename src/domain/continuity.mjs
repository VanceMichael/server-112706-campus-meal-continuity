import { conflict, fail, notFound } from './errors.mjs';
import { windowStillOpen } from './time.mjs';
import { candidateStations } from './rules.mjs';
import { getProfile } from './profiles.mjs';
import { getStation } from './stations.mjs';
import { placeOrder } from './orders.mjs';
import { ensureSubsidy, moveSubsidy, SUBSIDY } from './subsidy.mjs';

const OPEN_ORDER = new Set(['reserved', 'preparing', 'packed']);

function buildOptions(day, profile, excludeStationId, at) {
  // 保留所有范围/忌口/窗口匹配的餐点，零余量或停供的标记为 gone：
  // 学生仍能看见可行餐点的全貌与不可用原因，而不是拿到空列表。
  return candidateStations(day, profile, excludeStationId, at, { includeUnavailable: true })
    .map((station) => {
      const unavailable = station.status !== 'open' ||
        station.remaining <= 0 ||
        !windowStillOpen(at, station.window);
      return {
        stationId: station.id,
        menu: station.menu,
        zone: station.zone,
        window: station.window,
        tags: [...station.tags],
        status: unavailable ? 'gone' : 'offered',
        note: unavailable ? '当前无余量、已停供或窗口结束' : null,
        requestedAt: at,
        occupiedAt: null,
        replacementOrderId: null
      };
    });
}

function openContinuation(store, day, profile, originalOrder, at, reason) {
  const id = store.nextId(day.dayId, 'R');
  const continuation = {
    id,
    dayId: day.dayId,
    studentId: profile.id,
    originalOrderId: originalOrder.id,
    originalStationId: originalOrder.stationId,
    reason,
    mode: profile.substitution,
    status: 'open',
    options: buildOptions(day, profile, originalOrder.stationId, at),
    replacementOrderId: null,
    createdAt: at,
    resolvedAt: null,
    uncertainty: null
  };
  day.continuations.set(id, continuation);
  return continuation;
}

// 已预留但未开做的餐：释放余量，补贴回到可接续状态。
function releaseReserved(store, day, order, at) {
  const station = getStation(day, order.stationId);
  station.remaining += 1;
  order.status = 'released';
  order.releasedAt = at;
  const ledger = ensureSubsidy(day, getProfile(day, order.studentId));
  if (ledger.status === SUBSIDY.USED && ledger.effectiveOrder === order.id) {
    moveSubsidy(ledger, 'release', SUBSIDY.AVAILABLE, at, '停供释放未开做的餐', { order: order.id });
    ledger.effectiveOrder = null;
  }
  day.events.push({
    id: store.nextId(day.dayId, 'E'),
    kind: 'release',
    at,
    reportedAt: at,
    stationId: station.id,
    orderId: order.id
  });
}

// 正在做/已封好的餐：餐点必须先声明能否交付。
function applyDeliverability(store, day, order, statement, at) {
  if (!statement) {
    fail('DELIVERABILITY_REQUIRED',
      `订单 ${order.id} 已开做或已封餐，停供时必须先说明能否交付`, 422);
  }
  if (statement.canDeliver) {
    // 同学仍可领取原餐：备用餐只能作候选，不发起接续，不重复承诺补贴。
    order.deliverability = { canDeliver: true, at, note: statement.note ?? null };
    return null;
  }
  order.status = 'closedUnavailable';
  order.deliverability = { canDeliver: false, at, note: statement.note ?? null };
  const ledger = ensureSubsidy(day, getProfile(day, order.studentId));
  if (ledger.status === SUBSIDY.USED && ledger.effectiveOrder === order.id) {
    moveSubsidy(ledger, 'release', SUBSIDY.AVAILABLE, at, '餐点声明无法交付，释放补贴给接续', { order: order.id });
    ledger.effectiveOrder = null;
  }
  return 'unavailable';
}

// 餐点停供申报。deliverability 覆盖正在做/已封好的订单；
// unaffectedOrderRefs 显式列出不受影响、仍可领取的订单。
export function reportClosure(store, dayId, input) {
  const day = store.day(dayId);
  const { stationId, at, kind = 'closed-partial', deliverability = [], unaffectedOrderRefs = [] } = input;
  const station = getStation(day, stationId);
  if (station.status === 'closed') conflict(`餐点 ${stationId} 已处于停供状态`);
  station.status = 'closed';
  station.closedAt = at;
  const statements = new Map(deliverability.map((d) => [d.orderId, d]));
  const continuations = [];
  for (const order of day.orders.values()) {
    if (order.stationId !== stationId || !OPEN_ORDER.has(order.status)) continue;
    if (unaffectedOrderRefs.includes(order.id)) {
      order.deliverability = { canDeliver: true, at, note: 'unaffected-order-ref' };
      continue;
    }
    let needContinuation = false;
    if (order.status === 'reserved') {
      releaseReserved(store, day, order, at);
      needContinuation = true;
    } else {
      const result = applyDeliverability(store, day, order, statements.get(order.id), at);
      needContinuation = result === 'unavailable';
    }
    if (needContinuation) {
      const profile = getProfile(day, order.studentId);
      const continuation = openContinuation(store, day, profile, order, at, kind);
      continuations.push(continuation);
      if (profile.substitution === 'automatic') {
        autoOccupy(store, dayId, continuation, at);
      }
    }
  }
  const closureEvent = {
    id: store.nextId(dayId, 'E'),
    kind,
    at,
    reportedAt: at,
    stationId,
    unaffectedOrderRefs: [...unaffectedOrderRefs],
    continuationIds: continuations.map((c) => c.id)
  };
  day.events.push(closureEvent);
  return { continuations, closureEvent };
}

function autoOccupy(store, dayId, continuation, at) {
  const option = continuation.options.find((o) => o.status === 'offered');
  if (!option) return null;
  return occupyOption(store, dayId, continuation, option.stationId, at, 'automatic');
}

function refreshOptions(day, continuation, at) {
  const profile = getProfile(day, continuation.studentId);
  const live = candidateStations(day, profile, continuation.originalStationId, at)
    .map((s) => s.id);
  for (const option of continuation.options) {
    if (option.status === 'offered' && !live.includes(option.stationId)) {
      option.status = 'gone';
      option.note = '窗口结束或余量耗尽';
    }
  }
  const known = new Set(continuation.options.map((o) => o.stationId));
  for (const stationId of live) {
    if (!known.has(stationId)) {
      const station = getStation(day, stationId);
      continuation.options.push({
        stationId,
        menu: station.menu,
        zone: station.zone,
        window: station.window,
        tags: [...station.tags],
        status: 'offered',
        requestedAt: at,
        occupiedAt: null,
        replacementOrderId: null
      });
    }
  }
}

// 学生确认某一份候选餐：按确认时间先后原子占用，没拿到的人仍能看到其他可行餐点。
export function confirmReplacement(store, dayId, input) {
  const day = store.day(dayId);
  const { continuationId, stationId, studentId, at } = input;
  const continuation = day.continuations.get(continuationId) ?? notFound('接续单', continuationId);
  if (continuation.studentId !== studentId) fail('FORBIDDEN', '只能确认本人的接续候选', 403);
  if (continuation.status !== 'open') conflict('该接续单已结束');
  if (continuation.uncertainty === 'pending-verification') {
    conflict('旧交付是否已发生尚待社工核实，不能向第二家承诺补贴');
  }
  const option = continuation.options.find((o) => o.stationId === stationId);
  if (!option) fail('NOT_FOUND', `候选中没有餐点 ${stationId}`, 404);
  if (option.status === 'occupied') {
    const feasible = continuation.options.filter((o) => o.status === 'offered').map((o) => o.stationId);
    fail('OPTION_TAKEN', '该候选已被其他同学按确认先后占用，请选择其他可行餐点', 409, {
      feasibleStations: feasible
    });
  }
  // 竞争检查优先：其他接续单可能已抢先占用同一份餐点，以餐点真实余量为准。
  const liveStation = getStation(day, stationId);
  if (liveStation.remaining <= 0 || liveStation.status !== 'open' ||
      !windowStillOpen(at, liveStation.window)) {
    option.status = 'gone';
    option.note = '确认时余量已被其他同学占用或窗口结束';
    const feasible = continuation.options.filter((o) => o.status === 'offered').map((o) => o.stationId);
    fail('OPTION_TAKEN', '该候选已被其他同学按确认先后占用，请选择其他可行餐点', 409, {
      feasibleStations: feasible
    });
  }
  refreshOptions(day, continuation, at);
  if (option.status === 'gone') {
    const feasible = continuation.options.filter((o) => o.status === 'offered').map((o) => o.stationId);
    fail('OPTION_GONE', '该候选已不可用，请选择其他可行餐点', 409, { feasibleStations: feasible });
  }
  return occupyOption(store, dayId, continuation, stationId, at, 'ask');
}

function occupyOption(store, dayId, continuation, stationId, at, trigger) {
  const day = store.day(dayId);
  const station = getStation(day, stationId);
  const profile = getProfile(day, continuation.studentId);
  // 所选替代菜品必须遵守学生已确认的忌口与取餐范围。
  if (!profile.zones.includes(station.zone)) fail('OUT_OF_ZONE', '替代餐点不在取餐范围内', 422);
  if (profile.diet.some((tag) => !station.tags.includes(tag))) {
    fail('DIET_MISMATCH', '替代餐点无法满足已确认的忌口', 422);
  }
  if (station.status !== 'open' || station.remaining <= 0 || !windowStillOpen(at, station.window)) {
    const option = continuation.options.find((o) => o.stationId === stationId);
    option.status = 'gone';
    option.note = '确认时已停供、无余量或窗口结束';
    const feasible = continuation.options.filter((o) => o.status === 'offered').map((o) => o.stationId);
    fail('OPTION_GONE', '该候选在确认时已不可用', 409, { feasibleStations: feasible });
  }
  const option = continuation.options.find((o) => o.stationId === stationId);
  station.remaining -= 1; // 原子占用：并发确认由内存事件顺序决定先后
  option.status = 'occupied';
  option.occupiedAt = at;
  option.trigger = trigger;
  const original = day.orders.get(continuation.originalOrderId);
  const replacement = placeOrder(store, dayId, {
    studentId: continuation.studentId,
    stationId,
    at,
    replacementOf: original.id,
    chainId: original.chainId,
    capacityHeld: true
  });
  option.replacementOrderId = replacement.id;
  continuation.replacementOrderId = replacement.id;
  continuation.status = 'resolved';
  continuation.resolvedAt = at;
  return { continuation, option, replacement };
}

// 旧餐可能已离线发出（已发餐但交接未确认）时的接续申请：
// 先置不确定状态并通知社工，核实前不得承诺第二份补贴。
export function requestReplacement(store, dayId, input) {
  const day = store.day(dayId);
  const { orderId, at } = input;
  const original = day.orders.get(orderId) ?? notFound('订单', orderId);
  const profile = getProfile(day, original.studentId);
  if (['handoverConfirmed'].includes(original.status)) {
    fail('ALREADY_DELIVERED', '学生已确认收到原餐，不能再申请接续', 409);
  }
  const ledger = ensureSubsidy(day, profile);
  // 旧交付可能已发生（离线发餐未交接、或已归还但尚未核实）：
  // 先挂不确定状态并通知社工，核实前不向第二家承诺补贴。
  if (ledger.status === SUBSIDY.BLOCKED) {
    const continuation = openContinuation(store, day, profile, original, at, 'uncertain-delivery');
    continuation.uncertainty = 'pending-verification';
    day.alerts.push({
      id: store.nextId(dayId, 'A'),
      kind: 'uncertain-delivery',
      at,
      studentId: profile.id,
      orderId,
      continuationId: continuation.id,
      status: 'open',
      note: '旧交付可能已发生，需先核实本人是否享用，再决定接续资金归属'
    });
    return { continuation, blocked: true };
  }
  if (original.status === 'redeemed') {
    moveSubsidy(ledger, 'block', SUBSIDY.BLOCKED, at, '旧交付可能已发生，待社工核实', { order: orderId });
    const continuation = openContinuation(store, day, profile, original, at, 'uncertain-delivery');
    continuation.uncertainty = 'pending-verification';
    day.alerts.push({
      id: store.nextId(dayId, 'A'),
      kind: 'uncertain-delivery',
      at,
      studentId: profile.id,
      orderId,
      continuationId: continuation.id,
      status: 'open',
      note: '离线发餐且交接未确认，需先核实本人是否享用，再决定接续资金归属'
    });
    return { continuation, blocked: true };
  }
  if (!['released', 'closedUnavailable', 'returned', 'reserved'].includes(original.status)) {
    fail('ORDER_STATE', `订单状态 ${original.status} 下不能申请接续`, 409);
  }
  const continuation = openContinuation(store, day, profile, original, at, 'student-request');
  if (profile.substitution === 'automatic') autoOccupy(store, dayId, continuation, at);
  return { continuation, blocked: false };
}

// 社工核实：本人确未享用 → 解除不确定，接续餐可获得资金归属。
export function verifyNotConsumed(store, dayId, input) {
  const day = store.day(dayId);
  const { studentId, at, note } = input;
  const ledger = ensureSubsidy(day, getProfile(day, studentId));
  moveSubsidy(ledger, 'verifyNotConsumed', SUBSIDY.AVAILABLE, at, note ?? '社工核实本人未享用');
  for (const continuation of day.continuations.values()) {
    if (continuation.studentId === studentId && continuation.uncertainty === 'pending-verification') {
      continuation.uncertainty = 'verified-not-consumed';
    }
  }
  resolveAlerts(day, studentId, 'verified-not-consumed', at);
  return ledger;
}

// 社工核实：本人已享用 → 原交付有效，撤回接续候选。
export function verifyConsumed(store, dayId, input) {
  const day = store.day(dayId);
  const { studentId, at, note } = input;
  const ledger = ensureSubsidy(day, getProfile(day, studentId));
  moveSubsidy(ledger, 'verifyConsumed', SUBSIDY.RESTORED, at, note ?? '社工核实本人已享用，原交付有效');
  for (const continuation of day.continuations.values()) {
    if (continuation.studentId === studentId && continuation.status === 'open') {
      continuation.status = 'cancelled';
      continuation.resolvedAt = at;
      continuation.cancelReason = 'original-consumed';
      for (const option of continuation.options) {
        if (option.status === 'offered') option.status = 'gone';
      }
    }
  }
  resolveAlerts(day, studentId, 'verified-consumed', at);
  return ledger;
}

function resolveAlerts(day, studentId, resolution, at) {
  for (const alert of day.alerts) {
    if (alert.studentId === studentId && alert.status === 'open') {
      alert.status = 'resolved';
      alert.resolution = resolution;
      alert.resolvedAt = at;
    }
  }
}
