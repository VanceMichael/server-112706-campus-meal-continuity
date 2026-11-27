import { conflict, fail, notFound } from './errors.mjs';
import { SUBSIDY } from './subsidy.mjs';

const EFFECTIVE_DELIVERY = new Set(['redeemed', 'handoverConfirmed']);

// 校方撤回重复申报：已核销但核实不应占补贴的订单，从有效核销中剔除。
export function withdrawRedemption(store, dayId, input) {
  const day = store.day(dayId);
  const { orderId, at, reason, workerId } = input;
  const order = day.orders.get(orderId) ?? notFound('订单', orderId);
  if (!EFFECTIVE_DELIVERY.has(order.status) && order.status !== 'returned') {
    fail('ORDER_STATE', '只有已发餐记录可以撤回重复申报', 409);
  }
  if (order.withdrawnAt) conflict('该订单已撤回');
  order.withdrawnAt = at;
  order.withdrawReason = reason ?? 'duplicate-claim';
  order.withdrawnBy = workerId;
  const ledger = day.subsidies.get(order.studentId);
  if (ledger && ledger.effectiveOrder === order.id && ledger.status === SUBSIDY.USED) {
    // 状态机留痕；撤回后该生当日无有效核销，资格不再自动恢复给其他单。
    ledger.history.push({ from: ledger.status, to: SUBSIDY.WITHDRAWN, at, note: order.withdrawReason, order: orderId });
    ledger.status = SUBSIDY.WITHDRAWN;
    ledger.effectiveOrder = null;
  }
  return order;
}

function isEffective(order) {
  return EFFECTIVE_DELIVERY.has(order.status) && !order.withdrawnAt;
}

// 校方按就餐事实、批准的额外费用和撤回的重复申报结算。
export function settleStation(store, dayId, input) {
  const day = store.day(dayId);
  const { stationId, at, workerId } = input;
  const station = day.stations.get(stationId) ?? notFound('餐点', stationId);
  if (day.settlements.has(stationId)) conflict(`餐点 ${stationId} 当日已结算`);
  const orders = [...day.orders.values()].filter((o) => o.stationId === stationId);
  const effective = orders.filter(isEffective);
  const withdrawn = orders.filter((o) => o.withdrawnAt);
  const mealCount = effective.length;
  if (station.feePerPortion == null) {
    fail('NO_FEE_AGREEMENT', '餐点未登记每份约定费用，无法结算', 422);
  }
  const mealRevenue = mealCount * station.feePerPortion;
  const claims = [...day.claims.values()]
    .filter((c) => c.stationId === stationId && c.status === 'approved');
  const prepCompensation = claims.reduce((sum, c) => sum + c.amount, 0);
  const fees = day.extraFees.filter((f) => f.stationId === stationId);
  const extraFees = fees.reduce((sum, f) => sum + f.amount, 0);
  // 备餐补偿单列：不进核销份数，也不被记成学生已享用。
  const total = mealRevenue + prepCompensation + extraFees;
  const settlement = {
    dayId,
    stationId,
    settledAt: at,
    settledBy: workerId,
    mealCount,
    feePerPortion: station.feePerPortion,
    mealRevenue,
    prepCompensation,
    prepClaimIds: claims.map((c) => c.id),
    extraFees,
    extraFeeIds: fees.map((f) => f.id),
    withdrawnOrderIds: withdrawn.map((o) => o.id),
    total
  };
  day.settlements.set(stationId, settlement);
  return settlement;
}

// 校方汇总：含补贴隐私保护视图——按类别计数，不向餐点侧输出学生身份。
export function schoolReport(store, dayId) {
  const day = store.day(dayId);
  const grantBuckets = new Map();
  for (const ledger of day.subsidies.values()) {
    const bucket = grantBuckets.get(ledger.grant) ?? { grant: ledger.grant, total: 0, effective: 0, blocked: 0, withdrawn: 0 };
    bucket.total += 1;
    if (ledger.status === SUBSIDY.USED) bucket.effective += 1;
    if (ledger.status === SUBSIDY.BLOCKED) bucket.blocked += 1;
    if (ledger.status === SUBSIDY.WITHDRAWN) bucket.withdrawn += 1;
    grantBuckets.set(ledger.grant, bucket);
  }
  const duplicateGuard = [...day.subsidies.values()].filter((l) => l.status === SUBSIDY.USED)
    .map((l) => ({ student: l.student, effectiveOrder: l.effectiveOrder }));
  return {
    dayId,
    subsidy: [...grantBuckets.values()],
    stations: [...day.settlements.values()],
    openAlerts: day.alerts.filter((a) => a.status === 'open').length,
    duplicateGuard
  };
}
