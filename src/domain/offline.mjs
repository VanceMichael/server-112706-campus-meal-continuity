import { fail, notFound } from './errors.mjs';
import { toMinutes } from './time.mjs';
import { signOfflineCredential, verifyOfflineCredential, randomTokenId } from './crypto.mjs';
import { redeemOrder } from './orders.mjs';

// 断网餐点：提前由后台签发仍受认可的离线凭据，餐点凭码离线发餐，
// 恢复后补传交付；后台验签、防重放，并标记凭据已使用。
export function issueOfflineCredential(store, dayId, secret, input) {
  const day = store.day(dayId);
  const { orderId, issuedAt, ttlMinutes = 120 } = input;
  const order = day.orders.get(orderId) ?? notFound('订单', orderId);
  if (!['reserved', 'preparing', 'packed'].includes(order.status)) {
    fail('ORDER_STATE', '只有待发餐订单可以签发离线凭据', 409);
  }
  const id = randomTokenId();
  const expiresAtMinutes = toMinutes(issuedAt.slice(11, 16)) + ttlMinutes;
  const payload = {
    jti: id,
    dayId,
    orderId,
    pass: order.pass,
    stationId: order.stationId,
    // 凭据内只放发餐核对所需信息，不含补贴类别与身份资料。
    diet: [...order.diet],
    issuedAt,
    expiresAtMinutes
  };
  const token = signOfflineCredential(secret, payload);
  const credential = { ...payload, token, usedAt: null, reportedDelivery: null };
  day.offlineCredentials.set(id, credential);
  return credential;
}

// 餐点恢复联网后补传离线交付。
export function reportOfflineDelivery(store, dayId, secret, input) {
  const day = store.day(dayId);
  const { token, collectedAt, reportedAt, by } = input;
  const payload = verifyOfflineCredential(secret, token);
  if (payload.dayId !== dayId) fail('BAD_CREDENTIAL', '凭据不属于本业务日期', 401);
  const credential = day.offlineCredentials.get(payload.jti);
  if (!credential) fail('BAD_CREDENTIAL', '凭据未登记', 401);
  if (credential.usedAt) fail('CREDENTIAL_REUSED', '该离线凭据已使用，禁止重复发餐', 409);
  if (toMinutes(collectedAt.slice(11, 16)) > payload.expiresAtMinutes) {
    fail('CREDENTIAL_EXPIRED', '离线凭据已过期', 401);
  }
  const order = day.orders.get(payload.orderId);
  if (!order || order.pass !== payload.pass) fail('BAD_CREDENTIAL', '凭据与订单不匹配', 401);
  const result = redeemOrder(store, dayId, {
    orderId: payload.orderId,
    pass: payload.pass,
    at: collectedAt,
    reportedAt,
    by,
    offline: true
  });
  credential.usedAt = reportedAt;
  credential.reportedDelivery = collectedAt;
  return { credential, ...result };
}
