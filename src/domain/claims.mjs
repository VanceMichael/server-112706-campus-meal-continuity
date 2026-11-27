import { conflict, fail, notFound } from './errors.mjs';
import { getStation } from './stations.mjs';

// 已备但最终无法交付的餐：停供前有备好凭据且社工确认，
// 才能按单列备餐补偿申报，不能记成学生已享用。
export function submitPrepClaim(store, dayId, input) {
  const day = store.day(dayId);
  const { stationId, orderId, amount, evidenceAt, at, note } = input;
  const station = getStation(day, stationId);
  const order = day.orders.get(orderId) ?? notFound('订单', orderId);
  if (order.stationId !== stationId) fail('FORBIDDEN', '只能为本餐点订单申报备餐补偿', 403);
  if (!order.preparedAt) fail('NO_PREP_EVIDENCE', '缺少停供前的备餐凭据，不能申报备餐补偿', 422);
  if (order.status !== 'closedUnavailable' && order.status !== 'returned') {
    fail('CLAIM_NOT_ELIGIBLE',
      `订单状态 ${order.status}：只有最终无法交付或完整归还的已备餐可申报`, 422);
  }
  if (typeof amount !== 'number' || amount <= 0) fail('BAD_INPUT', '补偿金额必须为正数');
  if (!evidenceAt || evidenceAt > (station.closedAt ?? at)) {
    fail('EVIDENCE_AFTER_CLOSURE', '备餐凭据时间必须早于或等于停供时间', 422);
  }
  const id = store.nextId(dayId, 'P');
  const claim = {
    id,
    dayId,
    stationId,
    orderId,
    kind: 'prep-compensation',
    amount,
    evidenceAt,
    note: note ?? null,
    status: 'pending',
    submittedAt: at,
    reviewedAt: null,
    reviewedBy: null,
    reviewNote: null
  };
  day.claims.set(id, claim);
  return claim;
}

export function reviewPrepClaim(store, dayId, input) {
  const day = store.day(dayId);
  const { claimId, decision, at, workerId, note } = input;
  const claim = day.claims.get(claimId) ?? notFound('备餐补偿申报', claimId);
  if (claim.status !== 'pending') conflict('该申报已完成社工审核');
  if (!['approved', 'rejected'].includes(decision)) fail('BAD_INPUT', 'decision 仅支持 approved/rejected');
  claim.status = decision === 'approved' ? 'approved' : 'rejected';
  claim.reviewedAt = at;
  claim.reviewedBy = workerId;
  claim.reviewNote = note ?? null;
  return claim;
}

// 社工因接续批准的额外费用：另给金额和原因，计入对应餐点结算。
export function approveExtraFee(store, dayId, input) {
  const day = store.day(dayId);
  const { stationId, orderId, amount, reason, at, workerId } = input;
  getStation(day, stationId);
  if (typeof amount !== 'number' || amount <= 0) fail('BAD_INPUT', '费用金额必须为正数');
  if (!reason) fail('BAD_INPUT', '额外费用必须说明原因');
  const fee = {
    id: store.nextId(dayId, 'F'),
    dayId,
    stationId,
    orderId: orderId ?? null,
    amount,
    reason,
    approvedAt: at,
    approvedBy: workerId
  };
  day.extraFees.push(fee);
  return fee;
}
