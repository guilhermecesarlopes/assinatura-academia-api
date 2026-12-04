import type { ApiError } from '@assinatura-academia/contracts';
import type { ErrorHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { errorFields, log } from '../services/log';

const CODES: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  402: 'payment_required',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  422: 'unprocessable',
  429: 'rate_limited',
};

// Erro com código próprio (ex.: recusa de check-in), além do código derivado do status.
export class ApiFailure extends Error {
  constructor(
    readonly status: 409 | 422 | 502 | 503,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

// Nunca devolve stack trace nem detalhes internos ao cliente.
export const errorHandler: ErrorHandler = (err, c) => {
  if (err instanceof ApiFailure) {
    const body: ApiError = { error: { code: err.code, message: err.message } };
    return c.json(body, err.status);
  }
  if (err instanceof HTTPException) {
    const body: ApiError = {
      error: { code: CODES[err.status] ?? 'http_error', message: err.message },
    };
    return c.json(body, err.status);
  }
  const requestId = c.get('requestId');
  log('error', 'http.error', { requestId, route: c.req.routePath, ...errorFields(err) });
  const body: ApiError = {
    error: { code: 'internal_error', message: 'Erro interno', ...(requestId ? { requestId } : {}) },
  };
  return c.json(body, 500);
};
