import { loadArchive } from './source.mjs';
import { App } from './domain/app.mjs';
import { stamp } from './domain/time.mjs';
import { randomPin } from './domain/crypto.mjs';
import { SUBSIDY, ensureSubsidy } from './domain/subsidy.mjs';

// 将虚构档案按业务时间线导入领域状态。
// 档案是已发生的台记录（含断网现场），历史订单按档案事实直接落库并保留原编号；
// 新业务一律走 App 用例，保证规则校验只有一套入口。
export async function seedFromArchive(archiveFile, app) {
  const groups = await loadArchive(archiveFile);
  const prefs = groups.get('校务与学生偏好');
  const stations = groups.get('餐点');
  const desk = groups.get('备餐与交付台记录');
  const handoffs = groups.get('志愿交接');
  const dayId = [...prefs.values()][0].date;
  app.fixedDayId = dayId;
  const at = (hhmm) => stamp(dayId, hhmm);

  for (const [studentId, f] of prefs) {
    app.registerProfile('school', {
      studentId, grant: f.grant, diet: f.diet, zones: f.zones,
      substitution: f.substitution, at: at('08:00')
    });
  }
  // 档案未含每份约定费用，导入时给出可结算的演示值，真实费用以协议登记为准。
  for (const [stationId, f] of stations) {
    app.declareStation('station', {
      stationId, zone: f.zone, menu: f.menu, window: f.window,
      tags: f.tags, remaining: f.remaining, feePerPortion: 12, at: at('08:30')
    });
  }

  const day = app.store.day(dayId);
  const importOrder = (id, f) => {
    const profile = day.profiles.get(f.student);
    const station = day.stations.get(f.station);
    station.remaining -= 1;
    const order = {
      id,
      dayId,
      studentId: f.student,
      stationId: f.station,
      menu: station.menu,
      diet: [...profile.diet],
      zone: station.zone,
      status: 'reserved',
      pass: f.pass ?? randomPin(),
      delegationId: null,
      preparedAt: f.preparedAt ? at(f.preparedAt) : null,
      packedAt: null,
      redeemedAt: null,
      redeemedBy: null,
      offline: false,
      replacementOf: null,
      chainId: id,
      createdAt: at('11:05')
    };
    if (f.preparedAt) order.status = 'preparing';
    day.orders.set(id, order);
    const ledger = ensureSubsidy(day, profile);
    ledger.status = SUBSIDY.USED;
    ledger.effectiveOrder = id;
    ledger.history.push({ from: SUBSIDY.AVAILABLE, to: SUBSIDY.USED, at: at('11:05'), note: '档案导入：下单占用补贴', order: id });
    if (f.delegation) {
      const d = handoffs.get(f.delegation);
      app.createDelegation('student', {
        orderId: id, delegate: d.delegate,
        collectionWindow: d.collectionWindow, at: at(d.collectionWindow[0])
      });
    }
    return order;
  };
  for (const [id, f] of desk.entries()) {
    if (f.student) importOrder(id, f);
  }

  // 台记录按时间排序回放。
  const timeline = [...desk.entries()]
    .filter(([, f]) => !f.student)
    .sort((a, b) => a[1].at.localeCompare(b[1].at));
  for (const [eventId, f] of timeline) {
    if (f.kind === 'offline-collect') {
      // 断网发餐现场：离线凭据在恢复前已被使用，按档案事实直接登记。
      const order = day.orders.get(f.order);
      order.status = 'redeemed';
      order.redeemedAt = at(f.at);
      order.redeemedBy = f.delegate;
      order.offline = true;
      day.delegations.get(order.delegationId).collectedAt = at(f.at);
      day.events.push({
        id: eventId, kind: 'offline-collect', at: at(f.at), reportedAt: at(f.reportedAt),
        stationId: f.station, orderId: f.order, pass: f.pass, delegate: f.delegate, offline: true
      });
      const ledger = day.subsidies.get(order.studentId);
      ledger.history.push({
        from: ledger.status, to: SUBSIDY.BLOCKED, at: at(f.at),
        note: '离线发餐且交接未确认，进入不确定状态', order: f.order
      });
      ledger.status = SUBSIDY.BLOCKED;
    } else if (f.kind === 'return') {
      const order = day.orders.get(f.order);
      order.status = 'returned';
      order.returnedAt = at(f.at);
      day.delegations.get(order.delegationId).status = 'returned';
      day.events.push({
        id: eventId, kind: 'return', at: at(f.at), reportedAt: at(f.reportedAt),
        stationId: f.station, orderId: f.order, pass: f.pass, delegate: f.delegate
      });
    } else if (f.kind === 'no-longer-pickup') {
      day.events.push({
        id: eventId, kind: 'no-longer-pickup', at: at(f.at), reportedAt: at(f.at),
        stationId: f.station, orderId: f.order
      });
      day.alerts.push({
        id: app.store.nextId(dayId, 'A'),
        kind: 'uncertain-delivery', at: at(f.at), studentId: day.orders.get(f.order).studentId,
        orderId: f.order, continuationId: null, status: 'open',
        note: '代取交接失败，餐已归还：需社工核实本人是否享用并决定接续资金归属'
      });
    } else if (f.kind === 'closed-partial') {
      const { continuations, closureEvent } = app.reportClosure('station', {
        stationId: f.station, at: at(f.at), kind: f.kind,
        unaffectedOrderRefs: f.unaffectedOrderRefs
      });
      closureEvent.id = eventId;
      void continuations;
    }
  }

  // O3：志愿者代取后学生确认交接，形成有效核销。
  const o3 = desk.get('O3');
  if (o3.pickupAt) {
    const order = day.orders.get('O3');
    app.redeem('station', o3.station, {
      orderId: 'O3', pass: order.pass, by: handoffs.get('D17').delegate, at: at(o3.pickupAt)
    });
    app.confirmHandover('worker', {
      delegationId: order.delegationId, at: at(handoffs.get('D17').deliveryConfirmedAt)
    });
  }

  // 志愿交接档案中的确认状态与领域状态对齐。
  for (const [id, f] of handoffs) {
    const delegation = day.delegations.get(id);
    if (f.deliveryConfirmedAt && delegation && !delegation.deliveryConfirmedAt) {
      delegation.deliveryConfirmedAt = at(f.deliveryConfirmedAt);
      delegation.status = 'confirmed';
    }
  }
  return { dayId, app };
}

export async function buildSeededApp(archiveFile, options = {}) {
  const app = new App(options);
  const { dayId } = await seedFromArchive(archiveFile, app);
  app.fixedDayId = dayId;
  return { app, dayId };
}
