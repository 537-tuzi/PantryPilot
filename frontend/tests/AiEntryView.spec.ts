import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { ElMessageBox } from 'element-plus'

vi.mock('@/api/ai', () => ({ createIngredientDrafts: vi.fn() }))
vi.mock('@/api/inventory', () => ({ create: vi.fn() }))
vi.mock('@/api/preferences', () => ({ getPreferences: vi.fn(), putPreferences: vi.fn() }))

import * as aiApi from '@/api/ai'
import * as inventoryApi from '@/api/inventory'
import * as prefApi from '@/api/preferences'
import type { AiIngredientDraft, InventoryItem } from '@/types/api'
import { mapAiErrorMessage } from '@/utils/errorMap'
import AiEntryView from '@/views/AiEntryView.vue'
import PreferencesView from '@/views/PreferencesView.vue'

function makeDraft(over: Partial<AiIngredientDraft> = {}): AiIngredientDraft {
  return {
    name: '牛奶',
    quantity: '2',
    unit: '盒',
    category: '乳制品',
    purchase_date: '2026-11-30',
    expiry_date: '2026-12-05',
    storage_location: '冷藏',
    uncertainties: [],
    in_catalog: true,
    ...over,
  }
}

function makeInventoryResponse(name: string): InventoryItem {
  return {
    id: `inv-${name}`,
    ingredient_id: null,
    display_name: name,
    quantity: '2.000',
    unit: '盒',
    purchase_date: '2026-11-30',
    expiry_date: '2026-12-05',
    storage_location: '冷藏',
    status: 'normal',
    version: 1,
    archived_at: null,
    created_at: '2026-11-30T00:00:00Z',
    updated_at: '2026-11-30T00:00:00Z',
  }
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/login', name: 'login', component: { render: () => null } },
      { path: '/ai-entry', name: 'ai-entry', component: AiEntryView },
      { path: '/inventory', name: 'inventory', component: { render: () => null } },
      { path: '/inventory/new', name: 'ingredient-form', component: { render: () => null } },
      { path: '/preferences', name: 'preferences', component: PreferencesView },
    ],
  })
}

async function mountAiEntry() {
  const router = makeRouter()
  router.push({ name: 'ai-entry' })
  await router.isReady()
  const w = mount(AiEntryView, { global: { plugins: [router] } })
  await flushPromises()
  return { w, router }
}

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

it('mapAiErrorMessage 准确区分 404 未开放与 422/429/502/504 真实 AI 降级', () => {
  expect(mapAiErrorMessage({ code: 'RESOURCE_NOT_FOUND', message: 'Not Found', status: 404 })).toContain('暂未开放')
  expect(mapAiErrorMessage({ code: 'AI_OUTPUT_INVALID', message: 'bad', status: 422 })).toContain('准确识别')
  expect(mapAiErrorMessage({ code: 'RATE_LIMITED', message: 'slow', status: 429 })).toContain('频繁')
  expect(mapAiErrorMessage({ code: 'AI_PROVIDER_ERROR', message: 'down', status: 502 })).toContain('不可用')
  expect(mapAiErrorMessage({ code: 'AI_TIMEOUT', message: 'timeout', status: 504 })).toContain('较慢')
  expect(mapAiErrorMessage({ code: 'AI_DISABLED', message: '' })).toContain('关闭')
})

it('关闭 AI 开关时展示关闭空态且不发请求；偏好页切换开关不触发 dirty 也不发 PUT', async () => {
  vi.mocked(prefApi.getPreferences).mockRejectedValueOnce({ code: 'NETWORK_ERROR', message: 'net', requestId: 'r', status: 0 })
  const router = makeRouter()
  router.push({ name: 'preferences' })
  await router.isReady()
  const pw = mount(PreferencesView, { global: { plugins: [router] } })
  await flushPromises()
  // 偏好加载失败时，AI 开关卡片仍在 FourState 外部可见可操作；通过真实 el-switch 切换不触 dirty/PUT
  expect(pw.text()).toContain('AI 智能助手')
  const sw = pw.findComponent({ name: 'ElSwitch' })
  sw.vm.$emit('update:modelValue', false)
  await flushPromises()
  expect((pw.vm as unknown as { dirty: boolean }).dirty).toBe(false)
  expect(prefApi.putPreferences).not.toHaveBeenCalled()

  const { w } = await mountAiEntry()
  expect(w.text()).toContain('AI 智能助手已关闭')
  expect(aiApi.createIngredientDrafts).not.toHaveBeenCalled()
})

it('解析展示待确认标注、uncertainties 与空到期日提醒，绝不自动入库', async () => {
  vi.mocked(aiApi.createIngredientDrafts).mockResolvedValueOnce({
    drafts: [
      makeDraft({
        name: '菠菜',
        quantity: null,
        unit: null,
        expiry_date: null,
        uncertainties: ['未说明具体重量', '未提供保质期'],
        in_catalog: false,
      }),
    ],
    requires_confirmation: true,
    provider: 'gpt-4o-mini',
    prompt_version: 'v1',
    warnings: ['存在未收录食材'],
  })

  const { w } = await mountAiEntry()
  await w.find('textarea').setValue('买了一袋菠菜')
  await w.findAll('button').find((b) => b.text() === '智能识别')!.trigger('click')
  await flushPromises()

  expect(aiApi.createIngredientDrafts).toHaveBeenCalledWith('买了一袋菠菜')
  expect(inventoryApi.create).not.toHaveBeenCalled()
  expect(w.text()).toContain('待确认')
  expect(w.text()).toContain('未说明具体重量')
  expect(w.text()).toContain('未识别到到期日')
  expect(w.text()).not.toContain('gpt-4o-mini')
  expect(w.text()).toContain('存在未收录食材')

  // 缺数量与单位时阻止入库并标红校验错
  await w.findAll('button').find((b) => b.text() === '确认入库')!.trigger('click')
  await flushPromises()
  expect(inventoryApi.create).not.toHaveBeenCalled()
  expect(w.text()).toContain('请填写大于 0 的数量')
})

it('批量逐条入库部分失败后锁定已入库卡，重试仅提交失败项绝不重复入库', async () => {
  vi.mocked(aiApi.createIngredientDrafts).mockResolvedValueOnce({
    drafts: [
      makeDraft({ name: '牛奶', quantity: '2', unit: '盒' }),
      makeDraft({ name: '番茄', quantity: '500', unit: 'g', storage_location: '常温' }),
    ],
    provider: 'mock-provider',
    prompt_version: null,
    warnings: [],
    requires_confirmation: true,
  })
  vi.mocked(inventoryApi.create)
    .mockResolvedValueOnce(makeInventoryResponse('牛奶'))
    .mockRejectedValueOnce({ code: 'INTERNAL_SERVER_ERROR', message: 'boom', requestId: 'req-fail', status: 500 })
    .mockResolvedValueOnce(makeInventoryResponse('番茄'))

  const { w } = await mountAiEntry()
  await w.find('textarea').setValue('2盒牛奶和500g番茄')
  await w.findAll('button').find((b) => b.text() === '智能识别')!.trigger('click')
  await flushPromises()

  // 第一次批量入库：牛奶成功，番茄失败
  await w.findAll('button').find((b) => b.text().includes('确认全部入库'))!.trigger('click')
  await flushPromises()
  expect(inventoryApi.create).toHaveBeenCalledTimes(2)
  // 确认不传 category / ingredient_id
  expect(vi.mocked(inventoryApi.create).mock.calls[0][0]).toEqual({
    display_name: '牛奶',
    quantity: '2',
    unit: '盒',
    purchase_date: '2026-11-30',
    expiry_date: '2026-12-05',
    storage_location: '冷藏',
  })
  expect(w.text()).toContain('已入库')
  expect(w.text()).not.toContain('req-fail')

  // 点击仅重试失败项：只提交番茄，绝不重复提交牛奶！
  await w.findAll('button').find((b) => b.text().includes('仅重试失败项'))!.trigger('click')
  await flushPromises()
  expect(inventoryApi.create).toHaveBeenCalledTimes(3)
  expect(vi.mocked(inventoryApi.create).mock.calls[2][0].display_name).toBe('番茄')
  expect(w.text()).toContain('已全部写入库存')
})

it('解析返回 404 / 504 时保留输入并展示降级提示与手动录入入口；空草稿友好空态；401 静默', async () => {
  vi.mocked(aiApi.createIngredientDrafts)
    .mockRejectedValueOnce({ code: 'RESOURCE_NOT_FOUND', message: 'Not Found', requestId: 'req-404', status: 404 })
    .mockRejectedValueOnce({ code: 'AI_TIMEOUT', message: 'timeout', requestId: 'req-504', status: 504 })
    .mockResolvedValueOnce({
      drafts: [],
      requires_confirmation: true,
      provider: 'mock-provider',
      prompt_version: null,
      warnings: [],
    })
    .mockRejectedValueOnce({ code: 'UNAUTHENTICATED', message: 'expired', requestId: 'r401', status: 401 })

  const { w } = await mountAiEntry()
  await w.find('textarea').setValue('两盒牛奶')
  await w.findAll('button').find((b) => b.text() === '智能识别')!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('AI 服务暂未开放')
  expect(w.text()).not.toContain('req-404')
  expect((w.find('textarea').element as HTMLTextAreaElement).value).toBe('两盒牛奶')

  // 504 超时降级
  await w.findAll('button').find((b) => b.text() === '重试识别')!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('响应较慢')

  // 空草稿数组
  await w.findAll('button').find((b) => b.text() === '重试识别')!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('未识别出可录入的食材')

  // 401 静默不重复提示登录已过期
  await w.findAll('button').find((b) => b.text() === '智能识别')!.trigger('click')
  await flushPromises()
  expect(w.text()).not.toContain('登录已过期')
})

it('S1-1 单卡保存并发锁 + 单卡编辑移除 + 日期倒挂取消确认 + 空输入校验', async () => {
  let resolveFirst!: (v: InventoryItem) => void
  vi.mocked(aiApi.createIngredientDrafts).mockResolvedValueOnce({
    drafts: [
      makeDraft({ name: '牛奶', quantity: '2', unit: '盒', purchase_date: '2026-12-05', expiry_date: '2026-12-01' }),
      makeDraft({ name: '菠菜', quantity: null, unit: null }),
    ],
    requires_confirmation: true,
    provider: 'mock-provider',
    prompt_version: null,
    warnings: [],
  })
  vi.mocked(inventoryApi.create).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirst = resolve
      }),
  )

  const { w } = await mountAiEntry()
  // 空白输入拦截
  await w.find('textarea').setValue('   ')
  await w.findAll('button').find((b) => b.text() === '智能识别')!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('1~2000 字')
  expect(aiApi.createIngredientDrafts).not.toHaveBeenCalled()

  // 正常解析
  await w.find('textarea').setValue('牛奶和菠菜')
  await w.findAll('button').find((b) => b.text() === '智能识别')!.trigger('click')
  await flushPromises()

  // 批量预校验失败：渲染 error 告警（非 success）且 0 次 POST（S2-1 回归）
  await w.findAll('button').find((b) => b.text().includes('确认全部入库'))!.trigger('click')
  await flushPromises()
  expect(inventoryApi.create).not.toHaveBeenCalled()
  const errAlert = w.findAllComponents({ name: 'ElAlert' }).find((a) => String(a.props('title')).includes('完善标红项'))
  expect(errAlert?.props('type')).toBe('error')

  // 日期倒挂弹确认：用户点取消时不入库
  vi.mocked(ElMessageBox.confirm).mockRejectedValueOnce('cancel')
  const saveBtns = w.findAll('button').filter((b) => b.text() === '确认入库')
  await saveBtns[0].trigger('click')
  await flushPromises()
  expect(inventoryApi.create).not.toHaveBeenCalled()

  // 用户点确认后进入 saving：卡 #2 的确认入库与解析按钮均被锁（S1-1 回归）
  vi.mocked(ElMessageBox.confirm).mockResolvedValueOnce('confirm' as never)
  await saveBtns[0].trigger('click')
  await flushPromises()
  const btnsWhileSaving = w.findAll('button')
  const card2Save = btnsWhileSaving.filter((b) => b.text() === '确认入库')[0]
  expect(card2Save.attributes('disabled')).toBeDefined()
  expect(btnsWhileSaving.find((b) => b.text() === '智能识别')!.attributes('disabled')).toBeDefined()

  resolveFirst(makeInventoryResponse('牛奶'))
  await flushPromises()
  expect(w.text()).toContain('已入库')

  // 移除草稿 #2 后不会误报“未识别出可录入的食材”
  const removeBtn = w.findAll('button').find((b) => b.text() === '移除')
  await removeBtn!.trigger('click')
  await flushPromises()
  expect(w.text()).not.toContain('菠菜')
})

it('S2-2 仅重试失败项保留待入库提示 + S2-3 批量 401 短路且跳登录页不被脏守卫拦截', async () => {
  vi.mocked(aiApi.createIngredientDrafts).mockResolvedValueOnce({
    drafts: [
      makeDraft({ name: '牛奶', quantity: '2', unit: '盒' }),
      makeDraft({ name: '番茄', quantity: '500', unit: 'g' }),
    ],
    requires_confirmation: true,
    provider: 'mock-provider',
    prompt_version: null,
    warnings: [],
  })
  // 单卡先失败，卡 2 仍是 draft；点“仅重试失败项”后不得谎称“已全部写入库存”
  vi.mocked(inventoryApi.create)
    .mockRejectedValueOnce({ code: 'INTERNAL_SERVER_ERROR', message: 'err', requestId: 'r1', status: 500 })
    .mockResolvedValueOnce(makeInventoryResponse('牛奶'))
    .mockRejectedValueOnce({ code: 'UNAUTHENTICATED', message: 'expired', requestId: 'r401', status: 401 })

  const { w, router } = await mountAiEntry()
  await w.find('textarea').setValue('牛奶番茄')
  await w.findAll('button').find((b) => b.text() === '智能识别')!.trigger('click')
  await flushPromises()

  const saveBtns = w.findAll('button').filter((b) => b.text() === '确认入库')
  await saveBtns[0].trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text().includes('仅重试失败项'))!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('仍有 1 项待入库')
  expect(w.text()).not.toContain('已全部写入库存')

  // 触发 401 后跳转 login：useUnsavedGuard 放行登录页不弹窗阻断（S2-3）
  vi.mocked(ElMessageBox.confirm).mockClear()
  await w.findAll('button').find((b) => b.text().includes('确认全部入库'))!.trigger('click')
  await flushPromises()
  await router.push({ name: 'login' })
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('login')
  expect(ElMessageBox.confirm).not.toHaveBeenCalled()
})

it('BUG-004 解析返回 400 + details.conflicts 时展示 error 级拦截提示、冲突来源、输入清错与调整偏好入口', async () => {
  vi.mocked(aiApi.createIngredientDrafts)
    .mockRejectedValueOnce({
      code: 'VALIDATION_ERROR',
      message: '命中过敏原或忌口，本次不生成录入草稿',
      requestId: 'req-entry-400',
      status: 400,
      details: {
        conflicts: [{ allergen: '花生', source: '花生' }],
      },
    })
    .mockRejectedValueOnce({
      code: 'VALIDATION_ERROR',
      message: '命中过敏原或忌口，本次不生成录入草稿',
      requestId: 'req-entry-400-b',
      status: 400,
      details: {
        conflicts: [{ allergen: '花生', source: '花生' }],
      },
    })

  const { w, router } = await mountAiEntry()
  await w.find('textarea').setValue('买了两袋花生')
  await w.findAll('button').find((b) => b.text() === '智能识别')!.trigger('click')
  await flushPromises()

  const errAlert = w
    .findAllComponents({ name: 'ElAlert' })
    .find((a) => String(a.props('title')).includes('过敏原或忌口'))
  expect(errAlert).toBeDefined()
  expect(errAlert?.props('type')).toBe('error')

  expect(w.text()).toContain('「花生」')
  expect(w.text()).toContain('命中来源：花生')
  expect(w.text()).not.toContain('输入内容不符合要求')

  // 修改输入文本立即清除 400 冲突告警
  await w.find('textarea').setValue('买了两盒牛奶')
  await flushPromises()
  expect(w.find('.conflict-list').exists()).toBe(false)
  expect(w.text()).not.toContain('过敏原或忌口')

  // 再次触发冲突后点击「填入示例」也应清除告警并允许继续跳转调整偏好
  await w.findAll('button').find((b) => b.text() === '智能识别')!.trigger('click')
  await flushPromises()
  expect(w.find('.conflict-list').exists()).toBe(true)

  const exampleBtn = w.findAll('button').find((b) => b.text().includes('填入示例'))!
  await exampleBtn.trigger('click')
  await flushPromises()
  expect(w.find('.conflict-list').exists()).toBe(false)

  // 重新触发冲突以便验证跳转个人偏好按钮
  vi.mocked(aiApi.createIngredientDrafts).mockRejectedValueOnce({
    code: 'VALIDATION_ERROR',
    message: '命中过敏原或忌口',
    requestId: 'req-entry-400-c',
    status: 400,
    details: { conflicts: [{ allergen: '花生', source: '花生' }] },
  })
  await w.findAll('button').find((b) => b.text() === '智能识别')!.trigger('click')
  await flushPromises()

  const prefBtn = w.findAll('button').find((b) => b.text() === '调整个人偏好')
  expect(prefBtn).toBeDefined()
  await prefBtn!.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('preferences')
})
