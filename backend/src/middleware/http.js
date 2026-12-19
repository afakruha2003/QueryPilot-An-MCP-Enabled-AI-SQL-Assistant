import { randomUUID } from 'node:crypto'
import { origin } from '../config/http.js'

import { ApiError } from './api-error.js'
export const route = (work) => (req, res, next) => Promise.resolve(work(req, res, next)).catch(next)

export function protectApi(req, res, next) {
  req.referenceId = randomUUID()
  res.set({
    'X-Request-Id': req.referenceId,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  })
  if (req.get('origin') && req.get('origin') !== origin) {
    return next(new ApiError(403, 'INVALID_ORIGIN', 'Request origin is not allowed.'))
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('origin') !== origin) {
    return next(new ApiError(403, 'INVALID_ORIGIN', 'Request origin is not allowed.'))
  }
  next()
}

export function notFound(_req, _res, next) {
  next(new ApiError(404, 'NOT_FOUND', 'Endpoint not found.'))
}

export function handleError(error, req, res, _next) {
  if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
    error = new ApiError(error.status, 'INVALID_BODY', 'Send a valid JSON body within the size limit.')
  }
  if (!(error instanceof ApiError)) {
    console.error('API request failed', req.referenceId, error.code || error.name)
    error = new ApiError(500, 'INTERNAL_ERROR', 'Something went wrong. Contact support with the reference ID.')
  }
  res.status(error.status).json({
    error: { code: error.code, message: error.message, referenceId: req.referenceId },
  })
}
