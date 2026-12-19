import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/ai', () => ({ createMealPlanDraft: vi.fn() }))
vi.mock('@/api/preferences', () => ({ getPreferences: vi.fn() }))

import * as aiApi from '@/api/ai'
import * as prefApi from '@/api/preferences'
import { useAiSettingsStore } from '@/stores/aiSettings'
import type { MealPlanDraftResponse, UserPreferences } from '@/types/api'
import { clearAllPlanDraftNotices, readPlanDraftNotices } from '@/utils/mealPlanSnapshot'
import PlannerView from '@/views/PlannerView.vue'

const VALID_PLAN_ID = '11111111-1111-4111-8111-111111111111'

function makePrefs(over: Partial<UserPreferences> = {}): UserPreferences {
  return {
    dietary_preferences: ['清淡'],
    allergens: ['花生'],
    disliked_ingredients: ['香菜'],
    default_servings: 3,
    default_budget: '80.00',
    default_cooking_minutes: 40,
    ...over,
  }
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/planner', name: 'planner', component: PlannerView },
      { path: '/plans/:id', name: 'plan-result', component: { render: () => null } },
      { path: '/preferences', name: 'preferences', component: { render: () => null } },
      { path: '/inventory', name: 'inventory', component: { render: () => null } },
      { path: '/expiry', name: 'expiry', component: { render: () => null } },
    ],
  })
}

async function mountPlanner() {
  const router = makeRouter()
  router.push({ name: 'planner' })
  await router.isReady()
  const w = mount(PlannerView, { global: { plugins: [router] } })
  await flushPromises()
  return { w, router }
}

beforeEach(() => {
  localStorage.clear()
  clearAllPlanDraftNotices()
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

it('关闭 AI 开关时展示关闭空态且不拉偏好也不调 AI', async () => {
  useAiSettingsStore().setAiEnabled(false)
  const { w } = await mountPlanner()
  expect(w.text()).toContain('AI 智能助手已关闭')
  expect(prefApi.getPreferences).not.toHaveBeenCalled()
  expect(aiApi.createMealPlanDraft).not.toHaveBeenCalled()
})

it('加载偏好 200 展示饮食偏好并安全 clamp 越界默认人数与时长', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValueOnce(
    makePrefs({ default_servings: 20, default_cooking_minutes: 900 }),
  )
  vi.mocked(aiApi.createMealPlanDraft).mockResolvedValueOnce({
    id: VALID_PLAN_ID,
    plan_date: '2026-11-30',
    title: '今日膳食草稿',
    status: 'draft',
    ai_provider: 'gpt-4o-mini',
    warnings: [],
    constraint_notes: [],
    requires_confirmation: true,
    expires_at: null,
  })

  const { w, router } = await mountPlanner()
  expect(w.text()).toContain('花生')
  expect(w.text()).toContain('香菜')
  expect(w.text()).toContain('80.00 元')
  expect(w.text()).toContain('调整为 12 人')
  expect(w.text()).toContain('调整为 600 分钟')

  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()

  expect(aiApi.createMealPlanDraft).toHaveBeenCalledTimes(1)
  const [payload, key] = vi.mocked(aiApi.createMealPlanDraft).mock.calls[0]
  expect(payload.servings).toBe(12)
  expect(payload.max_cooking_minutes).toBe(600)
  expect('budget' in payload).toBe(false)
  expect(key).toMatch(/^[0-9a-f-]{36}$/)
  expect(router.currentRoute.value.fullPath).toBe(`/plans/${VALID_PLAN_ID}`)
})

it('生成中给出等待提示（真实厂商实测要 13.7~76.7 秒，不提示用户会以为卡死而刷新）', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValueOnce(makePrefs())
  // 让生成请求一直悬着 —— 真实厂商单次实测 13.7~76.7 秒（台账 BUG-019）
  vi.mocked(aiApi.createMealPlanDraft).mockImplementation(
    () => new Promise(() => {}) as never,
  )

  const { w } = await mountPlanner()
  expect(w.text()).not.toContain('正在生成草稿')

  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()

  expect(w.text()).toContain('正在生成草稿')
  expect(w.text()).toContain('请不要刷新页面')
  w.unmount()
})

it('偏好 404 为正常首设态允许按默认生成；偏好 500 阻断生成防止静默丢过敏原', async () => {
  // 1) 500 阻断生成，重试成功后解锁
  vi.mocked(prefApi.getPreferences)
    .mockRejectedValueOnce({ code: 'INTERNAL_SERVER_ERROR', message: 'db down', requestId: 'req-p500', status: 500 })
    .mockRejectedValueOnce({ code: 'RESOURCE_NOT_FOUND', message: 'not set', requestId: 'req-p404', status: 404 })

  const { w } = await mountPlanner()
  expect(w.text()).toContain('暂时无法加载您的过敏原与忌口设置')
  expect(w.text()).not.toContain('req-p500')
  const genBtn = w.findAll('button').find((b) => b.text() === '生成膳食计划')
  expect(genBtn!.attributes('disabled')).toBeDefined()

  // 重试加载偏好 → 404 首设态 → 解锁生成
  await w.findAll('button').find((b) => b.text() === '重试加载偏好')!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('尚未设置过敏原与忌口')
  expect(genBtn!.attributes('disabled')).toBeUndefined()
})

it('返回非法计划 id 拒绝跳转；404/504 诚实降级保留输入并复用同内容幂等键；改内容轮换键；401 静默', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValueOnce(makePrefs())
  vi.mocked(aiApi.createMealPlanDraft)
    .mockResolvedValueOnce({
      id: 'not-a-uuid',
      plan_date: '2026-11-30',
      title: 'bad',
      status: 'draft',
      ai_provider: 'gpt',
      warnings: [],
      constraint_notes: [],
      requires_confirmation: true,
      expires_at: null,
    } as MealPlanDraftResponse)
    .mockRejectedValueOnce({ code: 'RESOURCE_NOT_FOUND', message: 'Not Found', requestId: 'req-404', status: 404 })
    .mockRejectedValueOnce({ code: 'AI_TIMEOUT', message: 'timeout', requestId: 'req-504', status: 504 })
    .mockRejectedValueOnce({ code: 'AI_TIMEOUT', message: 'timeout', requestId: 'req-504b', status: 504 })
    .mockRejectedValueOnce({ code: 'UNAUTHENTICATED', message: 'expired', requestId: 'r401', status: 401 })

  const { w, router } = await mountPlanner()
  await w.find('textarea').setValue('少油少盐')

  // 1) 非法 UUID 不跳转
  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('planner')
  expect(w.text()).toContain('膳食计划生成异常')

  // 2) 404 降级 + 保留 note 输入且不暴露 requestId
  await w.findAll('button').find((b) => b.text() === '重试生成')!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('AI 服务暂未开放')
  expect(w.text()).not.toContain('req-404')
  expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('少油少盐')

  // 3) 504 重试两次：同内容复用同 Idempotency-Key
  await w.findAll('button').find((b) => b.text() === '重试生成')!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '重试生成')!.trigger('click')
  await flushPromises()
  const keyTimeout1 = vi.mocked(aiApi.createMealPlanDraft).mock.calls[2][1]
  const keyTimeout2 = vi.mocked(aiApi.createMealPlanDraft).mock.calls[3][1]
  expect(keyTimeout2).toBe(keyTimeout1)

  // 4) 修改 note 后 401：轮换新 Key 且静默不重复提示登录已过期
  await w.find('textarea').setValue('想喝热汤')
  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()
  const keyAfterEdit = vi.mocked(aiApi.createMealPlanDraft).mock.calls[4][1]
  expect(keyAfterEdit).not.toBe(keyTimeout1)
  expect(w.text()).not.toContain('登录已过期')
})

it('取消烹饪时长限制发送 null、关闭临期优先发送 false；且 404 首设态发送精确默认载荷', async () => {
  vi.mocked(prefApi.getPreferences).mockRejectedValueOnce({
    code: 'RESOURCE_NOT_FOUND',
    message: 'not set',
    requestId: 'req-404',
    status: 404,
  })
  vi.mocked(aiApi.createMealPlanDraft)
    .mockRejectedValueOnce({ code: 'AI_TIMEOUT', message: 'timeout', requestId: 'r1', status: 504 })
    .mockResolvedValueOnce({
      id: VALID_PLAN_ID,
      plan_date: '2026-11-30',
      title: 'ok',
      status: 'draft',
      ai_provider: 'gpt',
      warnings: [],
      constraint_notes: [],
      requires_confirmation: true,
      expires_at: null,
    })

  const { w } = await mountPlanner()

  // 1) 首设态直接提交：验证精确默认值
  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()
  const [defaultPayload] = vi.mocked(aiApi.createMealPlanDraft).mock.calls[0]
  expect(defaultPayload).toMatchObject({
    meals: 3,
    servings: 2,
    max_cooking_minutes: 30,
    use_expiring_first: true,
    note: null,
  })

  // 2) 取消限制时长（即使之前填了非法值也跳过时长校验）且关闭临期优先
  const numsBefore = w.findAllComponents({ name: 'ElInputNumber' })
  expect(numsBefore.length).toBe(3)
  numsBefore[2].vm.$emit('update:modelValue', null)
  await flushPromises()

  w.findComponent({ name: 'ElCheckbox' }).vm.$emit('update:modelValue', false)
  w.findComponent({ name: 'ElSwitch' }).vm.$emit('update:modelValue', false)
  await flushPromises()
  expect(w.findAllComponents({ name: 'ElInputNumber' }).length).toBe(2)

  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()
  const [secondPayload] = vi.mocked(aiApi.createMealPlanDraft).mock.calls[1]
  expect(secondPayload.max_cooking_minutes).toBeNull()
  expect(secondPayload.use_expiring_first).toBe(false)
})

it('前端表单校验拦截非法日历日期、空值/越界数字与超长备注', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValueOnce(makePrefs())
  const { w } = await mountPlanner()
  const genBtn = () => w.findAll('button').find((b) => b.text() === '生成膳食计划')!

  // 1) 不存在的日历日期 2026-02-31
  await w.find('input[type="date"]').setValue('2026-02-31')
  await genBtn().trigger('click')
  await flushPromises()
  expect(w.text()).toContain('有效的计划日期')
  expect(aiApi.createMealPlanDraft).not.toHaveBeenCalled()

  // 恢复合法日期，测试 meals/servings/max_cooking_minutes 清空（null/undefined）与非整数
  await w.find('input[type="date"]').setValue('2026-11-30')
  const [mealsInput, servingsInput, minutesInput] = w.findAllComponents({ name: 'ElInputNumber' })
  mealsInput.vm.$emit('update:modelValue', null)
  await flushPromises()
  await genBtn().trigger('click')
  await flushPromises()
  expect(w.text()).toContain('规划餐数需为 1~7')
  mealsInput.vm.$emit('update:modelValue', 3)
  await flushPromises()

  servingsInput.vm.$emit('update:modelValue', null)
  await flushPromises()
  await genBtn().trigger('click')
  await flushPromises()
  expect(w.text()).toContain('用餐人数需为 1~12')
  servingsInput.vm.$emit('update:modelValue', 2)
  await flushPromises()

  minutesInput.vm.$emit('update:modelValue', null)
  await flushPromises()
  await genBtn().trigger('click')
  await flushPromises()
  expect(w.text()).toContain('最长烹饪时间需为 1~600')
  minutesInput.vm.$emit('update:modelValue', 30)
  await flushPromises()

  // note 超长 (>500)
  await w.find('textarea').setValue('菜'.repeat(501))
  await genBtn().trigger('click')
  await flushPromises()
  expect(w.text()).toContain('不得超过 500 字')
  expect(aiApi.createMealPlanDraft).not.toHaveBeenCalled()
})

it('偏好请求 401 时保持生成按钮禁用且不显示偏好报错', async () => {
  vi.mocked(prefApi.getPreferences).mockRejectedValueOnce({
    code: 'UNAUTHENTICATED',
    message: 'expired',
    requestId: 'req-401',
    status: 401,
  })
  const { w } = await mountPlanner()
  const genBtn = w.findAll('button').find((b) => b.text() === '生成膳食计划')!
  expect(genBtn.attributes('disabled')).toBeDefined()
  expect(w.text()).not.toContain('暂时无法加载')
})

it('请求在途时关闭 AI 开关或卸载组件会丢弃迟到响应不跳转', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValue(makePrefs())

  // 1) 在途关闭 AI 开关
  let resolve1!: (v: MealPlanDraftResponse) => void
  vi.mocked(aiApi.createMealPlanDraft).mockImplementationOnce(
    () => new Promise<MealPlanDraftResponse>((r) => { resolve1 = r }),
  )
  const { w, router } = await mountPlanner()
  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  useAiSettingsStore().setAiEnabled(false)
  await flushPromises()
  resolve1({
    id: VALID_PLAN_ID,
    plan_date: '2026-11-30',
    title: 'late',
    status: 'draft',
    ai_provider: 'gpt',
    warnings: [],
    constraint_notes: [],
    requires_confirmation: true,
    expires_at: null,
  })
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('planner')
  expect(w.text()).toContain('AI 智能助手已关闭')

  // 2) 在途卸载组件
  useAiSettingsStore().setAiEnabled(true)
  let resolve2!: (v: MealPlanDraftResponse) => void
  vi.mocked(aiApi.createMealPlanDraft).mockImplementationOnce(
    () => new Promise<MealPlanDraftResponse>((r) => { resolve2 = r }),
  )
  const { w: w2, router: router2 } = await mountPlanner()
  const pushSpy = vi.spyOn(router2, 'push')
  await w2.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  w2.unmount()
  resolve2({
    id: VALID_PLAN_ID,
    plan_date: '2026-11-30',
    title: 'after-unmount',
    status: 'draft',
    ai_provider: 'gpt',
    warnings: [],
    constraint_notes: [],
    requires_confirmation: true,
    expires_at: null,
  })
  await flushPromises()
  expect(pushSpy).not.toHaveBeenCalled()
})

it('409 冲突轮换幂等键；仅首尾空格变化复用幂等键；编辑人数清 clamp 提示且 0 预算显示未设置', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValueOnce(
    makePrefs({ default_servings: 20, default_cooking_minutes: 900, default_budget: '0.00' }),
  )
  vi.mocked(aiApi.createMealPlanDraft)
    .mockRejectedValueOnce({ code: 'AI_TIMEOUT', message: 'timeout', requestId: 'r1', status: 504 })
    .mockRejectedValueOnce({ code: 'STATE_CONFLICT', message: 'conflict', requestId: 'r409', status: 409 })
    .mockRejectedValueOnce({ code: 'AI_TIMEOUT', message: 'timeout', requestId: 'r3', status: 504 })

  const { w } = await mountPlanner()
  expect(w.text()).toContain('默认预算：未设置')
  expect(w.text()).not.toContain('0.00 元')
  expect(w.text()).toContain('调整为 12 人')
  expect(w.text()).toContain('调整为 600 分钟')

  // 编辑人数仅清人数 clamp 提示，保留时长 clamp 提示
  const [, servingsInput] = w.findAllComponents({ name: 'ElInputNumber' })
  servingsInput.vm.$emit('update:modelValue', 4)
  servingsInput.vm.$emit('change', 4)
  await flushPromises()
  expect(w.text()).not.toContain('调整为 12 人')
  expect(w.text()).toContain('调整为 600 分钟')

  // 首尾空格变化：trim 后载荷相同，复用同 Idempotency-Key
  await w.find('textarea').setValue('少油')
  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()
  await w.find('textarea').setValue('  少油  ')
  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()

  const key1 = vi.mocked(aiApi.createMealPlanDraft).mock.calls[0][1]
  const key2 = vi.mocked(aiApi.createMealPlanDraft).mock.calls[1][1]
  expect(key2).toBe(key1)

  // 上一次返回 409 STATE_CONFLICT，再次提交应轮换新 Idempotency-Key
  await w.findAll('button').find((b) => b.text() === '重试生成')!.trigger('click')
  await flushPromises()
  const key3 = vi.mocked(aiApi.createMealPlanDraft).mock.calls[2][1]
  expect(key3).not.toBe(key2)
})

it('生成计划返回 warnings/constraint_notes 与 expires_at=null 时暂存并在空列表时清理', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValue(makePrefs())
  vi.mocked(aiApi.createMealPlanDraft)
    .mockResolvedValueOnce({
      id: VALID_PLAN_ID,
      plan_date: '2026-12-04',
      title: '清淡减脂餐',
      status: 'draft',
      ai_provider: 'qwen',
      warnings: ['  部分食材余量偏少 ', '部分食材余量偏少', ''],
      constraint_notes: ['已避开花生、香菜'],
      requires_confirmation: true,
      expires_at: null,
    })
    .mockResolvedValueOnce({
      id: VALID_PLAN_ID,
      plan_date: '2026-12-04',
      title: '无告警重生成',
      status: 'draft',
      ai_provider: 'qwen',
      warnings: [],
      constraint_notes: [],
      requires_confirmation: true,
      expires_at: null,
    })

  const { w, router } = await mountPlanner()
  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()

  expect(router.currentRoute.value.fullPath).toBe(`/plans/${VALID_PLAN_ID}`)
  expect(readPlanDraftNotices(VALID_PLAN_ID)).toEqual({
    warnings: ['部分食材余量偏少'],
    constraintNotes: ['已避开花生、香菜'],
  })

  // 二次生成相同 ID 且新提示均为空时，不再残留旧暂存
  const { w: w2 } = await mountPlanner()
  await w2.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()
  expect(readPlanDraftNotices(VALID_PLAN_ID)).toBeNull()
})

it('生成成功后若路由跳转失败，保留已生成计划入口并展示恢复提示', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValueOnce(makePrefs())
  vi.mocked(aiApi.createMealPlanDraft).mockResolvedValueOnce({
    id: VALID_PLAN_ID,
    plan_date: '2026-12-06',
    title: '跳转异常恢复计划',
    status: 'draft',
    ai_provider: 'qwen',
    warnings: [],
    constraint_notes: [],
    requires_confirmation: true,
    expires_at: null,
  })

  const { w, router } = await mountPlanner()
  const pushSpy = vi
    .spyOn(router, 'push')
    .mockRejectedValueOnce(new Error('Failed to fetch dynamically imported module'))
    .mockResolvedValueOnce(undefined as never)

  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()

  expect(w.text()).toContain('膳食计划已生成，但页面跳转失败')
  const viewBtn = w.findAll('button').find((b) => b.text().includes('查看已生成计划'))
  expect(viewBtn).toBeDefined()
  await viewBtn!.trigger('click')
  await flushPromises()
  expect(pushSpy).toHaveBeenLastCalledWith({ name: 'plan-result', params: { id: VALID_PLAN_ID } })
})

it('包裹在 RouterView 中时跳转卸载组件仍触发 ElMessage.success；NavigationFailure 时展示恢复提示且不弹 success；编辑表单保留已生成计划入口', async () => {
  const { h } = await import('vue')
  const { RouterView } = await import('vue-router')
  const { ElMessage } = await import('element-plus')

  const makeDraftResp = (): MealPlanDraftResponse => ({
    id: VALID_PLAN_ID,
    plan_date: '2026-12-06',
    title: 'RouterView 测试计划',
    status: 'draft',
    ai_provider: 'qwen',
    warnings: [],
    constraint_notes: [],
    requires_confirmation: true,
    expires_at: null,
  })

  // 1) 包裹在 RouterView 中成功跳转并卸载 PlannerView，仍弹出 ElMessage.success
  vi.mocked(prefApi.getPreferences).mockResolvedValueOnce(makePrefs())
  vi.mocked(aiApi.createMealPlanDraft).mockResolvedValueOnce(makeDraftResp())
  const successSpy = vi.spyOn(ElMessage, 'success').mockImplementation(() => ({ close: vi.fn() }) as never)
  try {
    const router1 = makeRouter()
    await router1.push({ name: 'planner' })
    await router1.isReady()
    const host = mount({ render: () => h(RouterView) }, { global: { plugins: [router1] } })
    try {
      await flushPromises()
      await host.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
      await flushPromises()
      expect(router1.currentRoute.value.name).toBe('plan-result')
      expect(successSpy).toHaveBeenCalledTimes(1)
    } finally {
      host.unmount()
      successSpy.mockClear()
    }

    // 2) NavigationFailure（导航守卫返回 false）触发恢复提示、不弹 success，隐藏「重试生成」且查看入口位于下方
    vi.mocked(prefApi.getPreferences).mockResolvedValueOnce(makePrefs())
    vi.mocked(aiApi.createMealPlanDraft).mockResolvedValueOnce(makeDraftResp())
    const { w, router: router2 } = await mountPlanner()
    const removeGuard = router2.beforeEach((to) => (to.name === 'plan-result' ? false : true))
    try {
      await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
      await flushPromises()
      expect(successSpy).not.toHaveBeenCalled()
      const text = w.text()
      expect(text).toContain('膳食计划已生成，但页面跳转未完成')
      expect(text).toContain('最新生成的膳食计划已保存')
      expect(text.indexOf('膳食计划已生成，但页面跳转未完成')).toBeLessThan(text.indexOf('最新生成的膳食计划已保存'))
      expect(w.findAll('button').find((b) => b.text().trim() === '重试生成')).toBeUndefined()
      expect(w.findAll('button').find((b) => b.text().includes('查看已生成计划'))).toBeDefined()

      // 3) 编辑表单输入清除 generateError，同时保留 lastCreatedPlanId「查看已生成计划」横幅
      await w.find('textarea').setValue('少油清淡')
      await flushPromises()
      expect(w.text()).not.toContain('膳食计划已生成，但页面跳转未完成')
      expect(w.text()).toContain('最新生成的膳食计划已保存')
      expect(w.findAll('button').find((b) => b.text().includes('查看已生成计划'))).toBeDefined()
    } finally {
      removeGuard()
      w.unmount()
    }
  } finally {
    successSpy.mockRestore()
  }
})

it('超时/上游不可用时告知重试沿用幂等键（不会重复创建），不再暗示服务端不支持幂等去重', async () => {
  // PR #84 后后端已对 POST /ai/meal-plans 兑现 Idempotency-Key，前端继续复用同 Key 支持安全重试。
  vi.mocked(prefApi.getPreferences).mockResolvedValueOnce(makePrefs())
  vi.mocked(aiApi.createMealPlanDraft).mockRejectedValueOnce({
    code: 'AI_TIMEOUT',
    message: 'timeout',
    requestId: 'req-504',
    status: 504,
  })

  const { w } = await mountPlanner()
  await w.find('textarea').setValue('少油少盐')
  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()

  const text = w.text()
  expect(text).toContain('点击「重试生成」将沿用本次请求幂等键')
  expect(text).toContain('直接返回原草稿')
  expect(text).toContain('不会重复创建或扣减库存')
  expect(text).not.toContain('当前服务端不支持幂等去重')
})

it('400/422 这类「请求本身有问题」的失败不附加幂等说明（避免噪声）', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValueOnce(makePrefs())
  vi.mocked(aiApi.createMealPlanDraft).mockRejectedValueOnce({
    code: 'AI_OUTPUT_INVALID',
    message: 'bad output',
    requestId: 'req-422',
    status: 422,
  })

  const { w } = await mountPlanner()
  await w.find('textarea').setValue('少油少盐')
  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()

  expect(w.text()).toContain('未能准确识别内容')
  expect(w.text()).not.toContain('点击「重试生成」将沿用本次请求幂等键')
})

it('BUG-004 400 + details.conflicts 展示 error 级冲突明细、轮换幂等键，并在编辑后清除', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValueOnce(makePrefs())
  vi.mocked(aiApi.createMealPlanDraft)
    .mockRejectedValueOnce({
      code: 'VALIDATION_ERROR',
      message: '命中过敏原或忌口，本次不生成膳食计划',
      requestId: 'req-allergen-1',
      status: 400,
      details: {
        conflicts: [
          { allergen: '花生', source: '用料：花生（宫保鸡丁）' },
          { allergen: '花生', source: '用料：花生（宫保鸡丁）' },
          { allergen: '香菜', source: '菜谱：香菜拌牛肉' },
        ],
      },
    })
    .mockRejectedValueOnce({
      code: 'VALIDATION_ERROR',
      message: '命中过敏原或忌口，本次不生成膳食计划',
      requestId: 'req-allergen-2',
      status: 400,
      details: {
        conflicts: [{ allergen: '花生', source: '用料：花生（花式拌菜）' }],
      },
    })
    .mockResolvedValueOnce({
      id: VALID_PLAN_ID,
      plan_date: '2026-11-30',
      title: '无过敏原新计划',
      status: 'draft',
      ai_provider: 'gpt-4o-mini',
      warnings: [],
      constraint_notes: [],
      requires_confirmation: true,
      expires_at: null,
    })

  const { w, router } = await mountPlanner()
  await w.find('textarea').setValue('少油')
  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()

  const errAlert = w
    .findAllComponents({ name: 'ElAlert' })
    .find((a) => String(a.props('title')).includes('过敏原或忌口'))
  expect(errAlert).toBeDefined()
  expect(errAlert?.props('type')).toBe('error')

  const conflictText = w.text()
  expect(conflictText).toContain('「花生」')
  expect(conflictText).toContain('用料：花生（宫保鸡丁）')
  expect(conflictText).toContain('「香菜」')
  expect(conflictText).toContain('菜谱：香菜拌牛肉')
  expect(conflictText).not.toContain('输入内容不符合要求')
  expect(w.findAll('li').length).toBe(2)

  // 编辑表单输入立即清除 400 冲突报错
  await w.find('textarea').setValue('清淡少油')
  await flushPromises()
  expect(w.text()).not.toContain('过敏原或忌口')

  // 400 VALIDATION_ERROR 清空了缓存幂等键：再次触发时换用新 UUID
  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()
  const keyAfterSecondCall = vi.mocked(aiApi.createMealPlanDraft).mock.calls[1][1]
  expect(keyAfterSecondCall).not.toBe(vi.mocked(aiApi.createMealPlanDraft).mock.calls[0][1])

  // 点「重试生成」也必须使用新 UUID（400 后不复用旧 Key）
  await w.findAll('button').find((b) => b.text() === '重试生成')!.trigger('click')
  await flushPromises()
  const keyAfterRetry = vi.mocked(aiApi.createMealPlanDraft).mock.calls[2][1]
  expect(keyAfterRetry).not.toBe(keyAfterSecondCall)
  expect(router.currentRoute.value.fullPath).toBe(`/plans/${VALID_PLAN_ID}`)
})

it('BUG-004 冲突告警提供「调整个人偏好」跳转入口', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValueOnce(makePrefs())
  vi.mocked(aiApi.createMealPlanDraft).mockRejectedValueOnce({
    code: 'VALIDATION_ERROR',
    message: '命中过敏原或忌口',
    requestId: 'req-allergen-nav',
    status: 400,
    details: { conflicts: [{ allergen: '花生', source: '用料：花生（水煮花生）' }] },
  })

  const { w, router } = await mountPlanner()
  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()

  const prefBtn = w.findAll('button').find((b) => b.text() === '调整个人偏好')
  expect(prefBtn).toBeDefined()
  await prefBtn!.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('preferences')
})

it('400 无有效 conflicts 且 409 STATE_CONFLICT 给出贴切提示并轮换幂等键', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValueOnce(makePrefs())
  vi.mocked(aiApi.createMealPlanDraft)
    .mockRejectedValueOnce({
      code: 'VALIDATION_ERROR',
      message: '命中过敏原',
      requestId: 'req-400-plain',
      status: 400,
      details: { conflicts: [] },
    })
    .mockRejectedValueOnce({
      code: 'STATE_CONFLICT',
      message: 'Meal plan was already confirmed',
      requestId: 'req-409',
      status: 409,
    })
    .mockResolvedValueOnce({
      id: VALID_PLAN_ID,
      plan_date: '2026-11-30',
      title: '新计划',
      status: 'draft',
      ai_provider: 'gpt-4o-mini',
      warnings: [],
      constraint_notes: [],
      requires_confirmation: true,
      expires_at: null,
    })

  const { w, router } = await mountPlanner()

  // 1) 400 无有效 conflicts（即使 message 带过敏原）→ 走 warning 普通输入错误且无冲突列表/调整偏好按钮
  await w.findAll('button').find((b) => b.text() === '生成膳食计划')!.trigger('click')
  await flushPromises()
  const warnAlert = w
    .findAllComponents({ name: 'ElAlert' })
    .find((a) => String(a.props('title')).includes('输入内容不符合要求'))
  expect(warnAlert).toBeDefined()
  expect(warnAlert?.props('type')).toBe('warning')
  expect(w.find('.conflict-list').exists()).toBe(false)
  expect(w.findAll('button').some((b) => b.text() === '调整个人偏好')).toBe(false)

  // 2) 409 STATE_CONFLICT → 提示该计划已确认并清空幂等键，重试使用新 Key
  await w.findAll('button').find((b) => b.text() === '重试生成')!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('对应的膳食计划已确认')
  const keyAfter409 = vi.mocked(aiApi.createMealPlanDraft).mock.calls[1][1]

  await w.findAll('button').find((b) => b.text() === '重试生成')!.trigger('click')
  await flushPromises()
  const keyRetry = vi.mocked(aiApi.createMealPlanDraft).mock.calls[2][1]
  expect(keyRetry).not.toBe(keyAfter409)
  expect(router.currentRoute.value.fullPath).toBe(`/plans/${VALID_PLAN_ID}`)
})
