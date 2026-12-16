/**
 * 计划与用户过敏原 / 忌口的冲突扫描。归属：A 组。
 *
 * 为什么需要它：后端已在 PR #84 接入过敏原/忌口硬校验（BUG-004 闭环），但服务端按规范化名称
 * 做**精确匹配**（例如设了「花生」不会拦截用料名「花生酱」或菜名「花生拌黄瓜」）。
 * 本模块继续保留作为**前端第二道防线**：以子串匹配把潜在衍生词冲突摆到用户眼前，
 * 让「用户确认」变成*知情的*确认。
 *
 * 匹配策略（宁可误报、不可漏报）：
 *   - 子串匹配，大小写不敏感；
 *   - 中文否定前缀不算命中（「无花果」里的「花生」不是过敏原）；
 *   - 命中一律只作**提醒**，不替用户断言成分 —— 文案由组件负责。
 */
import type { MealPlanDetail, UserPreferences } from '@/types/api'
import { parseRecipeSnapshot, safeIngredients, safePlanItems } from '@/utils/mealPlanSnapshot'

export type ConstraintConflictKind = 'allergen' | 'dislike'

export interface ConstraintConflictHit {
  /** 命中所在的菜名或用料名 */
  label: string
  where: 'dish' | 'ingredient'
}

export interface ConstraintConflict {
  kind: ConstraintConflictKind
  /** 用户设置的关键词原文 */
  term: string
  hits: ConstraintConflictHit[]
}

// 中文里表示「不含」的常见说法：命中前若紧邻这些说法，则不算命中。
// 否定词可能隔一个字（「不含花生」「不添加花生」），所以看回最多 4 个字再匹配。
const NEGATION_PATTERN = /(不|无|没|非|免|零|勿|禁|拒)(含|带|加|有|入|添加|含有|使用)?$/

/**
 * 判断文本是否包含关键词。
 *
 * 命中前若紧邻否定说法则不算命中（继续往后找），
 * 这样「无花果里的花生」「不含花生酱」被跳过，
 * 但「花生酱」「花生拌黄瓜」「含花生」（肯定说法）仍然命中。
 */
export function containsConstraintTerm(haystack: string, term: string): boolean {
  if (!haystack || !term) {
    return false
  }
  const hay = haystack.toLowerCase()
  const needle = term.trim().toLowerCase()
  if (!needle) {
    return false
  }
  let from = 0
  for (;;) {
    const idx = hay.indexOf(needle, from)
    if (idx === -1) {
      return false
    }
    const prefix = hay.slice(Math.max(0, idx - 4), idx)
    if (!NEGATION_PATTERN.test(prefix)) {
      return true
    }
    from = idx + 1
  }
}

/** 取菜名：优先用关联菜谱，其次用 AI 快照（JSONB，需运行时守卫）。 */
function dishNameOf(item: MealPlanDetail['items'][number]): string | null {
  if (!item || typeof item !== 'object') {
    return null
  }
  const name = item.recipe?.name || parseRecipeSnapshot(item.recipe_snapshot).name
  return typeof name === 'string' && name.trim() ? name : null
}

/**
 * 扫描计划里的菜名与用料，找出与用户过敏原 / 忌口冲突的关键词。
 *
 * 计划或偏好任一为空时返回空数组 —— 没有偏好就没有约束，不是错误。
 */
export function scanConstraintConflicts(
  plan: MealPlanDetail | null | undefined,
  prefs: UserPreferences | null | undefined,
): ConstraintConflict[] {
  if (!plan || !prefs) {
    return []
  }
  // 偏好数组也要运行时守卫：`prefs` 直接来自接口响应，前端不做运行时校验。
  // `?? []` 只能挡住 null/undefined，挡不住「字段类型漂移成字符串」——
  // `"花生".map` 会抛 TypeError，而这个函数在 computed 里被反复求值，
  // 一次抛错就崩掉整个计划详情页，**过敏原 fail-closed 门禁也一并失效**。
  const allergens = Array.isArray(prefs.allergens) ? prefs.allergens : []
  const dislikes = Array.isArray(prefs.disliked_ingredients) ? prefs.disliked_ingredients : []
  const candidates: { kind: ConstraintConflictKind; term: string }[] = [
    ...allergens.map((term) => ({ kind: 'allergen' as const, term })),
    ...dislikes.map((term) => ({ kind: 'dislike' as const, term })),
  ]

  const conflicts: ConstraintConflict[] = []
  for (const { kind, term } of candidates) {
    const trimmed = term.trim()
    if (!trimmed) {
      continue
    }
    const hits: ConstraintConflictHit[] = []
    // 数组字段也要运行时守卫：这个函数在 computed 里被反复求值，
    // 一次 `for...of undefined` 就会让**每次访问都抛** → 整个计划详情页崩。
    // （`recipe_snapshot` 已有守卫，数组此前漏了。）
    // 取数组统一走 `safePlanItems` / `safeIngredients` —— 与真正渲染用量的地方同一套守卫。
    const items = safePlanItems(plan)
    for (const item of items) {
      const dishName = dishNameOf(item)
      if (dishName && containsConstraintTerm(dishName, trimmed)) {
        hits.push({ label: dishName, where: 'dish' })
      }
      for (const ing of safeIngredients(item)) {
        const label = typeof ing?.display_name === 'string' ? ing.display_name : ''
        if (label && containsConstraintTerm(label, trimmed)) {
          hits.push({ label, where: 'ingredient' })
        }
      }
    }
    if (hits.length > 0) {
      conflicts.push({ kind, term: trimmed, hits })
    }
  }
  return conflicts
}

/** 冲突里是否有**过敏原**（过敏原是安全项，忌口只是偏好项）。 */
export function hasAllergenConflict(conflicts: readonly ConstraintConflict[]): boolean {
  return conflicts.some((c) => c.kind === 'allergen')
}
