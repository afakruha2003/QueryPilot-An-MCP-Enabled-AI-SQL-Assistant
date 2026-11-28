import bcrypt from 'bcryptjs'

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function readUsername(value) {
  const username = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!/^[a-z0-9_.-]{3,64}$/.test(username)) {
    throw new ApiError(400, 'INVALID_USERNAME', 'Use 3–64 letters, digits, dots, underscores, or hyphens.')
  }
  return username
}

export function isRecoveryEmail(value) {
  return value.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value)
}

export function passwordCanBeChecked(value) {
  return typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= 72
}

export async function hashPassword(value) {
  if (!passwordCanBeChecked(value) || [...value].length < 12) {
    throw new ApiError(400, 'INVALID_PASSWORD', 'Use at least 12 characters and at most 72 UTF-8 bytes.')
  }
  return bcrypt.hash(value, 12)
}

export function comparePassword(value, hash) {
  return bcrypt.compare(value, hash)
}
