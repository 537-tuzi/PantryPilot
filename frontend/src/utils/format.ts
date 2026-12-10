/** 展示层格式化工具。归属：A 组。 */
import { daysUntilDatePart } from '@/utils/appToday'

/** 数量与单位必须同时展示（文档/03 §4）。 */
export function formatQuantity(quantity?: string | number | null, unit?: string | null): string {
  if (quantity === undefined || quantity === null || quantity === '') {
    return unit ?? ''
  }
  return unit ? `${quantity}${unit}` : String(quantity)
}

/**
 * 距离今天的天数（按自然日计算）。
 *
 * 只接受**日历日期字符串**（"YYYY-MM-DD"），委托给 `appToday.daysUntilDatePart`
 * —— 纯日期部件差值，与浏览器时区无关。
 *
 * ⚠️ 刻意**不接受 `Date` 对象**：Date 的「日历日」取决于时区，
 * 而 `new Date()` 又是浏览器本地时钟 —— 正是 ADR-0001 禁止的形态
 * （`getFullYear()/getMonth()/getDate()` 在负时区会退到前一天）。
 * 「今天」应当由 `appToday()`（应用时区 Asia/Shanghai）给出。
 *
 * 本文件当前只被 `tests/format.spec.ts` 引用；活跃代码请直接用
 * `appToday.ts` 的 `daysUntilDatePart` / `expiryDayLabel`。
 */
export function daysUntil(target: string, today: string): number {
  return daysUntilDatePart(target, today)
}

/**
 * @deprecated 临期状态**必须用服务端返回的 `status`**，前端不重算（开发规范 §5.3）。
 *
 * 这个函数是客户端重算过期/临期的完整实现，而且把窗口 3 **硬编码在客户端**：
 * 服务端的窗口常量在 `backend/app/domain/expiry.py`（`EXPIRING_WINDOW_DAYS`），
 * 两边一旦漂移就会出现「服务端说正常、前端说临期」。
 *
 * 它目前**没有任何生产调用方**（只有 tests/format.spec.ts 在用），保留它只是为了让
 * 既有测试继续绿。**请不要在业务代码里复用它** —— 需要状态就用 `item.status`，
 * 需要剩余天数用 `appToday.expiryDayLabel(expiryDate, appToday())`。
 */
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
