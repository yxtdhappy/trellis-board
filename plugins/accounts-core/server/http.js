export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.extra = extra
  }
}

export function respond(status, body) {
  return { status, headers: { 'content-type': 'application/json; charset=utf-8' }, body }
}

export function toHttpError(error) {
  if (error instanceof HttpError) {
    return respond(error.status, {
      error: error.message,
      ...error.extra,
      code: error.code ?? null,
    })
  }
  const code = error?.code
  const byCode = { '-32602': 400, 1003: 504, 1004: 404, 1005: 429 }
  const status = byCode[code] ?? 502
  return respond(status, {
    error: error?.message || '账号操作失败',
    code: Number.isInteger(code) ? code : null,
  })
}

export function guard(handler) {
  return async (request) => {
    try {
      return await handler(request)
    } catch (error) {
      return toHttpError(error)
    }
  }
}
