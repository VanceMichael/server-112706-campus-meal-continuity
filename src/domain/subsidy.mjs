import { fail } from './errors.mjs';

// 补贴账本状态机。
// available -> used（正常核销）
// available -> blocked（旧交付可能已发生的不确定状态，不得再向第二家承诺补贴）
// blocked   -> used（核实本人未享用后，接续餐获得资金归属）
// blocked   -> restored（核实本人已享用，接续释放，资格恢复但当日一般不再下第二单）
// used      -> withdrawn（重复申报撤回，随结算处理）
// 每日每人至多一笔有效补贴核销，由 ensureSubsidy 与本状态机共同保证。
export const SUBSIDY = Object.freeze({
  AVAILABLE: 'available',
  BLOCKED: 'blocked',
  USED: 'used',
  RESTORED: 'restored',
  WITHDRAWN: 'withdrawn'
});

export const TRANSITIONS = Object.freeze({
  use: [SUBSIDY.AVAILABLE, SUBSIDY.RESTORED],
  block: [SUBSIDY.USED],
  confirmReplacement: [SUBSIDY.BLOCKED],
  restore: [SUBSIDY.BLOCKED],
  release: [SUBSIDY.USED],
  verifyNotConsumed: [SUBSIDY.BLOCKED],
  verifyConsumed: [SUBSIDY.BLOCKED],
  withdraw: [SUBSIDY.USED]
});

export function ensureSubsidy(day, profile) {
  let ledger = day.subsidies.get(profile.id);
  if (!ledger) {
    ledger = {
      student: profile.id,
      grant: profile.grant,
      status: SUBSIDY.AVAILABLE,
      effectiveOrder: null,
      history: []
    };
    day.subsidies.set(profile.id, ledger);
  }
  return ledger;
}

export function moveSubsidy(ledger, action, to, at, note, refs = {}) {
  const allowed = TRANSITIONS[action];
  if (!allowed?.includes(ledger.status)) {
    fail(
      'SUBSIDY_STATE',
      `补贴当前状态 ${ledger.status} 不允许 ${action}`,
      409,
      { student: ledger.student, ...refs }
    );
  }
  ledger.history.push({ from: ledger.status, to, at, note, ...refs });
  ledger.status = to;
}
