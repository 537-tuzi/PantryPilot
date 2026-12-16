import { describe, expect, it } from 'vitest'

import type { MealPlanDetail, MealPlanItemDetail, UserPreferences } from '@/types/api'
import {
  containsConstraintTerm,
  hasAllergenConflict,
  scanConstraintConflicts,
} from '@/utils/constraintScan'

/**
 * 过敏原 / 忌口冲突扫描的回归用例。
 *
 * 背景（台账 BUG-004 闭环后的前端第二道防线）：PR #84 后后端已接入精确匹配硬校验，
 * 但若设过敏原「花生」、模型返回含「花生酱」「花生拌黄瓜」等衍生词仍可能生成草稿。
 * 前端这一层继续兜底把潜在冲突摆在确认前，核心诉求两条：
 *   1. 别漏报（宁可误报，不可漏报）
 *   2. 别把「无花果」当成含花生
 */

function prefs(over: Partial<UserPreferences> = {}): UserPreferences {
  return {
    dietary_preferences: [],
    allergens: [],
    disliked_ingredients: [],
    default_servings: 2,
    default_budget: '50.00',
    default_cooking_minutes: 30,
    ...over,
  }
}

function item(over: Partial<MealPlanItemDetail> = {}): MealPlanItemDetail {
  return {
    id: 'item-1',
    recipe_id: null,
    recipe_snapshot: { name: '家常小炒', servings: 2, estimated_minutes: 20 },
    sort_order: 0,
    recipe: null,
    ingredients: [],
    ...over,
  }
}

function plan(items: MealPlanItemDetail[]): MealPlanDetail {
  return {
    id: 'plan-1',
    plan_date: '2026-12-06',
    title: '本周家常晚餐',
    request_constraints: {},
    status: 'draft',
    ai_provider: 'openai-compatible',
    confirmed_at: null,
    created_at: '2026-12-06T00:00:00Z',
    updated_at: '2026-12-06T00:00:00Z',
    items,
  }
}

describe('containsConstraintTerm', () => {
  it('子串命中', () => {
    expect(containsConstraintTerm('花生拌黄瓜', '花生')).toBe(true)
    expect(containsConstraintTerm('花生酱', '花生')).toBe(true)
  })

  it('大小写不敏感（拉丁文过敏原）', () => {
    expect(containsConstraintTerm('Peanut Butter Toast', 'peanut')).toBe(true)
    expect(containsConstraintTerm('peanut butter toast', 'PEANUT')).toBe(true)
  })

  it('否定说法不算命中：「无花果」里的「花生」', () => {
    expect(containsConstraintTerm('无花果沙拉', '花生')).toBe(false)
    expect(containsConstraintTerm('不含花生酱的沙拉', '花生')).toBe(false)
    expect(containsConstraintTerm('不添加花生', '花生')).toBe(false)
    expect(containsConstraintTerm('无糖牛奶', '糖')).toBe(false)
  })

  it('肯定说法仍然命中：「含花生」不是否定', () => {
    expect(containsConstraintTerm('含花生酱的沙拉', '花生')).toBe(true)
  })

  it('否定前缀只跳过该次命中，后面的真命中仍要算', () => {
    expect(containsConstraintTerm('无花果和花生酱', '花生')).toBe(true)
  })

  it('空值与空关键词都不命中', () => {
    expect(containsConstraintTerm('', '花生')).toBe(false)
    expect(containsConstraintTerm('花生', '')).toBe(false)
    expect(containsConstraintTerm('花生', '   ')).toBe(false)
  })
})

describe('scanConstraintConflicts', () => {
  it('菜名命中过敏原', () => {
    const conflicts = scanConstraintConflicts(
      plan([item({ recipe_snapshot: { name: '花生拌黄瓜' } })]),
      prefs({ allergens: ['花生'] }),
    )
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].kind).toBe('allergen')
    expect(conflicts[0].term).toBe('花生')
    expect(conflicts[0].hits).toEqual([{ label: '花生拌黄瓜', where: 'dish' }])
  })

  it('用料名命中过敏原', () => {
    const conflicts = scanConstraintConflicts(
      plan([
        item({
          ingredients: [
            {
              id: 'ing-1',
              inventory_item_id: null,
              display_name: '花生米',
              required_quantity: '1.000',
              actual_quantity: null,
              unit: '克',
              is_missing: true,
            },
          ],
        }),
      ]),
      prefs({ allergens: ['花生'] }),
    )
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].hits).toEqual([{ label: '花生米', where: 'ingredient' }])
  })

  it('忌口与过敏原分开归类', () => {
    const conflicts = scanConstraintConflicts(
      plan([item({ recipe_snapshot: { name: '花生香菜拌豆腐' } })]),
      prefs({ allergens: ['花生'], disliked_ingredients: ['香菜'] }),
    )
    expect(conflicts).toHaveLength(2)
    const allergen = conflicts.find((c) => c.kind === 'allergen')
    const dislike = conflicts.find((c) => c.kind === 'dislike')
    expect(allergen?.term).toBe('花生')
    expect(dislike?.term).toBe('香菜')
    expect(hasAllergenConflict(conflicts)).toBe(true)
  })

  it('只有忌口命中时不产生过敏原冲突', () => {
    const conflicts = scanConstraintConflicts(
      plan([item({ recipe_snapshot: { name: '香菜拌豆腐' } })]),
      prefs({ allergens: ['花生'], disliked_ingredients: ['香菜'] }),
    )
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].kind).toBe('dislike')
    expect(hasAllergenConflict(conflicts)).toBe(false)
  })

  it('有忌口命中时 hasAllergenConflict 为 false，有过敏原命中时为 true', () => {
    const dislikeOnly = scanConstraintConflicts(
      plan([item({ recipe_snapshot: { name: '香菜拌豆腐' } })]),
      prefs({ disliked_ingredients: ['香菜'] }),
    )
    expect(hasAllergenConflict(dislikeOnly)).toBe(false)

    const withAllergen = scanConstraintConflicts(
      plan([item({ recipe_snapshot: { name: '花生拌黄瓜' } })]),
      prefs({ allergens: ['花生'] }),
    )
    expect(hasAllergenConflict(withAllergen)).toBe(true)
  })

  it('关联菜谱名优先于快照名', () => {
    const conflicts = scanConstraintConflicts(
      plan([
        item({
          recipe_snapshot: { name: '家常小炒' },
          recipe: {
            id: 'recipe-1',
            name: '花生小炒',
            description: null,
            servings: 2,
            estimated_minutes: 20,
            created_at: '2026-12-01T00:00:00Z',
            updated_at: '2026-12-01T00:00:00Z',
          } as never,
        }),
      ]),
      prefs({ allergens: ['花生'] }),
    )
    expect(conflicts[0].hits[0].label).toBe('花生小炒')
  })

  it('没有偏好就没有约束，不算错误', () => {
    expect(scanConstraintConflicts(plan([item()]), null)).toEqual([])
    expect(scanConstraintConflicts(null, prefs({ allergens: ['花生'] }))).toEqual([])
  })

  it('偏好里没有过敏原时即便菜名像也不报', () => {
    expect(scanConstraintConflicts(plan([item({ recipe_snapshot: { name: '花生拌黄瓜' } })]), prefs())).toEqual([])
  })

  it('忽略空白关键词', () => {
    const conflicts = scanConstraintConflicts(
      plan([item({ recipe_snapshot: { name: '花生拌黄瓜' } })]),
      prefs({ allergens: ['  ', ''] }),
    )
    expect(conflicts).toEqual([])
  })

  it('畸形 recipe_snapshot 不会让扫描崩溃', () => {
    const conflicts = scanConstraintConflicts(
      plan([item({ recipe_snapshot: { name: 123 } as never })]),
      prefs({ allergens: ['花生'] }),
    )
    expect(conflicts).toEqual([])
  })
})

describe('畸形数组不能把扫描搞崩', () => {
  // 回归：这个函数在 computed 里被反复求值，
  // 一次 `for...of undefined` 就会让**每次访问都抛** → 整个计划详情页崩。
  it('plan.items 不是数组时返回空冲突而不是抛错', () => {
    const broken = { ...plan([item()]), items: undefined } as unknown as MealPlanDetail
    expect(() => scanConstraintConflicts(broken, prefs({ allergens: ['花生'] }))).not.toThrow()
    expect(scanConstraintConflicts(broken, prefs({ allergens: ['花生'] }))).toEqual([])
  })

  it('item.ingredients 不是数组时跳过该条目而不是抛错', () => {
    const broken = {
      ...plan([item()]),
      items: [{ ...item(), ingredients: undefined }],
    } as unknown as MealPlanDetail
    expect(() => scanConstraintConflicts(broken, prefs({ allergens: ['花生'] }))).not.toThrow()
    expect(scanConstraintConflicts(broken, prefs({ allergens: ['花生'] }))).toEqual([])
  })

  it('菜名/用料名不是字符串时跳过，不把 undefined 当成命中', () => {
    const broken = {
      ...plan([item()]),
      items: [
        {
          ...item(),
          recipe_snapshot: null,
          ingredients: [
            {
              id: 'x',
              inventory_item_id: null,
              display_name: undefined,
              required_quantity: '1.000',
              actual_quantity: null,
              unit: '个',
              is_missing: false,
            },
          ],
        },
      ],
    } as unknown as MealPlanDetail
    expect(() => scanConstraintConflicts(broken, prefs({ allergens: ['花生'] }))).not.toThrow()
    expect(scanConstraintConflicts(broken, prefs({ allergens: ['花生'] }))).toEqual([])
  })

  it('prefs.allergens 不是数组时返回空冲突而不是抛错', () => {
    // 回归：`prefs` 直接来自接口响应，前端不做运行时校验。
    // 上一版写的是 `prefs.allergens ?? []` —— `??` 只挡 null/undefined，
    // 挡不住「字段类型漂移成字符串」：`"花生".map` 抛 TypeError，
    // 而这个函数在 computed 里被反复求值 → 整个计划详情页崩，
    // **过敏原 fail-closed 门禁一并失效**。
    const brokenPrefs = { ...prefs(), allergens: '花生' } as unknown as UserPreferences
    expect(() => scanConstraintConflicts(plan([item()]), brokenPrefs)).not.toThrow()
    expect(scanConstraintConflicts(plan([item()]), brokenPrefs)).toEqual([])
  })

  it('prefs.disliked_ingredients 不是数组时同样不抛错', () => {
    const brokenPrefs = {
      ...prefs(),
      disliked_ingredients: { a: '香菜' },
    } as unknown as UserPreferences
    expect(() => scanConstraintConflicts(plan([item()]), brokenPrefs)).not.toThrow()
    expect(scanConstraintConflicts(plan([item()]), brokenPrefs)).toEqual([])
  })
})
