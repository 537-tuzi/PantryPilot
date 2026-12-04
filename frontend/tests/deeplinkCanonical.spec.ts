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
import InventoryView from '@/views/InventoryView.vue'

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      // 必须挂真实组件：onMounted 里的地址栏规范化逻辑在组件里
      { path: '/inventory', name: 'inventory', component: InventoryView },
      { path: '/inventory/new', name: 'ingredient-form', component: { render: () => null } },
      { path: '/inventory/:id/edit', name: 'ingredient-edit', component: { render: () => null } },
      { path: '/expiry', name: 'expiry', component: { render: () => null } },
    ],
  })
}

async function openInventory(query: Record<string, string>) {
  const router = makeRouter()
  await router.push({ name: 'inventory', query })
  await router.isReady()
  const w = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
  await flushPromises()
  return { router, w }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  vi.mocked(inventoryApi.categories).mockResolvedValue(['乳制品', '蔬菜'])
  vi.mocked(inventoryApi.list).mockResolvedValue({ items: [], total: 0, page: 1, page_size: 20 })
})

it('深链带非法 status 时，地址栏被改写成规范形式（不留误导性的筛选值）', async () => {
  const { router } = await openInventory({ status: 'not-a-status' })
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({})
})

it('深链带超长 name 时，地址栏被改写成规范形式', async () => {
  const { router } = await openInventory({ name: '牛'.repeat(201) })
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({})
})

it('深链带 include_archived=false 时，地址栏被改写成规范形式', async () => {
  const { router } = await openInventory({ include_archived: 'false' })
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({})
})

it('深链带**非法**值时，列表请求里也不含该筛选（本来就没有）', async () => {
  await openInventory({ status: 'not-a-status' })
  await flushPromises()
  const last = vi.mocked(inventoryApi.list).mock.calls.at(-1)?.[0]
  expect(last?.status).toBeUndefined()
})

it('合法深链不被改写，地址栏原样保留', async () => {
  const { router } = await openInventory({ status: 'expiring', name: '牛奶' })
  await flushPromises()
  expect(router.currentRoute.value.query).toEqual({ status: 'expiring', name: '牛奶' })
})

it('改写地址栏不产生多余的重复请求', async () => {
  await openInventory({ status: 'not-a-status' })
  await flushPromises()
  await flushPromises()
  // 初始化 1 次；改写地址栏触发的 watch 因为筛选没变而跳过，不应再发一次
  expect(vi.mocked(inventoryApi.list)).toHaveBeenCalledTimes(1)
})

it('挂载规范化改写路由被中止或拒绝时，静默吸收且不影响库存列表正常加载', async () => {
  const router = makeRouter()
  const replaceSpy = vi.spyOn(router, 'replace').mockRejectedValueOnce(new Error('navigation aborted'))
  await router.push({ name: 'inventory', query: { status: 'not-a-status' } })
  await router.isReady()
  mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
  await flushPromises()
  expect(replaceSpy).toHaveBeenCalledTimes(1)
  expect(vi.mocked(inventoryApi.list)).toHaveBeenCalledTimes(1)
})
