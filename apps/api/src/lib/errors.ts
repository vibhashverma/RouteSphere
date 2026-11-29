export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}
export const badRequest = (m: string, d?: unknown) => new HttpError(400, 'BAD_REQUEST', m, d);
export const unauthorized = (m = 'Authentication required') => new HttpError(401, 'UNAUTHORIZED', m);
export const forbidden = (m = 'You do not have permission to perform this action') => new HttpError(403, 'FORBIDDEN', m);
export const notFound = (m = 'Resource not found') => new HttpError(404, 'NOT_FOUND', m);
export const conflict = (m: string, code = 'CONFLICT', d?: unknown) => new HttpError(409, code, m, d);
export const unprocessable = (m: string, code = 'UNPROCESSABLE', d?: unknown) => new HttpError(422, code, m, d);
