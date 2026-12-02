import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/dashboard', () => ({ summary: vi.fn() }))
vi.mock('@/api/inventory', () => ({
  list: vi.fn(),
  expiring: vi.fn(),
  categories: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
}))
import * as dashboardApi from '@/api/dashboard'
import * as inventoryApi from '@/api/inventory'
import HomeView from '@/views/HomeView.vue'
import InventoryView from '@/views/InventoryView.vue'
import type { DashboardSummary, InventoryItem } from '@/types/api'

/**
 * 首页统计与库存列表的**口径差异是有意保留的**（spec D2）：
 * - dashboard 过滤 quantity > 0 →「当前在库」不含已耗尽的食材
 * - 列表不过滤 → 已耗尽的条目留在列表里，用户才能看到并清理它
 *
 * 这条用例把"差异是预期的"钉成可执行的断言：
 * 将来若有人只改一侧（把列表也过滤掉、或把 dashboard 也算上已耗尽），
 * 用例会立刻失败，而不是悄悄改变另一个数字的含义。
 */

function exhaustedItem(): InventoryItem {
  return {
    id: 'i-exhausted',
    ingredient_id: null,
    display_name: '牛奶',
    quantity: '0.000',
    unit: '盒',
    purchase_date: null,
    expiry_date: '2026-12-03',
    storage_location: '冷藏',
    status: 'normal',
    version: 2,
    archived_at: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-02T00:00:00Z',
  }
}

function summary(): DashboardSummary {
  return {
    statistics_date: '2026-12-02',
    inventory_count: 5,
    expiring_count: 3,
    expired_count: 1,
  }
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: HomeView },
      { path: '/inventory', name: 'inventory', component: InventoryView },
      { path: '/inventory/new', name: 'ingredient-form', component: { render: () => null } },
      { path: '/expiry', name: 'expiry', component: { render: () => null } },
      { path: '/ai-entry', name: 'ai-entry', component: { render: () => null } },
      { path: '/planner', name: 'planner', component: { render: () => null } },
    ],
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  vi.mocked(dashboardApi.summary).mockResolvedValue(summary())
  vi.mocked(inventoryApi.expiring).mockResolvedValue([])
  vi.mocked(inventoryApi.categories).mockResolvedValue([])
  // 列表里有 1 条已耗尽的条目（共 6 条），而 dashboard 说当前在库 5 条
  vi.mocked(inventoryApi.list).mockResolvedValue({
    items: [exhaustedItem()],
    total: 6,
    page: 1,
    page_size: 20,
  })
})

it('库存列表保留已耗尽的条目（用户要能看到并清理它）', async () => {
  const router = makeRouter()
  await router.push({ name: 'inventory' })
  await router.isReady()
  const w = mount(InventoryView, { global: { plugins: [router] } })
  await flushPromises()
  expect(w.text()).toContain('牛奶')
  // 前端不得自己加一个会把已耗尽条目挡掉的过滤条件
  const params = vi.mocked(inventoryApi.list).mock.calls.at(-1)?.[0] ?? {}
  expect(Object.keys(params).sort()).toEqual(['page', 'page_size'])
  w.unmount()
})

it('首页统计卡显式说明口径是「不含已用完的食材」，不把两个数字说成一样', async () => {
  const router = makeRouter()
  await router.push({ name: 'home' })
  await router.isReady()
  const w = mount(HomeView, { global: { plugins: [router] } })
  await flushPromises()
  expect(w.text()).toContain('不含已用完的食材')
  w.unmount()
})

it('首页统计卡的数字取自 dashboard，列表 total 另算 —— 差异是预期行为', async () => {
  const router = makeRouter()
  await router.push({ name: 'home' })
  await router.isReady()
  const home = mount(HomeView, { global: { plugins: [router] } })
  await flushPromises()
  // 首页显示的是 dashboard 的"当前在库"（5），不是列表 total（6）
  expect(home.text()).toContain('5')
  expect(home.text()).not.toContain('共 6')
  home.unmount()
})
