import assert from 'node:assert/strict';
import { test } from 'node:test';
import { App } from '../src/domain/app.mjs';

const DAY = '2027-03-05';
const t = (hhmm) => `${DAY}T${hhmm}`;

function setup() {
  const app = new App({ clock: () => t('11:30'), dayId: DAY, secret: 'test-secret' });
  app.registerProfile('school', {
    studentId: 'S1', grant: 'campus-basic',
    diet: [], zones: ['north'], substitution: 'automatic'
  });
  app.declareStation('station', {
    stationId: 'C1', zone: 'north', menu: 'rice-A',
    window: ['11:20', '12:30'], tags: [], remaining: 3, feePerPortion: 10
  });
  return app;
}

test('本人凭临时码核销；错误取餐码被拒绝', () => {
  const app = setup();
  const order = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  assert.throws(
    () => app.redeem('station', 'C1', { orderId: order.id, pass: 'pin-wrong', at: t('11:35') }),
    /取餐码不匹配/
  );
  const { order: redeemed } = app.redeem('station', 'C1', {
    orderId: order.id, pass: order.pass, at: t('11:35')
  });
  assert.equal(redeemed.status, 'redeemed');
});

test('志愿者只能领授权订单，且须在授权时间窗内；交接确认才算学生拿到', () => {
  const app = setup();
  const order = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  app.createDelegation('student', {
    orderId: order.id, delegate: 'v-5',
    collectionWindow: ['11:20', '11:45'], at: t('11:20')
  });
  // 未获授权的代取人
  assert.throws(
    () => app.redeem('station', 'C1', {
      orderId: order.id, pass: order.pass, by: 'v-9', at: t('11:30')
    }),
    /未获该订单授权/
  );
  // 窗外
  assert.throws(
    () => app.redeem('station', 'C1', {
      orderId: order.id, pass: order.pass, by: 'v-5', at: t('11:50')
    }),
    /不在授权代取时间窗/
  );
  app.redeem('station', 'C1', {
    orderId: order.id, pass: order.pass, by: 'v-5', at: t('11:40')
  });
  // 发餐后学生尚未确认，仍是 redeemed
  assert.equal(app.store.day(DAY).orders.get(order.id).status, 'redeemed');
  app.confirmHandover('worker', { delegationId: order.delegationId, at: t('11:44') });
  assert.equal(app.store.day(DAY).orders.get(order.id).status, 'handoverConfirmed');
});

test('断网餐点凭离线凭据发餐，恢复后补传；凭据防重放', () => {
  const app = setup();
  const order = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  const credential = app.issueOfflineCredential('station', { orderId: order.id, at: t('11:25') });
  // 恢复联网后补传 11:31 的离线交付
  app.reportOfflineDelivery('station', {
    token: credential.token, collectedAt: t('11:31'), by: 'v-5'
  });
  assert.equal(app.store.day(DAY).orders.get(order.id).offline, true);
  assert.throws(
    () => app.reportOfflineDelivery('station', {
      token: credential.token, collectedAt: t('11:32'), by: 'v-5'
    }),
    /禁止重复发餐/
  );
  // 篡改的凭据签名无效
  assert.throws(
    () => app.reportOfflineDelivery('station', {
      token: `${credential.token}x`, collectedAt: t('11:33'), by: 'v-5'
    }),
    /签名无效/
  );
});

test('离线发餐且交接未确认时申请换餐：先挂不确定状态，核实前不得承诺第二份补贴', () => {
  const app = setup();
  app.declareStation('station', {
    stationId: 'C2', zone: 'north', menu: 'rice-B',
    window: ['11:20', '12:30'], tags: [], remaining: 2, feePerPortion: 11
  });
  const order = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  const credential = app.issueOfflineCredential('station', { orderId: order.id, at: t('11:25') });
  app.reportOfflineDelivery('station', { token: credential.token, collectedAt: t('11:31'), by: 'v-5' });
  const { blocked } = app.requestReplacement('student', { orderId: order.id, at: t('11:36') });
  assert.equal(blocked, true);
  const day = app.store.day(DAY);
  assert.equal(day.subsidies.get('S1').status, 'blocked');
  const continuation = [...day.continuations.values()].at(-1);
  assert.throws(
    () => app.confirmReplacement('student', {
      continuationId: continuation.id, stationId: 'C2', studentId: 'S1', at: t('11:38')
    }),
    /尚待社工核实/
  );
  // 社工核实本人未享用 → 解锁，接续获得资金归属
  app.verifyNotConsumed('worker', { studentId: 'S1', at: t('11:45') });
  const result = app.confirmReplacement('student', {
    continuationId: continuation.id, stationId: 'C2', studentId: 'S1', at: t('11:46')
  });
  assert.equal(day.subsidies.get('S1').status, 'used');
  assert.equal(day.subsidies.get('S1').effectiveOrder, result.replacement.id);
});

test('核实本人已享用：原交付有效，接续候选撤回', () => {
  const app = setup();
  const order = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  const credential = app.issueOfflineCredential('station', { orderId: order.id, at: t('11:25') });
  app.reportOfflineDelivery('station', { token: credential.token, collectedAt: t('11:31'), by: 'v-5' });
  const { continuation } = app.requestReplacement('student', { orderId: order.id, at: t('11:36') });
  app.verifyConsumed('worker', { studentId: 'S1', at: t('11:45') });
  assert.equal(continuation.status, 'cancelled');
  assert.equal(app.store.day(DAY).subsidies.get('S1').status, 'restored');
});

test('代取归还后由值班人登记，归还单不能直接核销第二份补贴', () => {
  const app = setup();
  const order = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  app.createDelegation('student', {
    orderId: order.id, delegate: 'v-5',
    collectionWindow: ['11:20', '11:45'], at: t('11:20')
  });
  app.redeem('station', 'C1', { orderId: order.id, pass: order.pass, by: 'v-5', at: t('11:40') });
  app.recordReturn('worker', { orderId: order.id, at: t('11:46'), note: '完整归还' });
  assert.equal(app.store.day(DAY).orders.get(order.id).status, 'returned');
});
