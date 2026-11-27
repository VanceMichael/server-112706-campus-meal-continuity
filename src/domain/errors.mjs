// 领域错误：code 供程序判断，status 供 HTTP 层映射，message 供人工排查。
export class DomainError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

export const fail = (code, message, status, details) => {
  throw new DomainError(code, message, status, details);
};

export const notFound = (what, id) =>
  fail('NOT_FOUND', `${what}不存在：${id}`, 404);

export const forbidden = (message) =>
  fail('FORBIDDEN', message, 403);

export const conflict = (message, details) =>
  fail('CONFLICT', message, 409, details);

export const unprocessable = (message, details) =>
  fail('UNPROCESSABLE', message, 422, details);
