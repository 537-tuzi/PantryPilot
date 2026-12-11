import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/inventory', () => ({
  list: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  expiring: vi.fn(),
  categories: vi.fn(),
}))
import * as api from '@/api/inventory'
import ConsumeDialog from '@/components/inventory/ConsumeDialog.vue'
import InventoryTable from '@/components/inventory/InventoryTable.vue'
import type { InventoryItem } from '@/types/api'

function item(over: Partial<InventoryItem> = {}): InventoryItem {
  return {
    id: 'i1',
    ingredient_id: null,
    display_name: '牛奶',
    quantity: '1.000',
    unit: '盒',
    purchase_date: null,
    expiry_date: '2026-11-25',
    storage_location: '冷藏',
    status: 'expiring',
    version: 1,
    archived_at: null,
    created_at: '2026-11-24T00:00:00Z',
    updated_at: '2026-11-24T00:00:00Z',
    ...over,
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

it('ConsumeDialog 耗尽提交 PATCH quantity 0 reason consume 带 expected_version', async () => {
  vi.mocked(api.update).mockResolvedValue(item({ quantity: '0.000', version: 2 }))
  const w = mount(ConsumeDialog, { props: { modelValue: true, item: item() } })
  await flushPromises()
  const btn = w.findAll('button').find((b) => b.text().includes('确认耗尽'))
  await btn!.trigger('click')
  await flushPromises()
  expect(api.update).toHaveBeenCalledWith('i1', { expected_version: 1, quantity: '0', reason: 'consume' })
})

it('ConsumeDialog 目标等于当前不发请求', async () => {
  const w = mount(ConsumeDialog, { props: { modelValue: true, item: item() } })
  await flushPromises()
  await w.find('input').setValue('1.000')
  const btn = w.findAll('button').find((b) => b.text().includes('确认耗尽'))
  await btn!.trigger('click')
  await flushPromises()
  expect(api.update).not.toHaveBeenCalled()
})

it('ConsumeDialog 409 后 refetch 保留输入不自动重发', async () => {
  vi.mocked(api.update).mockRejectedValue({ code: 'STATE_CONFLICT', message: 'modified', requestId: 'r', status: 409 })
  vi.mocked(api.get).mockResolvedValue(item({ version: 5, quantity: '0.500' }))
  const w = mount(ConsumeDialog, { props: { modelValue: true, item: item() } })
  await flushPromises()
  const btn = w.findAll('button').find((b) => b.text().includes('确认耗尽'))
  await btn!.trigger('click')
  await flushPromises()
  expect(api.get).toHaveBeenCalledWith('i1')
  expect(api.update).toHaveBeenCalledTimes(1)
  expect(w.text()).toContain('修改')
})

it('InventoryTable 数量单位同屏且状态取服务端', () => {
  const w = mount(InventoryTable, { props: { items: [item({ status: 'expired' })] } })
  expect(w.text()).toContain('1盒')
  expect(w.text()).toContain('已过期')
})

it('InventoryTable 已归档行禁用编辑/耗尽/删除并标记已删除', () => {
  const w = mount(InventoryTable, { props: { items: [item({ archived_at: '2026-11-24T00:00:00Z' })] } })
  const btns = w.findAll('button')
  const edit = btns.find((b) => b.text().includes('编辑'))
  const consume = btns.find((b) => b.text().includes('耗尽'))
  const del = btns.find((b) => b.text().includes('删除'))
  expect(edit!.attributes('disabled')).toBeDefined()
  expect(consume!.attributes('disabled')).toBeDefined()
  expect(del!.attributes('disabled')).toBeDefined()
  expect(w.text()).toContain('已删除')
})

it('InventoryTable 数量为 0 行禁用耗尽', () => {
  const w = mount(InventoryTable, { props: { items: [item({ quantity: '0.000' })] } })
  const consume = w.findAll('button').find((b) => b.text().includes('耗尽'))
  expect(consume!.attributes('disabled')).toBeDefined()
})

it('ConsumeDialog 提交中禁用输入与按钮并阻止关闭，401 静默关闭不写内联告警', async () => {
  let rejectFn!: (err: unknown) => void
  vi.mocked(api.update).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectFn = reject
      }),
  )
  const w = mount(ConsumeDialog, { props: { modelValue: true, item: item() } })
  await flushPromises()
  const confirm = w.findAll('button').find((b) => b.text().includes('确认耗尽'))
  await confirm!.trigger('click')
  await flushPromises()

  // 提交在途：输入框、取消、一键耗尽、确认均禁用，关闭事件被拦截
  expect(w.find('input').attributes('disabled')).toBeDefined()
  const cancel = w.findAll('button').find((b) => b.text().includes('取消'))
  expect(cancel!.attributes('disabled')).toBeDefined()
  w.findComponent({ name: 'ElDialog' }).vm.$emit('update:modelValue', false)
  await flushPromises()
  expect(w.emitted('update:modelValue')).toBeFalsy()

  // 401 返回：关闭对话框且不重复显示内联告警
  rejectFn({ code: 'UNAUTHENTICATED', message: 'expired', requestId: 'r', status: 401 })
  await flushPromises()
  expect(w.emitted('update:modelValue')?.[0]).toEqual([false])
  expect(w.text()).not.toContain('登录已过期')
})

it('ConsumeDialog：409 同步到 0 后再确认触发 confirmed；改目标/一键耗尽清错；卸载丢弃迟到成功弹窗', async () => {
  const { ElMessage } = await import('element-plus')

  // 1) 409 refetch 同步到 quantity=0(version=2)，再点确认直接 emit confirmed(fresh) 且不重复 PATCH
  vi.mocked(api.update).mockRejectedValueOnce({ code: 'STATE_CONFLICT', message: 'conflict', requestId: 'r', status: 409 })
  vi.mocked(api.get).mockResolvedValueOnce(item({ version: 2, quantity: '0.000' }))
  const w = mount(ConsumeDialog, { props: { modelValue: true, item: item({ version: 1, quantity: '1.000' }) } })
  await flushPromises()
  await w.findAll('button').find((b) => b.text().includes('确认耗尽'))!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('已被其他操作修改')

  // 一键耗尽应清除上面产生的 conflict 提示
  await w.findAll('button').find((b) => b.text().includes('一键耗尽'))!.trigger('click')
  await flushPromises()
  expect(w.text()).not.toContain('已被其他操作修改')

  // 再次确认：noChange 为真但 version 已更新为 2，应通知父组件 confirmed(fresh)
  await w.findAll('button').find((b) => b.text().includes('确认耗尽'))!.trigger('click')
  await flushPromises()
  expect(api.update).toHaveBeenCalledTimes(1)
  expect(w.emitted('confirmed')?.[0]?.[0]).toMatchObject({ id: 'i1', version: 2, quantity: '0.000' })
  w.unmount()

  // 2) 编辑目标数量清除非法格式告警
  const wErr = mount(ConsumeDialog, { props: { modelValue: true, item: item() } })
  await flushPromises()
  await wErr.find('input').setValue('abc')
  await wErr.findAll('button').find((b) => b.text().includes('确认耗尽'))!.trigger('click')
  await flushPromises()
  expect(wErr.text()).toContain('数量格式不正确')
  await wErr.find('input').setValue('0.5')
  await flushPromises()
  expect(wErr.text()).not.toContain('数量格式不正确')
  wErr.unmount()

  // 3) 提交在途期间组件卸载，迟到成功不弹 ElMessage.success
  vi.mocked(ElMessage.success).mockClear()
  let resolveUpd!: (v: InventoryItem) => void
  vi.mocked(api.update).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveUpd = resolve
      }),
  )
  const wUnmount = mount(ConsumeDialog, { props: { modelValue: true, item: item() } })
  await flushPromises()
  await wUnmount.findAll('button').find((b) => b.text().includes('确认耗尽'))!.trigger('click')
  await flushPromises()
  wUnmount.unmount()
  resolveUpd(item({ quantity: '0.000', version: 2 }))
  await flushPromises()
  expect(ElMessage.success).not.toHaveBeenCalled()
})

it('InventoryView：多页删除一步钳位回首页、在途并发锁与 404/刷新失败处理', async () => {
  const { ElMessage, ElMessageBox } = await import('element-plus')
  const { createMemoryHistory, createRouter } = await import('vue-router')
  const { default: InventoryView } = await import('@/views/InventoryView.vue')

  const p1 = Array.from({ length: 20 }, (_, i) => item({ id: `p1-${i}`, display_name: `首页食材-${i}` }))
  const p3Last = item({ id: 'p3-last', display_name: '第三页最后一项' })
  vi.mocked(api.categories).mockResolvedValue([])

  vi.mocked(api.list)
    .mockResolvedValueOnce({ items: p1, total: 41, page: 1, page_size: 20 })
    .mockResolvedValueOnce({ items: [p3Last], total: 41, page: 3, page_size: 20 })
    // 删除后 total 降至 5，page=3 返回空 -> usePagination 一步钳位回 page=1
    .mockResolvedValueOnce({ items: [], total: 5, page: 3, page_size: 20 })
    .mockResolvedValueOnce({ items: p1.slice(0, 5), total: 5, page: 1, page_size: 20 })
    // 第 1 页再删遇 404 后刷新
    .mockResolvedValueOnce({ items: p1.slice(0, 4), total: 4, page: 1, page_size: 20 })

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/inventory', name: 'inventory', component: InventoryView },
      { path: '/inventory/new', name: 'ingredient-form', component: { render: () => null } },
      { path: '/inventory/:id/edit', name: 'ingredient-edit', component: { render: () => null } },
      { path: '/ai-entry', name: 'ai-entry', component: { render: () => null } },
    ],
  })
  await router.push({ name: 'inventory' })
  await router.isReady()

  const w = mount(InventoryView, { global: { plugins: [router] } })
  await flushPromises()

  // 翻到第 3 页并删除唯一项
  w.findComponent({ name: 'ElPagination' }).vm.$emit('update:current-page', 3)
  await flushPromises()
  expect(w.text()).toContain('第三页最后一项')

  let resolveArchive!: () => void
  vi.mocked(api.archive).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveArchive = () => resolve(undefined)
      }),
  )
  const delBtn = w.findAll('button').find((b) => b.text().trim() === '删除')!
  await delBtn.trigger('click')
  await flushPromises()
  // 在途期间行按钮已禁用且重复触发忽略
  expect(delBtn.attributes('disabled')).toBeDefined()
  w.findComponent(InventoryTable).vm.$emit('archive', p3Last)
  await flushPromises()
  expect(ElMessageBox.confirm).toHaveBeenCalledTimes(1)
  expect(api.archive).toHaveBeenCalledTimes(1)

  resolveArchive()
  await flushPromises()
  expect(api.list).toHaveBeenLastCalledWith({ page: 1, page_size: 20 })
  expect(w.text()).toContain('首页食材-0')

  // archive 返回 404 时给出 info 提示并刷新
  vi.mocked(api.archive).mockRejectedValueOnce({ code: 'RESOURCE_NOT_FOUND', message: 'gone', requestId: 'r404', status: 404 })
  await w.findAll('button').find((b) => b.text().trim() === '删除')!.trigger('click')
  await flushPromises()
  expect(ElMessage.info).toHaveBeenCalledWith('该食材已被删除')
  expect(api.list).toHaveBeenCalledTimes(5)

  // 删除后刷新网络失败：停留当前页不再额外误递减页码
  vi.mocked(api.archive).mockResolvedValueOnce(undefined)
  vi.mocked(api.list).mockRejectedValueOnce({ code: 'NETWORK_ERROR', message: 'net', requestId: 'rnet', status: 0 })
  await w.findAll('button').find((b) => b.text().trim() === '删除')!.trigger('click')
  await flushPromises()
  expect(api.list).toHaveBeenCalledTimes(6)
  expect(w.text()).toContain('网络连接异常')

  // 删除遇 409 STATE_CONFLICT 时弹出错误提示并调用 refresh() 同步列表
  vi.mocked(api.list)
    .mockResolvedValueOnce({ items: [item({ id: 'c1', display_name: '番茄', quantity: '5.000', version: 1 })], total: 1, page: 1, page_size: 20 })
    .mockResolvedValueOnce({ items: [item({ id: 'c1', display_name: '番茄', quantity: '3.000', version: 2 })], total: 1, page: 1, page_size: 20 })
  await w.findAll('button').find((b) => b.text().includes('重试'))!.trigger('click')
  await flushPromises()
  vi.mocked(api.archive).mockRejectedValueOnce({ code: 'STATE_CONFLICT', message: 'conflict', requestId: 'r409', status: 409 })
  await w.findAll('button').find((b) => b.text().trim() === '删除')!.trigger('click')
  await flushPromises()
  expect(api.list).toHaveBeenCalledTimes(8)
  expect(w.text()).toContain('3盒')

  // ConsumeDialog 409 后即使点取消，父列表也通过 synced 更新到服务端最新数量与版本
  vi.mocked(api.update).mockRejectedValueOnce({ code: 'STATE_CONFLICT', message: 'conflict', requestId: 'r409b', status: 409 })
  vi.mocked(api.get).mockResolvedValueOnce(item({ id: 'c1', display_name: '番茄', quantity: '1.500', version: 5 }))
  await w.findAll('button').find((b) => b.text().trim() === '耗尽')!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text().includes('确认耗尽'))!.trigger('click')
  await flushPromises()
  await w.findAll('button').find((b) => b.text() === '取消')!.trigger('click')
  await flushPromises()
  expect(w.text()).toContain('1.5盒')
  w.unmount()
})

it('ConsumeDialog 粘贴带首尾空格的小数可去空白提交', async () => {
  vi.mocked(api.update).mockResolvedValue(item({ quantity: '0.500', version: 2 }))
  const w = mount(ConsumeDialog, { props: { modelValue: true, item: item({ quantity: '2.000' }) } })
  await flushPromises()
  await w.find('input').setValue('  0.5  ')
  await w.findAll('button').find((b) => b.text().includes('确认耗尽'))!.trigger('click')
  await flushPromises()
  expect(api.update).toHaveBeenCalledWith('i1', { expected_version: 1, quantity: '0.5', reason: 'consume' })
  w.unmount()
})
it('删除确认文案与「显示已删除」开关自洽：说的是「隐藏 + 流水保留」而不是「从列表移除」', async () => {
  // 回归：后端是软归档（置 archived_at），勾上「显示已删除」时该行仍在列表里、
  // 只带「已删除」徽标。原文案说「删除后将从当前库存列表移除」→ 用户以为删除失败、反复点。
  const { ElMessageBox } = await import('element-plus')
  const { createMemoryHistory, createRouter } = await import('vue-router')
  const { default: InventoryView } = await import('@/views/InventoryView.vue')

  vi.mocked(api.categories).mockResolvedValue([])
  vi.mocked(api.list).mockResolvedValue({
    items: [item({ id: 'inv-del', display_name: '牛奶', quantity: '2.000', unit: '盒' })],
    total: 1,
    page: 1,
    page_size: 20,
  })
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/inventory', name: 'inventory', component: InventoryView },
      { path: '/inventory/new', name: 'ingredient-form', component: { render: () => null } },
      { path: '/inventory/:id/edit', name: 'ingredient-edit', component: { render: () => null } },
      { path: '/ai-entry', name: 'ai-entry', component: { render: () => null } },
    ],
  })
  await router.push({ name: 'inventory' })
  await router.isReady()
  const w = mount(InventoryView, { global: { plugins: [router] } })
  await flushPromises()
  const delBtn = w.findAll('button').find((b) => b.text().trim() === '删除')!
  await delBtn.trigger('click')
  await flushPromises()
  // Element Plus 的签名是 confirm(message, title, options) —— message 是第 1 个参数
  const msg = vi.mocked(ElMessageBox.confirm).mock.calls[0]?.[0] ?? ''
  expect(msg).toContain('删除后将从列表隐藏')
  expect(msg).toContain('历史流水保留')
  expect(msg).not.toContain('从当前库存列表移除')
})

it('ConsumeDialog 目标数量带单位（数量必须与单位同时展示）', async () => {
  // 回归：「当前数量」那行带了单位，「目标数量」输入框旁边却是裸数字 ——
  // 这是破坏性操作（耗尽=数量归零）的确认界面，用户点「确认耗尽」前看不到单位。
  const w = mount(ConsumeDialog, {
    props: { modelValue: true, item: item({ display_name: '牛奶', quantity: '5.000', unit: '盒' }) },
  })
  await flushPromises()
  const text = w.text()
  expect(text).toContain('当前数量')
  expect(text).toContain('5盒')   // 展示去尾零（原始串保留在接口层）
  expect(text).toContain('目标数量')
  expect(text).toContain('（盒）')
})

it('库存列表展示存储位置（设计规范要求的一列，此前从未实现）', async () => {
  // 设计规范 §UI-03：「Table：名称/数量/状态/到期日/**存储位置**/操作」。
  // 存储位置此前只在表单与冲突对比里出现，列表页与临期页都看不到 ——
  // 用户录了「牛奶/冷藏」「牛肉/冷冻」，列表上却看不出东西在哪。
  const w = mount(InventoryTable, {
    props: { items: [item({ display_name: '牛奶', storage_location: '冷藏' })] },
  })
  expect(w.text()).toContain('冷藏')

  const w2 = mount(InventoryTable, { props: { items: [item({ storage_location: null })] } })
  expect(w2.text()).toContain('—')
})

it('库存列表首帧是骨架屏，不是空态（避免闪一下「还没有添加任何食材」）', async () => {
  // 回归：loading 初值是 false，而首次 load 在 onMounted 才触发 →
  // 首帧渲染的是空态，一帧后才切骨架屏。演示视频里这一帧很扎眼。
  const { createMemoryHistory, createRouter } = await import('vue-router')
  const { default: InventoryView } = await import('@/views/InventoryView.vue')
  vi.mocked(api.categories).mockResolvedValue([])
  vi.mocked(api.list).mockResolvedValue({ items: [], total: 0, page: 1, page_size: 20 })

  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/inventory', name: 'inventory', component: InventoryView },
      { path: '/inventory/new', name: 'ingredient-form', component: { render: () => null } },
      { path: '/inventory/:id/edit', name: 'ingredient-edit', component: { render: () => null } },
      { path: '/ai-entry', name: 'ai-entry', component: { render: () => null } },
    ],
  })
  await router.push({ name: 'inventory' })
  await router.isReady()

  // 故意**不** flushPromises：只看首帧
  const w = mount(InventoryView, { global: { plugins: [router] } })
  expect(w.find('.el-skeleton').exists()).toBe(true)
  expect(w.find('.el-empty').exists()).toBe(false)
  w.unmount()
})

it('InventoryTable 超长存储位置保留完整 title 供悬停查看', () => {
  const longLoc = '冰箱冷藏室上层靠右侧保鲜抽屉里'
  const w = mount(InventoryTable, {
    props: { items: [item({ storage_location: longLoc })] },
  })
  const loc = w.find('.inv-location')
  expect(loc.exists()).toBe(true)
  expect(loc.attributes('title')).toBe(longLoc)
  expect(loc.text()).toBe(longLoc)
  w.unmount()
})

it('ConsumeDialog 超长连续商品名与 32 字符单位正常渲染目标行包装结构', async () => {
  const longName = 'super_long_ingredient_name_'.repeat(3)
  const longUnit = 'milliliters_bottle_extra_32chars'.slice(0, 32)
  const w = mount(ConsumeDialog, {
    props: {
      modelValue: true,
      item: item({ display_name: longName, quantity: '2.000', unit: longUnit }),
    },
  })
  await flushPromises()
  expect(w.find('.consume-name').text()).toBe(longName)
  expect(w.find('.consume-target').exists()).toBe(true)
  expect(w.find('.consume-label').text()).toContain(`（${longUnit}）：`)
  w.unmount()
})
