import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/mealPlans', () => ({ getDetail: vi.fn(), confirm: vi.fn() }))
vi.mock('@/api/inventory', () => ({ get: vi.fn() }))
vi.mock('@/api/shopping', () => ({ importFromMealPlan: vi.fn() }))
vi.mock('@/api/preferences', () => ({ getPreferences: vi.fn() }))

import * as inventoryApi from '@/api/inventory'
import * as mealPlansApi from '@/api/mealPlans'
import * as preferencesApi from '@/api/preferences'
import PlanConstraintAlert from '@/components/mealPlan/PlanConstraintAlert.vue'
import type { MealPlanDetail, MealPlanItemDetail, UserPreferences } from '@/types/api'
import { scanConstraintConflicts } from '@/utils/constraintScan'
import PlanResultView from '@/views/PlanResultView.vue'

/**
 * 过敏原兜底扫描的前端回归用例（对应 BUG-004 闭环后的前端第二道防线）。
 *
 * 背景：后端已在 PR #84 接入规范化名称精确匹配的硬校验（命中直接 400 拒绝建草稿），
 * 但对于「花生」与「花生酱」「花生拌黄瓜」等衍生词仍由前端这一层做子串兜底：
 * 把冲突摆到确认按钮之前，并要求用户**知情确认**。
 */

const PLAN_A = '11111111-1111-4111-8111-111111111111'
const ING_1 = '33333333-3333-4333-8333-333333333331'
const INV_EGG = '44444444-4444-4444-8444-444444444441'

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
    ],
    ...over,
  }
}

function plan(items: MealPlanItemDetail[]): MealPlanDetail {
  return {
    id: PLAN_A,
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

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

describe('PlanConstraintAlert', () => {
  it('过敏原冲突用 error 提示，并点名菜名与关键词', () => {
    const conflicts = scanConstraintConflicts(
      plan([item({ recipe_snapshot: { name: '花生拌黄瓜' } })]),
      prefs({ allergens: ['花生'] }),
    )
    const w = mount(PlanConstraintAlert, { props: { conflicts } })
    const text = w.text()
    expect(text).toContain('过敏原')
    expect(text).toContain('花生')
    expect(text).toContain('花生拌黄瓜')
    expect(w.find('.el-alert--error').exists()).toBe(true)
  })

  it('过敏原冲突必须勾选「我已核对」才能继续', async () => {
    const conflicts = scanConstraintConflicts(
      plan([item({ recipe_snapshot: { name: '花生拌黄瓜' } })]),
      prefs({ allergens: ['花生'] }),
    )
    const w = mount(PlanConstraintAlert, { props: { conflicts } })
    const checkbox = w.find('.el-checkbox')
    expect(checkbox.exists()).toBe(true)
    await checkbox.find('input').setValue(true)
    expect(w.emitted('update:acknowledged')).toBeTruthy()
    expect(w.emitted('update:acknowledged')?.[0]).toEqual([true])
  })

  it('只有忌口命中时用 warning 提示，不要求确认勾选', () => {
    const conflicts = scanConstraintConflicts(
      plan([item({ recipe_snapshot: { name: '香菜拌豆腐' } })]),
      prefs({ disliked_ingredients: ['香菜'] }),
    )
    const w = mount(PlanConstraintAlert, { props: { conflicts } })
    expect(w.find('.el-alert--warning').exists()).toBe(true)
    expect(w.find('.el-alert--error').exists()).toBe(false)
    expect(w.find('.el-checkbox').exists()).toBe(false)
    expect(w.text()).toContain('忌口')
  })

  it('没有冲突时不渲染任何提示', () => {
    const w = mount(PlanConstraintAlert, { props: { conflicts: [] } })
    expect(w.find('.el-alert').exists()).toBe(false)
  })

  it('文案不断言成分，只请用户核对', () => {
    const conflicts = scanConstraintConflicts(
      plan([item({ recipe_snapshot: { name: '花生拌黄瓜' } })]),
      prefs({ allergens: ['花生'] }),
    )
    const w = mount(PlanConstraintAlert, { props: { conflicts } })
    expect(w.text()).toContain('不能替你判断真实成分')
  })
})

describe('PlanResultView 的过敏原兜底', () => {
  async function mountView(detail: MealPlanDetail = plan([item()])) {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/plans/:id', name: 'plan-result', component: PlanResultView },
        { path: '/', name: 'home', component: { template: '<div/>' } },
        { path: '/planner', name: 'planner', component: { template: '<div/>' } },
        { path: '/shopping', name: 'shopping', component: { template: '<div/>' } },
      ],
    })
    await router.push({ name: 'plan-result', params: { id: PLAN_A } })
    await router.isReady()
    vi.mocked(mealPlansApi.getDetail).mockResolvedValue(detail)
    vi.mocked(inventoryApi.get).mockResolvedValue({
      id: INV_EGG,
      ingredient_id: null,
      display_name: '鸡蛋',
      quantity: '6.000',
      unit: '个',
      purchase_date: null,
      expiry_date: null,
      storage_location: '冷藏',
      status: 'normal',
      version: 1,
      archived_at: null,
      created_at: '2026-12-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
    })
    const w = mount(PlanResultView, { global: { plugins: [router] } })
    await flushPromises()
    return { w }
  }

  it('存在过敏原冲突时，确认按钮被拦住并说明原因', async () => {
    vi.mocked(preferencesApi.getPreferences).mockResolvedValue(prefs({ allergens: ['花生'] }))
    const { w } = await mountView(plan([item({ recipe_snapshot: { name: '花生拌黄瓜' } })]))
    await flushPromises()
    expect(w.text()).toContain('过敏原')
    expect(w.text()).toContain('请先核对成分并勾选确认')
  })

  it('勾选确认后阻断原因消失', async () => {
    vi.mocked(preferencesApi.getPreferences).mockResolvedValue(prefs({ allergens: ['花生'] }))
    const { w } = await mountView(plan([item({ recipe_snapshot: { name: '花生拌黄瓜' } })]))
    await flushPromises()
    const checkbox = w.find('.el-checkbox input')
    expect(checkbox.exists()).toBe(true)
    await checkbox.setValue(true)
    await flushPromises()
    expect(w.text()).not.toContain('请先核对成分并勾选确认')
  })

  it('偏好读不到（非首设态）时如实说明「没有做过敏原核对」', async () => {
    vi.mocked(preferencesApi.getPreferences).mockRejectedValue({
      code: 'INTERNAL_ERROR',
      message: 'boom',
      requestId: 'r-1',
      status: 500,
    })
    const { w } = await mountView()
    await flushPromises()
    expect(w.text()).toContain('没有做过敏原核对')
  })

  it('偏好未设置（首设态 404）不算错误，不显示告警', async () => {
    vi.mocked(preferencesApi.getPreferences).mockRejectedValue({
      code: 'RESOURCE_NOT_FOUND',
      message: 'not found',
      requestId: '',
      status: 404,
    })
    const { w } = await mountView()
    await flushPromises()
    expect(w.text()).not.toContain('没有做过敏原核对')
    expect(w.text()).not.toContain('过敏原')
  })
  describe('过敏原门禁 fail-closed', () => {
    it('偏好还在加载时：确认扣减被拦住（不能因为「还没核对」就放行）', async () => {
      // 偏好请求悬而未决
      vi.mocked(preferencesApi.getPreferences).mockImplementation(() => new Promise(() => {}))
      const { w } = await mountView(plan([item({ recipe_snapshot: { name: '花生拌黄瓜' } })]))
      await flushPromises()
      expect(w.text()).toContain('正在核对过敏原设置')
    })

    it('偏好读取失败时：确认扣减被拦住，并给出「重试核对」入口', async () => {
      vi.mocked(preferencesApi.getPreferences).mockRejectedValue({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'boom',
        requestId: 'r',
        status: 500,
      })
      const { w } = await mountView(plan([item({ recipe_snapshot: { name: '花生拌黄瓜' } })]))
      await flushPromises()
      expect(w.text()).toContain('未能读取你的个人偏好')
      expect(w.text()).toContain('无法完成过敏原核对')
      expect(w.text()).toContain('重试核对')
    })

    it('切换计划时偏好不被丢弃：换号才丢，换计划不丢（否则门禁静默失效）', async () => {
      // 回归：偏好是**账号级**的。原来它跟着 viewSeq 走，切个计划就把偏好丢掉 →
      // prefs 变 null → 没有约束 → 过敏原门禁**静默失效**，连告警都不显示。
      let release!: (v: UserPreferences) => void
      vi.mocked(preferencesApi.getPreferences).mockImplementation(
        () => new Promise<UserPreferences>((resolve) => { release = resolve }),
      )
      const { w } = await mountView(plan([item({ recipe_snapshot: { name: '花生拌黄瓜' } })]))
      await flushPromises()
      // 计划切换（planId 变化 → viewSeq 递增）
      const router = w.vm.$router
      await router.push({ name: 'plan-result', params: { id: '22222222-2222-4222-8222-222222222222' } })
      await flushPromises()
      // 偏好这时才回来
      release(prefs({ allergens: ['花生'] }))
      await flushPromises()
      expect(w.text()).toContain('过敏原')
      expect(w.text()).toContain('请先核对成分并勾选确认')
    })

    it('旧偏好请求后到的失败，不会把已读到的偏好清空', async () => {
      // 回归：loadPreferences 的成功/失败两条路径原先**没有**序号守卫，
      // 只有 finally 用了 seq。结果：请求 A（较旧）后到的失败会把请求 B
      // （较新）已经读到的偏好清成 null → 过敏原门禁 fail-closed →
      // **用户明明读到了偏好却仍被挡住，无法确认扣减**。
      //
      // 两次加载并发是怎么来的：点「重试核对」时 `prefsUnavailable` 被置 false，
      // 告警要到**下一次渲染**才消失 —— 这中间再来一次加载，两次 loadPreferences
      // 就在途了，且两次的**会话上下文完全相同**（没有换号、没有 epoch 变化），
      // 所以只有序号守卫能区分新旧。
      //
      // 说明：会话上下文检查（`isSessionContextValid`）已经挡住了「换号/换 epoch」
      // 带来的并发；这条守的是**同一次会话内**的乱序，属于纵深防御。
      vi.mocked(preferencesApi.getPreferences).mockRejectedValueOnce({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'boom',
        requestId: 'r-1',
        status: 500,
      })
      const { w } = await mountView()
      await flushPromises()
      expect(w.text()).toContain('重试核对')

      // 第 2 次加载挂起，第 3 次成功
      let rejectOlder!: (reason: unknown) => void
      vi.mocked(preferencesApi.getPreferences)
        .mockImplementationOnce(
          () => new Promise<UserPreferences>((_resolve, reject) => { rejectOlder = reject }),
        )
        .mockResolvedValueOnce(prefs({ allergens: ['花生'] }))
      const vm = w.vm as unknown as { loadPreferences?: () => Promise<void> }
      expect(typeof vm.loadPreferences).toBe('function')
      const btn = w.findAll('button').find((b) => b.text().includes('重试核对'))
      expect(btn).toBeTruthy()
      // 两次都**不 await** —— 第二次必须与第一次同时在途，才构成乱序
      void vm.loadPreferences!()
      void vm.loadPreferences!()
      await flushPromises()
      // 新请求已成功
      expect(w.text()).not.toContain('没有做过敏原核对')
      // 旧请求这时才失败 —— 不该把偏好清掉
      rejectOlder({ code: 'INTERNAL_ERROR', message: 'boom', requestId: 'r-old', status: 500 })
      await flushPromises()
      expect(w.text()).not.toContain('没有做过敏原核对')
      expect(w.text()).not.toContain('未能读取你的个人偏好')
      w.unmount()
    })
  })

  it('items[].ingredients 不是数组时页面照样渲染，不出现「用量行一片空白」', async () => {
    // 回归：hydrateDraftRows 的调用链上**没有 try/catch**，
    // `for (const ing of item.ingredients)` 遇到 undefined 会抛
    // `undefined is not iterable` → 页面「半渲染」：标题出来了、
    // 用量行一片空白，用户一行都勾不上，连 fetchBoundStocks 都不执行。
    vi.mocked(preferencesApi.getPreferences).mockResolvedValue(prefs())
    const broken = {
      ...plan([item()]),
      items: [{ ...item(), ingredients: undefined }],
    } as unknown as MealPlanDetail
    const { w } = await mountView(broken)
    await flushPromises()
    // 标题还在（说明没被整页异常吞掉）
    expect(w.text()).toContain('本周家常晚餐')
    expect(w.text()).not.toContain('应用发生异常')
    w.unmount()
  })

  it('plan.items 不是数组时同样不崩', async () => {
    vi.mocked(preferencesApi.getPreferences).mockResolvedValue(prefs())
    const broken = { ...plan([item()]), items: undefined } as unknown as MealPlanDetail
    const { w } = await mountView(broken)
    await flushPromises()
    expect(w.text()).not.toContain('应用发生异常')
    w.unmount()
  })

})

/**
 * 过敏原门禁必须 **fail-closed**。
 *
 * 为什么这么要紧：服务端只在**建草稿时**按规范化名称精确匹配硬拦截，
 * `meal_plan_service.confirm()` **不复核**过敏原 —— 所以「花生」对「花生酱」
 * 「花生拌黄瓜」这类派生词，全靠前端这一道防线。
 * 一旦这道防线因为「偏好还没加载 / 没读到 / 被丢弃」而**静默放行**，就没有第二道了。
 */
