// 纯内存仓储：所有状态集中在一个普通对象里，按业务日期隔离，
// 下一天用新的 dayId 开新账本，旧日期只读结算。
export class Store {
  constructor() {
    this.days = new Map();
    this.counter = new Map();
  }

  day(dayId) {
    let day = this.days.get(dayId);
    if (!day) {
      day = {
        dayId,
        profiles: new Map(), // 学生档案：资格只由学校写入
        stations: new Map(), // 餐点时段/菜品/忌口能力/余量
        orders: new Map(),
        continuations: new Map(),
        delegations: new Map(),
        events: [], // 餐点台记录（停供、离线发餐、归还等）
        offlineCredentials: new Map(),
        claims: new Map(), // 备餐补偿申报
        extraFees: [], // 社工核准的接续额外费用
        alerts: [], // 不确定状态/待社工处理事项
        subsidies: new Map(), // 学生当日补贴账本
        settlements: new Map() // 餐点结算结果
      };
      this.days.set(dayId, day);
    }
    return day;
  }

  // 种子导入保留档案原编号（O1/O2/O3），新业务编号从已有数字编号之后继续，避免撞号。
  nextId(dayId, prefix) {
    const key = `${dayId}:${prefix}`;
    let n = this.counter.get(key) ?? 0;
    const day = this.days.get(dayId);
    do {
      n += 1;
    } while (day && this.#exists(day, prefix, n));
    this.counter.set(key, n);
    return `${prefix}${n}`;
  }

  // 编号在哪些集合中可能落地。
  #exists(day, prefix, n) {
    const id = `${prefix}${n}`;
    return day.orders.has(id) || day.continuations.has(id) ||
      day.delegations.has(id) || day.claims.has(id) ||
      day.offlineCredentials.has(id) ||
      day.events.some((e) => e.id === id) ||
      day.alerts.some((a) => a.id === id);
  }
}

export function assertSameDay(dayId, at) {
  if (!at || at.slice(0, 10) !== dayId) {
    throw new Error(`时间 ${at} 不属于业务日期 ${dayId}`);
  }
}
