import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { ElMessageBox } from 'element-plus'

vi.mock('@/api/inventory', () => ({
  list: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  expiring: vi.fn(),
}))
import * as api from '@/api/inventory'
import IngredientFormView from '@/views/IngredientFormView.vue'
import type { InventoryItem, InventoryReason } from '@/types/api'

interface Exposed {
  form: {
    display_name: string
    quantity: string
    unit: string
    purchase_date: string
    expiry_date: string
    storage_location: string
    reason: InventoryReason
  }
  onSubmit: () => Promise<void>
}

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

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/inventory/new', name: 'ingredient-form', component: IngredientFormView },
      { path: '/inventory/:id/edit', name: 'ingredient-edit', component: IngredientFormView },
      { path: '/inventory', name: 'inventory', component: { render: () => null } },
    ],
  })
}

async function mountForm(
  name: string,
  params: Record<string, string> = {},
  query: Record<string, string> = {},
) {
  const router = makeRouter()
  router.push({ name, params, query })
  await router.isReady()
  const w = mount(IngredientFormView, { global: { plugins: [router] } })
  await flushPromises()
  return { w, router, vm: w.vm as unknown as Exposed }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

it('创建必填校验阻止提交', async () => {
  const { vm } = await mountForm('ingredient-form')
  vm.form.display_name = ''
  vm.form.quantity = '1.000'
  vm.form.unit = '盒'
  await vm.onSubmit()
  expect(api.create).not.toHaveBeenCalled()
})

it('创建数量拒绝 0 与 4 位小数', async () => {
  const { vm } = await mountForm('ingredient-form')
  vm.form.display_name = '牛奶'
  vm.form.unit = '盒'
  vm.form.quantity = '0'
  await vm.onSubmit()
  vm.form.quantity = '1.2345'
  await vm.onSubmit()
  expect(api.create).not.toHaveBeenCalled()
})

it('创建合法提交', async () => {
  vi.mocked(api.create).mockResolvedValue(item())
  const { vm } = await mountForm('ingredient-form')
  vm.form.display_name = '牛奶'
  vm.form.quantity = '1.000'
  vm.form.unit = '盒'
  await vm.onSubmit()
  expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ display_name: '牛奶', quantity: '1.000', unit: '盒' }))
})

it('编辑仅发送变更字段且带 expected_version 与 reason', async () => {
  vi.mocked(api.get).mockResolvedValue(item())
  vi.mocked(api.update).mockResolvedValue(item({ quantity: '0.500', version: 2 }))
  const { vm } = await mountForm('ingredient-edit', { id: 'i1' })
  await flushPromises()
  vm.form.quantity = '0.500'
  await vm.onSubmit()
  expect(api.update).toHaveBeenCalledWith('i1', { expected_version: 1, quantity: '0.500', reason: 'consume' })
})

it('编辑数量增加默认 reason add', async () => {
  vi.mocked(api.get).mockResolvedValue(item())
  vi.mocked(api.update).mockResolvedValue(item())
  const { vm } = await mountForm('ingredient-edit', { id: 'i1' })
  await flushPromises()
  vm.form.quantity = '2.000'
  await vm.onSubmit()
  expect(api.update).toHaveBeenCalledWith('i1', { expected_version: 1, quantity: '2.000', reason: 'add' })
})

it('编辑无变更不发请求', async () => {
  vi.mocked(api.get).mockResolvedValue(item())
  const { vm } = await mountForm('ingredient-edit', { id: 'i1' })
  await flushPromises()
  await vm.onSubmit()
  expect(api.update).not.toHaveBeenCalled()
})

it('编辑 body 不含 unit（不可改）', async () => {
  vi.mocked(api.get).mockResolvedValue(item())
  vi.mocked(api.update).mockResolvedValue(item())
  const { vm } = await mountForm('ingredient-edit', { id: 'i1' })
  await flushPromises()
  vm.form.quantity = '0.500'
  vm.form.unit = 'kg'
  await vm.onSubmit()
  const body = vi.mocked(api.update).mock.calls[0][1]
  expect(body).not.toHaveProperty('unit')
})

it('编辑仅改日期发送 null 清空与 reason adjust', async () => {
  vi.mocked(api.get).mockResolvedValue(item())
  vi.mocked(api.update).mockResolvedValue(item())
  const { vm } = await mountForm('ingredient-edit', { id: 'i1' })
  await flushPromises()
  vm.form.expiry_date = ''
  await vm.onSubmit()
  expect(api.update).toHaveBeenCalledWith('i1', { expected_version: 1, expiry_date: null, reason: 'adjust' })
})

it('新增与编辑返回库存页保留合法筛选 query（并过滤无关参数）', async () => {
  vi.mocked(api.create).mockResolvedValue(item())
  const { vm, router } = await mountForm('ingredient-form', {}, { name: '牛奶', status: 'expiring', junk: 'x' })
  vm.form.display_name = '酸奶'
  vm.form.quantity = '1'
  vm.form.unit = '杯'
  await vm.onSubmit()
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('inventory')
  expect(router.currentRoute.value.query).toEqual({ name: '牛奶', status: 'expiring' })
})

it('编辑 409 后 refetch 404 与直接 404 均清 dirty，不被 RouterView 脏守卫拦截并带原筛选返回库存页', async () => {
  vi.mocked(api.get)
    .mockResolvedValueOnce(item())
    .mockRejectedValueOnce({ code: 'RESOURCE_NOT_FOUND', message: 'gone', requestId: '', status: 404 })
    .mockResolvedValueOnce(item())
  vi.mocked(api.update)
    .mockRejectedValueOnce({ code: 'STATE_CONFLICT', message: 'conflict', requestId: '', status: 409 })
    .mockRejectedValueOnce({ code: 'RESOURCE_NOT_FOUND', message: 'gone', requestId: '', status: 404 })

  // 1) 409 -> 404 在真实 RouterView 内注册 useUnsavedGuard，不应弹离开确认框
  const router1 = makeRouter()
  await router1.push({ name: 'ingredient-edit', params: { id: 'i1' }, query: { category: '乳制品' } })
  await router1.isReady()
  const w1 = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router1] } })
  await flushPromises()
  const vm1 = w1.findComponent(IngredientFormView).vm as unknown as Exposed & { dirty: boolean }
  vm1.form.quantity = '2.000'
  await vm1.onSubmit()
  await flushPromises()
  expect(vm1.dirty).toBe(false)
  expect(ElMessageBox.confirm).not.toHaveBeenCalled()
  expect(router1.currentRoute.value.name).toBe('inventory')
  expect(router1.currentRoute.value.query).toEqual({ category: '乳制品' })

  // 2) 直接 404 同样清 dirty 并放行返回库存页（保留原筛选）
  const router2 = makeRouter()
  await router2.push({ name: 'ingredient-edit', params: { id: 'i1' }, query: { status: 'expiring' } })
  await router2.isReady()
  const w2 = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router2] } })
  await flushPromises()
  const vm2 = w2.findComponent(IngredientFormView).vm as unknown as Exposed & { dirty: boolean }
  vm2.form.quantity = '2.000'
  await vm2.onSubmit()
  await flushPromises()
  expect(vm2.dirty).toBe(false)
  expect(ElMessageBox.confirm).not.toHaveBeenCalled()
  expect(router2.currentRoute.value.name).toBe('inventory')
  expect(router2.currentRoute.value.query).toEqual({ status: 'expiring' })
})