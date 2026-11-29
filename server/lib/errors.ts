/** An error whose message is safe to show a person. Anything else becomes a generic 500. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly field?: string,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, field?: string, code = 'invalid') =>
  new HttpError(400, code, message, field);
export const unauthorized = (message = 'Sign in to continue.') =>
  new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'Your role cannot do that.') =>
  new HttpError(403, 'forbidden', message);
export const notFound = (message = 'We could not find that.') =>
  new HttpError(404, 'not_found', message);
export const conflict = (message: string, code = 'conflict') => new HttpError(409, code, message);
export const unprocessable = (message: string, field?: string, code = 'unprocessable') =>
  new HttpError(422, code, message, field);
export const tooMany = (message: string, retryAfterSeconds: number) =>
  Object.assign(new HttpError(429, 'rate_limited', message), { retryAfterSeconds });
