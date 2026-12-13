import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/inventory', () => ({ list: vi.fn(), create: vi.fn(), get: vi.fn(), update: vi.fn(), archive: vi.fn(), expiring: vi.fn(), categories: vi.fn() }))
vi.mock('@/api/dashboard', () => ({ summary: vi.fn() }))
import * as api from '@/api/inventory'
import * as dash from '@/api/dashboard'
import IngredientFormView from '@/views/IngredientFormView.vue'
import ConsumeDialog from '@/components/inventory/ConsumeDialog.vue'
import InventoryToolbar from '@/components/inventory/InventoryToolbar.vue'
import FourState from '@/components/FourState.vue'
import HomeView from '@/views/HomeView.vue'
import { useAiSettingsStore } from '@/stores/aiSettings'
import { appError, clearAppError, setAppError } from '@/utils/appError'
import type { InventoryItem } from '@/types/api'

const ID_1 = '11111111-1111-4111-8111-111111111111'

function item(over: Partial<InventoryItem> = {}): InventoryItem {
  return {
    id: ID_1, ingredient_id: null, display_name: '牛奶', quantity: '1.000', unit: '盒',
    purchase_date: null, expiry_date: '2026-11-25', storage_location: '冷藏', status: 'expiring',
    version: 1, archived_at: null, created_at: '2026-11-24T00:00:00Z', updated_at: '2026-11-24T00:00:00Z', ...over,
  }
}

function formRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/inventory/new', name: 'ingredient-form', component: IngredientFormView },
      { path: '/inventory/:id/edit', name: 'ingredient-edit', component: IngredientFormView },
      { path: '/inventory', name: 'inventory', component: { render: () => null } },
    ],
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  vi.mocked(api.categories).mockResolvedValue([])
  clearAppError()
})

it('#1 编辑载入后 dirty 为 false（未触碰不弹脏守卫）', async () => {
  vi.mocked(api.get).mockResolvedValue(item())
  const router = formRouter()
  router.push({ name: 'ingredient-edit', params: { id: ID_1 } })
  await router.isReady()
  const w = mount(IngredientFormView, { global: { plugins: [router] } })
  await flushPromises()
  expect((w.vm as unknown as { dirty: boolean }).dirty).toBe(false)
})

it('#2 创建数量 0 显示校验反馈而非静默', async () => {
  const router = formRouter()
  router.push({ name: 'ingredient-form' })
  await router.isReady()
  const w = mount(IngredientFormView, { global: { plugins: [router] } })
  await flushPromises()
  const vm = w.vm as unknown as { form: { display_name: string; quantity: string; unit: string }; onSubmit: () => Promise<void>; validationError: string }
  vm.form.display_name = '牛奶'
  vm.form.unit = '盒'
  vm.form.quantity = '0'
  await vm.onSubmit()
  expect(vm.validationError).toContain('大于 0')
})

it('#3 ConsumeDialog 409 后 refetch 再 404 → 关闭移除', async () => {
  vi.mocked(api.update).mockRejectedValue({ code: 'STATE_CONFLICT', message: 'modified', requestId: 'r', status: 409 })
  vi.mocked(api.get).mockRejectedValue({ code: 'RESOURCE_NOT_FOUND', message: 'gone', requestId: 'r', status: 404 })
  const w = mount(ConsumeDialog, { props: { modelValue: true, item: item() } })
  await flushPromises()
  const btn = w.findAll('button').find((b) => b.text().includes('确认耗尽'))
  await btn!.trigger('click')
  await flushPromises()
  expect(w.emitted('removed')).toBeTruthy()
})

it('#4 toolbar 同步父级 modelValue（深链筛选可见）', async () => {
  const w = mount(InventoryToolbar, { props: { modelValue: { name: '牛奶' } } })
  await flushPromises()
  expect((w.find('input').element as HTMLInputElement).value).toBe('牛奶')
})

it('#5 FourState 错误经中文映射不渲染英文', () => {
  const w = mount(FourState, {
    props: { loading: false, error: { code: 'STATE_CONFLICT', message: 'Inventory item was modified by another request', requestId: 'r', status: 409 } },
  })
  expect(w.text()).toContain('修改')
  expect(w.text()).not.toContain('Inventory item')
})

it('#6 分类筛选保持简洁商用界面不含开发提示', () => {
  const w = mount(InventoryToolbar, { props: { modelValue: {} } })
  expect(w.text()).not.toContain('仅匹配已关联食材库')
})

it('#6b 分类选项来自后端真实端点（无硬编码）', async () => {
  vi.mocked(api.categories).mockResolvedValue(['乳制品', '蔬菜'])
  mount(InventoryToolbar, { props: { modelValue: {} } })
  await flushPromises()
  expect(api.categories).toHaveBeenCalled()
})

it('#7 首页关闭 AI 时禁用规划按钮由 span 包裹（tooltip 可显示）', async () => {
  useAiSettingsStore().setAiEnabled(false)
  vi.mocked(dash.summary).mockResolvedValue({ statistics_date: '2026-11-24', inventory_count: 0, expiring_count: 0, expired_count: 0 })
  vi.mocked(api.expiring).mockResolvedValue([])
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: HomeView },
      { path: '/inventory', name: 'inventory', component: { render: () => null } },
      { path: '/inventory/new', name: 'ingredient-form', component: { render: () => null } },
      { path: '/expiry', name: 'expiry', component: { render: () => null } },
      { path: '/planner', name: 'planner', component: { render: () => null } },
    ],
  })
  router.push({ name: 'home' })
  await router.isReady()
  const w = mount(HomeView, { global: { plugins: [router] } })
  await flushPromises()
  const btn = w.findAll('button').find((b) => b.text().includes('开始规划'))
  expect(btn!.attributes('disabled')).toBeDefined()
  expect(btn!.element.parentElement?.tagName).toBe('SPAN')
})

it('#8 全局错误状态可设置/清除，且过滤原始英文报错与资源加载异常', () => {
  setAppError({ message: '渲染异常', requestId: 'req-9' })
  expect(appError.value?.message).toBe('渲染异常')
  expect(appError.value?.requestId).toBe('req-9')
  clearAppError()
  expect(appError.value).toBeNull()

  setAppError(new TypeError('Failed to fetch dynamically imported module: https://example.com/a.js'))
  expect(appError.value?.message).toBe('页面资源加载失败，请检查网络后刷新重试')

  setAppError(new Error("Cannot read properties of undefined (reading 'id')"))
  expect(appError.value?.message).toBe('应用发生异常，请刷新重试')

  setAppError({ code: 'NETWORK_ERROR', message: 'Network Error' })
  expect(appError.value?.message).toBe('网络连接异常，请稍后重试')

  setAppError('')
  expect(appError.value?.message).toBe('应用发生未知错误，请刷新重试')

  setAppError({ code: 'ERR_BAD_REQUEST', message: 'Request failed with status code 400' })
  expect(appError.value?.message).not.toContain('Request failed')
  expect(appError.value?.message).toMatch(/[\u4e00-\u9fff]/)

  setAppError('network error')
  expect(appError.value?.message).not.toMatch(/network error/i)
  expect(appError.value?.message).toMatch(/[\u4e00-\u9fff]/)

  setAppError('Failed to fetch dynamically imported module')
  expect(appError.value?.message).toBe('页面资源加载失败，请检查网络后刷新重试')

  setAppError("加载失败: Cannot read properties of null (reading 'foo')")
  expect(appError.value?.message).not.toContain('Cannot read properties')
  expect(appError.value?.message).toMatch(/[\u4e00-\u9fff]/)

  setAppError('自定义中文错误')
  expect(appError.value?.message).toBe('自定义中文错误')
  clearAppError()
})
it('ConsumeDialog 服务端当前数量格式异常时，提示语说「当前数量格式异常」而不是「目标不得大于当前数量」', async () => {
  // 回归：旧实现把「服务端数量非法」和「目标太大」合成同一句提示，
  // 用户会朝完全错误的方向排查（明明是服务端数据坏了）。
  const w = mount(ConsumeDialog, {
    props: { modelValue: true, item: item({ quantity: 'abc' }) },
  })
  await flushPromises()
  const btn = w.findAll('button').find((b) => b.text().includes('确认耗尽'))
  await btn!.trigger('click')
  await flushPromises()
  const text = w.text()
  expect(text).toContain('当前数量格式异常')
  expect(text).not.toContain('耗尽目标不得大于当前数量')
  expect(api.update).not.toHaveBeenCalled()
})

it('分类筛选：准确说明「已关联食材库」才会参与筛选（自动关联与未收录自定义名称）', async () => {
  // 回归：PR #84（BUG-010 闭环）起，名称命中标准食材库会自动关联，仅未收录的自定义名称不参与分类筛选。
  vi.mocked(api.categories).mockResolvedValue(['乳制品', '蔬菜'])
  const w = mount(InventoryToolbar, { props: { modelValue: { name: '', category: '乳制品' } } })
  await flushPromises()
  expect(w.text()).toContain('已关联食材库')
  expect(w.text()).toContain('自动关联')
  expect(w.text()).toContain('自定义名称')
  expect(w.text()).not.toContain('手动新增与 AI 录入的条目没有分类')
})

it('分类下拉加载失败：显示错误与重试入口，不静默清空', async () => {
  vi.mocked(api.categories).mockRejectedValue({
    code: 'INTERNAL_ERROR',
    message: 'boom',
    requestId: 'r',
    status: 500,
  })
  const w = mount(InventoryToolbar, { props: { modelValue: { name: '', category: '' } } })
  await flushPromises()
  expect(w.text()).toContain('分类选项加载失败')
  expect(w.text()).toContain('重试')
})
