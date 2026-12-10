import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { ElMessageBox } from 'element-plus'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/preferences', () => ({ getPreferences: vi.fn(), putPreferences: vi.fn() }))
vi.mock('@/api/shopping', () => ({ list: vi.fn(), create: vi.fn(), updateStatus: vi.fn(), remove: vi.fn() }))
import * as prefApi from '@/api/preferences'
import * as shopApi from '@/api/shopping'
import PreferencesView from '@/views/PreferencesView.vue'
import ShoppingView from '@/views/ShoppingView.vue'
import ShoppingAddForm from '@/components/shopping/ShoppingAddForm.vue'
import type { ShoppingItem, UserPreferences } from '@/types/api'

const prefs: UserPreferences = {
  dietary_preferences: ['素食'],
  allergens: ['花生'],
  disliked_ingredients: ['香菜'],
  default_servings: 2,
  default_budget: '120.50',
  default_cooking_minutes: 30,
}

function shopItem(over: Partial<ShoppingItem> = {}): ShoppingItem {
  return {
    id: 's1', display_name: '番茄', ingredient_id: null, quantity: '500.000', unit: 'g',
    status: 'pending', source_meal_plan_id: null,
    created_at: '2026-11-24T00:00:00Z', updated_at: '2026-11-24T00:00:00Z', ...over,
  }
}

function prefRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/preferences', name: 'preferences', component: PreferencesView },
      { path: '/', name: 'home', component: { render: () => null } },
    ],
  })
}

async function mountPrefs() {
  const router = prefRouter()
  router.push({ name: 'preferences' })
  await router.isReady()
  const w = mount(PreferencesView, { global: { plugins: [router] } })
  await flushPromises()
  return w
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

it('偏好 404 渲染首设态而非错误', async () => {
  vi.mocked(prefApi.getPreferences).mockRejectedValue({ code: 'RESOURCE_NOT_FOUND', message: 'unset', requestId: '', status: 404 })
  const w = await mountPrefs()
  expect(w.text()).toContain('尚未设置偏好')
  expect((w.vm as unknown as { firstRun: boolean }).firstRun).toBe(true)
})

it('偏好 200 填充六字段（budget 全程保持字符串，不 parseFloat 往返）', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValue(prefs)
  const w = await mountPrefs()
  const vm = w.vm as unknown as { form: { allergens: string[]; default_budget: string } }
  expect(vm.form.allergens).toEqual(['花生'])
  // 规范：Decimal → JSON 字符串，提交也用字符串，绝不 parseFloat 往返
  expect(vm.form.default_budget).toBe('120.50')
  expect(typeof vm.form.default_budget).toBe('string')
})

it('后端返回非法预算时不静默当成 0，而是原样显示让用户看见并改', async () => {
  // 旧实现是 `Number(p.default_budget)` → NaN → `|| 0`，
  // 于是用户的预算被悄悄变成 0，下一次保存就把真实预算抹掉。
  vi.mocked(prefApi.getPreferences).mockResolvedValue({
    ...prefs,
    default_budget: 'abc' as unknown as string,
  })
  const w = await mountPrefs()
  const vm = w.vm as unknown as { form: { default_budget: string } }
  expect(vm.form.default_budget).toBe('abc')
  expect(vm.form.default_budget).not.toBe('0.00')
})

it('后端返回非法预算时：输入框显示原文与提示，而不是一个让人摸不着头脑的空框', async () => {
  // 回归：el-input-number 只能显示数字，非法预算在框里是空的，
  // 用户只看到「预算需在 0~99999999.99」却不知道服务端到底给了什么。
  vi.mocked(prefApi.getPreferences).mockResolvedValue({
    ...prefs,
    default_budget: 'abc' as unknown as string,
  })
  const w = await mountPrefs()
  const vm = w.vm as unknown as { form: { default_budget: string }; budgetWarning: string }
  expect(vm.form.default_budget).toBe('abc')
  expect(vm.budgetWarning).toContain('服务端返回的预算格式异常')
  expect(vm.budgetWarning).toContain('abc')
  expect(w.text()).toContain('服务端返回的预算格式异常')
})

it('偏好保存 PUT 六字段整表（budget 2 位小数字符串）', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValue(prefs)
  vi.mocked(prefApi.putPreferences).mockResolvedValue(prefs)
  const w = await mountPrefs()
  await (w.vm as unknown as { onSave: () => Promise<void> }).onSave()
  expect(prefApi.putPreferences).toHaveBeenCalledWith({
    dietary_preferences: ['素食'],
    allergens: ['花生'],
    disliked_ingredients: ['香菜'],
    default_servings: 2,
    default_budget: '120.50',
    default_cooking_minutes: 30,
  })
})

it('偏好人数越界阻止提交', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValue(prefs)
  const w = await mountPrefs()
  const vm = w.vm as unknown as { form: { default_servings: number }; onSave: () => Promise<void>; saveError: string }
  vm.form.default_servings = 0
  await vm.onSave()
  expect(prefApi.putPreferences).not.toHaveBeenCalled()
  expect(vm.saveError).toContain('1~100')
})

it('采购列表全部省略 status 参数', async () => {
  vi.mocked(shopApi.list).mockResolvedValue({ items: [], total: 0, page: 1, page_size: 20 })
  mount(ShoppingView)
  await flushPromises()
  expect(shopApi.list).toHaveBeenCalledWith({ page: 1, page_size: 20, status: undefined })
})

it('采购勾选仅 PATCH status（不入库不下单）', async () => {
  const item = shopItem()
  vi.mocked(shopApi.list).mockResolvedValue({ items: [item], total: 1, page: 1, page_size: 20 })
  vi.mocked(shopApi.updateStatus).mockResolvedValue({ ...item, status: 'purchased' })
  const w = mount(ShoppingView)
  await flushPromises()
  await w.find('input[type="checkbox"]').setValue(true)
  await flushPromises()
  expect(shopApi.updateStatus).toHaveBeenCalledWith('s1', 'purchased')
  expect(shopApi.create).not.toHaveBeenCalled()
})

it('采购取消二次确认后软删除并在全部视图原地更新为已取消', async () => {
  const item = shopItem()
  let resolveRefresh!: (val: { items: ShoppingItem[]; total: number; page: number; page_size: number }) => void
  vi.mocked(shopApi.list)
    .mockResolvedValueOnce({ items: [item], total: 1, page: 1, page_size: 20 })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve
        }),
    )
  vi.mocked(shopApi.remove).mockResolvedValue(undefined)
  const w = mount(ShoppingView)
  await flushPromises()
  const cancelBtn = w.findAll('button').find((b) => b.text().trim() === '取消')
  expect(cancelBtn).toBeDefined()
  await cancelBtn!.trigger('click')
  await flushPromises()
  expect(vi.mocked(ElMessageBox.confirm)).toHaveBeenCalledWith(
    expect.stringContaining('已取消'),
    '取消采购条目',
    expect.objectContaining({ type: 'warning' }),
  )
  expect(shopApi.remove).toHaveBeenCalledWith('s1')
  // 刷新返回前即已原地更新为已取消且未闪删
  expect(w.text()).toContain('番茄')
  expect(w.text()).toContain('已取消')

  resolveRefresh({ items: [{ ...item, status: 'cancelled' }], total: 1, page: 1, page_size: 20 })
  await flushPromises()
  expect(w.text()).toContain('番茄')
  expect(w.text()).toContain('已取消')
})

it('采购新增数量 0 阻止提交', async () => {
  const w = mount(ShoppingAddForm)
  await flushPromises()
  const vm = w.vm as unknown as { form: { display_name: string; quantity: string; unit: string }; onSubmit: () => Promise<void> }
  vm.form.display_name = '番茄'
  vm.form.quantity = '0'
  vm.form.unit = 'g'
  await vm.onSubmit()
  expect(shopApi.create).not.toHaveBeenCalled()
})

it('采购空态文案', async () => {
  vi.mocked(shopApi.list).mockResolvedValue({ items: [], total: 0, page: 1, page_size: 20 })
  const w = mount(ShoppingView)
  await flushPromises()
  expect(w.text()).toContain('采购清单还是空的')
})

it('PreferencesView 严防非整数/小数超限/科学计数预算与重入保存，-0 归一为 0.00，TagListField 按码点截断 emoji', async () => {
  const { ElMessage } = await import('element-plus')
  const { default: TagListField } = await import('@/components/preferences/TagListField.vue')

  vi.mocked(prefApi.getPreferences).mockResolvedValue({ ...prefs, allergens: ['花生'] })
  const w = await mountPrefs()
  const vm = w.vm as unknown as {
    form: {
      dietary_preferences: string[]
      allergens: string[]
      disliked_ingredients: string[]
      default_servings: number
      default_budget: string
      default_cooking_minutes: number
    }
    onSave: () => Promise<void>
    onReset: () => Promise<void>
    saveError: string
  }

  // 1) 非整数人数/烹饪时长与 NaN/科学计数法/3位小数预算均拦截，不抛异常也不发请求
  for (const badServings of [undefined as unknown as number, Number.NaN, 2.5, 0, 101]) {
    vm.form.default_servings = badServings
    await vm.onSave()
    expect(vm.saveError).toContain('1~100')
  }
  vm.form.default_servings = 2

  for (const badMin of [undefined as unknown as number, Number.NaN, 15.5, 0, 1441]) {
    vm.form.default_cooking_minutes = badMin
    await vm.onSave()
    expect(vm.saveError).toContain('1~1440')
  }
  vm.form.default_cooking_minutes = 30

  for (const badBudget of [
    undefined as unknown as string,
    '' as string,
    'abc' as string,
    '1.001' as string,
    '1e-7' as string,
    '-0.01' as string,
    '100000000' as string,
  ]) {
    vm.form.default_budget = badBudget
    await vm.onSave()
    expect(vm.saveError).toContain('2 位小数')
  }
  expect(prefApi.putPreferences).not.toHaveBeenCalled()

  // onReset 清空 saveError
  await vm.onReset()
  expect(vm.saveError).toBe('')

  // 2) 清空过敏原确认在途时双击保存仅弹出一次确认；取消后保留表单且未发送 PUT
  let rejectConfirm!: (reason?: unknown) => void
  vi.mocked(ElMessageBox.confirm).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectConfirm = reject
      }) as unknown as ReturnType<typeof ElMessageBox.confirm>,
  )
  vm.form.allergens = []
  const firstSave = vm.onSave()
  const secondSave = vm.onSave()
  expect(ElMessageBox.confirm).toHaveBeenCalledTimes(1)
  rejectConfirm('cancel')
  await Promise.all([firstSave, secondSave])
  expect(prefApi.putPreferences).not.toHaveBeenCalled()

  // 3) -0 预算归一为 '0.00'，且 401 保存失败不写内联 saveError
  vm.form.allergens = ['花生']
  vm.form.default_budget = '0'
  vi.mocked(prefApi.putPreferences).mockResolvedValueOnce({ ...prefs, default_budget: '0.00' })
  await vm.onSave()
  expect(prefApi.putPreferences).toHaveBeenCalledWith(expect.objectContaining({ default_budget: '0.00' }))

  vi.mocked(prefApi.putPreferences).mockRejectedValueOnce({
    code: 'UNAUTHENTICATED',
    message: 'expired',
    requestId: 'r401',
    status: 401,
  })
  await vm.onSave()
  expect(vm.saveError).toBe('')
  expect(ElMessage.success).toHaveBeenCalledTimes(1)
  w.unmount()

  // 4) TagListField 按 Unicode 码点截断四字节 emoji 不切碎代理对
  const tf = mount(TagListField, { props: { modelValue: [], itemMaxLength: 5 } })
  tf.findComponent({ name: 'ElInputTag' }).vm.$emit('update:modelValue', [' 😀😀😀😀😀😀 ', '   ', '花生'])
  await flushPromises()
  const emitted = tf.emitted('update:modelValue')?.[0]?.[0] as string[]
  expect(emitted).toEqual(['😀😀😀😀😀', '花生'])
  tf.unmount()
})

it('ShoppingAddForm 卸载丢弃迟到成功弹窗与 created；401 不写内联报错', async () => {
  const { ElMessage } = await import('element-plus')

  let resolveCreate!: (v: ShoppingItem) => void
  vi.mocked(shopApi.create).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveCreate = resolve
      }),
  )
  const w1 = mount(ShoppingAddForm)
  await flushPromises()
  const vm1 = w1.vm as unknown as { form: { display_name: string; quantity: string; unit: string }; onSubmit: () => Promise<void> }
  vm1.form.display_name = '番茄'
  vm1.form.quantity = '2'
  vm1.form.unit = '个'
  const p = vm1.onSubmit()
  w1.unmount()
  resolveCreate(shopItem())
  await p
  expect(ElMessage.success).not.toHaveBeenCalled()
  expect(w1.emitted('created')).toBeUndefined()

  const w2 = mount(ShoppingAddForm)
  await flushPromises()
  const vm2 = w2.vm as unknown as {
    form: { display_name: string; quantity: string; unit: string }
    onSubmit: () => Promise<void>
    error: string
  }
  vm2.form.display_name = '番茄'
  vm2.form.quantity = '2'
  vm2.form.unit = '个'
  vi.mocked(shopApi.create).mockRejectedValueOnce({ code: 'UNAUTHENTICATED', message: '401', requestId: 'r', status: 401 })
  await vm2.onSubmit()
  expect(vm2.error).toBe('')
  w2.unmount()
})

it('PreferencesView：受限存储写开关失败显示会话提醒，编辑表单自动清除 saveError', async () => {
  vi.mocked(prefApi.getPreferences).mockResolvedValue(prefs)
  const w = await mountPrefs()
  const vm = w.vm as unknown as {
    form: { default_servings: number }
    onSave: () => Promise<void>
    saveError: string
  }

  // 1) 用户编辑控件（input/change/update:modelValue）自动清除 saveError
  vm.form.default_servings = 0
  await vm.onSave()
  expect(vm.saveError).toContain('1~100')
  w.findComponent({ name: 'ElInputNumber' }).vm.$emit('change', 2)
  await flushPromises()
  expect(vm.saveError).toBe('')

  // 2) 存储受限写开关失败时页面明确警告“仅在本次会话内生效”
  const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('QuotaExceededError')
  })
  try {
    w.findComponent({ name: 'ElSwitch' }).vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(w.text()).toContain('AI 开关仅在本次会话内生效')
  } finally {
    setSpy.mockRestore()
  }
  w.unmount()
})

it('PreferencesView：首帧显示骨架屏；输入合法预算或清空后立即消除 budgetWarning，点重置恢复，NaN 不写进预算串', async () => {
  let resolvePrefs!: (v: UserPreferences) => void
  vi.mocked(prefApi.getPreferences).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolvePrefs = resolve
      }),
  )
  const router = prefRouter()
  router.push({ name: 'preferences' })
  await router.isReady()
  // 首帧未 resolve 前即为骨架屏
  const w = mount(PreferencesView, { global: { plugins: [router] } })
  expect(w.find('.el-skeleton').exists()).toBe(true)
  expect(w.find('form').exists()).toBe(false)

  resolvePrefs({ ...prefs, default_budget: 'abc' as unknown as string })
  await flushPromises()

  const vm = w.vm as unknown as {
    form: { default_budget: string }
    budgetWarning: string
    saveError: string
    onReset: () => Promise<void>
    onSave: () => Promise<void>
  }
  expect(vm.budgetWarning).toContain('服务端返回的预算格式异常')
  expect(w.find('[role="alert"].budget-warning').exists()).toBe(true)

  // 用户在预算 el-input-number 输入 50 后立即清空 budgetWarning
  const nums = w.findAllComponents({ name: 'ElInputNumber' })
  nums[1].vm.$emit('update:modelValue', 50)
  await flushPromises()
  expect(vm.form.default_budget).toBe('50.00')
  expect(vm.budgetWarning).toBe('')

  // 点「重置」回到服务端非法基线时重新展示 budgetWarning
  await vm.onReset()
  await flushPromises()
  expect(vm.budgetWarning).toContain('abc')

  // 传入 NaN 不生成 'NaN.NaN'，而是置为空串并在保存时触发范围提示
  nums[1].vm.$emit('update:modelValue', Number.NaN)
  await flushPromises()
  expect(vm.form.default_budget).toBe('')
  expect(vm.budgetWarning).toBe('')
  await vm.onSave()
  expect(vm.saveError).toContain('2 位小数')
  w.unmount()
})