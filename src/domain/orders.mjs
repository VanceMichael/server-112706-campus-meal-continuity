import { fail, notFound } from './errors.mjs';
import { inWindow } from './time.mjs';
import { randomPin } from './crypto.mjs';
import { assertDiet, assertZone } from './rules.mjs';
import { getProfile } from './profiles.mjs';
import { assertOpen, getStation } from './stations.mjs';
import { ensureSubsidy, moveSubsidy, SUBSIDY } from './subsidy.mjs';

// 订单状态：reserved（已预留未开做，可释放）
//   preparing（正在做）/ packed（已封好待取，需先说明能否交付）
//   redeemed（核销发餐）/ handoverConfirmed（代取后学生确认收到）
//   released（停供释放给接续）/ closedUnavailable（声明无法交付）
//   returned（代取人完整归还）
export function placeOrder(store, dayId, input) {
  const day = store.day(dayId);
  const { studentId, stationId, at } = input;
  const profile = getProfile(day, studentId);
  const station = getStation(day, stationId);
  assertOpen(station);
  assertZone(profile, station);
  assertDiet(profile, station);
  if (!input.capacityHeld && station.remaining <= 0) conflict(`餐点 ${stationId} 余量已用完`);
  if (!inWindow(at, station.window)) {
    fail('OUTSIDE_WINDOW', `当前时间不在餐点 ${stationId} 的取餐窗口内`, 422);
  }
  const ledger = ensureSubsidy(day, profile);
  if (ledger.status === SUBSIDY.USED || ledger.status === SUBSIDY.BLOCKED) {
    fail('SUBSIDY_USED', '当日补贴已使用或处于待核实状态，不能再下补贴订单', 409);
  }
  const id = store.nextId(dayId, 'O');
  const order = {
    id,
    dayId,
    studentId,
    stationId,
    menu: station.menu,
    diet: [...profile.diet], // 交给厨房的只有制作要求
    zone: station.zone,
    status: 'reserved',
    pass: randomPin(), // 本人临时取餐码
    delegationId: null,
    preparedAt: null,
    packedAt: null,
    redeemedAt: null,
    redeemedBy: null,
    offline: false,
    replacementOf: input.replacementOf ?? null,
    chainId: input.chainId ?? id,
    createdAt: at
  };
  // 接续占用已在 occupyOption 中原子扣减余量，落库时不重复扣。
  if (!input.capacityHeld) station.remaining -= 1;
  day.orders.set(id, order);
  if (input.replacementOf) {
    // 接续单占用补贴：blocked 须先经社工核实回到 available（见 continuity 流程）。
    moveSubsidy(ledger, 'use', SUBSIDY.USED, at, '接续餐占用当日补贴', { order: id });
  } else {
    moveSubsidy(ledger, 'use', SUBSIDY.USED, at, '下单占用当日补贴', { order: id });
  }
  ledger.effectiveOrder = id;
  return order;
}

// 指定校内志愿者代取：代取只能领被授权的订单与时间窗。
export function createDelegation(store, dayId, input) {
  const day = store.day(dayId);
  const { orderId, delegate, collectionWindow, at } = input;
  const order = day.orders.get(orderId) ?? notFound('订单', orderId);
  if (order.delegationId) conflict(`订单 ${orderId} 已有代取授权`);
  if (['released', 'closedUnavailable', 'redeemed', 'handoverConfirmed', 'returned'].includes(order.status)) {
    fail('ORDER_STATE', `订单 ${orderId} 状态 ${order.status}，不能再授权代取`, 409);
  }
  if (!delegate) fail('BAD_INPUT', '缺少代取人编号');
  if (!Array.isArray(collectionWindow) || collectionWindow.length !== 2) {
    fail('BAD_INPUT', 'collectionWindow 必须是 [起, 止]');
  }
  const id = store.nextId(dayId, 'D');
  const delegation = {
    id,
    dayId,
    orderId,
    studentId: order.studentId,
    delegate,
    collectionWindow,
    collectedAt: null,
    deliveryConfirmedAt: null,
    status: 'active',
    createdAt: at
  };
  order.delegationId = id;
  day.delegations.set(id, delegation);
  return delegation;
}

function assertRedeemable(order) {
  if (!['reserved', 'preparing', 'packed'].includes(order.status)) {
    fail('ORDER_STATE', `订单 ${order.id} 当前状态 ${order.status}，不能核销`, 409);
  }
}

function assertPass(order, pass) {
  if (order.pass !== pass) fail('BAD_PASS', '取餐码不匹配', 401);
}

// 核销：本人临时码，或志愿者凭授权代取。交接确认前不算学生拿到餐。
export function redeemOrder(store, dayId, input) {
  const day = store.day(dayId);
  const { orderId, pass, at, by, offline = false } = input;
  const order = day.orders.get(orderId) ?? notFound('订单', orderId);
  assertRedeemable(order);
  assertPass(order, pass);
  let delegation = null;
  if (order.delegationId) {
    delegation = day.delegations.get(order.delegationId);
    if (by && by !== order.studentId && by !== delegation.delegate) {
      fail('FORBIDDEN', '代取人未获该订单授权', 403);
    }
    if (by === delegation.delegate && !inWindow(at, delegation.collectionWindow)) {
      fail('OUTSIDE_WINDOW', '不在授权代取时间窗内', 422);
    }
    delegation.collectedAt = at;
  } else if (by && by !== order.studentId) {
    // 离线凭据可由餐点登记的持码交付人完成发餐；在线核销未授权代取仍被拒绝。
    if (!offline) fail('FORBIDDEN', '该订单未授权代取', 403);
  }
  order.status = 'redeemed';
  order.redeemedAt = at;
  order.redeemedBy = by ?? order.studentId;
  order.offline = offline;
  day.events.push({
    id: store.nextId(dayId, 'E'),
    kind: offline ? 'offline-collect' : 'collect',
    at,
    reportedAt: input.reportedAt ?? at,
    stationId: order.stationId,
    orderId,
    pass,
    delegate: delegation?.delegate ?? null,
    offline
  });
  return { order, delegation };
}

// 交接确认：学生确认收到志愿者代取的餐，这一步才算学生拿到。
export function confirmHandover(store, dayId, input) {
  const day = store.day(dayId);
  const { delegationId, at } = input;
  const delegation = day.delegations.get(delegationId) ?? notFound('代取授权', delegationId);
  const order = day.orders.get(delegation.orderId);
  if (order.status !== 'redeemed') {
    fail('ORDER_STATE', '餐点尚未发餐，不能确认交接', 409);
  }
  if (delegation.deliveryConfirmedAt) conflict('该交接已确认');
  delegation.deliveryConfirmedAt = at;
  delegation.status = 'confirmed';
  order.status = 'handoverConfirmed';
  order.handoverConfirmedAt = at;
  return { order, delegation };
}

// 代取人完整归还原餐点（值班人记录归还情形），可由社工复核后决定资金归属。
export function recordReturn(store, dayId, input) {
  const day = store.day(dayId);
  const { orderId, at, reportedAt = at, note } = input;
  const order = day.orders.get(orderId) ?? notFound('订单', orderId);
  if (order.status !== 'redeemed') {
    fail('ORDER_STATE', '只有已发出的代取餐可以登记归还', 409);
  }
  order.status = 'returned';
  order.returnedAt = at;
  if (order.delegationId) {
    const delegation = day.delegations.get(order.delegationId);
    delegation.status = 'returned';
  }
  const event = {
    id: store.nextId(dayId, 'E'),
    kind: 'return',
    at,
    reportedAt,
    stationId: order.stationId,
    orderId,
    pass: order.pass,
    note: note ?? null
  };
  day.events.push(event);
  return event;
}

// 社工值班记录重派：归还/失败后重新指派的处理留痕。
export function recordRedispatch(store, dayId, input) {
  const day = store.day(dayId);
  const { orderId, at, note } = input;
  const order = day.orders.get(orderId) ?? notFound('订单', orderId);
  const event = {
    id: store.nextId(dayId, 'E'),
    kind: 'redispatch',
    at,
    reportedAt: at,
    stationId: order.stationId,
    orderId,
    note: note ?? null,
    recordedBy: input.recordedBy
  };
  day.events.push(event);
  return event;
}
