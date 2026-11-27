import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createAppServer, App } from '../src/http/server.mjs';

const DAY = '2027-03-05';
const t = (hhmm) => `${DAY}T${hhmm}`;

function start(app) {
  const server = createAppServer(app);
  return new Promise((resolve) => {
    server.listen(0, () => {
      const { port } = server.address();
      after(() => server.close());
      resolve({ base: `http://127.0.0.1:${port}`, close: () => server.close() });
    });
  });
}

async function call(base, token, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await res.json();
  return { status: res.status, json };
}

test('HTTP 端到端：角色令牌、下单、停供接续、核销与结算', async () => {
  const app = new App({ clock: () => t('11:30'), dayId: DAY, secret: 'http-secret' });
  const { base } = await start(app);

  // 无令牌被拒绝
  assert.equal((await call(base, null, 'GET', '/health')).status, 200);
  assert.equal((await call(base, null, 'GET', '/api/worker')).status, 401);

  let r = await call(base, 'tok-school', 'POST', '/api/profiles', {
    studentId: 'S1', grant: 'campus-basic', diet: ['no-milk'],
    zones: ['north'], substitution: 'ask'
  });
  assert.equal(r.status, 200);
  // 学生角色不能写资格
  assert.equal((await call(base, 'tok-student', 'POST', '/api/profiles', {
    studentId: 'X', grant: 'campus-basic', diet: [], zones: ['north'], substitution: 'ask'
  })).status, 403);

  await call(base, 'tok-station', 'POST', '/api/stations', {
    stationId: 'C1', zone: 'north', menu: 'rice-A',
    window: ['11:20', '12:30'], tags: ['no-milk'], remaining: 2, feePerPortion: 10
  });
  await call(base, 'tok-station', 'POST', '/api/stations', {
    stationId: 'C2', zone: 'north', menu: 'rice-B',
    window: ['11:20', '12:30'], tags: ['no-milk'], remaining: 2, feePerPortion: 11
  });

  r = await call(base, 'tok-student', 'POST', '/api/orders', { studentId: 'S1', stationId: 'C1' });
  const orderId = r.json.data.id;

  r = await call(base, 'tok-station', 'POST', '/api/stations/C1/closure', { at: t('11:40') });
  const continuationId = r.json.data.continuations[0].id;

  r = await call(base, 'tok-student', 'POST', `/api/continuations/${continuationId}/confirm`, {
    stationId: 'C2', studentId: 'S1', at: t('11:42')
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.data.replacement.stationId, 'C2');

  const student = await call(base, 'tok-student', 'GET', '/api/students/S1');
  assert.equal(student.json.data.subsidyStatus.status, 'used');
  assert.ok(student.json.data.continuations[0].options.some((o) => o.status === 'occupied'));

  const station = await call(base, 'tok-station', 'GET', '/api/stations/C2');
  assert.ok(!JSON.stringify(station.json.data).includes('campus-basic'));

  const replacementId = r.json.data.replacement.id;
  const pass = app.store.day(DAY).orders.get(replacementId).pass;
  const redeem = await call(base, 'tok-station', 'POST', '/api/stations/C2/redeem', {
    orderId: replacementId, pass, at: t('11:50')
  });
  assert.equal(redeem.status, 200);

  const settlement = await call(base, 'tok-school', 'POST', '/api/settlements/C2', {
    workerId: 'w1', at: t('12:30')
  });
  assert.equal(settlement.json.data.mealCount, 1);
  assert.equal(settlement.json.data.total, 11);
});

test('HTTP 离线凭据：断网发餐与补传、验签失败被拒', async () => {
  const app = new App({ clock: () => t('11:30'), dayId: DAY, secret: 'http-secret' });
  const { base } = await start(app);
  await call(base, 'tok-school', 'POST', '/api/profiles', {
    studentId: 'S1', grant: 'campus-basic', diet: [], zones: ['north'], substitution: 'ask'
  });
  await call(base, 'tok-station', 'POST', '/api/stations', {
    stationId: 'C1', zone: 'north', menu: 'rice-A',
    window: ['11:20', '12:30'], tags: [], remaining: 1, feePerPortion: 10
  });
  const order = (await call(base, 'tok-student', 'POST', '/api/orders', { studentId: 'S1', stationId: 'C1' })).json.data;
  const cred = (await call(base, 'tok-station', 'POST', '/api/stations/C1/offline-credentials', {
    orderId: order.id, at: t('11:25')
  })).json.data;
  const ok = await call(base, 'tok-station', 'POST', '/api/stations/C1/offline-delivery', {
    token: cred.token, collectedAt: t('11:31'), by: 'v-5'
  });
  assert.equal(ok.status, 200);
  const bad = await call(base, 'tok-station', 'POST', '/api/stations/C1/offline-delivery', {
    token: `${cred.token.slice(0, -1)}x`, collectedAt: t('11:32'), by: 'v-5'
  });
  assert.equal(bad.status, 401);
});

test('未被路由识别的路径返回 404 而不是 500', async () => {
  const { base } = await start(new App({ dayId: DAY }));
  const r = await call(base, 'tok-worker', 'GET', '/api/nope');
  assert.equal(r.status, 404);
});
