export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
    public extra: Record<string, unknown> = {},
    public headers: Record<string, string> = {},
  ) {
    super(message ?? code);
  }
}
export const badRequest = (code: string, msg?: string, extra?: Record<string, unknown>) => new HttpError(400, code, msg, extra);
export const unauthorized = (msg = 'authentication required') => new HttpError(401, 'unauthorized', msg);
export const forbidden = (msg = 'forbidden') => new HttpError(403, 'forbidden', msg);
export const notFound = (what = 'resource') => new HttpError(404, 'not_found', `${what} not found`);
export const conflict = (code: string, msg?: string) => new HttpError(409, code, msg);
