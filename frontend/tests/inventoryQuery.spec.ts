import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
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
import InventoryView from '@/views/InventoryView.vue'
import type { InventoryItem } from '@/types/api'
import { filtersToQuery, queryToFilters, sameFilters } from '@/utils/inventoryQuery'

const Stub = { render: () => null }

function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/inventory', name: 'inventory', component: Stub },
      { path: '/inventory/new', name: 'ingredient-form', component: Stub },
      { path: '/inventory/:id/edit', name: 'ingredient-edit', component: Stub },
    ],
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  vi.mocked(api.list).mockResolvedValue({ items: [], total: 0, page: 1, page_size: 20 })
  vi.mocked(api.categories).mockResolvedValue([])
})

// ---------------------------------------------------------------- 纯函数

it('filtersToQuery 空筛选返回空对象（URL 保持干净）', () => {
  expect(filtersToQuery({})).toEqual({})
})

it('filtersToQuery 省略空值，只写有值的项', () => {
  expect(filtersToQuery({ name: '牛奶', category: '', status: undefined })).toEqual({ name: '牛奶' })
})

it('filtersToQuery 四个筛选项都写进 query', () => {
  expect(
    filtersToQuery({ name: '牛', category: '乳制品', status: 'expiring', include_archived: true }),
  ).toEqual({ name: '牛', category: '乳制品', status: 'expiring', include_archived: 'true' })
})

it('filtersToQuery include_archived 为 false 时不写进 query', () => {
  expect(filtersToQuery({ include_archived: false })).toEqual({})
})

it('queryToFilters 还原四个筛选项', () => {
  expect(
    queryToFilters({ name: '牛', category: '乳制品', status: 'expiring', include_archived: 'true' }),
  ).toEqual({ name: '牛', category: '乳制品', status: 'expiring', include_archived: true })
})

it('queryToFilters 忽略非法 status（深链可被用户编辑）', () => {
  expect(queryToFilters({ status: 'not-a-status' })).toEqual({})
})

it('queryToFilters 丢弃超长 name/category（否则后端 400，整页列表报错）', () => {
  expect(queryToFilters({ name: 'x'.repeat(201) })).toEqual({})
  expect(queryToFilters({ category: 'x'.repeat(101) })).toEqual({})
  expect(queryToFilters({ name: 'x'.repeat(200) }).name).toHaveLength(200)
  expect(queryToFilters({ category: 'x'.repeat(100) }).category).toHaveLength(100)
})

it('queryToFilters 重复参数取第一个值（vue-router 解析成数组）', () => {
  expect(queryToFilters({ name: ['a', 'b'] }).name).toBe('a')
  expect(queryToFilters({ name: ['a', 'b'] })).toEqual({ name: 'a' })
})

it('queryToFilters 重复的 status 视为非法（后端只接受单值）', () => {
  expect(queryToFilters({ status: ['expiring', 'expired'] })).toEqual({})
})

it('queryToFilters 忽略空串与非字符串值', () => {
  expect(queryToFilters({ name: '', category: 123, status: null })).toEqual({})
})

it('queryToFilters include_archived 只认 true', () => {
  expect(queryToFilters({ include_archived: 'true' }).include_archived).toBe(true)
  expect(queryToFilters({ include_archived: 'false' }).include_archived).toBeUndefined()
  expect(queryToFilters({}).include_archived).toBeUndefined()
})

it('query ⇄ filters 往返稳定', () => {
  const filters = { name: '牛', category: '乳制品', status: 'expiring' as const, include_archived: true }
  expect(queryToFilters(filtersToQuery(filters))).toEqual(filters)
})

it('sameFilters 比较等价筛选（用于避免 query 同步回环）', () => {
  expect(sameFilters({ name: 'a' }, { name: 'a' })).toBe(true)
  expect(sameFilters({ name: 'a' }, { name: 'b' })).toBe(false)
  expect(sameFilters({ include_archived: true }, { include_archived: false })).toBe(false)
})

// ---------------------------------------------------------------- 视图行为

it('深链进入时按 URL 还原筛选并请求后端', async () => {
  const router = makeRouter()
  await router.push('/inventory?status=expiring&category=乳制品')
  const w = mount(InventoryView, { global: { plugins: [router] } })
  await flushPromises()
  expect(vi.mocked(api.list).mock.calls[0][0]).toMatchObject({
    status: 'expiring',
    category: '乳制品',
  })
  w.unmount()
})

it('筛选变化同步到 URL（刷新不丢、链接可分享）', async () => {
  const router = makeRouter()
  await router.push('/inventory')
  const w = mount(InventoryView, { global: { plugins: [router] } })
  await flushPromises()
  w.findComponent({ name: 'InventoryToolbar' }).vm.$emit('change', { status: 'expired' })
  await flushPromises()
  expect(router.currentRoute.value.query.status).toBe('expired')
  w.unmount()
})

it('清空全部筛选时 URL 回到干净状态', async () => {
  const router = makeRouter()
  await router.push('/inventory?status=expired')
  const w = mount(InventoryView, { global: { plugins: [router] } })
  await flushPromises()
  w.findComponent({ name: 'InventoryToolbar' }).vm.$emit('change', {})
  await flushPromises()
  expect(router.currentRoute.value.query.status).toBeUndefined()
  expect(router.currentRoute.value.query).toEqual({})
  w.unmount()
})

it('新增时带上当前筛选，返回后不丢', async () => {
  const router = makeRouter()
  await router.push('/inventory?status=expiring')
  const w = mount(InventoryView, { global: { plugins: [router] } })
  await flushPromises()
  w.findComponent({ name: 'InventoryToolbar' }).vm.$emit('create')
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('ingredient-form')
  expect(router.currentRoute.value.query.status).toBe('expiring')
  w.unmount()
})

it('编辑时带上当前筛选，返回后不丢', async () => {
  const router = makeRouter()
  await router.push('/inventory?name=牛奶')
  const item: InventoryItem = {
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
  }
  // 必须在 mount 之前 mock：有数据时 FourState 才渲染默认插槽（否则走空态不渲染表格）
  vi.mocked(api.list).mockResolvedValue({ items: [item], total: 1, page: 1, page_size: 20 })
  const w = mount(InventoryView, { global: { plugins: [router] } })
  await flushPromises()
  w.findComponent({ name: 'InventoryTable' }).vm.$emit('edit', item)
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('ingredient-edit')
  expect(router.currentRoute.value.query.name).toBe('牛奶')
  w.unmount()
})

// ---------------------------------------------------------------- 回归守卫

it('改一次筛选只发一次请求（query 同步不产生重复加载）', async () => {
  const router = makeRouter()
  await router.push('/inventory')
  const w = mount(InventoryView, { global: { plugins: [router] } })
  await flushPromises()
  expect(vi.mocked(api.list)).toHaveBeenCalledTimes(1)
  w.findComponent({ name: 'InventoryToolbar' }).vm.$emit('change', { status: 'expired' })
  await flushPromises()
  await flushPromises()
  // 挂载 1 次 + 改筛选 1 次 = 2 次；多发即说明 query 同步产生了回环
  expect(vi.mocked(api.list)).toHaveBeenCalledTimes(2)
  w.unmount()
})

it('改筛选后最后一次请求带上新筛选', async () => {
  const router = makeRouter()
  await router.push('/inventory')
  const w = mount(InventoryView, { global: { plugins: [router] } })
  await flushPromises()
  w.findComponent({ name: 'InventoryToolbar' }).vm.$emit('change', { status: 'expired' })
  await flushPromises()
  expect(vi.mocked(api.list).mock.calls.at(-1)?.[0]).toMatchObject({ status: 'expired' })
  w.unmount()
})

it('同路由不同 query 的外部导航：请求参数与工具栏显示都要跟着变', async () => {
  const router = makeRouter()
  await router.push('/inventory?name=牛奶')
  const w = mount(InventoryView, { global: { plugins: [router] } })
  await flushPromises()
  // 同一路由只改 query —— vue-router 复用组件实例，走 watch 分支而不是重新 mount
  await router.push('/inventory?status=expired')
  await flushPromises()
  await flushPromises()
  expect(vi.mocked(api.list).mock.calls.at(-1)?.[0]).toMatchObject({ status: 'expired' })
  // 工具栏的本地状态也必须清掉旧的 name —— 否则搜索框还显示"牛奶"，
  // 用户动一下工具栏就会把陈旧筛选发回去
  const search = w.find('.toolbar-search input')
  expect((search.element as HTMLInputElement).value).toBe('')
  w.unmount()
})

it('重复导航后外部 URL 变更仍能生效（曾被一次性标志位吞掉）', async () => {
  const router = makeRouter()
  await router.push('/inventory')
  const w = mount(InventoryView, { global: { plugins: [router] } })
  await flushPromises()
  const toolbar = w.findComponent({ name: 'InventoryToolbar' })
  toolbar.vm.$emit('change', { name: '牛奶' })
  await flushPromises()
  // 同样的值再写一次 → vue-router 判为重复导航，路由与 query 都不变
  toolbar.vm.$emit('change', { name: '牛奶' })
  await flushPromises()
  // 之后的外部变更必须仍然生效
  await router.push('/inventory?status=normal')
  await flushPromises()
  await flushPromises()
  expect(vi.mocked(api.list).mock.calls.at(-1)?.[0]).toMatchObject({ status: 'normal' })
  w.unmount()
})
