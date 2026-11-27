import assert from 'node:assert/strict';
import { test } from 'node:test';
import { App } from '../src/domain/app.mjs';

const DAY = '2027-03-05';
const t = (hhmm) => `${DAY}T${hhmm}`;

function setup() {
  const app = new App({ clock: () => t('11:30'), dayId: DAY, secret: 'test-secret' });
  app.registerProfile('school', {
    studentId: 'S1', grant: 'campus-basic',
    diet: [], zones: ['north'], substitution: 'ask'
  });
  app.registerProfile('school', {
    studentId: 'S2', grant: 'campus-emergency',
    diet: [], zones: ['north'], substitution: 'automatic'
  });
  app.declareStation('station', {
    stationId: 'C1', zone: 'north', menu: 'rice-A',
    window: ['11:20', '12:30'], tags: [], remaining: 3, feePerPortion: 10
  });
  return app;
}

test('已备但无法交付的餐：有停供前备餐凭据且社工确认，才可单列备餐补偿', () => {
  const app = setup();
  const order = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  app.markPreparation('station', 'C1', { orderId: order.id, stage: 'prepared', at: t('11:25') });
  app.reportClosure('station', {
    stationId: 'C1', at: t('11:40'),
    deliverability: [{ orderId: order.id, canDeliver: false, note: '封餐后摊位撤走' }]
  });
  // 缺凭据时间不允许
  assert.throws(
    () => app.submitPrepClaim('station', 'C1', {
      orderId: order.id, amount: 6, evidenceAt: t('11:50'), at: t('11:55')
    }),
    /备餐凭据时间必须早于/
  );
  const claim = app.submitPrepClaim('station', 'C1', {
    orderId: order.id, amount: 6, evidenceAt: t('11:25'), at: t('11:55')
  });
  assert.equal(claim.status, 'pending');
  const reviewed = app.reviewPrepClaim('worker', {
    claimId: claim.id, decision: 'approved', workerId: 'w1', at: t('12:00')
  });
  assert.equal(reviewed.status, 'approved');
  // 补偿不记为学生已享用：该订单不是有效核销
  const settlement = app.settleStation('school', { stationId: 'C1', workerId: 'w1', at: t('12:30') });
  assert.equal(settlement.mealCount, 0);
  assert.equal(settlement.prepCompensation, 6);
  assert.equal(settlement.total, 6);
});

test('未开做的预留餐不能申报备餐补偿', () => {
  const app = setup();
  const order = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  app.reportClosure('station', { stationId: 'C1', at: t('11:40') });
  assert.throws(
    () => app.submitPrepClaim('station', 'C1', {
      orderId: order.id, amount: 6, evidenceAt: t('11:20'), at: t('11:55')
    }),
    /缺少停供前的备餐凭据/
  );
});

test('结算按就餐事实、社工批准的额外费用与撤回的重复申报计算', () => {
  const app = setup();
  const o1 = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  const o2 = app.placeOrder('student', { studentId: 'S2', stationId: 'C1' });
  app.redeem('station', 'C1', { orderId: o1.id, pass: o1.pass, at: t('11:40') });
  app.redeem('station', 'C1', { orderId: o2.id, pass: o2.pass, at: t('11:41') });
  // o1 被核实为重复申报并撤回
  app.withdrawRedemption('school', { orderId: o1.id, reason: 'duplicate-claim', workerId: 'w1', at: t('12:00') });
  // 接续批准的额外费用
  app.approveExtraFee('worker', {
    stationId: 'C1', orderId: o2.id, amount: 4, reason: '紧急接续配送', workerId: 'w1', at: t('12:05')
  });
  const settlement = app.settleStation('school', { stationId: 'C1', workerId: 'w1', at: t('12:30') });
  assert.equal(settlement.mealCount, 1);
  assert.equal(settlement.mealRevenue, 10);
  assert.equal(settlement.extraFees, 4);
  assert.deepEqual(settlement.withdrawnOrderIds, [o1.id]);
  assert.equal(settlement.total, 14);

  const report = app.schoolReport('school');
  // 隐私保护：校方报告按补贴类别计数，且重复补贴守卫每人至多一笔有效核销
  const basic = report.subsidy.find((b) => b.grant === 'campus-basic');
  assert.equal(basic.withdrawn, 1);
  const effective = report.duplicateGuard;
  const students = effective.map((e) => e.student);
  assert.equal(new Set(students).size, students.length);
});

test('同一餐点不能重复结算', () => {
  const app = setup();
  app.settleStation('school', { stationId: 'C1', workerId: 'w1', at: t('12:30') });
  assert.throws(
    () => app.settleStation('school', { stationId: 'C1', workerId: 'w1', at: t('12:31') }),
    /当日已结算/
  );
});

test('第二次提供的资金归属：仅核实未享用或社工批准额外费用才成立', () => {
  const app = setup();
  const o1 = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  const credential = app.issueOfflineCredential('station', { orderId: o1.id, at: t('11:25') });
  app.reportOfflineDelivery('station', { token: credential.token, collectedAt: t('11:31'), by: 'v-5' });
  // 离线发餐且交接未确认：学生申请换餐才进入不确定状态，未核实前没有第二笔资金归属
  assert.equal(app.store.day(DAY).subsidies.get('S1').status, 'used');
  app.requestReplacement('student', { orderId: o1.id, at: t('11:36') });
  assert.equal(app.store.day(DAY).subsidies.get('S1').status, 'blocked');
  // 核实已享用：不会产生第二份补贴
  app.verifyConsumed('worker', { studentId: 'S1', at: t('11:45') });
  assert.equal(app.store.day(DAY).subsidies.get('S1').effectiveOrder, o1.id);
});
