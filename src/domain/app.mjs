import { randomBytes } from 'node:crypto';
import { Store } from './store.mjs';
import { forbidden } from './errors.mjs';
import { defaultClock } from './time.mjs';
import { registerProfile } from './profiles.mjs';
import { declareStation, markPreparation } from './stations.mjs';
import {
  placeOrder, createDelegation, redeemOrder, confirmHandover, recordReturn, recordRedispatch
} from './orders.mjs';
import {
  reportClosure, confirmReplacement, requestReplacement,
  verifyNotConsumed, verifyConsumed
} from './continuity.mjs';
import { issueOfflineCredential, reportOfflineDelivery } from './offline.mjs';
import { submitPrepClaim, reviewPrepClaim, approveExtraFee } from './claims.mjs';
import { settleStation, withdrawRedemption, schoolReport } from './settlement.mjs';
import { stationView, studentView, delegateView, workerView } from './views.mjs';

// 开发期角色令牌：生产环境应由身份提供方签发，这里仅演示角色边界。
export const ROLE_TOKENS = Object.freeze({
  'tok-school': 'school',
  'tok-worker': 'worker',
  'tok-station': 'station',
  'tok-student': 'student',
  'tok-volunteer': 'volunteer'
});

export class App {
  constructor(options = {}) {
    this.store = options.store ?? new Store();
    this.clock = options.clock ?? defaultClock;
    this.secret = options.secret ?? randomBytes(16).toString('hex');
    // 固定业务日（如按档案重建当日）；不传则跟随时钟。
    this.fixedDayId = options.dayId ?? null;
  }

  get dayId() {
    return this.fixedDayId ?? this.clock().slice(0, 10);
  }

  now(override) {
    return override ?? this.clock();
  }

  requireRole(role, allowed) {
    if (!allowed.includes(role)) forbidden(`角色 ${role} 无权执行该操作`);
  }

  // —— 校方：资格与结算 ——
  registerProfile(role, input) {
    this.requireRole(role, ['school']);
    return registerProfile(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  withdrawRedemption(role, input) {
    this.requireRole(role, ['school', 'worker']);
    return withdrawRedemption(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  settleStation(role, input) {
    this.requireRole(role, ['school']);
    return settleStation(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  schoolReport(role) {
    this.requireRole(role, ['school']);
    return schoolReport(this.store, this.dayId);
  }

  // —— 餐点 ——
  declareStation(role, input) {
    this.requireRole(role, ['school', 'station']);
    return declareStation(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  markPreparation(role, stationId, input) {
    this.requireRole(role, ['station']);
    if (input.stationId && input.stationId !== stationId) forbidden('餐点编号与路径不一致');
    return markPreparation(this.store, this.dayId, stationId, input.orderId, input.stage, this.now(input.at));
  }

  reportClosure(role, input) {
    this.requireRole(role, ['station', 'worker']);
    return reportClosure(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  redeem(role, stationId, input) {
    this.requireRole(role, ['station']);
    const result = redeemOrder(this.store, this.dayId, {
      ...input, stationId, at: this.now(input.at)
    });
    if (result.order.stationId !== stationId) forbidden('订单不属于该餐点');
    return result;
  }

  submitPrepClaim(role, stationId, input) {
    this.requireRole(role, ['station']);
    return submitPrepClaim(this.store, this.dayId, {
      ...input, stationId, at: this.now(input.at)
    });
  }

  stationView(role, stationId) {
    this.requireRole(role, ['station', 'worker']);
    return stationView(this.store, this.dayId, stationId);
  }

  // —— 学生 ——
  placeOrder(role, input) {
    this.requireRole(role, ['student']);
    return placeOrder(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  createDelegation(role, input) {
    this.requireRole(role, ['student']);
    return createDelegation(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  confirmReplacement(role, input) {
    this.requireRole(role, ['student']);
    return confirmReplacement(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  requestReplacement(role, input) {
    this.requireRole(role, ['student', 'worker']);
    return requestReplacement(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  studentView(role, studentId) {
    this.requireRole(role, ['student', 'worker']);
    return studentView(this.store, this.dayId, studentId);
  }

  // —— 志愿者 ——
  delegateView(role, delegate) {
    this.requireRole(role, ['volunteer', 'worker']);
    return delegateView(this.store, this.dayId, delegate);
  }

  // —— 离线凭据 ——
  issueOfflineCredential(role, input) {
    this.requireRole(role, ['station', 'worker']);
    return issueOfflineCredential(this.store, this.dayId, this.secret, {
      ...input, issuedAt: this.now(input.at)
    });
  }

  reportOfflineDelivery(role, input) {
    this.requireRole(role, ['station']);
    return reportOfflineDelivery(this.store, this.dayId, this.secret, {
      ...input, reportedAt: this.now()
    });
  }

  // —— 值班社工 ——
  confirmHandover(role, input) {
    this.requireRole(role, ['worker', 'volunteer']);
    return confirmHandover(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  recordReturn(role, input) {
    this.requireRole(role, ['worker']);
    return recordReturn(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  recordRedispatch(role, input) {
    this.requireRole(role, ['worker']);
    return recordRedispatch(this.store, this.dayId, {
      ...input, at: this.now(input.at), recordedBy: input.workerId
    });
  }

  verifyNotConsumed(role, input) {
    this.requireRole(role, ['worker']);
    return verifyNotConsumed(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  verifyConsumed(role, input) {
    this.requireRole(role, ['worker']);
    return verifyConsumed(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  reviewPrepClaim(role, input) {
    this.requireRole(role, ['worker']);
    return reviewPrepClaim(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  approveExtraFee(role, input) {
    this.requireRole(role, ['worker']);
    return approveExtraFee(this.store, this.dayId, { ...input, at: this.now(input.at) });
  }

  workerView(role) {
    this.requireRole(role, ['worker', 'school']);
    return workerView(this.store, this.dayId);
  }
}
