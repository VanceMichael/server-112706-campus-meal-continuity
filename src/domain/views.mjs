import { getStation } from './stations.mjs';
import { SUBSIDY } from './subsidy.mjs';

// 餐点可见的订单：只保留备餐与核销所需信息。
// 可见制作要求（忌口），看不到补贴类别、取餐范围、接续模式或无关身份资料；
// 学生编号做不可逆假名化，仅用于同餐点内部核对。
function stationOrderView(day, order, stationId) {
  if (order.stationId !== stationId) return null;
  const ref = `stu-${order.studentId.replace(/[^a-zA-Z0-9-]/g, '')}-${order.id}`;
  return {
    orderId: order.id,
    studentRef: ref,
    menu: order.menu,
    diet: order.diet,
    status: order.status,
    passLast2: order.pass.slice(-2),
    hasDelegation: Boolean(order.delegationId),
    preparedAt: order.preparedAt,
    packedAt: order.packedAt,
    redeemedAt: order.redeemedAt,
    offline: order.offline,
    deliverability: order.deliverability ?? null,
    chainId: order.chainId,
    isReplacement: Boolean(order.replacementOf)
  };
}

export function stationView(store, dayId, stationId) {
  const day = store.day(dayId);
  const station = getStation(day, stationId);
  return {
    station: {
      id: station.id,
      zone: station.zone,
      menu: station.menu,
      window: station.window,
      tags: station.tags,
      remaining: station.remaining,
      status: station.status,
      closedAt: station.closedAt
    },
    orders: [...day.orders.values()]
      .filter((o) => o.stationId === stationId)
      .map((o) => stationOrderView(day, o, stationId)),
    events: day.events.filter((e) => e.stationId === stationId).map((e) => ({ ...e })),
    settlement: day.settlements.get(stationId) ?? null
  };
}

// 学生看到：今天去哪里领、原码是否还能用、应联系谁。
export function studentView(store, dayId, studentId) {
  const day = store.day(dayId);
  const profile = day.profiles.get(studentId);
  if (!profile) return null;
  const ledger = day.subsidies.get(studentId);
  const myOrders = [...day.orders.values()].filter((o) => o.studentId === studentId);
  const orders = myOrders.map((order) => {
    const station = getStation(day, order.stationId);
    const delegation = order.delegationId ? day.delegations.get(order.delegationId) : null;
    let codeStatus;
    if (['released', 'closedUnavailable'].includes(order.status)) codeStatus = 'invalidated';
    else if (['handoverConfirmed', 'returned'].includes(order.status)) codeStatus = 'consumed';
    else if (order.status === 'redeemed') codeStatus = 'collected-pending-handover';
    else codeStatus = 'active';
    return {
      orderId: order.id,
      stationId: station.id,
      zone: station.zone,
      menu: order.menu,
      window: station.window,
      stationStatus: station.status,
      orderStatus: order.status,
      pass: codeStatus === 'active' ? order.pass : null,
      codeStatus,
      pickup: {
        mode: delegation ? 'delegate' : 'self',
        delegate: delegation?.delegate ?? null,
        collectionWindow: delegation?.collectionWindow ?? null,
        deliveryConfirmedAt: delegation?.deliveryConfirmedAt ?? null
      },
      contact: station.status === 'closed'
        ? 'duty-worker'
        : `terminal@${station.id}`,
      replacementOf: order.replacementOf
    };
  });
  const continuations = [...day.continuations.values()]
    .filter((c) => c.studentId === studentId)
    .map((c) => ({
      continuationId: c.id,
      status: c.status,
      uncertainty: c.uncertainty,
      originalOrderId: c.originalOrderId,
      replacementOrderId: c.replacementOrderId,
      options: c.options.map((o) => ({
        stationId: o.stationId,
        menu: o.menu,
        zone: o.zone,
        window: o.window,
        status: o.status,
        occupiedAt: o.occupiedAt
      }))
    }));
  return {
    dayId,
    studentId,
    // 不下发 grant 字段给学生端视图之外的任何餐点视图；学生本人可见自己的资格状态摘要。
    subsidyStatus: ledger
      ? { status: ledger.status, effectiveOrder: ledger.effectiveOrder }
      : { status: SUBSIDY.AVAILABLE, effectiveOrder: null },
    orders,
    continuations,
    openAlerts: day.alerts.filter((a) => a.studentId === studentId && a.status === 'open')
      .map((a) => ({ id: a.id, kind: a.kind, note: a.note, contact: 'duty-worker' }))
  };
}

// 志愿者：只能看到授权给自己的订单与交接要求。
export function delegateView(store, dayId, delegate) {
  const day = store.day(dayId);
  return [...day.delegations.values()]
    .filter((d) => d.delegate === delegate)
    .map((d) => {
      const order = day.orders.get(d.orderId);
      const station = getStation(day, order.stationId);
      return {
        delegationId: d.id,
        orderId: d.orderId,
        stationId: station.id,
        zone: station.zone,
        window: station.window,
        menu: order.menu,
        collectionWindow: d.collectionWindow,
        pass: !d.deliveryConfirmedAt && order.status !== 'returned' ? order.pass : null,
        status: d.status,
        collectedAt: d.collectedAt,
        deliveryConfirmedAt: d.deliveryConfirmedAt
      };
    });
}

// 值班社工：处理接续、不确定状态、补偿与结算。
export function workerView(store, dayId) {
  const day = store.day(dayId);
  return {
    dayId,
    openAlerts: day.alerts.filter((a) => a.status === 'open'),
    blockedSubsidies: [...day.subsidies.values()]
      .filter((l) => l.status === SUBSIDY.BLOCKED)
      .map((l) => ({ student: l.student, effectiveOrder: l.effectiveOrder, history: l.history })),
    openContinuations: [...day.continuations.values()]
      .filter((c) => c.status === 'open')
      .map((c) => ({
        continuationId: c.id,
        studentId: c.studentId,
        originalOrderId: c.originalOrderId,
        uncertainty: c.uncertainty,
        options: c.options.map((o) => ({ stationId: o.stationId, status: o.status }))
      })),
    pendingClaims: [...day.claims.values()].filter((c) => c.status === 'pending'),
    settlements: [...day.settlements.values()]
  };
}
