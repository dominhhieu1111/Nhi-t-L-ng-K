// Lỗi API thống nhất: { error: { code, message } }

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const badRequest = (code, message) => new ApiError(400, code, message);
export const unauthorized = (code, message) => new ApiError(401, code, message);
export const unprocessable = (code, message) => new ApiError(422, code, message);

export function sendError(res, status, code, message) {
  res.status(status).json({ error: { code, message } });
}
