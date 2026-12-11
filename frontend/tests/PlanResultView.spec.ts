import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/mealPlans', () => ({ getDetail: vi.fn(), confirm: vi.fn() }))
vi.mock('@/api/inventory', () => ({ get: vi.fn() }))
vi.mock('@/api/shopping', () => ({ importFromMealPlan: vi.fn() }))
// 计划详情页会读用户偏好做过敏原兜底扫描（BUG-004）；不 mock 会真的发网络请求。
vi.mock('@/api/preferences', () => ({ getPreferences: vi.fn() }))

import * as inventoryApi from '@/api/inventory'
import * as mealPlansApi from '@/api/mealPlans'
import * as preferencesApi from '@/api/preferences'
import * as shoppingApi from '@/api/shopping'
import ShoppingItemRow from '@/components/shopping/ShoppingItemRow.vue'
import type { InventoryItem, MealPlanConfirmResult, MealPlanDetail, ShoppingItem } from '@/types/api'
import {
  buildConfirmFingerprint,
  calculateMissingGap,
  clearAllPlanDraftNotices,
  clearPlanDraftNotices,
  formatShoppingImportMessage,
  parseRecipeSnapshot,
  parseRequestConstraints,
  readPlanDraftNotices,
  stashPlanDraftNotices,
} from '@/utils/mealPlanSnapshot'
import PlanResultView from '@/views/PlanResultView.vue'

const PLAN_A = '11111111-1111-4111-8111-111111111111'
const PLAN_B = '22222222-2222-4222-8222-222222222222'
const ING_1 = '33333333-3333-4333-8333-333333333331'
const ING_2 = '33333333-3333-4333-8333-333333333332'
const ING_3 = '33333333-3333-4333-8333-333333333333'
const INV_EGG = '44444444-4444-4444-8444-444444444441'
const INV_TOMATO = '44444444-4444-4444-8444-444444444442'

function stockItem(over: Partial<InventoryItem> = {}): InventoryItem {
  return {
    id: INV_EGG,
    ingredient_id: null,
    display_name: '鸡蛋',
    quantity: '6.000',
    unit: '个',
    purchase_date: '2026-11-28',
    expiry_date: '2026-12-03',
    storage_location: '冷藏',
    status: 'normal',
    version: 1,
    archived_at: null,
    created_at: '2026-11-28T00:00:00Z',
    updated_at: '2026-11-28T00:00:00Z',
    ...over,
  }
}

function makePlan(over: Partial<MealPlanDetail> = {}): MealPlanDetail {
  return {
    id: PLAN_A,
    plan_date: '2026-11-30',
    title: '周日晚餐方案',
    request_constraints: { servings: 2, max_cooking_minutes: 30, use_expiring_first: true, allergens: ['花生'] },
    status: 'draft',
    ai_provider: 'manual',
    confirmed_at: null,
    created_at: '2026-11-30T00:00:00Z',
    updated_at: '2026-11-30T00:00:00Z',
    items: [
      {
        id: 'item-1',
        recipe_id: 'rec-1',
        recipe_snapshot: {
          name: '番茄炒蛋',
          steps: ['打散鸡蛋', '番茄切块翻炒出汁'],
        },
        sort_order: 1,
        recipe: {
          id: 'rec-1',
          user_id: null,
          name: '番茄炒蛋',
          description: '家常快手菜',
          servings: 2,
          estimated_minutes: 15,
          source_type: 'manual',
        },
        ingredients: [
          {
            id: ING_1,
            inventory_item_id: INV_EGG,
            display_name: '鸡蛋',
            required_quantity: '2.000',
            actual_quantity: null,
            unit: '个',
            is_missing: false,
          },
          {
            id: ING_2,
            inventory_item_id: null,
            display_name: '葱花',
            required_quantity: '10.000',
            actual_quantity: null,
            unit: 'g',
            is_missing: true,
          },
        ],
      },
    ],
    ...over,
  }
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { render: () => null } },
      { path: '/planner', name: 'planner', component: { render: () => null } },
      { path: '/shopping', name: 'shopping', component: { render: () => null } },
      { path: '/inventory/new', name: 'ingredient-form', component: { render: () => null } },
      { path: '/plans/:id', name: 'plan-result', component: PlanResultView },
    ],
  })
}

async function mountPlan(id: string = PLAN_A) {
  const router = makeRouter()
  router.push(`/plans/${id}`)
  await router.isReady()
  const w = mount(PlanResultView, { global: { plugins: [router] } })
  await flushPromises()
  return { w, router }
}

beforeEach(() => {
  clearAllPlanDraftNotices()
  setActivePinia(createPinia())
  vi.clearAllMocks()
  vi.mocked(inventoryApi.get).mockResolvedValue(stockItem())
  // 默认「首设态」：偏好未设置 = 没有过敏原约束
  vi.mocked(preferencesApi.getPreferences).mockRejectedValue({
    code: 'RESOURCE_NOT_FOUND',
    message: 'not found',
    requestId: '',
    status: 404,
  })
})

it('工具函数：安全解析快照与约束、1:1 幂等指纹、4 种导入文案', () => {
  expect(parseRecipeSnapshot(null).steps).toEqual([])
  expect(parseRecipeSnapshot({ name: ' 蛋汤 ', steps: ['烧水', 123, ''] })).toMatchObject({
    name: '蛋汤',
    steps: ['烧水'],
  })
  const chips = parseRequestConstraints({ servings: 2, use_expiring_first: true, allergens: ['花生', '海鲜'] })
  expect(chips).toContainEqual({ key: 'servings', label: '用餐人数', value: '2 人' })
  expect(chips).toContainEqual({ key: 'use_expiring_first', label: '优先消耗临期', value: '是' })
  expect(chips).toContainEqual({ key: 'allergens', label: '过敏原', value: '花生、海鲜' })

  const fp1 = buildConfirmFingerprint(PLAN_A, [
    { meal_plan_ingredient_id: ING_2, inventory_item_id: INV_TOMATO, actual_quantity: '1.5', unit: 'g' },
    { meal_plan_ingredient_id: ING_1, inventory_item_id: INV_EGG, actual_quantity: '2', unit: '个' },
  ])
  const fp2 = buildConfirmFingerprint(PLAN_A.toUpperCase(), [
    { meal_plan_ingredient_id: ING_1, inventory_item_id: INV_EGG, actual_quantity: '2.000', unit: '个' },
    { meal_plan_ingredient_id: ING_2, inventory_item_id: INV_TOMATO, actual_quantity: '1.500', unit: 'g' },
  ])
  expect(fp1).toBe(fp2)

  expect(formatShoppingImportMessage({ meal_plan_id: PLAN_A, created_count: 2, skipped_count: 1 })).toContain('新增 2 项')
  expect(formatShoppingImportMessage({ meal_plan_id: PLAN_A, created_count: 0, skipped_count: 3 })).toContain('均已在采购清单中')
  expect(formatShoppingImportMessage({ meal_plan_id: PLAN_A, created_count: 0, skipped_count: 0 })).toContain('没有需要补充')
})

it('非法 UUID 与 404 加载错误均提供返回膳食规划与返回首页引导', async () => {
  const { w, router } = await mountPlan('not-a-uuid')
  expect(mealPlansApi.getDetail).not.toHaveBeenCalled()
  expect(w.text()).toContain('未找到该膳食计划')
  await w.findAll('button').find((b) => b.text() === '返回膳食规划')!.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('planner')

  vi.mocked(mealPlansApi.getDetail).mockRejectedValueOnce({
    code: 'RESOURCE_NOT_FOUND',
    message: 'Not found',
    requestId: 'r404',
    status: 404,
  })
  const { w: wErr, router: routerErr } = await mountPlan(PLAN_A)
  expect(wErr.text()).toContain('资源不存在或已被删除')
  expect(wErr.findAll('button').some((b) => b.text() === '返回膳食规划')).toBe(true)
  await wErr.findAll('button').find((b) => b.text() === '返回首页')!.trigger('click')
  await flushPromises()
  expect(routerErr.currentRoute.value.name).toBe('home')
})

it('草稿态渲染菜谱/步骤/实时库存，确认扣减经二次确认带 meal_plan_ingredient_id 与 Idempotency-Key', async () => {
  vi.mocked(mealPlansApi.getDetail)
    .mockResolvedValueOnce(makePlan())
    .mockResolvedValueOnce(makePlan({ status: 'confirmed', confirmed_at: '2026-11-30T01:05:00Z' }))
  const confirmResp: MealPlanConfirmResult = {
    meal_plan_id: PLAN_A,
    status: 'confirmed',
    confirmed_at: '2026-11-30T01:05:00Z',
    deducted: [{ inventory_item_id: INV_EGG, delta_quantity: '-2.000', unit: '个' }],
    missing: [{ meal_plan_ingredient_id: ING_2, display_name: '葱花', required_quantity: '10.000', actual_quantity: null, unit: 'g' }],
  }
  vi.mocked(mealPlansApi.confirm).mockResolvedValue(confirmResp)

  const { w } = await mountPlan()
  expect(w.text()).toContain('当前计划待确认')
  expect(w.text()).toContain('番茄炒蛋')
  expect(w.text()).toContain('打散鸡蛋')
  expect(w.text()).toContain('当前库存：6个')
  expect(w.text()).toContain('库存暂无')

  const openBtn = w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))
  await openBtn!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('确认扣减库存')
  expect(w.text()).toContain('2个')

  const okBtn = w.findAll('button').find((b) => b.text() === '确认扣减')
  await okBtn!.trigger('click')
  await flushPromises()

  expect(mealPlansApi.confirm).toHaveBeenCalledTimes(1)
  const [calledPlanId, payload, key] = vi.mocked(mealPlansApi.confirm).mock.calls[0]
  expect(calledPlanId).toBe(PLAN_A)
  expect(payload).toEqual({
    items: [
      {
        meal_plan_ingredient_id: ING_1,
        inventory_item_id: INV_EGG,
        actual_quantity: '2.000',
        unit: '个',
      },
    ],
  })
  expect(key).toMatch(/^[0-9a-f-]{36}$/)
  expect(w.text()).toContain('计划已确认')
  expect(w.text()).toContain('2026-11-30 09:05')
})

it('确认 200 后后台 getDetail 刷新失败时，保留已确认结果且只展示非破坏性警告', async () => {
  vi.mocked(mealPlansApi.getDetail)
    .mockResolvedValueOnce(makePlan())
    .mockRejectedValueOnce({ code: 'NETWORK_ERROR', message: 'net', requestId: 'r1', status: 0 })
  vi.mocked(mealPlansApi.confirm).mockResolvedValue({
    meal_plan_id: PLAN_A,
    status: 'confirmed',
    confirmed_at: '2026-11-30T01:05:00Z',
    deducted: [{ inventory_item_id: INV_EGG, delta_quantity: '-2.000', unit: '个' }],
    missing: [],
  })

  const { w } = await mountPlan()
  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
  await flushPromises()

  expect(w.text()).toContain('计划已确认')
  expect(w.text()).toContain('库存扣减已成功，但刷新最新详情失败')
})

it('同内容网络失败重试复用同一 Idempotency-Key；修改用量后轮换新 Key', async () => {
  vi.mocked(mealPlansApi.getDetail).mockResolvedValue(makePlan())
  vi.mocked(mealPlansApi.confirm).mockRejectedValue({
    code: 'NETWORK_ERROR',
    message: 'timeout',
    requestId: 'req-net',
    status: 0,
  })

  const { w } = await mountPlan()
  // 第一次确认
  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('网络连接异常')
  expect(w.text()).not.toContain('req-net')

  // 原样重试 → 同一个 Idempotency-Key
  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
  await flushPromises()

  const key1 = vi.mocked(mealPlansApi.confirm).mock.calls[0][2]
  const key2 = vi.mocked(mealPlansApi.confirm).mock.calls[1][2]
  expect(key2).toBe(key1)

  // 修改数量 → 轮换新 Key
  await w.find('input[inputmode="decimal"]').setValue('3')
  await flushPromises()
  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
  await flushPromises()

  const key3 = vi.mocked(mealPlansApi.confirm).mock.calls[2][2]
  expect(key3).not.toBe(key1)
})

it('拦截空 ai_provider、404 已归档批次与单位不一致批次', async () => {
  // 1) 空 ai_provider
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce(makePlan({ ai_provider: '   ' }))
  const { w: w1 } = await mountPlan()
  expect(w1.text()).toContain('计划信息不完整')
  expect(w1.text()).not.toContain('ai_provider')
  expect(w1.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.attributes('disabled')).toBeDefined()

  // 2) 单位不一致（库存 盒 vs 计划 个）
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce(makePlan())
  vi.mocked(inventoryApi.get).mockResolvedValueOnce(stockItem({ unit: '盒' }))
  const { w: w2 } = await mountPlan()
  expect(w2.text()).toContain('单位不一致')
  expect(w2.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.attributes('disabled')).toBeDefined()

  // 3) 404 批次（自动取消勾选且确认按钮禁用）
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce(makePlan())
  vi.mocked(inventoryApi.get).mockRejectedValueOnce({ code: 'RESOURCE_NOT_FOUND', message: 'gone', requestId: '', status: 404 })
  const { w: w3 } = await mountPlan()
  expect(w3.text()).toContain('库存记录已不存在')
  expect(w3.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.attributes('disabled')).toBeDefined()
})

it('跨菜品同名共用批次展示合并扣减提示与弹窗合并区，409 INSUFFICIENT_STOCK 关框保输入并刷新库存', async () => {
  const sharedPlan = makePlan({
    items: [
      {
        id: 'd1',
        recipe_id: null,
        recipe_snapshot: { name: '番茄炒蛋' },
        sort_order: 1,
        recipe: null,
        ingredients: [
          { id: ING_1, inventory_item_id: INV_EGG, display_name: '鸡蛋', required_quantity: '2.000', actual_quantity: null, unit: '个', is_missing: false },
        ],
      },
      {
        id: 'd2',
        recipe_id: null,
        recipe_snapshot: { name: '紫菜蛋花汤' },
        sort_order: 2,
        recipe: null,
        ingredients: [
          { id: ING_3, inventory_item_id: INV_EGG, display_name: '鸡蛋', required_quantity: '3.000', actual_quantity: null, unit: '个', is_missing: false },
        ],
      },
    ],
  })
  vi.mocked(mealPlansApi.getDetail).mockResolvedValue(sharedPlan)
  vi.mocked(inventoryApi.get)
    .mockResolvedValueOnce(stockItem({ quantity: '6.000' }))
    .mockResolvedValueOnce(stockItem({ quantity: '4.000' }))
  vi.mocked(mealPlansApi.confirm).mockRejectedValueOnce({
    code: 'INSUFFICIENT_STOCK',
    message: 'Insufficient stock',
    requestId: 'req-409',
    status: 409,
  })

  const { w } = await mountPlan()
  expect(w.text()).toContain('跨菜品合并扣减')
  expect(w.text()).toContain('预计扣减：5个')

  // 修改第一行用量验证 409 后输入保留
  const qtyInputs = w.findAll('input[inputmode="decimal"]')
  await qtyInputs[0].setValue('2.5')
  await flushPromises()
  expect(w.text()).toContain('预计扣减：5.5个')

  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('同库存合并扣减')

  await w.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
  await flushPromises()

  expect(w.text()).toContain('库存不足')
  expect(w.text()).not.toContain('req-409')
  expect((w.findAll('input[inputmode="decimal"]')[0].element as HTMLInputElement).value).toBe('2.5')
  expect(inventoryApi.get).toHaveBeenCalledTimes(2)
  expect(mealPlansApi.confirm).toHaveBeenCalledTimes(1)
})

it('409 STATE_CONFLICT 若服务端已确认则同步为已确认态', async () => {
  vi.mocked(mealPlansApi.getDetail)
    .mockResolvedValueOnce(makePlan())
    .mockResolvedValueOnce(makePlan({ status: 'confirmed', confirmed_at: '2026-11-30T01:10:00Z' }))
  vi.mocked(mealPlansApi.confirm).mockRejectedValueOnce({
    code: 'STATE_CONFLICT',
    message: 'Meal plan was already confirmed',
    requestId: 'req-c',
    status: 409,
  })

  const { w } = await mountPlan()
  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
  await flushPromises()

  expect(w.text()).toContain('计划已确认')
})

it('已确认计划支持将缺失食材导入采购清单且可重复触发', async () => {
  vi.mocked(mealPlansApi.getDetail).mockResolvedValue(
    makePlan({
      status: 'confirmed',
      confirmed_at: '2026-11-30T01:05:00Z',
    }),
  )
  vi.mocked(shoppingApi.importFromMealPlan)
    .mockResolvedValueOnce({ meal_plan_id: PLAN_A, created_count: 1, skipped_count: 0 })
    .mockResolvedValueOnce({ meal_plan_id: PLAN_A, created_count: 0, skipped_count: 1 })

  const { w } = await mountPlan()
  const importBtn = w.findAll('button').find((b) => b.text().includes('将缺失食材加入采购清单'))
  expect(importBtn).toBeDefined()
  await importBtn!.trigger('click')
  await flushPromises()
  expect(shoppingApi.importFromMealPlan).toHaveBeenCalledWith(PLAN_A)
  expect(w.text()).toContain('已新增 1 项到采购清单')

  // 不永久禁用，再次点击展示已跳过提示
  await importBtn!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('缺失食材均已在采购清单中')
})

it('路由从 PLAN_A 切到 PLAN_B 时彻底重置并加载新计划', async () => {
  vi.mocked(mealPlansApi.getDetail)
    .mockResolvedValueOnce(makePlan({ id: PLAN_A, title: '计划甲' }))
    .mockResolvedValueOnce(makePlan({ id: PLAN_B, title: '计划乙', status: 'confirmed', confirmed_at: '2026-11-30T02:00:00Z' }))

  const { w, router } = await mountPlan(PLAN_A)
  expect(w.text()).toContain('计划甲')

  await router.push(`/plans/${PLAN_B}`)
  await flushPromises()
  expect(w.text()).toContain('计划乙')
  expect(w.text()).toContain('计划已确认')
  expect(mealPlansApi.getDetail).toHaveBeenCalledWith(PLAN_B)
})

it('ShoppingItemRow 展示来自膳食计划回链并跳转 UI-08', async () => {
  const router = makeRouter()
  router.push('/shopping')
  await router.isReady()
  const shopItem: ShoppingItem = {
    id: 's-1',
    display_name: '葱花',
    ingredient_id: null,
    quantity: '10.000',
    unit: 'g',
    status: 'pending',
    source_meal_plan_id: PLAN_A,
    created_at: '2026-11-30T00:00:00Z',
    updated_at: '2026-11-30T00:00:00Z',
  }
  const w = mount(ShoppingItemRow, { props: { item: shopItem }, global: { plugins: [router] } })
  const linkBtn = w.findAll('button').find((b) => b.text().includes('来自膳食计划'))
  expect(linkBtn).toBeDefined()
  await linkBtn!.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.fullPath).toBe(`/plans/${PLAN_A}`)
})

it('S1 竞态守卫：PLAN_A 确认与后台刷新在途切到 PLAN_B 时绝不污染 PLAN_B', async () => {
  let resolveConfirmA!: (v: MealPlanConfirmResult) => void
  vi.mocked(mealPlansApi.getDetail)
    .mockResolvedValueOnce(makePlan({ id: PLAN_A, title: '计划甲' }))
    .mockResolvedValueOnce(makePlan({ id: PLAN_B, title: '计划乙', status: 'draft' }))
  vi.mocked(mealPlansApi.confirm).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveConfirmA = resolve
      }),
  )

  const { w, router } = await mountPlan(PLAN_A)
  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
  await flushPromises()

  // 确认在途切到 PLAN_B
  await router.push(`/plans/${PLAN_B}`)
  await flushPromises()
  expect(w.text()).toContain('计划乙')

  // 旧请求 resolve，不得污染 PLAN_B 为已确认
  resolveConfirmA({
    meal_plan_id: PLAN_A,
    status: 'confirmed',
    confirmed_at: '2026-11-30T01:05:00Z',
    deducted: [{ inventory_item_id: INV_EGG, delta_quantity: '-2.000', unit: '个' }],
    missing: [],
  })
  await flushPromises()
  expect(w.text()).toContain('计划乙')
  expect(w.text()).toContain('当前计划待确认')
  expect(w.text()).not.toContain('计划已确认')
})

it('409 STATE_CONFLICT 仍为草稿时轮换 Idempotency-Key 并隐藏内部 requestId；部分扣减展示缺口', async () => {
  vi.mocked(mealPlansApi.getDetail)
    .mockResolvedValueOnce(makePlan())
    .mockResolvedValueOnce(makePlan())
    .mockResolvedValueOnce(
      makePlan({
        status: 'confirmed',
        confirmed_at: '2026-11-30T01:15:00Z',
        items: [
          {
            ...makePlan().items[0],
            ingredients: [
              { id: ING_1, inventory_item_id: INV_EGG, display_name: '鸡蛋', required_quantity: '2.000', actual_quantity: '1.000', unit: '个', is_missing: true },
            ],
          },
        ],
      }),
    )
  vi.mocked(mealPlansApi.confirm)
    .mockRejectedValueOnce({ code: 'STATE_CONFLICT', message: 'archived', requestId: 'req-sc', status: 409 })
    .mockResolvedValueOnce({
      meal_plan_id: PLAN_A,
      status: 'confirmed',
      confirmed_at: '2026-11-30T01:15:00Z',
      deducted: [{ inventory_item_id: INV_EGG, delta_quantity: '-1.000', unit: '个' }],
      missing: [{ meal_plan_ingredient_id: ING_1, display_name: '鸡蛋', required_quantity: '2.000', actual_quantity: '1.000', unit: '个' }],
    })

  const { w } = await mountPlan()
  await w.find('input[inputmode="decimal"]').setValue('1')
  await flushPromises()
  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('库存状态已更新')
  expect(w.text()).not.toContain('req-sc')

  // 再次提交 → 必须轮换新 Idempotency-Key，且确认后展示缺口 1个
  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
  await flushPromises()

  expect(vi.mocked(mealPlansApi.confirm).mock.calls[1][2]).not.toBe(
    vi.mocked(mealPlansApi.confirm).mock.calls[0][2],
  )
  expect(w.text()).toContain('缺 1个')
})

it('非法数量阻止确认，401 静默不重复报错，导入失败隐藏内部 requestId，取消确认不发请求', async () => {
  vi.mocked(mealPlansApi.getDetail).mockResolvedValue(makePlan())
  const { w } = await mountPlan()

  // 非法数量 0 与 4 位小数均阻止打开确认框
  const input = w.find('input[inputmode="decimal"]')
  await input.setValue('0')
  await flushPromises()
  expect(w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.attributes('disabled')).toBeDefined()

  await input.setValue('1.2345')
  await flushPromises()
  expect(w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.attributes('disabled')).toBeDefined()

  // 恢复合法值，点取消不发请求
  await input.setValue('2')
  await flushPromises()
  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '取消')!.trigger('click')
  await flushPromises()
  expect(mealPlansApi.confirm).not.toHaveBeenCalled()

  // 401 静默退出不渲染登录已过期内联告警
  vi.mocked(mealPlansApi.confirm).mockRejectedValueOnce({ code: 'UNAUTHENTICATED', message: 'expired', requestId: 'r401', status: 401 })
  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
  await flushPromises()
  expect(w.text()).not.toContain('登录已过期')

  // 导入失败展示友好报错且不暴露内部 requestId
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce(makePlan({ status: 'confirmed', confirmed_at: '2026-11-30T01:05:00Z' }))
  vi.mocked(shoppingApi.importFromMealPlan).mockRejectedValueOnce({ code: 'INTERNAL_SERVER_ERROR', message: 'boom', requestId: 'req-imp', status: 500 })
  const { w: w2 } = await mountPlan()
  await w2.findAll('button').find((b) => b.text().includes('将缺失食材加入采购清单'))!.trigger('click')
  await flushPromises()
  expect(w2.text()).toContain('系统繁忙')
  expect(w2.text()).not.toContain('req-imp')
})

it('PR#32 未定量食材（required_quantity=0.000）：默认不勾选不报红、展示适量、手动填量可确认，已确认与导入提示口径一致', async () => {
  const INV_SALT = '44444444-4444-4444-8444-444444444449'
  const ING_SALT = '33333333-3333-4333-8333-333333333339'
  const ING_PEPPER = '33333333-3333-4333-8333-333333333338'

  const draftWithUnquantified = makePlan({
    items: [
      {
        ...makePlan().items[0],
        ingredients: [
          { id: ING_1, inventory_item_id: INV_EGG, display_name: '鸡蛋', required_quantity: '2.000', actual_quantity: null, unit: '个', is_missing: false },
          { id: ING_SALT, inventory_item_id: INV_SALT, display_name: '食盐', required_quantity: '0.000', actual_quantity: null, unit: 'g', is_missing: true },
          { id: ING_PEPPER, inventory_item_id: null, display_name: '黑胡椒', required_quantity: '0.000', actual_quantity: null, unit: '', is_missing: true },
        ],
      },
    ],
  })

  vi.mocked(inventoryApi.get).mockImplementation(async (id) =>
    id === INV_SALT
      ? stockItem({ id: INV_SALT, display_name: '食盐', quantity: '100.000', unit: 'g' })
      : stockItem(),
  )
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce(draftWithUnquantified)

  const { w } = await mountPlan()
  expect(w.text()).toContain('适量（未定量）')
  expect(w.text()).toContain('库存暂无（未定量，需手动补充采购）')
  expect(w.text()).not.toContain('用量需大于 0')

  const checkboxes = w.findAll('input[type="checkbox"]')
  expect(checkboxes).toHaveLength(2)
  expect((checkboxes[0].element as HTMLInputElement).checked).toBe(true)
  expect((checkboxes[1].element as HTMLInputElement).checked).toBe(false)

  // 未定量项不勾选时可直接确认其他定量食材，手动勾选后必须填写大于 0 用量方可提交
  await checkboxes[1].setValue(true)
  await flushPromises()
  expect(w.text()).toContain('用量需大于 0，最多 3 位小数')
  const confirmTrigger = w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!
  expect(confirmTrigger.attributes('disabled')).toBeDefined()

  const qtyInputs = w.findAll('input[inputmode="decimal"]')
  await qtyInputs[1].setValue('2.5')
  await flushPromises()
  expect(confirmTrigger.attributes('disabled')).toBeUndefined()

  vi.mocked(mealPlansApi.confirm).mockResolvedValueOnce({
    meal_plan_id: PLAN_A,
    status: 'confirmed',
    confirmed_at: '2026-12-04T08:00:00Z',
    deducted: [
      { inventory_item_id: INV_EGG, delta_quantity: '-2.000', unit: '个' },
      { inventory_item_id: INV_SALT, delta_quantity: '-2.500', unit: 'g' },
    ],
    missing: [{ meal_plan_ingredient_id: ING_PEPPER, display_name: '黑胡椒', required_quantity: '0.000', actual_quantity: null, unit: '' }],
  })
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce({
    ...draftWithUnquantified,
    status: 'confirmed',
    confirmed_at: '2026-12-04T08:00:00Z',
    items: [
      {
        ...draftWithUnquantified.items[0],
        ingredients: [
          { id: ING_1, inventory_item_id: INV_EGG, display_name: '鸡蛋', required_quantity: '2.000', actual_quantity: '2.000', unit: '个', is_missing: false },
          { id: ING_SALT, inventory_item_id: INV_SALT, display_name: '食盐', required_quantity: '0.000', actual_quantity: '2.500', unit: 'g', is_missing: false },
          { id: ING_PEPPER, inventory_item_id: null, display_name: '黑胡椒', required_quantity: '0.000', actual_quantity: null, unit: '', is_missing: true },
        ],
      },
    ],
  })

  await confirmTrigger.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
  await flushPromises()

  expect(mealPlansApi.confirm).toHaveBeenCalledWith(
    PLAN_A,
    {
      items: [
        { meal_plan_ingredient_id: ING_1, inventory_item_id: INV_EGG, actual_quantity: '2.000', unit: '个' },
        { meal_plan_ingredient_id: ING_SALT, inventory_item_id: INV_SALT, actual_quantity: '2.5', unit: 'g' },
      ],
    },
    expect.any(String),
  )
  // 已确认态仅存在未定量缺失项：隐藏导入按钮并诚实提示手动补充，不出现“缺 0”
  expect(w.text()).not.toContain('缺 0')
  expect(w.text()).toContain('未定量（需手动补充采购）')
  expect(w.text()).toContain('有 1 项未定量食材，如需补充可前往采购清单手动添加')
  expect(w.findAll('button').find((b) => b.text().includes('将缺失食材加入采购清单'))).toBeUndefined()

  // 混合缺失场景（1 定量缺失 + 1 未定量缺失）：导入仅计 1 项，skipped_count 提示诚实说明含未定量项
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce({
    ...draftWithUnquantified,
    id: PLAN_B,
    status: 'confirmed',
    confirmed_at: '2026-12-04T08:05:00Z',
    items: [
      {
        ...draftWithUnquantified.items[0],
        ingredients: [
          { id: ING_1, inventory_item_id: null, display_name: '鸡蛋', required_quantity: '2.000', actual_quantity: null, unit: '个', is_missing: true },
          { id: ING_PEPPER, inventory_item_id: null, display_name: '黑胡椒', required_quantity: '0.000', actual_quantity: null, unit: '', is_missing: true },
        ],
      },
    ],
  })
  vi.mocked(shoppingApi.importFromMealPlan).mockResolvedValueOnce({
    meal_plan_id: PLAN_B,
    created_count: 1,
    skipped_count: 1,
  })
  const { w: wMixed } = await mountPlan(PLAN_B)
  const importBtn = wMixed.findAll('button').find((b) => b.text().includes('将缺失食材加入采购清单（1 项）'))
  expect(importBtn).toBeDefined()
  await importBtn!.trigger('click')
  await flushPromises()
  expect(wMixed.text()).toContain('跳过 1 项，含已存在或未定量食材')
  expect(wMixed.text()).not.toContain('跳过重复 1 项')
  expect(
    formatShoppingImportMessage(
      { meal_plan_id: PLAN_B, created_count: 0, skipped_count: 2 },
      { hasUnquantifiedMissing: true },
    ),
  ).toBe('可自动导入的定量缺口均已在采购清单中（跳过 2 项，含未定量食材）')
})

it('防御守卫：未定量+单位不匹配/0库存/404、空单位/首尾空格阻断与畸形Decimal不崩溃', async () => {
  const INV_MISMATCH = '44444444-4444-4444-8444-444444444411'
  const INV_ZERO = '44444444-4444-4444-8444-444444444412'
  const INV_GONE = '44444444-4444-4444-8444-444444444413'
  const INV_BLANK_UNIT = '44444444-4444-4444-8444-444444444414'
  const INV_WS_UNIT = '44444444-4444-4444-8444-444444444415'

  const draftEdge = makePlan({
    items: [
      {
        ...makePlan().items[0],
        ingredients: [
          { id: '33333333-3333-4333-8333-333333333311', inventory_item_id: INV_MISMATCH, display_name: '味精', required_quantity: '0.000', actual_quantity: null, unit: 'g', is_missing: true },
          { id: '33333333-3333-4333-8333-333333333312', inventory_item_id: INV_ZERO, display_name: '白糖', required_quantity: '0.000', actual_quantity: null, unit: 'g', is_missing: true },
          { id: '33333333-3333-4333-8333-333333333313', inventory_item_id: INV_GONE, display_name: '老抽', required_quantity: '0.000', actual_quantity: null, unit: 'ml', is_missing: true },
          { id: '33333333-3333-4333-8333-333333333314', inventory_item_id: INV_BLANK_UNIT, display_name: '香油', required_quantity: '2.000', actual_quantity: null, unit: '   ', is_missing: false },
          { id: '33333333-3333-4333-8333-333333333315', inventory_item_id: INV_WS_UNIT, display_name: '生抽', required_quantity: '5.000', actual_quantity: null, unit: ' g ', is_missing: false },
        ],
      },
    ],
  })

  vi.mocked(inventoryApi.get).mockImplementation(async (id) => {
    if (id === INV_MISMATCH) return stockItem({ id, display_name: '味精', quantity: '10.000', unit: '包' })
    if (id === INV_ZERO) return stockItem({ id, display_name: '白糖', quantity: '0.000', unit: 'g' })
    if (id === INV_BLANK_UNIT) return stockItem({ id, display_name: '香油', quantity: '50.000', unit: 'g' })
    if (id === INV_WS_UNIT) return stockItem({ id, display_name: '生抽', quantity: '50.000', unit: 'g' })
    throw { code: 'RESOURCE_NOT_FOUND', message: 'gone', requestId: 'r1', status: 404 }
  })
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce(draftEdge)

  const { w } = await mountPlan()
  expect(w.text()).toContain('单位不一致（库存 包 ≠ 计划 g')
  expect(w.text()).toContain('当前库存为 0')
  expect(w.text()).toContain('库存记录已不存在，无法扣减')
  // 库存返回 status=ok 时，空单位与首尾空格均优先拦截，不被“单位不一致”遮蔽也不产生“g ≠ g”矛盾
  expect(w.text()).toContain('计划食材缺少有效单位，无法扣减')
  expect(w.text()).toContain('计划食材单位含首尾空格（" g "），无法扣减')
  expect(w.text()).not.toContain('g ≠ g')

  const cbs = w.findAll('input[type="checkbox"]')
  expect(cbs).toHaveLength(5)
  for (const cb of cbs) {
    expect((cb.element as HTMLInputElement).checked).toBe(false)
  }
  // 单位不匹配、404 不存在、空单位、含首尾空格单位均硬禁用复选框
  expect((cbs[0].element as HTMLInputElement).disabled).toBe(true)
  expect((cbs[2].element as HTMLInputElement).disabled).toBe(true)
  expect((cbs[3].element as HTMLInputElement).disabled).toBe(true)
  expect((cbs[4].element as HTMLInputElement).disabled).toBe(true)
  expect(
    w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.attributes('disabled'),
  ).toBeDefined()

  // calculateMissingGap 与已确认页面对畸形小数及非字符串 actual_quantity 绝不抛错且不误判为未定量
  expect(calculateMissingGap({ is_missing: true, required_quantity: 'bad-num', actual_quantity: null })).toBeNull()
  expect(calculateMissingGap({ is_missing: true, required_quantity: '2.000', actual_quantity: 'oops' })).toBeNull()
  expect(
    calculateMissingGap({
      is_missing: true,
      required_quantity: '2.000',
      actual_quantity: undefined as unknown as null,
    }),
  ).toBeNull()
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce({
    ...draftEdge,
    id: PLAN_B,
    status: 'confirmed',
    confirmed_at: '2026-12-04T09:00:00Z',
    items: [
      {
        ...draftEdge.items[0],
        ingredients: [
          { id: ING_1, inventory_item_id: null, display_name: '异常食材', required_quantity: 'NaN', actual_quantity: null, is_missing: true, unit: 'g' },
        ],
      },
    ],
  })
  const { w: wMalformed } = await mountPlan(PLAN_B)
  expect(wMalformed.text()).toContain('异常食材')
  expect(wMalformed.text()).toContain('用量异常（请核对）')
  expect(wMalformed.text()).not.toContain('适量（未定量）')
  expect(wMalformed.text()).not.toContain('缺失（')
  expect(wMalformed.text()).not.toContain('未定量食材')
  expect(wMalformed.text()).toContain('本计划无待补充的缺失食材')
})

it('AI 草稿提示与约束说明：LRU 20 条/大小写 UUID 归一、切页保持、失败保留与 409 已确认清理', async () => {
  // 1) 工具函数边界：大小写 UUID 归一 + LRU 读取续期淘汰 + 浅拷贝隔离
  const upperId = PLAN_A.toUpperCase()
  stashPlanDraftNotices(upperId, { warnings: ['大写UUID告警'] })
  expect(readPlanDraftNotices(PLAN_A.toLowerCase())?.warnings).toEqual(['大写UUID告警'])
  clearPlanDraftNotices(PLAN_A)
  expect(readPlanDraftNotices(upperId)).toBeNull()

  const ids = Array.from({ length: 21 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
  for (let i = 0; i < 20; i++) {
    stashPlanDraftNotices(ids[i], { warnings: [`warn-${i}`] })
  }
  // 读取 ids[0] 刷新 LRU，随后插入 ids[20] 应淘汰 ids[1] 而非 ids[0]
  const touched = readPlanDraftNotices(ids[0])
  expect(touched?.warnings).toEqual(['warn-0'])
  touched?.warnings.push('mutated')
  expect(readPlanDraftNotices(ids[0])?.warnings).toEqual(['warn-0'])

  stashPlanDraftNotices(ids[20], { warnings: ['warn-20'] })
  expect(readPlanDraftNotices(ids[0])?.warnings).toEqual(['warn-0'])
  expect(readPlanDraftNotices(ids[1])).toBeNull()

  // 2) PLAN_A -> PLAN_B -> PLAN_A 切页保留且不串计划；使用语义化 section.draft-notice 而非 p>ul
  stashPlanDraftNotices(PLAN_A, {
    warnings: ['已优先使用今日到期牛奶'],
    constraintNotes: ['全程控时 30 分钟以内'],
  })
  stashPlanDraftNotices(PLAN_B, { warnings: ['来自计划乙的警告'] })
  vi.mocked(mealPlansApi.getDetail)
    .mockResolvedValueOnce(makePlan({ id: PLAN_A, title: '计划甲', status: 'draft' }))
    .mockResolvedValueOnce(makePlan({ id: PLAN_B, title: '计划乙', status: 'draft' }))
    .mockResolvedValueOnce(makePlan({ id: PLAN_A, title: '计划甲', status: 'draft' }))
    // 409 STATE_CONFLICT 若最新仍是 draft，保持提示不被清掉
    .mockResolvedValueOnce(makePlan({ id: PLAN_A, title: '计划甲', status: 'draft' }))
    // 409 STATE_CONFLICT 若已被并发确认为 confirmed，立即清理提示
    .mockResolvedValueOnce(makePlan({ id: PLAN_A, title: '计划甲', status: 'confirmed', confirmed_at: '2026-12-04T08:05:00Z' }))

  const { w, router } = await mountPlan(PLAN_A)
  expect(w.find('p .notice-list').exists()).toBe(false)
  expect(w.findAll('section.draft-notice')).toHaveLength(2)
  expect(w.text()).toContain('已优先使用今日到期牛奶')
  expect(w.text()).toContain('全程控时 30 分钟以内')
  expect(w.text()).not.toContain('来自计划乙的警告')

  await router.push(`/plans/${PLAN_B}`)
  await flushPromises()
  expect(w.text()).toContain('来自计划乙的警告')
  expect(w.text()).not.toContain('已优先使用今日到期牛奶')

  await router.push(`/plans/${PLAN_A}`)
  await flushPromises()
  expect(w.text()).toContain('已优先使用今日到期牛奶')

  // 3) 确认失败（500 / 409 仍为 draft）保留暂存与页面展示
  vi.mocked(mealPlansApi.confirm)
    .mockRejectedValueOnce({ code: 'INTERNAL_SERVER_ERROR', message: 'boom', requestId: 'r500', status: 500 })
    .mockRejectedValueOnce({ code: 'STATE_CONFLICT', message: 'stock changed', requestId: 'r409d', status: 409 })
    .mockRejectedValueOnce({ code: 'STATE_CONFLICT', message: 'already confirmed', requestId: 'r409c', status: 409 })

  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
  await flushPromises()
  expect(readPlanDraftNotices(PLAN_A)).not.toBeNull()
  expect(w.text()).toContain('已优先使用今日到期牛奶')

  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
  await flushPromises()
  expect(readPlanDraftNotices(PLAN_A)).not.toBeNull()
  expect(w.text()).toContain('已优先使用今日到期牛奶')

  // 4) 409 STATE_CONFLICT 发现计划已在其他会话被确认 -> 立即清除提示与暂存
  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
  await flushPromises()
  expect(readPlanDraftNotices(PLAN_A)).toBeNull()
  expect(w.text()).not.toContain('已优先使用今日到期牛奶')
  expect(w.text()).not.toContain('全程控时 30 分钟以内')

  // 5) 直接打开已确认计划也会清除同 ID 残余暂存并隐藏提示
  stashPlanDraftNotices(PLAN_B, { warnings: ['不应在已确认计划出现'] })
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce(
    makePlan({ id: PLAN_B, status: 'confirmed', confirmed_at: '2026-12-04T08:10:00Z' }),
  )
  const { w: wConfirmed } = await mountPlan(PLAN_B)
  expect(readPlanDraftNotices(PLAN_B)).toBeNull()
  expect(wConfirmed.text()).not.toContain('不应在已确认计划出现')
})

it('采购导入：created_count=0 用 info 级别提示；二次导入失败时清除上次成功条', async () => {
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce(
    makePlan({
      id: PLAN_A,
      status: 'confirmed',
      confirmed_at: '2026-12-04T08:00:00Z',
      items: [
        {
          ...makePlan().items[0],
          ingredients: [
            { id: ING_1, inventory_item_id: null, display_name: '鸡蛋', required_quantity: '2.000', actual_quantity: null, unit: '个', is_missing: true },
          ],
        },
      ],
    }),
  )
  vi.mocked(shoppingApi.importFromMealPlan)
    .mockResolvedValueOnce({ meal_plan_id: PLAN_A, created_count: 0, skipped_count: 1 })
    .mockRejectedValueOnce({ code: 'INTERNAL_SERVER_ERROR', message: 'boom', requestId: 'r2', status: 500 })

  const { w } = await mountPlan(PLAN_A)
  const importBtn = () => w.findAll('button').find((b) => b.text().includes('将缺失食材加入采购清单'))!

  // 1) created_count === 0 -> 渲染 info 级提示而非 success
  await importBtn().trigger('click')
  await flushPromises()
  expect(w.find('.import-section .el-alert--info').exists()).toBe(true)
  expect(w.find('.import-section .el-alert--success').exists()).toBe(false)

  // 2) 重试失败 -> 清掉旧的 importMessage，不同时展示绿+红横幅
  await importBtn().trigger('click')
  await flushPromises()
  expect(w.find('.import-section .el-alert--info').exists()).toBe(false)
  expect(w.find('.import-section .el-alert--success').exists()).toBe(false)
  expect(w.find('.import-section .el-alert--error').exists()).toBe(true)
  expect(w.text()).toContain('系统繁忙')

  // 3) created_count > 0 -> 渲染 success 级提示
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce(
    makePlan({
      id: PLAN_B,
      status: 'confirmed',
      confirmed_at: '2026-12-04T08:05:00Z',
      items: [
        {
          ...makePlan().items[0],
          ingredients: [
            { id: ING_1, inventory_item_id: null, display_name: '牛奶', required_quantity: '1.000', actual_quantity: null, unit: '盒', is_missing: true },
          ],
        },
      ],
    }),
  )
  vi.mocked(shoppingApi.importFromMealPlan).mockResolvedValueOnce({ meal_plan_id: PLAN_B, created_count: 1, skipped_count: 0 })
  const { w: wOk } = await mountPlan(PLAN_B)
  await wOk.findAll('button').find((b) => b.text().includes('将缺失食材加入采购清单'))!.trigger('click')
  await flushPromises()
  expect(wOk.find('.import-section .el-alert--success').exists()).toBe(true)
  w.unmount()
  wOk.unmount()
})

it('全缺口计划（0 项关联库存）展示诚实阻塞说明与采购/入库入口；合并扣减弹窗仅列多行合并项；库存查询失败可单行重试', async () => {
  // 1) 0 项匹配库存：给出诚实阻塞原因与「前往采购清单」「新增食材」直达按钮
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce(
    makePlan({
      id: PLAN_A,
      items: [
        {
          ...makePlan().items[0],
          ingredients: [
            { id: ING_1, inventory_item_id: null, display_name: '牛油果', required_quantity: '2.000', actual_quantity: null, unit: '个', is_missing: true },
          ],
        },
      ],
    }),
  )
  const { w: wZero, router: rZero } = await mountPlan(PLAN_A)
  expect(wZero.text()).toContain('当前计划所有用料均未匹配现有库存')
  expect(wZero.text()).toContain('当前计划无关联库存，可前往采购清单手动添加')
  const addInvBtn = wZero.findAll('button').find((b) => b.text().trim() === '新增食材')
  expect(addInvBtn).toBeDefined()
  await addInvBtn!.trigger('click')
  await flushPromises()
  expect(rZero.currentRoute.value.name).toBe('ingredient-form')
  wZero.unmount()

  // 2) 合并扣减仅展示 rowCount > 1 的批次；库存查询失败时支持单行点击「重试」
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce(
    makePlan({
      id: PLAN_B,
      items: [
        {
          ...makePlan().items[0],
          ingredients: [
            { id: ING_1, inventory_item_id: INV_EGG, display_name: '鸡蛋A', required_quantity: '1.000', actual_quantity: null, unit: '个', is_missing: false },
            { id: ING_2, inventory_item_id: INV_EGG, display_name: '鸡蛋B', required_quantity: '2.000', actual_quantity: null, unit: '个', is_missing: false },
            { id: ING_3, inventory_item_id: INV_TOMATO, display_name: '独份番茄', required_quantity: '1.000', actual_quantity: null, unit: '个', is_missing: false },
          ],
        },
      ],
    }),
  )
  vi.mocked(inventoryApi.get)
    .mockResolvedValueOnce(stockItem({ id: INV_EGG, display_name: '鸡蛋', quantity: '6.000', unit: '个' }))
    .mockRejectedValueOnce({ code: 'NETWORK_ERROR', message: 'net', requestId: 'r', status: 0 })
    .mockResolvedValueOnce(stockItem({ id: INV_TOMATO, display_name: '番茄', quantity: '3.000', unit: '个' }))

  const { w } = await mountPlan(PLAN_B)
  expect(w.text()).toContain('库存余量暂未加载')
  const retryStockBtn = w.findAll('button').find((b) => b.text().trim() === '重试')
  expect(retryStockBtn).toBeDefined()
  await retryStockBtn!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('当前库存：3个')

  await w.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
  await flushPromises()
  const mergedSection = w.find('.confirm-merged')
  expect(mergedSection.exists()).toBe(true)
  expect(mergedSection.text()).toContain('鸡蛋A / 鸡蛋B')
  expect(mergedSection.text()).not.toContain('独份番茄')

  // 3) 单行库存重试若返回 404，自动取消勾选并展示记录已不存在提示
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce(
    makePlan({
      id: PLAN_A,
      items: [
        {
          ...makePlan().items[0],
          ingredients: [
            { id: ING_1, inventory_item_id: INV_TOMATO, display_name: '独份番茄', required_quantity: '1.000', actual_quantity: null, unit: '个', is_missing: false },
          ],
        },
      ],
    }),
  )
  vi.mocked(inventoryApi.get)
    .mockRejectedValueOnce({ code: 'NETWORK_ERROR', message: 'net', requestId: 'r1', status: 0 })
    .mockRejectedValueOnce({ code: 'RESOURCE_NOT_FOUND', message: 'gone', requestId: 'r2', status: 404 })
  const { w: w404 } = await mountPlan(PLAN_A)
  await w404.findAll('button').find((b) => b.text().trim() === '重试')!.trigger('click')
  await flushPromises()
  expect(w404.text()).toContain('库存记录已不存在，无法扣减')
  expect(w404.text()).toContain('至少需要勾选 1 项关联库存的食材用量')
  w404.unmount()
  w.unmount()
})

it('偏好加载返回 401 UNAUTHENTICATED 时不闪烁「未能读取你的个人偏好」告警', async () => {
  vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce(makePlan({ id: PLAN_A }))
  vi.mocked(preferencesApi.getPreferences).mockRejectedValueOnce({
    code: 'UNAUTHENTICATED',
    message: 'expired',
    requestId: 'r401',
    status: 401,
  })
  const { w } = await mountPlan(PLAN_A)
  expect(w.text()).not.toContain('未能读取你的个人偏好')
  w.unmount()
})
