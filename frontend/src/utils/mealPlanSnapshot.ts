/** 膳食计划快照安全解析、确认指纹与导入文案工具。纯函数，零 v-html。归属：A 组。 */
import type {
  InventoryItem,
  MealPlanConfirmItem,
  ShoppingImportResult,
} from '@/types/api'
import { canonicalDecimal3 } from '@/utils/decimal'

export interface ParsedRecipeSnapshot {
  name: string | null
  description: string | null
  servings: number | null
  estimated_minutes: number | null
  steps: string[]
}

export interface ConstraintEntry {
  key: string
  label: string
  value: string
}

export type StockLookupState =
  | { status: 'loading' }
  | { status: 'ok'; item: InventoryItem }
  | { status: 'not_found' }
  | { status: 'error' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function asPositiveInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value
  }
  return null
}

/** 运行时守卫解析 JSONB recipe_snapshot，任何畸形值均安全降级。 */
export function parseRecipeSnapshot(raw: unknown): ParsedRecipeSnapshot {
  if (!isRecord(raw)) {
    return { name: null, description: null, servings: null, estimated_minutes: null, steps: [] }
  }
  const steps = Array.isArray(raw.steps)
    ? raw.steps
        .map((s) => asNonEmptyString(s))
        .filter((s): s is string => s !== null)
    : []
  return {
    name: asNonEmptyString(raw.name),
    description: asNonEmptyString(raw.description),
    servings: asPositiveInt(raw.servings),
    estimated_minutes: asPositiveInt(raw.estimated_minutes),
    steps,
  }
}

const CONSTRAINT_LABELS: Record<string, string> = {
  servings: '用餐人数',
  default_servings: '用餐人数',
  meals: '餐数',
  max_cooking_minutes: '烹饪上限',
  default_cooking_minutes: '烹饪上限',
  budget: '预算',
  default_budget: '预算',
  use_expiring_first: '优先消耗临期',
  allergens: '过敏原',
  disliked_ingredients: '忌口',
  dietary_preferences: '饮食偏好',
  note: '补充要求',
}

function formatConstraintValue(key: string, value: unknown): string | null {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value === 'boolean') {
    return value ? '是' : '否'
  }
  if (typeof value === 'number') {
    if (key.includes('minutes')) {
      return `${value} 分钟`
    }
    if (key.includes('servings')) {
      return `${value} 人`
    }
    return String(value)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed || null
  }
  if (Array.isArray(value)) {
    const parts = value
      .map((entry) => (typeof entry === 'string' || typeof entry === 'number' ? String(entry).trim() : ''))
      .filter(Boolean)
    return parts.length > 0 ? parts.join('、') : null
  }
  return null
}

/** 运行时守卫解析 request_constraints 为可读键值标签。 */
export function parseRequestConstraints(raw: unknown): ConstraintEntry[] {
  if (!isRecord(raw)) {
    return []
  }
  const result: ConstraintEntry[] = []
  for (const [key, val] of Object.entries(raw)) {
    const label = CONSTRAINT_LABELS[key]
    if (!label) {
      continue
    }
    const formatted = formatConstraintValue(key, val)
    if (formatted !== null) {
      result.push({ key, label, value: formatted })
    }
  }
  return result
}

/** 与后端 meal_plan_service.compute_request_hash 1:1 对齐的客户端规范化指纹。 */
export function buildConfirmFingerprint(
  planId: string,
  items: readonly MealPlanConfirmItem[],
): string {
  const normalizedItems = items
    .map((item) => ({
      meal_plan_ingredient_id: item.meal_plan_ingredient_id.toLowerCase(),
      inventory_item_id: item.inventory_item_id.toLowerCase(),
      actual_quantity: canonicalDecimal3(item.actual_quantity),
      unit: item.unit.trim(),
    }))
    .sort((a, b) =>
      a.meal_plan_ingredient_id < b.meal_plan_ingredient_id
        ? -1
        : a.meal_plan_ingredient_id > b.meal_plan_ingredient_id
          ? 1
          : 0,
    )
  return JSON.stringify({
    meal_plan_id: planId.toLowerCase(),
    items: normalizedItems,
  })
}

/** 按 (created_count, skipped_count) 四种组合生成诚实的采购导入反馈文案。 */
export function formatShoppingImportMessage(res: ShoppingImportResult): string {
  if (res.created_count > 0 && res.skipped_count > 0) {
    return `已新增 ${res.created_count} 项到采购清单（跳过重复 ${res.skipped_count} 项）`
  }
  if (res.created_count > 0) {
    return `已新增 ${res.created_count} 项到采购清单`
  }
  if (res.skipped_count > 0) {
    return `缺失食材均已在采购清单中（已跳过 ${res.skipped_count} 项）`
  }
  return '当前计划没有需要补充的缺失食材'
}
