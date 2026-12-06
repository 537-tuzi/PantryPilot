import { describe, expect, it, vi } from 'vitest'

import { daysUntil, expiryStatus, formatQuantity } from '@/utils/format'

describe('formatQuantity', () => {
  it('数量与单位同时展示', () => {
    expect(formatQuantity('500', 'g')).toBe('500g')
  })

  it('数量为空时只显示单位', () => {
    expect(formatQuantity(null, 'g')).toBe('g')
  })
})

describe('expiryStatus', () => {
  const today = '2026-11-14'

  it('到期日早于今天为过期', () => {
    expect(expiryStatus('2026-11-13', today).status).toBe('expired')
  })

  it('今天到期为临期且剩余 0 天', () => {
    const result = expiryStatus('2026-11-14', today)
    expect(result.status).toBe('expiring')
    expect(result.daysLeft).toBe(0)
  })

  it('3 天后到期为临期', () => {
    expect(expiryStatus('2026-11-17', today).status).toBe('expiring')
  })

  it('4 天后到期为正常', () => {
    expect(expiryStatus('2026-11-18', today).status).toBe('normal')
  })

  it('未设置到期日时不做判定', () => {
    expect(expiryStatus(null, today).status).toBe('normal')
  })
})

describe('daysUntil', () => {
  it('按自然日计算差值且不受负时区偏移影响', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    try {
      expect(daysUntil('2026-11-18', '2026-11-14')).toBe(4)
      expect(daysUntil('2026-11-18', new Date(2026, 10, 14))).toBe(4)
    } finally {
      vi.stubEnv('TZ', 'Asia/Shanghai')
    }
  })
})

describe('daysUntil 的时区无关性（ADR-0001）', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  // 两个日期字符串同时偏移时差值恰好抵消（所以旧实现没暴雷）；
  // 但混入 Date 对象时旧实现会 off-by-one —— 那正是 ADR-0001 禁止的形态。
  it('在负时区与极端时区下差值都不变', () => {
    for (const tz of ['UTC', 'Asia/Shanghai', 'America/New_York', 'Pacific/Pago_Pago', 'Pacific/Kiritimati']) {
      vi.stubEnv('TZ', tz)
      expect(daysUntil('2026-11-18', '2026-11-14'), `TZ=${tz}`).toBe(4)
      expect(daysUntil('2026-11-13', '2026-11-14'), `TZ=${tz}`).toBe(-1)
      expect(daysUntil('2026-11-14', '2026-11-14'), `TZ=${tz}`).toBe(0)
    }
  })

  it('expiryStatus 在负时区下的过期/临期判定不变', () => {
    for (const tz of ['UTC', 'America/New_York', 'Pacific/Pago_Pago']) {
      vi.stubEnv('TZ', tz)
      expect(expiryStatus('2026-11-13', '2026-11-14').status, `TZ=${tz}`).toBe('expired')
      expect(expiryStatus('2026-11-17', '2026-11-14').status, `TZ=${tz}`).toBe('expiring')
      expect(expiryStatus('2026-11-18', '2026-11-14').status, `TZ=${tz}`).toBe('normal')
    }
  })
})

  it('只按字面日历日相减，不做任何时区换算', () => {
    // 2026-02-28 与 2026-03-01 跨月；2028 是闰年，2028-03-01 减 2028-02-29 = 1 天。
    expect(daysUntil('2026-03-01', '2026-02-28')).toBe(1)
    expect(daysUntil('2028-03-01', '2028-02-29')).toBe(1)
    expect(daysUntil('2026-12-31', '2026-01-01')).toBe(364)
  })
