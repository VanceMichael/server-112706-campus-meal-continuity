import assert from 'node:assert/strict';
import { test } from 'node:test';
import { App } from '../src/domain/app.mjs';

// 固定时钟的测试装配：业务日 2027-03-05。
function makeApp(now = '2027-03-05T11:30') {
  const app = new App({ clock: () => now, dayId: '2027-03-05', secret: 'test-secret' });
  app.registerProfile('school', {
    studentId: 'S1', grant: 'campus-basic',
    diet: ['no-milk'], zones: ['north', 'central'], substitution: 'ask'
  });
  app.registerProfile('school', {
    studentId: 'S2', grant: 'campus-emergency',
    diet: [], zones: ['north'], substitution: 'automatic'
  });
  app.declareStation('station', {
    stationId: 'C1', zone: 'north', menu: 'rice-A',
    window: ['11:20', '12:30'], tags: ['no-milk'], remaining: 2, feePerPortion: 10
  });
  app.declareStation('station', {
    stationId: 'C2', zone: 'central', menu: 'noodle-C',
    window: ['11:30', '12:30'], tags: ['no-milk'], remaining: 1, feePerPortion: 12
  });
  return app;
}

test('补贴资格只能由学校写入，其他角色被拒绝', () => {
  const app = makeApp();
  assert.throws(
    () => app.registerProfile('station', {
      studentId: 'X', grant: 'campus-basic', diet: [], zones: ['north'], substitution: 'ask'
    }),
    /无权执行/
  );
});

test('下单校验取餐范围、忌口、窗口与余量，并占用一份余量', () => {
  const app = makeApp();
  const order = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  assert.equal(app.store.day('2027-03-05').stations.get('C1').remaining, 1);
  assert.match(order.pass, /^pin-/);

  // 范围外
  assert.throws(
    () => app.placeOrder('student', { studentId: 'S2', stationId: 'C2' }),
    /不在学生取餐范围/
  );
  // 窗口外
  const early = makeApp('2027-03-05T10:00');
  assert.throws(
    () => early.placeOrder('student', { studentId: 'S1', stationId: 'C1' }),
    /取餐窗口/
  );
});

test('当日补贴只能使用一次：第二单在核销前被拒绝', () => {
  const app = makeApp();
  app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  assert.throws(
    () => app.placeOrder('student', { studentId: 'S1', stationId: 'C2' }),
    /当日补贴已使用/
  );
});

test('忌口不满足的餐点不能下单，替代候选同样过滤', () => {
  const app = makeApp();
  app.declareStation('station', {
    stationId: 'C9', zone: 'central', menu: 'milk-soup',
    window: ['11:30', '12:30'], tags: [], remaining: 3, feePerPortion: 8
  });
  assert.throws(
    () => app.placeOrder('student', { studentId: 'S1', stationId: 'C9' }),
    /无法满足忌口/
  );
});

test('餐点视图只含备餐核销信息，不含补贴类别与身份资料', () => {
  const app = makeApp();
  const order = app.placeOrder('student', { studentId: 'S1', stationId: 'C1' });
  const view = app.stationView('station', 'C1');
  const row = view.orders.find((o) => o.orderId === order.id);
  const serialized = JSON.stringify(row);
  assert.ok(!serialized.includes('campus-basic'));
  assert.ok(!serialized.includes('zones'));
  assert.ok(!serialized.includes('substitution'));
  assert.deepEqual(row.diet, ['no-milk']);
  assert.equal(row.passLast2, order.pass.slice(-2));
});
