/** 膳食计划快照安全解析、确认指纹与导入文案工具。纯函数，零 v-html。归属：A 组。 */
import type {
  InventoryItem,
  MealPlanConfirmItem,
  MealPlanIngredientDetail,
  MealPlanItemDetail,
  ShoppingImportResult,
} from '@/types/api'
import {
  canonicalDecimal3,
  compareDecimal,
  isPositiveDecimal3,
  isValidDecimal,
  isZeroDecimal3,
  subtractDecimal,
} from '@/utils/decimal'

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

/**
 * 从计划条目里安全地取用料数组。
 *
 * 为什么需要：计划详情来自服务端，前端**不做运行时校验**。后端某次发布把
 * `items[].ingredients` 变成可空时，`for (const ing of item.ingredients)` 直接抛
 * `undefined is not iterable` —— 而这条调用链上**没有 try/catch**，
 * 页面会「半渲染」：标题与元信息出来了，**用量行一片空白**，用户一行都勾不上，
 * 连 `fetchBoundStocks` 都不会执行。
 *
 * 与 `utils/constraintScan.ts` 里同源的守卫保持一致：守卫加在**真正渲染用量的地方**，
 * 不只是加在扫描那一层。
 */
export function safeIngredients(
  item: { ingredients?: unknown } | null | undefined,
): MealPlanIngredientDetail[] {
  return Array.isArray(item?.ingredients) ? (item.ingredients as MealPlanIngredientDetail[]) : []
}

/** 从计划里安全地取条目数组 —— 与 {@link safeIngredients} 同理。 */
export function safePlanItems(
  detail: { items?: unknown } | null | undefined,
): MealPlanItemDetail[] {
  return Array.isArray(detail?.items) ? (detail.items as MealPlanItemDetail[]) : []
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

/** 安全计算单条缺失食材的正缺口；遇到非正/非法数字或非字符串安全返回 null。 */
export function calculateMissingGap(
  ing: Pick<MealPlanIngredientDetail, 'is_missing' | 'required_quantity' | 'actual_quantity'>,
): string | null {
  if (!ing.is_missing || typeof ing.required_quantity !== 'string') {
    return null
  }
  const req = ing.required_quantity.trim()
  if (!isValidDecimal(req, 3, 9)) {
    return null
  }
  if (ing.actual_quantity !== null && typeof ing.actual_quantity !== 'string') {
    return null
  }
  const actual = ing.actual_quantity === null ? '0' : ing.actual_quantity.trim()
  if (!isValidDecimal(actual, 3, 9)) {
    return null
  }
  const gap = subtractDecimal(req, actual)
  return compareDecimal(gap, '0') > 0 ? gap : null
}

/** 判断已确认记录是否为"未定量且未扣减的缺失项"（导出采购时后端会跳过而不建项）。 */
export function isUnquantifiedMissingIngredient(
  ing: Pick<MealPlanIngredientDetail, 'is_missing' | 'required_quantity' | 'actual_quantity'>,
): boolean {
  return Boolean(ing.is_missing) && isZeroDecimal3(ing.required_quantity) && !isPositiveDecimal3(ing.actual_quantity)
}

/** 校验计划食材单位：非空且不含首尾空格（否则后端 strip_unit 会与 DB 原值失配报 400）。 */
export function hasValidPlanUnit(unit: string | null | undefined): boolean {
  return typeof unit === 'string' && Boolean(unit.trim()) && unit === unit.trim()
}

/** 将单位格式化为对比文案（空串显示“未填写”，含首尾空格时带引号暴露不可见字符）。 */
export function formatUnitForMismatch(unit: string | null | undefined): string {
  if (typeof unit !== 'string' || !unit.trim()) {
    return '未填写'
  }
  return unit !== unit.trim() ? JSON.stringify(unit) : unit
}

/** 按 (created_count, skipped_count) 四种组合生成诚实的采购导入反馈文案。 */
export function formatShoppingImportMessage(
  res: ShoppingImportResult,
  opts: { hasUnquantifiedMissing?: boolean } = {},
): string {
  const hasUnquantified = Boolean(opts.hasUnquantifiedMissing)
  if (res.created_count > 0 && res.skipped_count > 0) {
    return hasUnquantified
      ? `已新增 ${res.created_count} 项到采购清单（跳过 ${res.skipped_count} 项，含已存在或未定量食材）`
      : `已新增 ${res.created_count} 项到采购清单（跳过重复 ${res.skipped_count} 项）`
  }
  if (res.created_count > 0) {
    return `已新增 ${res.created_count} 项到采购清单`
  }
  if (res.skipped_count > 0) {
    return hasUnquantified
      ? `可自动导入的定量缺口均已在采购清单中（跳过 ${res.skipped_count} 项，含未定量食材）`
      : `缺失食材均已在采购清单中（已跳过 ${res.skipped_count} 项）`
  }
  return '当前计划没有需要补充的缺失食材'
}

const MAX_STASHED_NOTICES = 20

export interface PlanDraftNotices {
  warnings: string[]
  constraintNotes: string[]
}

const draftNoticeStash = new Map<string, PlanDraftNotices>()

function normalizeNoticeKey(planId: string): string {
  return planId.trim().toLowerCase()
}

function sanitizeNoticeList(raw: readonly unknown[] | null | undefined): string[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') {
      continue
    }
    const trimmed = item.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      result.push(trimmed)
    }
  }
  return result
}

/** 暂存 AI 生成计划时返回的会话内草稿提示（确认或载入已确认态后清理，最多保留最近访问的 20 条）。 */
export function stashPlanDraftNotices(
  planId: string,
  raw: { warnings?: readonly unknown[] | null; constraintNotes?: readonly unknown[] | null },
): void {
  const key = normalizeNoticeKey(planId)
  if (!key) {
    return
  }
  const warnings = sanitizeNoticeList(raw.warnings)
  const constraintNotes = sanitizeNoticeList(raw.constraintNotes)
  draftNoticeStash.delete(key)
  if (warnings.length === 0 && constraintNotes.length === 0) {
    return
  }
  while (draftNoticeStash.size >= MAX_STASHED_NOTICES) {
    const oldestKey = draftNoticeStash.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    draftNoticeStash.delete(oldestKey)
  }
  draftNoticeStash.set(key, { warnings, constraintNotes })
}

/** 读取指定计划在当前会话暂存的提示并刷新 LRU 顺序（返回浅拷贝避免外部就地修改）。 */
export function readPlanDraftNotices(planId: string): PlanDraftNotices | null {
  const key = normalizeNoticeKey(planId)
  if (!key) {
    return null
  }
  const entry = draftNoticeStash.get(key)
  if (!entry) {
    return null
  }
  draftNoticeStash.delete(key)
  draftNoticeStash.set(key, entry)
  return {
    warnings: [...entry.warnings],
    constraintNotes: [...entry.constraintNotes],
  }
}

/** 清理单个计划的暂存提示（例如确认扣减或已确认状态加载后）。 */
export function clearPlanDraftNotices(planId: string): void {
  const key = normalizeNoticeKey(planId)
  if (key) {
    draftNoticeStash.delete(key)
  }
}

/** 清空全部暂存提示（供测试隔离使用）。 */
export function clearAllPlanDraftNotices(): void {
  draftNoticeStash.clear()
}
