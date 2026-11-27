import { fail, notFound } from './errors.mjs';

const GRANTS = new Set(['campus-basic', 'campus-emergency']);
const MODES = new Set(['automatic', 'ask']);

function assertStrings(list, label) {
  if (!Array.isArray(list) || list.some((x) => typeof x !== 'string')) {
    fail('BAD_INPUT', `${label} 必须是字符串数组`);
  }
}

// 困难补贴资格只由学校确认：写入入口仅对 school 角色开放。
export function registerProfile(store, dayId, input) {
  const day = store.day(dayId);
  const { studentId, grant, diet = [], zones, substitution } = input;
  if (!studentId) fail('BAD_INPUT', '缺少 studentId');
  if (!GRANTS.has(grant)) fail('BAD_INPUT', `未知补贴类别 ${grant}`);
  assertStrings(diet, 'diet');
  assertStrings(zones, 'zones');
  if (!zones.length) fail('BAD_INPUT', '取餐范围不能为空');
  if (!MODES.has(substitution)) fail('BAD_INPUT', 'substitution 仅支持 automatic 或 ask');
  if (day.profiles.has(studentId)) fail('CONFLICT', `学生 ${studentId} 当日档案已存在`, 409);
  const profile = {
    id: studentId,
    grant,
    diet: [...new Set(diet)],
    zones: [...new Set(zones)],
    substitution,
    registeredAt: input.at
  };
  day.profiles.set(studentId, profile);
  return profile;
}

export function getProfile(day, studentId) {
  const profile = day.profiles.get(studentId);
  if (!profile) notFound('学生档案', studentId);
  return profile;
}
