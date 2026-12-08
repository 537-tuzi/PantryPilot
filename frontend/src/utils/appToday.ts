/**
 * 应用时区今天与纯日期部件运算。ADR-0001。归属：A 组。
 *
 * 时区来自 `VITE_APP_TIMEZONE`，默认 Asia/Shanghai（与后端 APP_TIMEZONE 的默认值一致）。
 * 两者**必须一致**：服务端按 APP_TIMEZONE 算 status，前端按这里的时区算「剩余天数」，
 * 不一致时两者会差一天。改后端配置时要一并重建前端镜像。
 */
const DEFAULT_APP_TIMEZONE = 'Asia/Shanghai'

function resolveAppTimezone(raw: string | undefined): string {
  const candidate = typeof raw === 'string' ? raw.trim() : ''
  if (!candidate) {
    return DEFAULT_APP_TIMEZONE
  }
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: candidate })
    return candidate
  } catch {
    return DEFAULT_APP_TIMEZONE
  }
}

const APP_TIMEZONE = resolveAppTimezone(import.meta.env.VITE_APP_TIMEZONE)

/** 应用时区的今天（YYYY-MM-DD），非浏览器本地。 */
export function appToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

/** 纯日期部件差值（天），避免负时区浏览器 off-by-one。 */
export function daysUntilDatePart(target: string, today: string): number {
  const [ty, tm, td] = target.split('-').map(Number)
  const [by, bm, bd] = today.split('-').map(Number)
  const start = Date.UTC(by, bm - 1, bd)
  const end = Date.UTC(ty, tm - 1, td)
  return Math.round((end - start) / 86400000)
}

/** 剩余天数文案（Home/Expiry 共用，避免复制漂移）。today 为空时抑制文案。 */
export function expiryDayLabel(expiryDate: string | null | undefined, today: string): string {
  if (!expiryDate) {
    return '未设置到期日'
  }
  if (!today) {
    return ''
  }
  const d = daysUntilDatePart(expiryDate, today)
  if (d < 0) {
    return `已过期 ${-d} 天`
  }
  return d === 0 ? '今天到期' : `${d} 天后到期`
}

const APP_DATETIME_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** 将 ISO8601 时间戳按应用时区（Asia/Shanghai）格式化为 YYYY-MM-DD HH:mm。 */
export function formatAppDateTime(iso: string | null | undefined): string {
  if (!iso || !iso.trim()) {
    return ''
  }
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) {
    return iso
  }
  const parts = APP_DATETIME_FORMATTER.formatToParts(parsed)
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`
}