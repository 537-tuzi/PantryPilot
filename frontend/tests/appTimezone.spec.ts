import { afterEach, expect, it, vi } from 'vitest'

/**
 * 应用时区必须与后端 APP_TIMEZONE 一致（ADR-0001）。
 *
 * 服务端按 APP_TIMEZONE 算 item.status，前端按自己的时区算「剩余天数」——
 * 两者不一致时，服务端说「正常」而前端说「临期」，直接矛盾。
 * 所以前端时区不能写死，要能用 VITE_APP_TIMEZONE 跟着部署配置走。
 */

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

it('默认用 Asia/Shanghai 格式化时间戳', async () => {
  vi.resetModules()
  const { formatAppDateTime } = await import('@/utils/appToday')
  // 2026-12-06T20:00:00Z → 上海 12-07 04:00
  expect(formatAppDateTime('2026-12-06T20:00:00Z')).toBe('2026-12-07 04:00')
})

it('VITE_APP_TIMEZONE 可以覆盖时区（与后端 APP_TIMEZONE 对齐用）', async () => {
  vi.stubEnv('VITE_APP_TIMEZONE', 'UTC')
  vi.resetModules()
  const { formatAppDateTime } = await import('@/utils/appToday')
  // 同一个时刻按 UTC 解释 → 与上海差 8 小时（跨了一天）
  expect(formatAppDateTime('2026-12-06T20:00:00Z')).toBe('2026-12-06 20:00')
})

it('VITE_APP_TIMEZONE 为空白或非法时区时不抛错并安全回退 Asia/Shanghai', async () => {
  for (const badTz of ['   ', 'Invalid/Timezone']) {
    vi.stubEnv('VITE_APP_TIMEZONE', badTz)
    vi.resetModules()
    const { formatAppDateTime } = await import('@/utils/appToday')
    expect(formatAppDateTime('2026-12-06T20:00:00Z'), badTz).toBe('2026-12-07 04:00')
  }
})
