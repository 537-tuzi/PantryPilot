import { beforeEach, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

import PlanConfirmSummary from '@/components/mealPlan/PlanConfirmSummary.vue'
import type { AggregatedBatch } from '@/components/mealPlan/PlanConfirmSummary.vue'
import PlanDishCard from '@/components/mealPlan/PlanDishCard.vue'
import type { DraftIngredientRow } from '@/components/mealPlan/PlanDishCard.vue'
import type {
  InventoryItem,
  MealPlanDetail,
  MealPlanIngredientDetail,
  MealPlanItemDetail,
} from '@/types/api'
import type { StockLookupState } from '@/utils/mealPlanSnapshot'

/**
 * 补齐 mealPlan 下两个零覆盖组件的回归用例 —— 它们承载 AT-06「确认扣减」的核心语义：
 * - 同一批次跨菜品合并，**只扣一次**（ADR-0002）
 * - 确认前**绝不扣减库存**
 * - 库存不足要**显式告知**，且阻止确认
 */

beforeEach(() => {
  setActivePinia(createPinia())
})

function stockItem(over: Partial<InventoryItem> = {}): InventoryItem {
  return {
    id: 'inv-1',
    ingredient_id: null,
    display_name: '牛奶',
    quantity: '1.000',
    unit: '盒',
    purchase_date: null,
    expiry_date: null,
    storage_location: '冷藏',
    status: 'normal',
    version: 1,
    archived_at: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...over,
  }
}

function ingredient(over: Partial<MealPlanIngredientDetail> = {}): MealPlanIngredientDetail {
  return {
    id: 'ing-1',
    inventory_item_id: 'inv-1',
    display_name: '牛奶',
    required_quantity: '2.000',
    actual_quantity: null,
    unit: '盒',
    is_missing: false,
    ...over,
  }
}

function dish(over: Partial<MealPlanItemDetail> = {}): MealPlanItemDetail {
  return {
    id: 'item-1',
    recipe_id: null,
    recipe_snapshot: { name: '牛奶燕麦', servings: 2, estimated_minutes: 15 },
    sort_order: 0,
    recipe: null,
    ingredients: [ingredient()],
    ...over,
  }
}

function plan(over: Partial<MealPlanDetail> = {}): MealPlanDetail {
  return {
    id: 'plan-1',
    plan_date: '2026-12-01',
    title: '今日方案',
    request_constraints: { servings: 2 },
    status: 'draft',
    ai_provider: 'manual',
    confirmed_at: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    items: [dish()],
    ...over,
  }
}

function batch(over: Partial<AggregatedBatch> = {}): AggregatedBatch {
  return {
    inventoryItemId: 'inv-1',
    names: ['牛奶燕麦'],
    rowCount: 1,
    totalQuantity: '2.000',
    unit: '盒',
    stock: { status: 'ok', item: stockItem() },
    exceedsStock: false,
    ...over,
  }
}

function mountSummary(props: Record<string, unknown> = {}) {
  return mount(PlanConfirmSummary, {
    props: {
      plan: plan(),
      aggregatedBatches: [batch()],
      selectedCount: 1,
      blockReason: '',
      confirming: false,
      confirmError: null,
      confirmResult: null,
      missingGapCount: 0,
      importing: false,
      importMessage: '',
      importError: null,
      ...props,
    },
  })
}

// ---------------------------------------------------------------- PlanConfirmSummary

it('PlanConfirmSummary 明确写出"确认前不会扣减库存"', () => {
  const w = mountSummary()
  expect(w.text()).toContain('确认前不会扣减库存')
  w.unmount()
})

it('PlanConfirmSummary 同一批次跨菜品合并时标注出来（只扣一次）', () => {
  const w = mountSummary({
    aggregatedBatches: [
      batch({ rowCount: 2, names: ['牛奶燕麦', '水果杯'], totalQuantity: '3.000' }),
    ],
  })
  expect(w.text()).toContain('跨菜品合并扣减')
  expect(w.text()).toContain('3盒')
  w.unmount()
})

it('PlanConfirmSummary 库存不足时显式标注，并阻止确认', () => {
  const w = mountSummary({
    aggregatedBatches: [batch({ exceedsStock: true })],
    blockReason: '牛奶库存不足',
  })
  expect(w.text()).toContain('库存不足')
  expect(w.text()).toContain('牛奶库存不足')
  w.unmount()
})

it('PlanConfirmSummary 没有可扣减项时说明当前未勾选任何可扣减库存项', () => {
  const w = mountSummary({ aggregatedBatches: [] })
  expect(w.text()).toContain('当前未勾选任何可扣减库存项')
  w.unmount()
})

it('PlanConfirmSummary 计划已确认后不再展示扣减汇总', () => {
  const w = mountSummary({ plan: plan({ status: 'confirmed', confirmed_at: '2026-12-01T10:00:00Z' }) })
  expect(w.text()).not.toContain('扣减汇总')
  w.unmount()
})

it('PlanConfirmSummary 点击确认时 emit request-confirm', async () => {
  const w = mountSummary()
  const btn = w.findAll('button').find((b) => b.text().includes('确认'))
  expect(btn).toBeTruthy()
  await btn!.trigger('click')
  expect(w.emitted('request-confirm')).toBeTruthy()
  w.unmount()
})

it('PlanConfirmSummary 确认进行中时不再重复触发确认', async () => {
  const w = mountSummary({ confirming: true })
  const btn = w.findAll('button').find((b) => b.text().includes('确认'))
  if (btn && !(btn.element as HTMLButtonElement).disabled) {
    await btn.trigger('click')
  }
  expect(w.emitted('request-confirm')).toBeFalsy()
  w.unmount()
})

// ---------------------------------------------------------------- PlanDishCard

function mountDish(props: Record<string, unknown> = {}) {
  return mount(PlanDishCard, {
    props: {
      item: dish(),
      status: 'draft',
      draftRows: {} as Record<string, DraftIngredientRow>,
      stockMap: {} as Record<string, StockLookupState>,
      shortBatchIds: new Set<string>(),
      ...props,
    },
  })
}

it('PlanDishCard 显示菜名、份数与预计时间', () => {
  const w = mountDish()
  const text = w.text()
  expect(text).toContain('牛奶燕麦')
  expect(text).toContain('2 人份')
  expect(text).toContain('15 分钟')
  w.unmount()
})

it('PlanDishCard 显示每个用料的需求数量', () => {
  const w = mountDish()
  expect(w.text()).toContain('牛奶')
  expect(w.text()).toContain('需求')
  // 数量按展示口径去尾零："2.000" → "2盒"
  expect(w.text()).toContain('需求：2盒')
  w.unmount()
})

it('PlanDishCard 用料未绑定库存时说明可加入采购清单', () => {
  const w = mountDish({
    item: dish({ ingredients: [ingredient({ inventory_item_id: null })] }),
  })
  expect(w.text()).toContain('库存暂无')
  w.unmount()
})

it('PlanDishCard 库存查询中给出等待提示', () => {
  const w = mountDish({ stockMap: { 'inv-1': { status: 'loading' } } })
  expect(w.text()).toContain('查询库存中')
  w.unmount()
})

it('PlanDishCard 库存不足且已勾选扣减的批次行带醒目标记', () => {
  const included: Record<string, DraftIngredientRow> = {
    'ing-1': { included: true, actualQuantity: '2.000' },
  }
  const w = mountDish({ shortBatchIds: new Set(['inv-1']), draftRows: included })
  expect(w.find('.ing-row--short').exists()).toBe(true)
  w.unmount()
})

it('PlanDishCard 未勾选扣减时不标记为缺货行', () => {
  const notIncluded: Record<string, DraftIngredientRow> = {
    'ing-1': { included: false, actualQuantity: '' },
  }
  const w = mountDish({ shortBatchIds: new Set(['inv-1']), draftRows: notIncluded })
  expect(w.find('.ing-row--short').exists()).toBe(false)
  w.unmount()
})

it('PlanDishCard 非草稿态不展示编辑控件', () => {
  const draft = mountDish({ status: 'draft' })
  const confirmed = mountDish({ status: 'confirmed' })
  expect(draft.find('.ing-draft-controls').exists()).toBe(true)
  expect(confirmed.find('.ing-draft-controls').exists()).toBe(false)
  draft.unmount()
  confirmed.unmount()
})
