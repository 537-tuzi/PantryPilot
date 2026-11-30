/** UUID 校验与生成工具。归属：A 组。 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** 校验通用 UUID 格式（任意版本，严格无前后空白，对齐后端 Python uuid.UUID）。 */
export function isValidUuid(value: string | null | undefined): boolean {
  if (!value) {
    return false
  }
  return UUID_RE.test(value)
}

/** 生成小写 RFC-4122 UUIDv4（非 HTTPS 环境下退回 crypto.getRandomValues）。 */
export function generateUuidV4(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') {
    return c.randomUUID().toLowerCase()
  }
  if (c && typeof c.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    c.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  throw new Error('Web Crypto API is unavailable for UUID generation')
}
