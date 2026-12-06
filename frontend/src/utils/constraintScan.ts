/**
 * 计划与用户过敏原 / 忌口的冲突扫描。归属：A 组。
 *
 * 为什么需要它：**服务端目前没有做「禁忌冲突 → 拒绝」的业务规则校验**
 * （`ai_service._validate_meal_plan` 只校验长度/数量，`meal_plan_service.confirm`
 * 只校验归属/单位/库存）。实测结论：用户把「花生」设为过敏原后，模型返回含「花生」的
 * 菜品，服务端**照常建草稿、照常确认扣减**，只在 `warnings` 里留空。
 *
 * 按项目铁律「AI 膳食方案必须经 Schema 校验 → 业务规则校验 → 用户确认才生效」，
 * 这一层校验属于服务端职责（B 组），已在台账缺陷跟踪登记为 BUG-004。
 * 本模块是**前端兜底**：把冲突摆到用户眼前，让「用户确认」变成*知情的*确认。
 *
 * 匹配策略（宁可误报、不可漏报）：
 *   - 子串匹配，大小写不敏感；
 *   - 中文否定前缀不算命中（「无花果」里的「花生」不是过敏原）；
 *   - 命中一律只作**提醒**，不替用户断言成分 —— 文案由组件负责。
 */
import type { MealPlanDetail, UserPreferences } from '@/types/api'
import { parseRecipeSnapshot } from '@/utils/mealPlanSnapshot'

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
  return item.recipe?.name || parseRecipeSnapshot(item.recipe_snapshot).name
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
  const candidates: { kind: ConstraintConflictKind; term: string }[] = [
    ...(prefs.allergens ?? []).map((term) => ({ kind: 'allergen' as const, term })),
    ...(prefs.disliked_ingredients ?? []).map((term) => ({ kind: 'dislike' as const, term })),
  ]

  const conflicts: ConstraintConflict[] = []
  for (const { kind, term } of candidates) {
    const trimmed = term.trim()
    if (!trimmed) {
      continue
    }
    const hits: ConstraintConflictHit[] = []
    for (const item of plan.items) {
      const dishName = dishNameOf(item)
      if (dishName && containsConstraintTerm(dishName, trimmed)) {
        hits.push({ label: dishName, where: 'dish' })
      }
      for (const ing of item.ingredients) {
        if (containsConstraintTerm(ing.display_name, trimmed)) {
          hits.push({ label: ing.display_name, where: 'ingredient' })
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
