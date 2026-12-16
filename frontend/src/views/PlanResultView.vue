<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteUpdate, routeLocationKey, routerKey } from 'vue-router'
import { ElMessage } from 'element-plus'

import type { NormalizedError } from '@/api/client'
import * as inventoryApi from '@/api/inventory'
import * as mealPlansApi from '@/api/mealPlans'
import * as preferencesApi from '@/api/preferences'
import * as shoppingApi from '@/api/shopping'
import AiPrivacyNotice from '@/components/AiPrivacyNotice.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import FourState from '@/components/FourState.vue'
import PageHeader from '@/components/PageHeader.vue'
import QuantityText from '@/components/QuantityText.vue'
import PlanConstraintAlert from '@/components/mealPlan/PlanConstraintAlert.vue'
import PlanConfirmSummary from '@/components/mealPlan/PlanConfirmSummary.vue'
import type { AggregatedBatch, InlineErrorInfo } from '@/components/mealPlan/PlanConfirmSummary.vue'
import PlanDishCard from '@/components/mealPlan/PlanDishCard.vue'
import type { DraftIngredientRow } from '@/components/mealPlan/PlanDishCard.vue'
import { useAsyncState } from '@/composables/useAsyncState'
import { useConfirm } from '@/composables/useConfirm'
import { useUnsavedGuard } from '@/composables/useUnsavedGuard'
import { useAuthStore } from '@/stores/auth'
import { usePlannerSessionStore } from '@/stores/plannerSession'
import type {
  MealPlanConfirmItem,
  MealPlanConfirmResult,
  MealPlanDetail,
  MealPlanIngredientDetail,
  UserPreferences,
} from '@/types/api'
import { compareDecimal, isPositiveDecimal3, sumDecimals } from '@/utils/decimal'
import { hasAllergenConflict, scanConstraintConflicts } from '@/utils/constraintScan'
import { mapErrorMessage } from '@/utils/errorMap'
import {
  buildConfirmFingerprint,
  calculateMissingGap,
  clearPlanDraftNotices,
  formatShoppingImportMessage,
  formatUnitForMismatch,
  hasValidPlanUnit,
  isUnquantifiedMissingIngredient,
  parseRequestConstraints,
  readPlanDraftNotices,
  safeIngredients,
  safePlanItems,
} from '@/utils/mealPlanSnapshot'
import type { PlanDraftNotices, StockLookupState } from '@/utils/mealPlanSnapshot'
import { generateUuidV4, isValidUuid } from '@/utils/uuid'

const MAX_CONFIRM_ITEMS = 200

// 使用带默认值的 inject 避免无 router 挂载（如 aiPrivacy.spec.ts）产生 Vue 告警。
const route = inject(routeLocationKey, undefined)
const router = inject(routerKey, undefined)
const auth = useAuthStore()
const plannerSession = usePlannerSessionStore()
plannerSession.syncOwner()

const planId = computed(() => {
  const raw = route?.params?.id
  return typeof raw === 'string' ? raw : ''
})
const hasValidPlanId = computed(() => isValidUuid(planId.value))

const detailState = useAsyncState<MealPlanDetail>(() => mealPlansApi.getDetail(planId.value))

/**
 * 计划详情 —— 在**唯一入口**把 `items` / `items[].ingredients` 归一成「一定是数组」。
 *
 * 为什么：前端不做运行时校验。后端某次发布把 `items[].ingredients` 变成可空时，
 * 下游每一个 `item.ingredients.map(...)`、模板里的 `item.ingredients.length`
 * 都会抛 `Cannot read properties of undefined` —— 而计划详情页的加载链路
 * **没有 try/catch**，页面会「半渲染」：标题出来了，**用量行一片空白**，
 * 用户一行都勾不上。归一一次，下游（含 `PlanDishCard` 组件）就都拿到安全形状。
 */
const plan = computed<MealPlanDetail | null>(() => {
  const raw = detailState.data.value
  if (!raw) {
    return null
  }
  return {
    ...raw,
    items: safePlanItems(raw).map((item) => ({ ...item, ingredients: safeIngredients(item) })),
  }
})

// ── 用户偏好（过敏原 / 忌口）────────────────────────────────────────────
// 后端已在 PR #84 接入精确匹配硬拦截（BUG-004 闭环）：命中过敏原/忌口直接 400 拒绝建草稿；
// 这里保留前端子串扫描与「我已核对成分」确认作为第二道防线（兜底「花生」对「花生酱」
// 「花生拌黄瓜」等派生词/子串），让任何进入详情页的确认扣减都是知情确认。
const prefs = ref<UserPreferences | null>(null)
const prefsUnavailable = ref(false)
/** 偏好正在加载 —— 过敏原核对**没做完**，此时确认扣减必须挡住（fail-closed）。 */
const prefsLoading = ref(false)
const constraintAcknowledged = ref(false)
/** 只认最新一次偏好请求：旧请求既不能提前清掉 loading 标志，也不能覆盖新请求读到的偏好。 */
let prefsLoadSeq = 0

async function loadPreferences(): Promise<void> {
  const sessionCtx = plannerSession.captureSessionContext()
  const mySeq = ++prefsLoadSeq
  prefsUnavailable.value = false
  prefsLoading.value = true
  try {
    const p = await preferencesApi.getPreferences()
    // 偏好是**账号级**的，不是计划级的 → 只按「会话是否还是同一个」丢弃，
    // 不能再按 viewSeq 丢弃：切个计划就把偏好丢掉，过敏原门禁会**静默失效**。
    if (!plannerSession.isSessionContextValid(sessionCtx)) {
      return
    }
    // 只认**最新一次**偏好请求：旧请求后到的失败不能把已经读到的偏好清空。
    // 会话上下文检查（上面那行）已经挡住「换号 / epoch 变化」带来的并发；
    // 这一道守的是**同一次会话内**的乱序（例如「重试核对」被连点两次，
    // 两次加载都在途），属于纵深防御 —— 但没有它，旧请求的失败会把
    // 新请求读到的偏好清成 null，用户明明读到了偏好却仍被门禁挡住。
    if (mySeq !== prefsLoadSeq) {
      return
    }
    prefs.value = p
  } catch (e) {
    if (!plannerSession.isSessionContextValid(sessionCtx)) {
      return
    }
    if (mySeq !== prefsLoadSeq) {
      return
    }
    const err = e as NormalizedError
    if (err.code === 'UNAUTHENTICATED') {
      prefs.value = null
      return
    }
    // 首设态（404）不是错误：没有偏好就没有约束。
    // 其他错误要如实告知「没能核对」，不能静默当作无冲突。
    prefs.value = null
    prefsUnavailable.value = err.code !== 'RESOURCE_NOT_FOUND'
  } finally {
    if (mySeq === prefsLoadSeq) {
      prefsLoading.value = false
    }
  }
}

const constraintConflicts = computed(() => scanConstraintConflicts(plan.value, prefs.value))
const hasAllergen = computed(() => hasAllergenConflict(constraintConflicts.value))

const draftRows = ref<Record<string, DraftIngredientRow>>({})
const baselineRows = ref<Record<string, DraftIngredientRow>>({})
const userTouchedIds = ref<Set<string>>(new Set())
const stockMap = ref<Record<string, StockLookupState>>({})
let stockSeq = 0
// 视图代次守卫：切换计划或组件卸载后自增，彻底隔离在途 confirm / refresh / import 响应。
let viewSeq = 0

onBeforeUnmount(() => {
  viewSeq += 1
  stockSeq += 1
})

const confirmDialogVisible = ref(false)
const confirming = ref(false)
const confirmError = ref<InlineErrorInfo | null>(null)
const confirmResult = ref<MealPlanConfirmResult | null>(null)
const refreshWarning = ref('')
const draftNotices = ref<PlanDraftNotices | null>(null)

const importing = ref(false)
const importMessage = ref('')
const importAlertType = ref<'success' | 'info'>('success')
const importError = ref<InlineErrorInfo | null>(null)

// 幂等键缓存：同内容重试复用同 Key；内容变化或非已确认 409 时轮换新 Key。
let cachedIdempotency: { fingerprint: string; key: string } | null = null

const allIngredients = computed<MealPlanIngredientDetail[]>(() => {
  if (!plan.value) {
    return []
  }
  return safePlanItems(plan.value).flatMap((it) => safeIngredients(it))
})

const hasBindableIngredient = computed<boolean>(() =>
  allIngredients.value.some((ing) => Boolean(ing.inventory_item_id)),
)

const constraints = computed(() =>
  plan.value ? parseRequestConstraints(plan.value.request_constraints) : [],
)

// 纯计算 dirty，规避异步 watcher 误触发历史坑。
const dirty = computed(() => {
  if (!plan.value || plan.value.status !== 'draft') {
    return false
  }
  const base = baselineRows.value
  const cur = draftRows.value
  for (const id of Object.keys(base)) {
    const b = base[id]
    const c = cur[id]
    if (!c || b.included !== c.included || b.actualQuantity !== c.actualQuantity) {
      return true
    }
  }
  return false
})

// 兼容无 router 挂载（如 aiPrivacy.spec.ts）：仅在存在路由上下文时注册守卫。
if (route) {
  useUnsavedGuard(dirty)
  onBeforeRouteUpdate(async (to, from) => {
    if (to.params.id === from.params.id || !dirty.value) {
      return true
    }
    return await useConfirm({
      title: '放弃修改？',
      message: '有未确认的用量修改，确定切换计划？',
      type: 'warning',
    })
  })
}

function hydrateDraftRows(detail: MealPlanDetail): void {
  const next: Record<string, DraftIngredientRow> = {}
  const base: Record<string, DraftIngredientRow> = {}
  for (const item of safePlanItems(detail)) {
    for (const ing of safeIngredients(item)) {
      const canBind = ing.inventory_item_id !== null && hasValidPlanUnit(ing.unit)
      const hasValidActual = isPositiveDecimal3(ing.actual_quantity)
      const rawQty = hasValidActual ? (ing.actual_quantity as string).trim() : ing.required_quantity
      const hasPositiveQty = hasValidActual || isPositiveDecimal3(rawQty)
      const included = canBind && hasPositiveQty
      const defaultQty = hasPositiveQty ? rawQty.trim() : ''
      next[ing.id] = { included, actualQuantity: defaultQty }
      base[ing.id] = { included, actualQuantity: defaultQty }
    }
  }
  draftRows.value = next
  baselineRows.value = base
  userTouchedIds.value = new Set()
}

function toStockLookupErrorState(reason: unknown): StockLookupState {
  const err = reason as NormalizedError | undefined
  return err?.code === 'RESOURCE_NOT_FOUND' ? { status: 'not_found' } : { status: 'error' }
}

function applyStockUnavailability(detail: MealPlanDetail, targetIds?: ReadonlySet<string>): void {
  // 初次水合阶段（用户未触碰的行）：把 404/单位不匹配/0 库存行自动取消勾选，同时更新基线不触发 dirty。
  if (detail.status !== 'draft') {
    return
  }
  for (const ing of safePlanItems(detail).flatMap((it) => safeIngredients(it))) {
    if (!ing.inventory_item_id || userTouchedIds.value.has(ing.id)) {
      continue
    }
    if (targetIds && !targetIds.has(ing.inventory_item_id)) {
      continue
    }
    const s = stockMap.value[ing.inventory_item_id]
    const unavailable =
      !hasValidPlanUnit(ing.unit) ||
      s?.status === 'not_found' ||
      (s?.status === 'ok' && (s.item.unit !== ing.unit || !isPositiveDecimal3(s.item.quantity)))
    if (unavailable && draftRows.value[ing.id]) {
      draftRows.value[ing.id].included = false
      if (baselineRows.value[ing.id]) {
        baselineRows.value[ing.id].included = false
      }
    }
  }
}

async function fetchBoundStocks(detail: MealPlanDetail): Promise<void> {
  const uniqueIds = Array.from(
    new Set(
      safePlanItems(detail)
        .flatMap((it) => safeIngredients(it))
        .map((ing) => ing.inventory_item_id)
        .filter((id): id is string => id !== null),
    ),
  )
  const mySeq = ++stockSeq
  if (uniqueIds.length === 0) {
    stockMap.value = {}
    return
  }
  const loadingMap: Record<string, StockLookupState> = {}
  for (const id of uniqueIds) {
    loadingMap[id] = { status: 'loading' }
  }
  stockMap.value = loadingMap

  const settled = await Promise.allSettled(uniqueIds.map((id) => inventoryApi.get(id)))
  if (mySeq !== stockSeq) {
    return
  }
  const nextMap: Record<string, StockLookupState> = {}
  uniqueIds.forEach((id, idx) => {
    const res = settled[idx]
    nextMap[id] = res.status === 'fulfilled' ? { status: 'ok', item: res.value } : toStockLookupErrorState(res.reason)
  })
  stockMap.value = nextMap
  applyStockUnavailability(detail)
}

async function onRetryStock(inventoryItemId: string): Promise<void> {
  if (!plan.value || plan.value.status !== 'draft') {
    return
  }
  if (stockMap.value[inventoryItemId]?.status === 'loading') {
    return
  }
  const myViewSeq = viewSeq
  const myStockSeq = stockSeq
  stockMap.value = { ...stockMap.value, [inventoryItemId]: { status: 'loading' } }
  let nextState: StockLookupState
  try {
    const item = await inventoryApi.get(inventoryItemId)
    nextState = { status: 'ok', item }
  } catch (e) {
    nextState = toStockLookupErrorState(e)
  }
  if (myViewSeq !== viewSeq || myStockSeq !== stockSeq || !plan.value || plan.value.status !== 'draft') {
    return
  }
  stockMap.value = { ...stockMap.value, [inventoryItemId]: nextState }
  applyStockUnavailability(plan.value, new Set([inventoryItemId]))
}

function clearDraftWorkingState(planIdToClear?: string): void {
  if (planIdToClear) {
    clearPlanDraftNotices(planIdToClear)
  }
  draftNotices.value = null
  draftRows.value = {}
  baselineRows.value = {}
  userTouchedIds.value = new Set()
  stockMap.value = {}
}

function resetAllState(): void {
  viewSeq += 1
  detailState.reset()
  stockSeq += 1
  clearDraftWorkingState()
  confirmDialogVisible.value = false
  confirming.value = false
  confirmError.value = null
  confirmResult.value = null
  refreshWarning.value = ''
  importing.value = false
  importMessage.value = ''
  importAlertType.value = 'success'
  importError.value = null
  cachedIdempotency = null
  constraintAcknowledged.value = false
}

async function loadPlan(): Promise<void> {
  if (!hasValidPlanId.value) {
    return
  }
  const sessionCtx = plannerSession.captureSessionContext()
  const currentId = planId.value
  const opSeq = viewSeq
  const detail = await detailState.execute()
  if (opSeq !== viewSeq || !plannerSession.isSessionContextValid(sessionCtx)) {
    return
  }
  if (!detail) {
    if (detailState.error.value?.code === 'RESOURCE_NOT_FOUND') {
      plannerSession.removePlan(currentId)
    }
    return
  }
  plannerSession.recordPlan(
    {
      id: detail.id,
      title: detail.title,
      plan_date: detail.plan_date,
      status: detail.status,
      ai_provider: detail.ai_provider,
    },
    detail.status === 'draft',
  )
  if (detail.status === 'draft') {
    hydrateDraftRows(detail)
    draftNotices.value = readPlanDraftNotices(detail.id)
    void fetchBoundStocks(detail)
  } else {
    clearDraftWorkingState(detail.id)
  }
}

watch(
  planId,
  () => {
    resetAllState()
    if (hasValidPlanId.value) {
      void loadPlan()
    }
  },
  { immediate: true },
)

watch(
  () => plannerSession.sessionEpoch,
  () => {
    resetAllState()
    prefs.value = null
    prefsUnavailable.value = false
    if (auth.isAuthenticated) {
      void loadPreferences()
      if (hasValidPlanId.value) {
        void loadPlan()
      }
    }
  },
)

// 偏好与计划无关，取一次即可；失败时如实提示「没能核对过敏原」。
onMounted(() => {
  plannerSession.syncOwner()
  void loadPreferences()
})

function onUpdateRow(ingredientId: string, patch: Partial<DraftIngredientRow>): void {
  const current = draftRows.value[ingredientId]
  if (!current) {
    return
  }
  userTouchedIds.value.add(ingredientId)
  draftRows.value[ingredientId] = { ...current, ...patch }
  confirmError.value = null
}

interface SelectedEntry {
  ingredient: MealPlanIngredientDetail
  inventoryItemId: string
  actualQuantity: string
}

const selectedEntries = computed<SelectedEntry[]>(() => {
  if (!plan.value || plan.value.status !== 'draft') {
    return []
  }
  const list: SelectedEntry[] = []
  for (const ing of allIngredients.value) {
    if (!ing.inventory_item_id) {
      continue
    }
    const row = draftRows.value[ing.id]
    if (row?.included) {
      list.push({
        ingredient: ing,
        inventoryItemId: ing.inventory_item_id,
        actualQuantity: row.actualQuantity.trim(),
      })
    }
  }
  return list
})

const aggregatedBatches = computed<AggregatedBatch[]>(() => {
  const grouped = new Map<string, { names: string[]; quantities: string[]; unit: string }>()
  for (const entry of selectedEntries.value) {
    if (!isPositiveDecimal3(entry.actualQuantity)) {
      continue
    }
    const existing = grouped.get(entry.inventoryItemId)
    if (!existing) {
      grouped.set(entry.inventoryItemId, {
        names: [entry.ingredient.display_name],
        quantities: [entry.actualQuantity],
        unit: entry.ingredient.unit,
      })
    } else {
      if (!existing.names.includes(entry.ingredient.display_name)) {
        existing.names.push(entry.ingredient.display_name)
      }
      existing.quantities.push(entry.actualQuantity)
    }
  }
  const result: AggregatedBatch[] = []
  for (const [inventoryItemId, g] of grouped.entries()) {
    const totalQuantity = sumDecimals(g.quantities)
    const stock = stockMap.value[inventoryItemId]
    const exceedsStock =
      stock?.status === 'ok' &&
      stock.item.unit === g.unit &&
      compareDecimal(totalQuantity, stock.item.quantity) > 0
    result.push({
      inventoryItemId,
      names: g.names,
      rowCount: g.quantities.length,
      totalQuantity,
      unit: g.unit,
      stock,
      exceedsStock,
    })
  }
  return result
})

const shortBatchIds = computed<Set<string>>(() => {
  const set = new Set<string>()
  for (const b of aggregatedBatches.value) {
    if (b.exceedsStock) {
      set.add(b.inventoryItemId)
    }
  }
  return set
})

const hasStockLoading = computed(() =>
  selectedEntries.value.some((e) => stockMap.value[e.inventoryItemId]?.status === 'loading'),
)

const blockReason = computed<string>(() => {
  if (!plan.value || plan.value.status !== 'draft') {
    return ''
  }
  if (!plan.value.ai_provider || !plan.value.ai_provider.trim()) {
    return '该计划信息不完整，暂无法确认扣减，请重新生成计划。'
  }
  // 过敏原核对是**安全项**，三条都要 fail-closed：
  //   ① 偏好还在加载 → 还没核对完，不能确认；
  //   ② 偏好读取失败 → 核对没做成，不能确认（上方告警里有「重试核对」）；
  //   ③ 核对出冲突 → 必须勾选「我已核对成分」。
  // 服务端只在**建草稿时**按精确名硬拦截，confirm() 不复核 → 这里一旦放开门禁就没有第二道。
  if (prefsLoading.value) {
    return '正在核对过敏原设置，请稍候…'
  }
  if (prefsUnavailable.value) {
    return '未能读取你的个人偏好，无法完成过敏原核对，请重试后再确认扣减。'
  }
  if (hasAllergen.value && !constraintAcknowledged.value) {
    return '计划中出现了你设置的过敏原，请先核对成分并勾选确认后再执行扣减。'
  }
  if (hasStockLoading.value) {
    return '正在核对关联库存余量，请稍候…'
  }
  if (!hasBindableIngredient.value) {
    return '当前计划所有用料均未匹配现有库存，暂无法执行扣减确认；可前往采购清单手动添加或先补充库存。'
  }
  if (selectedEntries.value.length === 0) {
    return '至少需要勾选 1 项关联库存的食材用量，才能执行扣减。'
  }
  if (selectedEntries.value.length > MAX_CONFIRM_ITEMS) {
    return `单次确认最多支持 ${MAX_CONFIRM_ITEMS} 项用料，当前已勾选 ${selectedEntries.value.length} 项。`
  }
  for (const entry of selectedEntries.value) {
    if (!entry.ingredient.unit.trim()) {
      return `「${entry.ingredient.display_name}」缺少有效单位，暂不支持扣减，请取消勾选。`
    }
    if (!hasValidPlanUnit(entry.ingredient.unit)) {
      return `「${entry.ingredient.display_name}」单位格式含首尾空格（${formatUnitForMismatch(entry.ingredient.unit)}），暂不支持扣减，请取消勾选。`
    }
    const s = stockMap.value[entry.inventoryItemId]
    if (s?.status === 'not_found') {
      return `「${entry.ingredient.display_name}」关联库存已不存在，请取消勾选后再确认。`
    }
    if (s?.status === 'ok' && s.item.unit !== entry.ingredient.unit) {
      return `「${entry.ingredient.display_name}」与库存单位不一致（${formatUnitForMismatch(s.item.unit)} ≠ ${formatUnitForMismatch(entry.ingredient.unit)}），暂不支持自动换算，请取消勾选。`
    }
    if (!isPositiveDecimal3(entry.actualQuantity)) {
      return `「${entry.ingredient.display_name}」的实际用量需大于 0 且最多 3 位小数。`
    }
  }
  return ''
})

// 若校验阻断条件在确认框打开期间出现（且非提交在途），自动关框避免弹窗静默无响应。
watch(blockReason, (reason) => {
  if (reason && confirmDialogVisible.value && !confirming.value) {
    confirmDialogVisible.value = false
  }
})

const missingGapCount = computed<number>(() => {
  if (!plan.value || plan.value.status !== 'confirmed') {
    return 0
  }
  return allIngredients.value.filter((ing) => calculateMissingGap(ing) !== null).length
})

const unquantifiedMissingCount = computed<number>(() => {
  if (!plan.value || plan.value.status !== 'confirmed') {
    return 0
  }
  return allIngredients.value.filter((ing) => isUnquantifiedMissingIngredient(ing)).length
})

function buildConfirmPayload(): MealPlanConfirmItem[] {
  return selectedEntries.value.map((e) => ({
    meal_plan_ingredient_id: e.ingredient.id,
    inventory_item_id: e.inventoryItemId,
    actual_quantity: e.actualQuantity,
    unit: e.ingredient.unit.trim(),
  }))
}

function resolveIdempotencyKey(items: MealPlanConfirmItem[]): string {
  const fp = buildConfirmFingerprint(planId.value, items)
  if (cachedIdempotency && cachedIdempotency.fingerprint === fp) {
    return cachedIdempotency.key
  }
  const key = generateUuidV4()
  cachedIdempotency = { fingerprint: fp, key }
  return key
}

function applyConfirmedSnapshot(result: MealPlanConfirmResult, submitted: MealPlanConfirmItem[]): void {
  const cur = detailState.data.value
  if (!cur) {
    return
  }
  const submittedById = new Map(submitted.map((s) => [s.meal_plan_ingredient_id, s]))
  const missingIds = new Set(result.missing.map((m) => m.meal_plan_ingredient_id))
  const updatedItems = safePlanItems(cur).map((item) => ({
    ...item,
    ingredients: safeIngredients(item).map((ing) => {
      const sub = submittedById.get(ing.id)
      return {
        ...ing,
        actual_quantity: sub ? sub.actual_quantity : null,
        is_missing: missingIds.has(ing.id),
      }
    }),
  }))
  detailState.data.value = {
    ...cur,
    status: result.status,
    confirmed_at: result.confirmed_at,
    items: updatedItems,
  }
}

function openConfirmDialog(): void {
  if (blockReason.value || confirming.value) {
    return
  }
  confirmError.value = null
  confirmDialogVisible.value = true
}

async function onExecuteConfirm(): Promise<void> {
  if (!plan.value || confirming.value) {
    return
  }
  if (blockReason.value) {
    confirmDialogVisible.value = false
    return
  }
  const sessionCtx = plannerSession.captureSessionContext()
  const opSeq = viewSeq
  const targetPlanId = plan.value.id
  const items = buildConfirmPayload()
  const key = resolveIdempotencyKey(items)
  confirming.value = true
  confirmError.value = null
  try {
    const result = await mealPlansApi.confirm(targetPlanId, { items }, key)
    if (opSeq !== viewSeq || !plannerSession.isSessionContextValid(sessionCtx)) {
      return
    }
    confirmResult.value = result
    applyConfirmedSnapshot(result, items)
    if (plan.value) {
      plannerSession.recordPlan(
        {
          id: plan.value.id,
          title: plan.value.title,
          plan_date: plan.value.plan_date,
          status: plan.value.status,
          ai_provider: plan.value.ai_provider,
        },
        false,
      )
    }
    clearDraftWorkingState(targetPlanId)
    confirmDialogVisible.value = false
    cachedIdempotency = null
    ElMessage.success('已确认用量并完成库存扣减')
    // 非破坏性后台同步：若刷新失败不覆盖已成功的扣减结果；切页后丢弃过期响应。
    try {
      const fresh = await mealPlansApi.getDetail(targetPlanId)
      if (opSeq !== viewSeq || !plannerSession.isSessionContextValid(sessionCtx)) {
        return
      }
      if (fresh.status === 'confirmed') {
        detailState.data.value = fresh
      }
      refreshWarning.value = ''
    } catch {
      if (opSeq !== viewSeq || !plannerSession.isSessionContextValid(sessionCtx)) {
        return
      }
      refreshWarning.value = '库存扣减已成功，但刷新最新详情失败，可稍后手动刷新页面。'
    }
  } catch (e) {
    if (opSeq !== viewSeq || !plannerSession.isSessionContextValid(sessionCtx)) {
      return
    }
    const err = e as NormalizedError
    confirmDialogVisible.value = false
    if (err.code === 'UNAUTHENTICATED') {
      return
    }
    if (err.code === 'INSUFFICIENT_STOCK') {
      confirmError.value = { message: mapErrorMessage(err), requestId: err.requestId }
      if (plan.value) {
        void fetchBoundStocks(plan.value)
      }
      return
    }
    if (err.code === 'STATE_CONFLICT') {
      try {
        const fresh = await mealPlansApi.getDetail(targetPlanId)
        if (opSeq !== viewSeq || !plannerSession.isSessionContextValid(sessionCtx)) {
          return
        }
        detailState.data.value = fresh
        if (fresh.status === 'confirmed') {
          cachedIdempotency = null
          plannerSession.recordPlan(
            {
              id: fresh.id,
              title: fresh.title,
              plan_date: fresh.plan_date,
              status: fresh.status,
              ai_provider: fresh.ai_provider,
            },
            false,
          )
          clearDraftWorkingState(fresh.id)
          ElMessage.info('该计划已被确认，已同步最新状态')
          return
        }
        // 仍为草稿：可能是关联库存已归档或幂等键冲突 → 轮换 Key 并刷新库存，不自动重发。
        cachedIdempotency = null
        void fetchBoundStocks(fresh)
        confirmError.value = {
          message: '库存状态已更新，请核对最新用量后重试',
          requestId: err.requestId,
        }
      } catch {
        if (opSeq !== viewSeq || !plannerSession.isSessionContextValid(sessionCtx)) {
          return
        }
        cachedIdempotency = null
        confirmError.value = { message: mapErrorMessage(err), requestId: err.requestId }
      }
      return
    }
    if (err.code === 'RESOURCE_NOT_FOUND') {
      cachedIdempotency = null
      confirmError.value = {
        message: '计划或关联库存已不存在，请刷新后核对',
        requestId: err.requestId,
      }
      if (plan.value) {
        void fetchBoundStocks(plan.value)
      }
      return
    }
    // 400 / 500 / NETWORK_ERROR：保留 cachedIdempotency，确保原样重试幂等。
    confirmError.value = { message: mapErrorMessage(err), requestId: err.requestId }
  } finally {
    if (opSeq === viewSeq) {
      confirming.value = false
    }
  }
}

async function onImportShopping(): Promise<void> {
  if (!plan.value || plan.value.status !== 'confirmed' || importing.value) {
    return
  }
  const opSeq = viewSeq
  const targetPlanId = plan.value.id
  importing.value = true
  importError.value = null
  importMessage.value = ''
  try {
    const res = await shoppingApi.importFromMealPlan(targetPlanId)
    if (opSeq !== viewSeq) {
      return
    }
    importAlertType.value = res.created_count > 0 ? 'success' : 'info'
    importMessage.value = formatShoppingImportMessage(res, {
      hasUnquantifiedMissing: unquantifiedMissingCount.value > 0,
    })
  } catch (e) {
    if (opSeq !== viewSeq) {
      return
    }
    const err = e as NormalizedError
    if (err.code === 'UNAUTHENTICATED') {
      return
    }
    importError.value = { message: mapErrorMessage(err), requestId: err.requestId }
  } finally {
    if (opSeq === viewSeq) {
      importing.value = false
    }
  }
}

function goHome(): void {
  void router?.push({ name: 'home' }).catch(() => {})
}
function goPlanner(): void {
  void router?.push({ name: 'planner' }).catch(() => {})
}
function goShopping(): void {
  void router?.push({ name: 'shopping' }).catch(() => {})
}
function goInventoryCreate(): void {
  void router?.push({ name: 'ingredient-form' }).catch(() => {})
}
</script>

<template>
  <div>
    <AiPrivacyNotice compact />
    <PageHeader
      :title="plan ? (plan.title.trim() || 'AI 膳食计划') : '膳食计划详情'"
      description="核对菜谱与食材用量，确认后将同步扣减库存"
      page-id="UI-08"
    >
      <template #actions>
        <el-button @click="goPlanner">
          新建膳食规划
        </el-button>
      </template>
    </PageHeader>

    <el-empty v-if="!hasValidPlanId" description="未找到该膳食计划，请从膳食规划或首页进入。">
      <div class="empty-actions">
        <el-button type="primary" @click="goPlanner">
          返回膳食规划
        </el-button>
        <el-button @click="goHome">
          返回首页
        </el-button>
      </div>
    </el-empty>

    <FourState
      v-else
      :loading="detailState.loading.value && !plan"
      :error="detailState.error.value"
      :empty="!detailState.loading.value && !detailState.error.value && !plan"
      empty-text="未找到该膳食计划"
      @retry="loadPlan"
    >
      <template #error-actions>
        <el-button @click="goPlanner">
          返回膳食规划
        </el-button>
        <el-button @click="goHome">
          返回首页
        </el-button>
      </template>
      <template v-if="plan">
        <el-alert
          v-if="plan.status === 'draft'"
          type="info"
          :closable="false"
          title="当前计划待确认，确认前不会扣减库存。"
          class="plan-banner"
        />
        <section
          v-if="plan.status === 'draft' && draftNotices && draftNotices.warnings.length > 0"
          class="plan-banner draft-notice draft-notice--warning"
          aria-label="AI 生成提示"
        >
          <div class="draft-notice-title">
            AI 生成提示
          </div>
          <ul class="notice-list">
            <li v-for="(msg, idx) in draftNotices.warnings" :key="idx">
              {{ msg }}
            </li>
          </ul>
        </section>
        <section
          v-if="plan.status === 'draft' && draftNotices && draftNotices.constraintNotes.length > 0"
          class="plan-banner draft-notice draft-notice--info"
          aria-label="约束说明"
        >
          <div class="draft-notice-title">
            约束说明
          </div>
          <ul class="notice-list">
            <li v-for="(note, idx) in draftNotices.constraintNotes" :key="idx">
              {{ note }}
            </li>
          </ul>
        </section>
        <el-alert
          v-if="refreshWarning"
          type="warning"
          :closable="false"
          :title="refreshWarning"
          class="plan-banner"
        />

        <div class="plan-meta">
          <span>计划日期：{{ plan.plan_date }}</span>
          <span class="plan-status" :class="`plan-status--${plan.status}`">
            {{ plan.status === 'confirmed' ? '已确认' : '待确认' }}
          </span>
        </div>

        <div v-if="constraints.length > 0" class="constraint-chips">
          <span v-for="c in constraints" :key="c.key" class="constraint-chip">
            {{ c.label }}：{{ c.value }}
          </span>
        </div>

        <el-alert
          v-if="prefsUnavailable && plan.status === 'draft'"
          type="warning"
          :closable="false"
          title="未能读取你的个人偏好，本次没有做过敏原核对。"
          class="plan-banner"
        >
          <div class="prefs-retry">
            <span>为避免漏掉过敏原，确认扣减已暂停。</span>
            <el-button size="small" :loading="prefsLoading" @click="loadPreferences">
              重试核对
            </el-button>
          </div>
        </el-alert>

        <PlanConstraintAlert
          v-if="plan.status === 'draft'"
          :conflicts="constraintConflicts"
          :acknowledged="constraintAcknowledged"
          @update:acknowledged="constraintAcknowledged = $event"
        />

        <PlanDishCard
          v-for="item in plan.items"
          :key="item.id"
          :item="item"
          :status="plan.status"
          :draft-rows="draftRows"
          :stock-map="stockMap"
          :short-batch-ids="shortBatchIds"
          :has-bindable-ingredients="hasBindableIngredient"
          :disabled="confirming"
          @update-row="onUpdateRow"
          @retry-stock="onRetryStock"
        />

        <PlanConfirmSummary
          :plan="plan"
          :aggregated-batches="aggregatedBatches"
          :selected-count="selectedEntries.length"
          :block-reason="blockReason"
          :confirming="confirming"
          :confirm-error="confirmError"
          :confirm-result="confirmResult"
          :missing-gap-count="missingGapCount"
          :unquantified-missing-count="unquantifiedMissingCount"
          :no-bindable-ingredients="!hasBindableIngredient"
          :importing="importing"
          :import-message="importMessage"
          :import-alert-type="importAlertType"
          :import-error="importError"
          @request-confirm="openConfirmDialog"
          @import-shopping="onImportShopping"
          @go-shopping="goShopping"
          @go-inventory-create="goInventoryCreate"
        />
      </template>
    </FourState>

    <ConfirmDialog
      v-model="confirmDialogVisible"
      title="确认扣减库存"
      confirm-text="确认扣减"
      :loading="confirming"
      @confirm="onExecuteConfirm"
    >
      <p class="confirm-intro">
        即将按以下实际用量扣减库存，确认后计划将锁定不可修改：
      </p>
      <ul class="confirm-items">
        <li v-for="entry in selectedEntries" :key="entry.ingredient.id">
          {{ entry.ingredient.display_name }}：<QuantityText :quantity="entry.actualQuantity" :unit="entry.ingredient.unit" />
        </li>
      </ul>
      <div v-if="aggregatedBatches.some((b) => b.rowCount > 1)" class="confirm-merged">
        <strong>同库存合并扣减：</strong>
        <ul class="confirm-items">
          <li v-for="b in aggregatedBatches.filter((batch) => batch.rowCount > 1)" :key="b.inventoryItemId">
            {{ b.names.join(' / ') }}：<QuantityText :quantity="b.totalQuantity" :unit="b.unit" />
          </li>
        </ul>
      </div>
      <el-alert
        v-if="aggregatedBatches.some((b) => b.exceedsStock)"
        type="warning"
        :closable="false"
        title="部分食材预计扣减量超过当前库存，请核对调整后再确认。"
        class="confirm-warn"
      />
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.plan-banner {
  margin-bottom: 12px;
}
.prefs-retry {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}
.draft-notice {
  border: 1px solid var(--pp-line);
  border-radius: 8px;
  padding: 10px 14px;
  font-size: 13px;
}
.draft-notice--warning {
  background: #fff8eb;
  border-color: #f3d19e;
  color: #7c4a00;
}
.draft-notice--info {
  background: #f8fafc;
  border-color: #cbd5e1;
  color: #334155;
}
.draft-notice-title {
  font-weight: 600;
  font-size: 13px;
}
.notice-list {
  margin: 4px 0 0;
  padding-left: 18px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.plan-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
  font-size: 13px;
  color: #475569;
}
.plan-status {
  padding: 2px 10px;
  border-radius: 10px;
  font-size: 12px;
  font-weight: 600;
}
.plan-status--draft {
  background: #fff1d8;
  color: #8a5a00;
}
.plan-status--confirmed {
  background: #e8f5e9;
  color: #1e6f30;
}
.constraint-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 16px;
}
.constraint-chip {
  font-size: 12px;
  background: #f1f5f9;
  color: #334155;
  padding: 3px 10px;
  border-radius: 12px;
}
.confirm-intro {
  margin: 0 0 8px;
  font-size: 13px;
}
.confirm-items {
  margin: 0 0 10px;
  padding-left: 20px;
  font-size: 13px;
  line-height: 1.7;
}
.confirm-merged {
  padding-top: 8px;
  border-top: 1px dashed var(--pp-line);
  font-size: 13px;
}
.confirm-warn {
  margin-top: 8px;
}
.empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
}
.empty-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
</style>
