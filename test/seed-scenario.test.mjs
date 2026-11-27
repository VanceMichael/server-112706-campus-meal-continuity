import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildSeededApp } from '../src/seed.mjs';

const archive = pathToFileURL(new URL('../data/meal-desk.json', import.meta.url).pathname);
const DAY = '2027-03-05';
const t = (hhmm) => `${DAY}T${hhmm}`;

test('档案场景：离线发餐-归还-停供的不确定状态与接续候选都被正确还原', async () => {
  const { app, dayId } = await buildSeededApp(archive);
  assert.equal(dayId, DAY);
  const day = app.store.day(dayId);

  // O1：离线发出、完整归还，补贴处于待核实的 blocked
  assert.equal(day.orders.get('O1').status, 'returned');
  assert.equal(day.subsidies.get('S-16').status, 'blocked');
  assert.ok(day.alerts.some((a) => a.studentId === 'S-16' && a.status === 'open'));

  // O2：停供时释放，ask 模式留下候选 C3（1 份）与 C2，未自动占用
  const continuation = [...day.continuations.values()].find((c) => c.studentId === 'S-27');
  assert.equal(continuation.status, 'open');
  assert.deepEqual(continuation.options.map((o) => `${o.stationId}:${o.status}`), ['C3:offered', 'C2:offered']);
  assert.equal(day.stations.get('C3').remaining, 1);

  // O3：代取后学生确认交接，构成当日有效核销
  assert.equal(day.orders.get('O3').status, 'handoverConfirmed');
  assert.equal(day.subsidies.get('S-40').status, 'used');
});

test('档案场景续走：社工核实未享用后，S-16 可在范围内接续且只占一笔补贴', async () => {
  const { app, dayId } = await buildSeededApp(archive);
  const day = app.store.day(dayId);
  const { continuation } = app.requestReplacement('student', { orderId: 'O1', at: t('11:55') });
  assert.equal(continuation.uncertainty, 'pending-verification');
  app.verifyNotConsumed('worker', { studentId: 'S-16', at: t('12:00') });
  const result = app.confirmReplacement('student', {
    continuationId: continuation.id, stationId: 'C3', studentId: 'S-16', at: t('12:02')
  });
  const ledger = day.subsidies.get('S-16');
  assert.equal(ledger.status, 'used');
  assert.equal(ledger.effectiveOrder, result.replacement.id);
  // 同一学生仍只有一笔有效补贴归属
  const usedOrders = [...day.orders.values()].filter((o) => o.studentId === 'S-16')
    .filter((o) => ['redeemed', 'handoverConfirmed'].includes(o.status) && !o.withdrawnAt);
  assert.equal(usedOrders.length, 0); // 原单已归还，接续单尚未核销
});

test('档案场景：餐点视图看不到补贴类别，学生视图说明去哪领与联系谁', async () => {
  const { app, dayId } = await buildSeededApp(archive);
  const c1 = app.stationView('station', 'C1');
  assert.ok(!JSON.stringify(c1).includes('campus-basic') && !JSON.stringify(c1).includes('campus-emergency'));
  const view = app.studentView('student', 'S-27');
  const original = view.orders.find((o) => o.orderId === 'O2');
  assert.equal(original.codeStatus, 'invalidated');
  assert.equal(original.contact, 'duty-worker');
  assert.ok(view.continuations[0].options.length >= 2);
});

test('档案场景：C4 结算含有效核销，C1 归还单不被记成学生已享用', async () => {
  const { app, dayId } = await buildSeededApp(archive);
  const c4 = app.settleStation('school', { stationId: 'C4', workerId: 'w1', at: t('13:00') });
  assert.equal(c4.mealCount, 1);
  assert.equal(c4.mealRevenue, 12);
  const c1 = app.settleStation('school', { stationId: 'C1', workerId: 'w1', at: t('13:05') });
  assert.equal(c1.mealCount, 0);
  const report = app.schoolReport('school');
  assert.equal(report.openAlerts >= 1, true);
});
