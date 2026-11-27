import assert from 'node:assert/strict';
import { test } from 'node:test';
import { App } from '../src/domain/app.mjs';

const DAY = '2027-03-05';
const t = (hhmm) => `${DAY}T${hhmm}`;

function setup(now = t('11:30')) {
  const app = new App({ clock: () => now, dayId: DAY, secret: 'test-secret' });
  app.registerProfile('school', {
    studentId: 'S1', grant: 'campus-basic',
    diet: ['no-milk'], zones: ['north', 'central'], substitution: 'ask'
  });
  app.registerProfile('school', {
    studentId: 'S2', grant: 'campus-emergency',
    diet: ['no-milk'], zones: ['north', 'central'], substitution: 'automatic'
  });
  // 停供餐点
  app.declareStation('station', {
    stationId: 'C1', zone: 'north', menu: 'rice-A',
    window: ['11:20', '12:30'], tags: ['no-milk'], remaining: 5, feePerPortion: 10
  });
  // 接续候选：C3 窗口先关、只有 1 份；C2 余量充足
  app.declareStation('station', {
    stationId: 'C3', zone: 'central', menu: 'rice-B',
    window: ['11:35', '12:15'], tags: ['no-milk'], remaining: 1, feePerPortion: 11
  });
  app.declareStation('station', {
    stationId: 'C2', zone: 'central', menu: 'noodle-C',
    window: ['11:30', '12:30'], tags: ['no-milk'], remaining: 4, feePerPortion: 12
  });
  return app;
}

test('未开做的预留餐停供时自动释放余量并回补补贴，候选遵守范围与忌口', () => {
  const app = setup();
  const order = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  const { continuations } = app.reportClosure('station', { stationId: 'C1', at: t('11:40') });
  assert.equal(continuations.length, 1);
  const c = continuations[0];
  assert.equal(c.mode, 'ask');
  assert.deepEqual(c.options.map((o) => o.stationId), ['C3', 'C2']);
  const day = app.store.day(DAY);
  assert.equal(day.orders.get(order.id).status, 'released');
  assert.equal(day.stations.get('C1').remaining, 5);
  assert.equal(day.subsidies.get('S1').status, 'available');
});

test('正在做或已封好的餐必须先声明能否交付，未声明则停供失败', () => {
  const app = setup();
  app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  app.markPreparation('station', 'C1', { orderId: 'O1', stage: 'prepared', at: t('11:25') });
  assert.throws(
    () => app.reportClosure('station', { stationId: 'C1', at: t('11:40') }),
    /必须先说明能否交付/
  );
});

test('原餐仍可交付时不发起接续，备用餐只能作候选', () => {
  const app = setup();
  const order = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  app.markPreparation('station', 'C1', { orderId: order.id, stage: 'prepared', at: t('11:25') });
  const { continuations } = app.reportClosure('station', {
    stationId: 'C1', at: t('11:40'),
    deliverability: [{ orderId: order.id, canDeliver: true, note: '封好可取' }]
  });
  assert.equal(continuations.length, 0);
  assert.equal(app.store.day(DAY).orders.get(order.id).status, 'preparing');
  assert.equal(app.store.day(DAY).subsidies.get('S1').status, 'used');
});

test('automatic 模式停供即自动占用最优候选并生成接续订单', () => {
  const app = setup();
  app.placeOrder('student', { studentId: 'S2', stationId: 'C1' });
  const { continuations } = app.reportClosure('station', { stationId: 'C1', at: t('11:40') });
  const c = continuations[0];
  assert.equal(c.status, 'resolved');
  assert.equal(c.options[0].stationId, 'C3');
  assert.equal(c.options[0].status, 'occupied');
  const replacement = app.store.day(DAY).orders.get(c.replacementOrderId);
  assert.equal(replacement.stationId, 'C3');
  assert.equal(app.store.day(DAY).stations.get('C3').remaining, 0);
});

test('两人争同一份替换餐：按确认先后占用，未拿到的人仍可见其他可行餐点', () => {
  const app = setup();
  // 两个 ask 模式学生都在 C1 下单，C3 仅 1 份。
  app.registerProfile('school', {
    studentId: 'S3', grant: 'campus-basic',
    diet: ['no-milk'], zones: ['north', 'central'], substitution: 'ask'
  });
  const o1 = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  const o3 = app.placeOrder('student', { studentId: 'S3', stationId: 'C1' });
  void o3;
  const { continuations } = app.reportClosure('station', { stationId: 'C1', at: t('11:40') });
  const find = (studentId) => continuations.find((c) => c.studentId === studentId);
  // S1 先确认 C3
  const first = app.confirmReplacement('student', {
    continuationId: find('S1').id, stationId: 'C3', studentId: 'S1', at: t('11:42')
  });
  assert.equal(first.option.status, 'occupied');
  // S3 再确认 C3 被告知已被占用，但响应里给出其他可行餐点
  let caught;
  assert.throws(
    () => app.confirmReplacement('student', {
      continuationId: find('S3').id, stationId: 'C3', studentId: 'S3', at: t('11:43')
    }),
    (e) => { caught = e; return /已被其他同学按确认先后占用/.test(e.message); }
  );
  assert.equal(caught.code, 'OPTION_TAKEN');
  assert.deepEqual(caught.details.feasibleStations, ['C2']);
  // S3 改选 C2 成功
  const second = app.confirmReplacement('student', {
    continuationId: find('S3').id, stationId: 'C2', studentId: 'S3', at: t('11:44')
  });
  assert.equal(second.replacement.stationId, 'C2');
  void o1;
});

test('只能确认本人的接续候选', () => {
  const app = setup();
  app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  const { continuations } = app.reportClosure('station', { stationId: 'C1', at: t('11:40') });
  assert.throws(
    () => app.confirmReplacement('student', {
      continuationId: continuations[0].id, stationId: 'C2', studentId: 'S2', at: t('11:42')
    }),
    /只能确认本人/
  );
});
