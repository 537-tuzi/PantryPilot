import { describe, expect, it } from 'vitest'

import { cents2ToString, isValidBudgetString, parseCents2 } from '@/utils/decimal'

/**
 * 预算 Decimal 的回归用例。
 *
 * 规范（开发规范 §契约总则 + 前端详设 §3）：
 * 「Decimal → JSON 字符串；**提交也用字符串，绝不 parseFloat 往返**」。
 * 预算是 Numeric(10,2) → 2 位小数、8 位整数。
 *
 * 这条规则的意义不只是形式：中间的浮点往返会引入精度漂移，
 * 更糟的是 **`Number(非法串)` 得到 NaN → 被 `|| 0` 悄悄当成 0**，
 * 下一次保存就把用户的预算抹掉了。整数分解析对非法输入一律返回 null。
 */

describe('parseCents2', () => {
  it('把预算字符串解析成整数分（精确，不经浮点小数）', () => {
    expect(parseCents2('50.00')).toBe(5000)
    expect(parseCents2('50')).toBe(5000)
    expect(parseCents2('0')).toBe(0)
    expect(parseCents2('0.00')).toBe(0)
    expect(parseCents2('12.3')).toBe(1230)
    expect(parseCents2('0.99')).toBe(99)
  })

  it('边界值 Numeric(10,2)：8 位整数 + 2 位小数', () => {
    expect(parseCents2('99999999.99')).toBe(9999999999)
    expect(parseCents2('0.01')).toBe(1)
  })

  it('非法输入返回 null —— 绝不静默当成 0', () => {
    for (const bad of ['', '   ', 'abc', '1.001', '1e-7', '-0.01', '100000000', '1.2.3', '.5', '5.']) {
      expect(parseCents2(bad), bad).toBeNull()
    }
  })

  it('非字符串输入返回 null（不抛错）', () => {
    expect(parseCents2(undefined)).toBeNull()
    expect(parseCents2(null)).toBeNull()
    expect(parseCents2(120.5 as unknown as string)).toBeNull()
  })
})

describe('cents2ToString', () => {
  it('固定 2 位小数', () => {
    expect(cents2ToString(5000)).toBe('50.00')
    expect(cents2ToString(0)).toBe('0.00')
    expect(cents2ToString(1230)).toBe('12.30')
    expect(cents2ToString(99)).toBe('0.99')
    expect(cents2ToString(1)).toBe('0.01')
  })

  it('边界值往返不失真', () => {
    expect(cents2ToString(9999999999)).toBe('99999999.99')
  })
})

describe('预算字符串往返', () => {
  it('合法值 → 整数分 → 字符串，得到规整的 2 位小数', () => {
    const cases: [string, string][] = [
      ['50.00', '50.00'],
      ['50', '50.00'],
      ['0', '0.00'],
      ['0.1', '0.10'],
      ['12.3', '12.30'],
      ['99999999.99', '99999999.99'],
    ]
    for (const [input, expected] of cases) {
      const cents = parseCents2(input)
      expect(cents, input).not.toBeNull()
      expect(cents2ToString(cents as number), input).toBe(expected)
    }
  })
})

describe('isValidBudgetString', () => {
  it('接受 0~8 位整数 + 0~2 位小数', () => {
    expect(isValidBudgetString('0')).toBe(true)
    expect(isValidBudgetString('50.00')).toBe(true)
    expect(isValidBudgetString('99999999.99')).toBe(true)
  })

  it('拒绝超限与非数字', () => {
    expect(isValidBudgetString('100000000')).toBe(false)
    expect(isValidBudgetString('1.001')).toBe(false)
    expect(isValidBudgetString('-1')).toBe(false)
    expect(isValidBudgetString('abc')).toBe(false)
    expect(isValidBudgetString('')).toBe(false)
  })

  it('非字符串输入判非法而不抛错', () => {
    expect(isValidBudgetString(undefined)).toBe(false)
    expect(isValidBudgetString(null)).toBe(false)
    expect(isValidBudgetString(1 as unknown as string)).toBe(false)
  })
})
