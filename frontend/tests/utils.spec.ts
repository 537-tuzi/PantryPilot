import { expect, it, vi } from 'vitest'
import { canonicalDecimal3, compareDecimal, isPositiveDecimal3, isValidDecimal, isZeroDecimal3, subtractDecimal, sumDecimals, toMilliunits } from '@/utils/decimal'
import { formatQuantityDisplay } from '@/utils/formatDisplay'
import { daysUntilDatePart, formatAppDateTime } from '@/utils/appToday'
import { mapErrorMessage } from '@/utils/errorMap'
import { generateUuidV4, isValidUuid } from '@/utils/uuid'

it('compareDecimal 0.100 等于 0.1', () => {
  expect(compareDecimal('0.100', '0.1')).toBe(0)
})

it('compareDecimal 区分大小，非法输入返回 NaN 而非误判相等', () => {
  expect(compareDecimal('1.5', '1.500')).toBe(0)
  expect(compareDecimal('2', '1.999')).toBe(1)
  expect(compareDecimal('0.1', '0.2')).toBe(-1)
  expect(Number.isNaN(compareDecimal('abc', '999'))).toBe(true)
  expect(Number.isNaN(toMilliunits('not-a-num'))).toBe(true)
})

it('toMilliunits 1.5 -> 1500', () => {
  expect(toMilliunits('1.5')).toBe(1500)
  expect(toMilliunits('0.001')).toBe(1)
  expect(toMilliunits('999999999.999')).toBe(999999999999)
})

it('isValidDecimal 拒绝 4 位小数', () => {
  expect(isValidDecimal('1.2345', 3, 9)).toBe(false)
  expect(isValidDecimal('1.234', 3, 9)).toBe(true)
  expect(isValidDecimal('0', 3, 9)).toBe(true)
  expect(isValidDecimal('-1', 3, 9)).toBe(false)
  expect(isValidDecimal('1234567890', 3, 9)).toBe(false)
})

it('isPositiveDecimal3 与 isZeroDecimal3 精确区分正数、零值与畸形字符串', () => {
  expect(isPositiveDecimal3('0.001')).toBe(true)
  expect(isPositiveDecimal3('10')).toBe(true)
  expect(isPositiveDecimal3(' 2.5 ')).toBe(true)
  expect(isPositiveDecimal3('0')).toBe(false)
  expect(isPositiveDecimal3('0.000')).toBe(false)
  expect(isPositiveDecimal3('-1')).toBe(false)
  expect(isPositiveDecimal3('1.2345')).toBe(false)
  expect(isPositiveDecimal3('abc')).toBe(false)
  expect(isPositiveDecimal3('')).toBe(false)
  expect(isPositiveDecimal3(null)).toBe(false)
  expect(isPositiveDecimal3(undefined)).toBe(false)

  expect(isZeroDecimal3('0')).toBe(true)
  expect(isZeroDecimal3('0.000')).toBe(true)
  expect(isZeroDecimal3(' 0.0 ')).toBe(true)
  expect(isZeroDecimal3('0.001')).toBe(false)
  expect(isZeroDecimal3('-0')).toBe(false)
  expect(isZeroDecimal3('abc')).toBe(false)
  expect(isZeroDecimal3(null)).toBe(false)
  expect(isZeroDecimal3(undefined)).toBe(false)
})

it('formatQuantityDisplay 去尾零', () => {
  expect(formatQuantityDisplay('1.500', 'g')).toBe('1.5g')
  expect(formatQuantityDisplay('0.000', '盒')).toBe('0盒')
  expect(formatQuantityDisplay('500', 'g')).toBe('500g')
  expect(formatQuantityDisplay(null, 'g')).toBe('g')
})

it('daysUntilDatePart 纯日期部件', () => {
  expect(daysUntilDatePart('2026-11-17', '2026-11-14')).toBe(3)
  expect(daysUntilDatePart('2026-11-13', '2026-11-14')).toBe(-1)
  expect(daysUntilDatePart('2026-11-14', '2026-11-14')).toBe(0)
})

it('mapErrorMessage STATE_CONFLICT 中文', () => {
  expect(
    mapErrorMessage({ code: 'STATE_CONFLICT', message: 'Inventory item was modified by another request', requestId: 'r' }),
  ).toContain('修改')
})

it('mapErrorMessage NETWORK_ERROR 中文', () => {
  expect(mapErrorMessage({ code: 'NETWORK_ERROR', message: '', requestId: '' })).toContain('网络')
})

it('mapErrorMessage 覆盖 AI 错误码与空消息回退', () => {
  expect(mapErrorMessage({ code: 'METHOD_NOT_ALLOWED', message: '' })).toContain('不受支持')
  expect(mapErrorMessage({ code: 'AI_OUTPUT_INVALID', message: 'bad' })).toContain('不完整')
  expect(mapErrorMessage({ code: 'RATE_LIMITED', message: 'slow' })).toContain('频繁')
  expect(mapErrorMessage({ code: 'AI_PROVIDER_ERROR', message: 'down' })).toContain('不可用')
  expect(mapErrorMessage({ code: 'AI_TIMEOUT', message: 'timeout' })).toContain('较慢')
  expect(mapErrorMessage({ code: 'UNKNOWN_X', message: '   ' })).toBe('操作失败，请稍后重试')
})

it('canonicalDecimal3 / sumDecimals / subtractDecimal 精确处理负零与大数', () => {
  expect(canonicalDecimal3('01.5')).toBe('1.500')
  expect(canonicalDecimal3('-0.0')).toBe('0.000')
  expect(canonicalDecimal3('-0.5')).toBe('-0.500')
  expect(() => canonicalDecimal3('')).toThrow()
  expect(() => canonicalDecimal3('1.2345')).toThrow()
  expect(() => canonicalDecimal3('abc')).toThrow()

  expect(sumDecimals([])).toBe('0.000')
  expect(sumDecimals(['0.1', '0.2', '1.250'])).toBe('1.550')
  expect(sumDecimals(['999999999.999', '999999999.999'])).toBe('1999999999.998')

  expect(subtractDecimal('1.000', '1.500')).toBe('-0.500')
  expect(subtractDecimal('500', '200.25')).toBe('299.750')
  expect(subtractDecimal('0.5', '0.500')).toBe('0.000')
})

it('formatAppDateTime 固定按 Asia/Shanghai 格式化', () => {
  expect(formatAppDateTime('2026-11-30T01:05:00Z')).toBe('2026-11-30 09:05')
  expect(formatAppDateTime('2026-11-29T16:00:00Z')).toBe('2026-11-30 00:00')
  expect(formatAppDateTime(null)).toBe('')
  expect(formatAppDateTime('   ')).toBe('')
  expect(formatAppDateTime('not-a-date')).toBe('not-a-date')
})

it('isValidUuid 严格校验任意合法版本 UUID，generateUuidV4 含降级与不可用抛错', () => {
  expect(isValidUuid('00000000-0000-0000-0000-000000000000')).toBe(true)
  expect(isValidUuid('550E8400-E29B-41D4-A716-446655440000')).toBe(true)
  expect(isValidUuid(' 550e8400-e29b-41d4-a716-446655440000 ')).toBe(false)
  expect(isValidUuid('not-a-uuid')).toBe(false)
  expect(isValidUuid('')).toBe(false)

  const id1 = generateUuidV4()
  expect(isValidUuid(id1)).toBe(true)

  const orig = globalThis.crypto
  vi.stubGlobal('crypto', {
    getRandomValues: (arr: Uint8Array) => {
      arr.fill(0xab)
      return arr
    },
  })
  try {
    const id2 = generateUuidV4()
    expect(id2).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  } finally {
    vi.stubGlobal('crypto', orig)
  }

  vi.stubGlobal('crypto', undefined)
  try {
    expect(() => generateUuidV4()).toThrow()
  } finally {
    vi.stubGlobal('crypto', orig)
  }
})