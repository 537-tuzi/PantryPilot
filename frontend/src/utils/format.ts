/** 展示层格式化工具。归属：A 组。 */
import { daysUntilDatePart } from '@/utils/appToday'

/** 数量与单位必须同时展示（文档/03 §4）。 */
export function formatQuantity(quantity?: string | number | null, unit?: string | null): string {
  if (quantity === undefined || quantity === null || quantity === '') {
    return unit ?? ''
  }
  return unit ? `${quantity}${unit}` : String(quantity)
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function toUtcMidnightMs(value: string | Date): number {
  if (typeof value === 'string') {
    const match = ISO_DATE_RE.exec(value.trim())
    if (match) {
      return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    }
  }
  const parsed = value instanceof Date ? value : new Date(value)
  return Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate())
}

/** 距离今天的天数（按自然日计算）。 */
export function daysUntil(target: string | Date, today: string | Date): number {
  const start = toUtcMidnightMs(today)
  const end = toUtcMidnightMs(target)
  return Math.round((end - start) / 86400000)
}

/** 临期状态。规则见 文档/02 §7：到期日早于今天为过期；今天至今天+3 天（含）为临期。 */
export function expiryStatus(
  expiryDate: string | null | undefined,
  today: string,
  thresholdDays = 3,
): { status: 'normal' | 'expiring' | 'expired'; label: string; daysLeft: number | null } {
  if (!expiryDate) {
    return { status: 'normal', label: '未设置到期日', daysLeft: null }
  }
  const daysLeft = daysUntil(expiryDate, today)
  if (daysLeft < 0) {
    return { status: 'expired', label: `已过期 ${Math.abs(daysLeft)} 天`, daysLeft }
  }
  if (daysLeft === 0) {
    return { status: 'expiring', label: '今天到期', daysLeft }
  }
  if (daysLeft <= thresholdDays) {
    return { status: 'expiring', label: `${daysLeft} 天后到期`, daysLeft }
  }
  return { status: 'normal', label: `${daysLeft} 天后到期`, daysLeft }
}
