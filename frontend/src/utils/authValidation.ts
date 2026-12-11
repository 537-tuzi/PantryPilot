/** 认证表单共用邮箱正则与 el-form 校验器（与后端 EmailStr + trim 对齐）。归属：A 组。 */

const TRIMMED_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** 校验去除首尾空格后的邮箱格式。 */
export function isValidTrimmedEmail(raw: string): boolean {
  return TRIMMED_EMAIL_RE.test(raw.trim())
}

/** Element Plus 表单邮箱校验器：先 trim 再校验，避免合法邮箱带首尾空格时误报红。 */
export function validateTrimmedEmail(
  _rule: unknown,
  value: unknown,
  callback: (error?: Error) => void,
): void {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed) {
    callback()
    return
  }
  callback(TRIMMED_EMAIL_RE.test(trimmed) ? undefined : new Error('邮箱格式不正确'))
}
