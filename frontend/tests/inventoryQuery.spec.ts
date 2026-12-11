import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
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

import * as inventoryApi from '@/api/inventory'
import type { InventoryItem } from '@/types/api'
import InventoryToolbar from '@/components/inventory/InventoryToolbar.vue'
import InventoryView from '@/views/InventoryView.vue'
import {
  areInventoryFiltersEqual,
  hasActiveInventoryFilters,
  isRouteQuerySynced,
  parseInventoryPage,
  parseInventoryQuery,
  serializeInventoryQuery,
} from '@/utils/inventoryQuery'

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/inventory', name: 'inventory', component: InventoryView },
      { path: '/inventory/new', name: 'ingredient-form', component: { render: () => null } },
      { path: '/inventory/:id/edit', name: 'ingredient-edit', component: { render: () => null } },
      { path: '/ai-entry', name: 'ai-entry', component: { render: () => null } },
      { path: '/expiry', name: 'expiry', component: { render: () => null } },
    ],
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  vi.mocked(inventoryApi.categories).mockResolvedValue(['乳制品', '蔬菜'])
  vi.mocked(inventoryApi.list).mockResolvedValue({ items: [], total: 0, page: 1, page_size: 20 })
})

it('parseInventoryQuery 安全解析 4 参并拦截非法状态、超长串、null 与状态数组', () => {
  expect(
    parseInventoryQuery({
      name: '  牛奶  ',
      category: ' 乳制品 ',
      status: 'expiring',
      include_archived: 'true',
    }),
  ).toEqual({
    name: '牛奶',
    category: '乳制品',
    status: 'expiring',
    include_archived: true,
  })

  expect(parseInventoryQuery({ include_archived: '1' })).toEqual({ include_archived: true })
  expect(parseInventoryQuery({ include_archived: 'false' })).toEqual({})

  // null、非法 status、status 数组、超长 name(>200)/category(>100) 均安全丢弃
  expect(
    parseInventoryQuery({
      name: null,
      category: '菜'.repeat(101),
      status: 'hack',
      include_archived: ['true', 'false'],
    }),
  ).toEqual({})

  expect(
    parseInventoryQuery({
      name: '牛'.repeat(201),
      status: ['normal', 'expired'],
    }),
  ).toEqual({})

  // name/category 数组取首项合法字符串
  expect(parseInventoryQuery({ name: ['牛奶', '鸡蛋'], category: [null, '蔬菜'] })).toEqual({
    name: '牛奶',
    category: '蔬菜',
  })
})

it('serializeInventoryQuery / areInventoryFiltersEqual / hasActiveInventoryFilters / isRouteQuerySynced 行为准确', () => {
  expect(serializeInventoryQuery({ name: ' 牛奶 ', include_archived: false })).toEqual({ name: '牛奶' })
  expect(serializeInventoryQuery({ include_archived: true, status: 'expired' })).toEqual({
    status: 'expired',
    include_archived: 'true',
  })
  expect(hasActiveInventoryFilters({})).toBe(false)
  expect(hasActiveInventoryFilters({ include_archived: false })).toBe(false)
  expect(hasActiveInventoryFilters({ include_archived: true })).toBe(true)
  expect(areInventoryFiltersEqual({ include_archived: false }, {})).toBe(true)
  expect(areInventoryFiltersEqual({ name: '牛奶' }, { name: ' 牛奶 ' })).toBe(true)
  expect(isRouteQuerySynced({ name: '牛奶' }, { name: '牛奶' })).toBe(true)
  expect(isRouteQuerySynced({ name: '牛奶', status: 'hack' }, { name: '牛奶' })).toBe(false)
})

it('InventoryView 深链 4 参初始化、筛选写回 URL、清空筛选恢复空 URL，且离页不发幽灵请求', async () => {
  const router = makeRouter()
  await router.push('/inventory?name=牛奶&category=乳制品&status=expiring&include_archived=true')
  await router.isReady()

  const w = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
  await flushPromises()

  expect(inventoryApi.list).toHaveBeenCalledTimes(1)
  expect(inventoryApi.list).toHaveBeenLastCalledWith({
    page: 1,
    page_size: 20,
    name: '牛奶',
    category: '乳制品',
    status: 'expiring',
    include_archived: true,
  })
  expect((w.find('input').element as HTMLInputElement).value).toBe('牛奶')

  // 筛选无结果空态展示“清空筛选”，点击后重置筛选并清空 URL query（仅发 1 次新请求）
  expect(w.text()).toContain('没有符合筛选条件的食材')
  const clearBtn = w.findAll('button').find((b) => b.text() === '清空筛选')
  expect(clearBtn).toBeDefined()
  await clearBtn!.trigger('click')
  await flushPromises()

  expect(router.currentRoute.value.query).toEqual({})
  expect(inventoryApi.list).toHaveBeenCalledTimes(2)
  expect(inventoryApi.list).toHaveBeenLastCalledWith({ page: 1, page_size: 20 })
  expect((w.find('input').element as HTMLInputElement).value).toBe('')
  expect(w.text()).toContain('还没有添加任何食材')

  // 点“新增食材”无筛选时不带 query；带筛选时透传 query
  await router.push('/inventory?name=番茄&status=normal')
  await flushPromises()
  expect(inventoryApi.list).toHaveBeenCalledTimes(3)
  expect((w.find('input').element as HTMLInputElement).value).toBe('番茄')

  const createBtn = w.findAll('button').find((b) => b.text() === '新增食材')
  await createBtn!.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('ingredient-form')
  expect(router.currentRoute.value.query).toEqual({ name: '番茄', status: 'normal' })

  // 离页到 /expiry 绝不触发幽灵 inventoryApi.list 请求
  const callsBeforeLeave = vi.mocked(inventoryApi.list).mock.calls.length
  await router.push('/inventory?name=鸡蛋')
  await flushPromises()
  const callsOnInventory = vi.mocked(inventoryApi.list).mock.calls.length
  expect(callsOnInventory).toBe(callsBeforeLeave + 1)
  await router.push('/expiry')
  await flushPromises()
  expect(vi.mocked(inventoryApi.list).mock.calls.length).toBe(callsOnInventory)
})

it('InventoryToolbar 防抖期内切换其他筛选会先 flush 搜索字，且父级清空同步清除输入框', async () => {
  const w = mount(InventoryToolbar, { props: { modelValue: {} } })
  await flushPromises()

  // 输入搜索词（300ms 防抖尚未到期）立即切换分类：应携带“牛奶”一起发出
  await w.find('input').setValue('牛奶')
  const selects = w.findAllComponents({ name: 'ElSelect' })
  selects[0].vm.$emit('change', '乳制品')
  await flushPromises()

  const emitted = w.emitted('change')
  expect(emitted).toBeTruthy()
  expect(emitted![0][0]).toEqual({ name: '牛奶', category: '乳制品' })

  // 取消勾选显示已删除发出不含 include_archived: false 的规范对象
  const cb = w.findComponent({ name: 'ElCheckbox' })
  cb.vm.$emit('change', true)
  cb.vm.$emit('change', false)
  await flushPromises()
  const lastEmit = w.emitted('change')!.at(-1)![0] as Record<string, unknown>
  expect('include_archived' in lastEmit).toBe(false)

  // 父级重置为 {} 时，输入框被清空
  await w.setProps({ modelValue: {} })
  await flushPromises()
  expect((w.find('input').element as HTMLInputElement).value).toBe('')
})

it('S2-1/S2-2 回归：快切 A→B→A 不回弹；外部清空取消悬挂防抖；末尾空格回显不被吃掉；onEdit 透传筛选', async () => {
  vi.useFakeTimers()
  try {
    // 1) S2-2: 外部清空筛选在 local.name===undefined 时也能取消悬挂防抖，且末尾空格回显不被吃掉
    const tb = mount(InventoryToolbar, { props: { modelValue: { status: 'expiring' } } })
    await flushPromises()
    await tb.find('input').setValue('番茄')
    // 防抖未到期前外部清空筛选 → 取消防抖并清空输入框
    await tb.setProps({ modelValue: {} })
    vi.advanceTimersByTime(400)
    await flushPromises()
    expect((tb.find('input').element as HTMLInputElement).value).toBe('')
    expect(tb.emitted('change')).toBeFalsy()

    // 末尾空格：输入 "牛奶 " 触发 emit({ name: '牛奶' })，父级回显 { name: '牛奶' } 保留 "牛奶 "
    await tb.find('input').setValue('牛奶 ')
    vi.advanceTimersByTime(350)
    await flushPromises()
    expect(tb.emitted('change')!.at(-1)![0]).toEqual({ name: '牛奶' })
    await tb.setProps({ modelValue: { name: '牛奶' } })
    await flushPromises()
    expect((tb.find('input').element as HTMLInputElement).value).toBe('牛奶 ')

    // el-select clear 发 undefined 正常清空分类
    const selects = tb.findAllComponents({ name: 'ElSelect' })
    selects[0].vm.$emit('change', '乳制品')
    selects[0].vm.$emit('change', undefined)
    await flushPromises()
    expect(tb.emitted('change')!.at(-1)![0]).toEqual({ name: '牛奶' })
  } finally {
    vi.useRealTimers()
  }

  // 2) S2-1: 快速同步切换 include_archived true -> false，不会因异步 replace 延迟回弹成 true
  const router = makeRouter()
  await router.push('/inventory')
  await router.isReady()
  vi.mocked(inventoryApi.list).mockResolvedValue({
    items: [
      {
        id: 'item-1',
        ingredient_id: null,
        display_name: '牛奶',
        quantity: '1.000',
        unit: '盒',
        purchase_date: null,
        expiry_date: '2026-12-05',
        storage_location: '冷藏',
        status: 'normal',
        version: 1,
        archived_at: null,
        created_at: '2026-11-30T00:00:00Z',
        updated_at: '2026-11-30T00:00:00Z',
      },
    ],
    total: 1,
    page: 1,
    page_size: 20,
  })
  const w = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
  await flushPromises()

  const toolbar = w.findComponent(InventoryToolbar)
  toolbar.vm.$emit('change', { include_archived: true })
  toolbar.vm.$emit('change', {})
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({})

  // 3) onEdit 透传当前筛选 query
  await router.push('/inventory?category=乳制品')
  await flushPromises()
  const editBtn = w.findAll('button').find((b) => b.text() === '编辑')
  await editBtn!.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('ingredient-edit')
  expect(router.currentRoute.value.query).toEqual({ category: '乳制品' })
})

it('超长 name/category 不进 API 请求（否则后端 400，整页列表报错）', async () => {
  // 长度约束必须在筛选**进入 filters.value 的那一刻**成立：
  // filters.value 会直接进 inventoryApi.list 的参数，只在 URL 解析那侧校验是不够的
  // ——用户在搜索框输入超长内容那条路径根本不过 parseInventoryQuery。
  const router = makeRouter()
  await router.push('/inventory')
  await router.isReady()
  const w = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
  await flushPromises()
  vi.mocked(inventoryApi.list).mockClear()

  const toolbar = w.findComponent(InventoryToolbar)
  toolbar.vm.$emit('change', { name: '牛'.repeat(201), category: '菜'.repeat(101) })
  await flushPromises()

  const last = vi.mocked(inventoryApi.list).mock.calls.at(-1)?.[0]
  expect(last?.name).toBeUndefined()
  expect(last?.category).toBeUndefined()
  // 地址栏里也不能留下后端不认的超长值
  expect(String(router.currentRoute.value.query.name ?? '').length).toBeLessThanOrEqual(200)
  expect(String(router.currentRoute.value.query.category ?? '').length).toBeLessThanOrEqual(100)
})

it('长度在上限内的 name/category 正常发给后端', async () => {
  const router = makeRouter()
  await router.push('/inventory')
  await router.isReady()
  const w = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
  await flushPromises()
  vi.mocked(inventoryApi.list).mockClear()

  const okName = '牛'.repeat(200)
  const okCategory = '菜'.repeat(100)
  w.findComponent(InventoryToolbar).vm.$emit('change', { name: okName, category: okCategory })
  await flushPromises()

  const last = vi.mocked(inventoryApi.list).mock.calls.at(-1)?.[0]
  expect(last?.name).toBe(okName)
  expect(last?.category).toBe(okCategory)
})

function rowItem(): InventoryItem {
  return {
    id: 'row-1',
    ingredient_id: null,
    display_name: '牛奶',
    quantity: '1.000',
    unit: '盒',
    purchase_date: null,
    expiry_date: '2026-12-20',
    storage_location: '冷藏',
    status: 'normal',
    version: 1,
    archived_at: null,
    created_at: '2026-11-30T00:00:00Z',
    updated_at: '2026-11-30T00:00:00Z',
  }
}

describe('分页页码镜像（D17）', () => {
  it('parseInventoryPage 只认正整数，其余回第 1 页', () => {
    expect(parseInventoryPage({ page: '3' })).toBe(3)
    expect(parseInventoryPage({ page: '1' })).toBe(1)
    expect(parseInventoryPage({ page: '0' })).toBe(1)
    expect(parseInventoryPage({ page: '-2' })).toBe(1)
    expect(parseInventoryPage({ page: 'abc' })).toBe(1)
    expect(parseInventoryPage({ page: '2.5' })).toBe(1)
    expect(parseInventoryPage({ page: ['3', '4'] })).toBe(1)
    expect(parseInventoryPage({})).toBe(1)
    expect(parseInventoryPage({ page: '100000' })).toBe(100000)
    expect(parseInventoryPage({ page: '100001' })).toBe(1)
    expect(parseInventoryPage({ page: '1e3' })).toBe(1)
    expect(parseInventoryPage({ page: '02' })).toBe(1)
    expect(parseInventoryPage({ page: ' 2 ' })).toBe(1)
    expect(parseInventoryPage({ page: '9007199254740991' })).toBe(1)
  })

  it('serializeInventoryQuery 只在第 2 页起且不超上限时写 page', () => {
    expect(serializeInventoryQuery({}, 1)).toEqual({})
    expect(serializeInventoryQuery({}, 1.5)).toEqual({})
    expect(serializeInventoryQuery({}, 100001)).toEqual({})
    expect(serializeInventoryQuery({}, 2)).toEqual({ page: '2' })
    expect(serializeInventoryQuery({ status: 'expiring' }, 3)).toEqual({
      status: 'expiring',
      page: '3',
    })
  })

  it('翻到第 2 页 → 地址栏出现 page=2；刷新后仍落在第 2 页', async () => {
    const router = makeRouter()
    await router.push('/inventory')
    await router.isReady()
    vi.mocked(inventoryApi.list).mockResolvedValue({ items: [rowItem()], total: 40, page: 1, page_size: 20 })
    const w = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
    await flushPromises()

    // 翻页 → 页码写回 URL
    w.findComponent({ name: 'ElPagination' }).vm.$emit('update:current-page', 2)
    await flushPromises()
    expect(router.currentRoute.value.query.page).toBe('2')
    expect(vi.mocked(inventoryApi.list).mock.calls.at(-1)?.[0]).toMatchObject({ page: 2 })
    w.unmount()

    // 刷新（重新挂载同一个 URL）→ 首屏就请求第 2 页
    vi.mocked(inventoryApi.list).mockClear()
    const w2 = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
    await flushPromises()
    expect(vi.mocked(inventoryApi.list).mock.calls[0]?.[0]).toMatchObject({ page: 2 })
    w2.unmount()
  })

  it('深链 ?page=2 首屏就取第 2 页，且不重写地址栏', async () => {
    const router = makeRouter()
    await router.push('/inventory?page=2')
    await router.isReady()
    const replaceSpy = vi.spyOn(router, 'replace')
    vi.mocked(inventoryApi.list).mockResolvedValue({ items: [rowItem()], total: 40, page: 2, page_size: 20 })
    const w = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
    await flushPromises()
    expect(vi.mocked(inventoryApi.list).mock.calls[0]?.[0]).toMatchObject({ page: 2 })
    expect(router.currentRoute.value.query.page).toBe('2')
    expect(replaceSpy).not.toHaveBeenCalled()
    w.unmount()
  })

  it('改筛选 → 页码回到 1，地址栏里的 page 消失，且只触发一次 router.replace', async () => {
    const router = makeRouter()
    await router.push('/inventory?page=3')
    await router.isReady()
    vi.mocked(inventoryApi.list).mockResolvedValue({ items: [rowItem()], total: 40, page: 3, page_size: 20 })
    const w = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
    await flushPromises()

    const replaceSpy = vi.spyOn(router, 'replace')
    w.findComponent(InventoryToolbar).vm.$emit('change', { status: 'expiring' })
    await flushPromises()
    expect(router.currentRoute.value.query.page).toBeUndefined()
    expect(vi.mocked(inventoryApi.list).mock.calls.at(-1)?.[0]).toMatchObject({ page: 1 })
    expect(replaceSpy).toHaveBeenCalledTimes(1)
    w.unmount()
  })

  it('外部导航同时切换筛选与 page=2 时保留第 2 页；带非法 page=1e5 自动清理', async () => {
    const router = makeRouter()
    await router.push('/inventory')
    await router.isReady()
    vi.mocked(inventoryApi.list).mockResolvedValue({ items: [rowItem()], total: 40, page: 2, page_size: 20 })
    const w = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
    await flushPromises()

    await router.push('/inventory?status=expiring&page=2')
    await flushPromises()
    expect(vi.mocked(inventoryApi.list).mock.calls.at(-1)?.[0]).toMatchObject({
      status: 'expiring',
      page: 2,
    })
    expect(router.currentRoute.value.query).toEqual({ status: 'expiring', page: '2' })

    await router.push('/inventory?status=normal&page=1e5')
    await flushPromises()
    expect(vi.mocked(inventoryApi.list).mock.calls.at(-1)?.[0]).toMatchObject({
      status: 'normal',
      page: 1,
    })
    expect(router.currentRoute.value.query).toEqual({ status: 'normal' })
    w.unmount()
  })
})

it('InventoryToolbar 重试分类列表先清旧错、卸载丢弃迟到响应，且 401 不残留错误提示', async () => {
  let rejectFirst!: (err: unknown) => void
  let rejectSlow!: (err: unknown) => void
  let resolveThird!: (list: string[]) => void
  let rejectUnmounted!: (err: unknown) => void
  vi.mocked(inventoryApi.categories)
    .mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject }))
    .mockImplementationOnce(() => new Promise((_, reject) => { rejectSlow = reject }))
    .mockImplementationOnce(() => new Promise((resolve) => { resolveThird = resolve }))
    .mockImplementationOnce(() => new Promise((_, reject) => { rejectUnmounted = reject }))
    .mockRejectedValueOnce({ code: 'UNAUTHENTICATED', message: '401', requestId: 'r401', status: 401 })

  const tb = mount(InventoryToolbar, { props: { modelValue: {} } })
  rejectFirst({ code: 'NETWORK_ERROR', message: 'net1', requestId: 'r1', status: 0 })
  await flushPromises()
  expect(tb.find('[role="alert"].toolbar-hint--error').text()).toContain('分类选项加载失败')

  // 点击重试立即清掉旧错误提示（按钮收起避免重复点击），失败后重新显示
  await tb.findAll('button').find((b) => b.text().trim() === '重试')!.trigger('click')
  expect(tb.find('[role="alert"].toolbar-hint--error').exists()).toBe(false)
  rejectSlow({ code: 'NETWORK_ERROR', message: 'net2', requestId: 'r2', status: 0 })
  await flushPromises()
  expect(tb.find('[role="alert"].toolbar-hint--error').exists()).toBe(true)

  // 再次重试成功恢复列表
  await tb.findAll('button').find((b) => b.text().trim() === '重试')!.trigger('click')
  resolveThird(['乳制品', '肉类'])
  await flushPromises()
  expect(tb.find('[role="alert"].toolbar-hint--error').exists()).toBe(false)
  const categorySelect = tb.findAllComponents({ name: 'ElSelect' })[0]
  expect(categorySelect.findAllComponents({ name: 'ElOption' })).toHaveLength(2)
  tb.unmount()

  // 组件在加载中卸载后，迟到的 reject 被安全丢弃
  const tbUnmount = mount(InventoryToolbar, { props: { modelValue: {} } })
  tbUnmount.unmount()
  rejectUnmounted({ code: 'NETWORK_ERROR', message: 'late', requestId: 'r3', status: 0 })
  await flushPromises()

  // 401 不残留分类错误
  const tb401 = mount(InventoryToolbar, { props: { modelValue: {} } })
  await flushPromises()
  expect(tb401.text()).not.toContain('分类选项加载失败')
  tb401.unmount()
})
