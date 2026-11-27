import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import { fail } from './errors.mjs';

// 离线凭据：餐点断网时无法向后台核验，凭 HMAC 签名与有效期离线发餐，
// 恢复联网后补传交付记录，后台再验签并登记凭据已使用。
const b64url = (input) => Buffer.from(input).toString('base64url');

export function randomPin() {
  return `pin-${randomBytes(3).toString('hex')}`;
}

export function randomTokenId() {
  return `tok-${randomBytes(6).toString('hex')}`;
}

export function signOfflineCredential(secret, payload) {
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyOfflineCredential(secret, token) {
  const dot = token?.indexOf('.');
  if (!dot || dot < 1) fail('BAD_CREDENTIAL', '离线凭据格式不正确', 401);
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    fail('BAD_CREDENTIAL', '离线凭据签名无效', 401);
  }
  try {
    return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    fail('BAD_CREDENTIAL', '离线凭据内容无法解析', 401);
  }
}
