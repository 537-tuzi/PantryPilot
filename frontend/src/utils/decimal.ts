/** Decimal 字符串工具：整数千分位运算，避免 parseFloat 精度漂移。归属：A 组。 */

const SIGNED_DECIMAL3_RE = /^(-)?(\d+)(?:\.(\d{1,3}))?$/

/** 将 Decimal 字符串转为整数千分位（scale 3）。"1.5" -> 1500；非法字符串返回 NaN。 */
export function toMilliunits(value: string): number {
  if (typeof value !== 'string') {
    return Number.NaN
  }
  const match = SIGNED_DECIMAL3_RE.exec(value.trim())
  if (!match) {
    return Number.NaN
  }
  const [, sign, intPart, decPart = ''] = match
  const padded = (decPart + '000').slice(0, 3)
  const result = Number(intPart) * 1000 + Number(padded)
  if (result === 0) {
    return 0
  }
  return sign ? -result : result
}

/** 比较两个 Decimal 字符串（千分位精度）。返回 -1/0/1；任一输入非法时返回 NaN。 */
export function compareDecimal(a: string, b: string): number {
  const ma = toMilliunits(a)
  const mb = toMilliunits(b)
  if (Number.isNaN(ma) || Number.isNaN(mb)) {
    return Number.NaN
  }
  return ma < mb ? -1 : ma > mb ? 1 : 0
}

/** 校验非负 Decimal 格式：最多 maxInt 整数位 + 最多 scale 小数位。 */
export function isValidDecimal(value: string, scale: number, maxInt: number): boolean {
  const re = new RegExp(`^\\d{1,${maxInt}}(\\.\\d{1,${scale}})?$`)
  return re.test(value)
}

// ── 预算专用：Numeric(10,2)，用**整数分**做中间量 ───────────────────────
// 规范：「Decimal → JSON 字符串；提交也用字符串，绝不 parseFloat 往返」。
// 预算的中间量一律走整数分（≤ 999999999，double 里精确可表示），
// 不用 parseFloat/Number 直接解析十进制串，也不用 toFixed 做浮点格式化。

/** 校验预算格式：最多 8 整数位 + 最多 2 位小数（非负）。非字符串一律判非法（不抛错）。 */
export function isValidBudgetString(value: string | null | undefined): boolean {
  if (typeof value !== 'string') {
    return false
  }
  return isValidDecimal(value.trim(), 2, 8)
}

/** 把预算字符串解析成**整数分**。非法输入返回 null —— 不静默当成 0。 */
export function parseCents2(value: string | null | undefined): number | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  if (!isValidBudgetString(trimmed)) {
    return null
  }
  const [intPart, decPart = ''] = trimmed.split('.')
  const padded = (decPart + '00').slice(0, 2)
  return Number(intPart) * 100 + Number(padded)
}

/** 把整数分格式化成预算字符串（固定 2 位小数，如 5000 → "50.00"）。 */
export function cents2ToString(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(Math.trunc(cents))
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

/** 是否为大于 0 的合法 Decimal(9, 3) 字符串。 */
export function isPositiveDecimal3(value: string | null | undefined): boolean {
  if (typeof value !== 'string') {
    return false
  }
  const trimmed = value.trim()
  return isValidDecimal(trimmed, 3, 9) && compareDecimal(trimmed, '0') > 0
}

/** 是否为合法的零值 Decimal(9, 3) 字符串（如 "0" / "0.000"）。 */
export function isZeroDecimal3(value: string | null | undefined): boolean {
  if (typeof value !== 'string') {
    return false
  }
  const trimmed = value.trim()
  return isValidDecimal(trimmed, 3, 9) && compareDecimal(trimmed, '0') === 0
}

function parseMilliunitsBigInt(value: string): bigint {
  const trimmed = value.trim()
  const match = SIGNED_DECIMAL3_RE.exec(trimmed)
  if (!match) {
    throw new Error(`Invalid decimal(scale<=3) string: ${value}`)
  }
  const [, sign, intPart, decPart = ''] = match
  const padded = (decPart + '000').slice(0, 3)
  const magnitude = BigInt(intPart) * 1000n + BigInt(padded)
  return sign && magnitude !== 0n ? -magnitude : magnitude
}

function formatMilliunitsBigInt(milli: bigint): string {
  if (milli === 0n) {
    return '0.000'
  }
  const negative = milli < 0n
  const abs = negative ? -milli : milli
  const intPart = abs / 1000n
  const decPart = (abs % 1000n).toString().padStart(3, '0')
  return `${negative ? '-' : ''}${intPart.toString()}.${decPart}`
}

/** 规范化为固定 3 位小数串（对齐后端 Decimal quantize 0.001）。非法输入抛错。 */
export function canonicalDecimal3(value: string): string {
  return formatMilliunitsBigInt(parseMilliunitsBigInt(value))
}

/** 精确累加一组最多 3 位小数的 Decimal 字符串（BigInt 千分位，无溢出与精度漂移）。 */
export function sumDecimals(values: readonly string[]): string {
  let total = 0n
  for (const v of values) {
    total += parseMilliunitsBigInt(v)
  }
  return formatMilliunitsBigInt(total)
}

/** 精确相减 a - b，返回固定 3 位小数串（保留负号，如 -0.500）。 */
export function subtractDecimal(a: string, b: string): string {
  return formatMilliunitsBigInt(parseMilliunitsBigInt(a) - parseMilliunitsBigInt(b))
}