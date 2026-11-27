import { createServer } from 'node:http';
import { App, ROLE_TOKENS } from '../domain/app.mjs';
import { DomainError } from '../domain/errors.mjs';

const JSON_TYPE = 'application/json; charset=utf-8';

function send(res, status, body) {
  res.writeHead(status, { 'content-type': JSON_TYPE });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) reject(new DomainError('BAD_INPUT', '请求体过大', 413));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new DomainError('BAD_INPUT', '请求体不是合法 JSON', 400));
      }
    });
    req.on('error', reject);
  });
}

function authenticate(req) {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  const role = token && ROLE_TOKENS[token];
  if (!role) throw new DomainError('UNAUTHORIZED', '缺少或无法识别的角色令牌', 401);
  return role;
}

// 路由表：[方法, 路径正则, 处理器]。处理器只做参数提取，规则全在 App/领域层。
export function createAppServer(app) {
  const routes = [
    ['POST', /^\/api\/profiles$/, (role, body) => app.registerProfile(role, body)],
    ['POST', /^\/api\/stations$/, (role, body) => app.declareStation(role, body)],
    ['GET', /^\/api\/stations\/([\w-]+)$/, (role, body, params) => app.stationView(role, params[0])],
    ['POST', /^\/api\/stations\/([\w-]+)\/prep$/, (role, body, params) =>
      app.markPreparation(role, params[0], body)],
    ['POST', /^\/api\/stations\/([\w-]+)\/closure$/, (role, body, params) =>
      app.reportClosure(role, { ...body, stationId: params[0] })],
    ['POST', /^\/api\/stations\/([\w-]+)\/redeem$/, (role, body, params) =>
      app.redeem(role, params[0], body)],
    ['POST', /^\/api\/stations\/([\w-]+)\/offline-credentials$/, (role, body, params) =>
      app.issueOfflineCredential(role, { ...body, stationId: params[0] })],
    ['POST', /^\/api\/stations\/([\w-]+)\/offline-delivery$/, (role, body) =>
      app.reportOfflineDelivery(role, body)],
    ['POST', /^\/api\/stations\/([\w-]+)\/prep-claims$/, (role, body, params) =>
      app.submitPrepClaim(role, params[0], body)],
    ['POST', /^\/api\/orders$/, (role, body) => app.placeOrder(role, body)],
    ['POST', /^\/api\/delegations$/, (role, body) => app.createDelegation(role, body)],
    ['POST', /^\/api\/continuations$/, (role, body) => app.requestReplacement(role, body)],
    ['POST', /^\/api\/continuations\/([\w-]+)\/confirm$/, (role, body, params) =>
      app.confirmReplacement(role, { ...body, continuationId: params[0] })],
    ['GET', /^\/api\/students\/([\w-]+)$/, (role, body, params) => app.studentView(role, params[0])],
    ['GET', /^\/api\/delegates\/([\w-]+)$/, (role, body, params) => app.delegateView(role, params[0])],
    ['POST', /^\/api\/handovers\/confirm$/, (role, body) => app.confirmHandover(role, body)],
    ['POST', /^\/api\/returns$/, (role, body) => app.recordReturn(role, body)],
    ['POST', /^\/api\/redispatches$/, (role, body) => app.recordRedispatch(role, body)],
    ['GET', /^\/api\/worker$/, (role) => app.workerView(role)],
    ['POST', /^\/api\/worker\/verify-not-consumed$/, (role, body) => app.verifyNotConsumed(role, body)],
    ['POST', /^\/api\/worker\/verify-consumed$/, (role, body) => app.verifyConsumed(role, body)],
    ['POST', /^\/api\/prep-claims\/([\w-]+)\/review$/, (role, body, params) =>
      app.reviewPrepClaim(role, { ...body, claimId: params[0] })],
    ['POST', /^\/api\/extra-fees$/, (role, body) => app.approveExtraFee(role, body)],
    ['POST', /^\/api\/withdrawals$/, (role, body) => app.withdrawRedemption(role, body)],
    ['POST', /^\/api\/settlements\/([\w-]+)$/, (role, body, params) =>
      app.settleStation(role, { ...body, stationId: params[0] })],
    ['GET', /^\/api\/school-report$/, (role) => app.schoolReport(role)]
  ];

  return createServer(async (req, res) => {
    try {
      if (req.url === '/health') return send(res, 200, { ok: true, dayId: app.dayId });
      const role = authenticate(req);
      const url = new URL(req.url, 'http://localhost');
      if (!url.pathname.startsWith('/api/')) throw new DomainError('NOT_FOUND', '未知路径', 404);
      const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
      for (const [method, pattern, handler] of routes) {
        if (method !== req.method) continue;
        const match = pattern.exec(url.pathname);
        if (!match) continue;
        const result = await handler(role, body, match.slice(1));
        return send(res, 200, { ok: true, data: result ?? null });
      }
      throw new DomainError('NOT_FOUND', '未知接口', 404);
    } catch (error) {
      if (error instanceof DomainError) {
        return send(res, error.status, { ok: false, error: { code: error.code, message: error.message, details: error.details } });
      }
      return send(res, 500, { ok: false, error: { code: 'INTERNAL', message: error.message } });
    }
  });
}

export { App };
