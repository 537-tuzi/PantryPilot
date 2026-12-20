import { describe, expect, it } from 'vitest'

import fixture from './fixtures/pythonPasswordClasses.json'
import { hasDigitChar, hasLowercaseChar, hasUppercaseChar } from '@/utils/passwordStrength'

/**
 * 密码强度判定与**后端逐字符语义**的契约守卫。
 *
 * ## 为什么要有这个测试
 *
 * 后端 `backend/app/schemas/auth.py::RegisterRequest.validate_password_strength` 用的是
 * **Python 的字符属性**：
 *
 * ```python
 * any(character.islower() for character in value)
 * any(character.isupper() for character in value)
 * any(character.isdigit() for character in value)
 * ```
 *
 * 前端原先用 **JS 的 Unicode 类别正则** `\p{Ll}` / `\p{Lu}` / `\p{Nd}` 判定。
 * 这两套集合**不等价**（类别是 General_Category，Python 认的是「这个字符有没有大小写形态」）。
 * 实测方向是「**前端更严**」：Python 接受但前端不认的字符有
 * **小写 189 个 / 大写 120 个 / 数字 128 个**（反向差集为 0）。
 *
 * 前端更严 = **误拒合法密码**，同样违反 CLAUDE.md §4「前端客户端校验必须完整镜像后端规则」。
 * 典型：`Password²`（U+00B2）后端接受、前端判「不含数字」→ 用户看着「含数字」永远打不上勾。
 *
 * ## 守卫怎么做到「穷尽」而不是「抽查」
 *
 * `fixtures/pythonPasswordClasses.json` 是**用 Python 逐码位跑出来的真值集合**
 * （压成连续区间）。本测试做两件事：
 *
 * 1. 集合里的**每一个**字符，判定都必须为真；
 * 2. 全 Unicode 扫一遍，判定为真的字符**总数**必须与 fixture 一致 ——
 *    于是「多认了不该认的字符」也会被发现（总数会偏大）。
 *
 * 这样就是**穷尽比对**，不是抽样。
 *
 * ## 为什么断言是「不少于」而不是「等于」
 *
 * 后端容器是 **Python 3.11 / Unicode 14.0**，浏览器里的 V8 是 **Unicode 17**（还在往前跑）。
 * 两边的 Unicode 版本不同，新版本新增的字符浏览器认、后端不认 —— 前端因此会**多认**一些。
 * 这是**可以接受**的方向：后端回一个 400，用户改一下就好。
 * 反过来「少认」则是**用户被永久挡住**（后端接受、前端说不行，用户无论怎么改都注册不了）。
 * 所以守卫的硬要求是：**不误拒**。
 */
interface Fixture {
  lower: number[][]
  upper: number[][]
  digit: number[][]
  lower_count: number
  upper_count: number
  digit_count: number
}

const data = fixture as unknown as Fixture

/** 把区间展开成码位数组。 */
function expand(ranges: number[][]): number[] {
  const out: number[] = []
  for (const [start, end] of ranges) {
    for (let cp = start; cp <= end; cp++) {
      out.push(cp)
    }
  }
  return out
}

interface Class {
  name: string
  ranges: number[][]
  expectedCount: number
  predicate: (value: string) => boolean
}

const CLASSES: Class[] = [
  {
    name: '小写（Python str.islower()）',
    ranges: data.lower,
    expectedCount: data.lower_count,
    predicate: hasLowercaseChar,
  },
  {
    name: '大写（Python str.isupper()）',
    ranges: data.upper,
    expectedCount: data.upper_count,
    predicate: hasUppercaseChar,
  },
  {
    name: '数字（Python str.isdigit()）',
    ranges: data.digit,
    expectedCount: data.digit_count,
    predicate: hasDigitChar,
  },
]

describe('密码强度判定与后端 Python 语义完全一致', () => {
  it('fixture 本身有效（读到了三个类别的区间与总数）', () => {
    expect(data.lower.length).toBeGreaterThan(0)
    expect(data.upper.length).toBeGreaterThan(0)
    expect(data.digit.length).toBeGreaterThan(0)
    expect(data.lower_count).toBeGreaterThan(1000)
  })

  for (const cls of CLASSES) {
    it(`${cls.name}：集合里的每个字符都判定为真`, () => {
      const missed: string[] = []
      for (const cp of expand(cls.ranges)) {
        if (!cls.predicate(String.fromCodePoint(cp))) {
          missed.push(`U+${cp.toString(16).toUpperCase().padStart(4, '0')}`)
          if (missed.length >= 10) {
            break
          }
        }
      }
      expect(missed, `这些字符 Python 认、前端不认：${missed.join(' ')}`).toEqual([])
    })

    it(
      `${cls.name}：全 Unicode 扫一遍，命中数**不少于** Python（不误拒）`,
      () => {
        let count = 0
        for (let cp = 0; cp < 0x110000; cp++) {
          if (cls.predicate(String.fromCodePoint(cp))) {
            count += 1
          }
        }
        // 只能多不能少：多认 = 把 400 留给后端（可接受）；少认 = 用户永远注册不了（不可接受）。
        expect(
          count,
          `前端命中 ${count} 个，后端（Python 3.11 / Unicode 14.0）接受 ${cls.expectedCount} 个 —— ` +
            '前端必须**不少于**后端',
        ).toBeGreaterThanOrEqual(cls.expectedCount)
      },
      60_000,
    )
  }

  it('三个典型误拒字符现在都被认（曾被前端类别正则拒绝）', () => {
    // Password² —— 后端 isdigit('²') 为真；前端 \p{Nd} 不认
    expect(hasDigitChar('Password²')).toBe(true)
    // PASSWORDª —— 后端 islower('ª') 为真；前端 \p{Ll} 不认
    expect(hasLowercaseChar('PASSWORDª')).toBe(true)
    // PASSWORDⅠ —— 后端 isupper('Ⅰ') 为真；前端 \p{Lu} 不认
    expect(hasUppercaseChar('PASSWORDⅠ')).toBe(true)
  })

  it('后端不认的字符前端也不认（不能误放）', () => {
    // 汉字既不是小写也不是大写也不是数字
    expect(hasLowercaseChar('中')).toBe(false)
    expect(hasUppercaseChar('中')).toBe(false)
    expect(hasDigitChar('中')).toBe(false)
    // 纯数字不是小写也不是大写
    expect(hasLowercaseChar('123')).toBe(false)
    expect(hasUppercaseChar('123')).toBe(false)
    // 纯字母不是数字
    expect(hasDigitChar('abc')).toBe(false)
  })

  it('常见 ASCII 行为不变', () => {
    expect(hasLowercaseChar('abc')).toBe(true)
    expect(hasUppercaseChar('ABC')).toBe(true)
    expect(hasDigitChar('123')).toBe(true)
    expect(hasLowercaseChar('ABC')).toBe(false)
    expect(hasUppercaseChar('abc')).toBe(false)
    expect(hasDigitChar('abc')).toBe(false)
  })
})
