import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/inventory', () => ({ expiring: vi.fn(), get: vi.fn(), update: vi.fn() }))
import * as api from '@/api/inventory'
import { useAiSettingsStore } from '@/stores/aiSettings'
import ExpiryView from '@/views/ExpiryView.vue'
import type { InventoryItem } from '@/types/api'

function item(over: Partial<InventoryItem> = {}): InventoryItem {
  return {
    id: 'i1',
    ingredient_id: null,
    display_name: '牛奶',
    quantity: '1.000',
    unit: '盒',
    purchase_date: null,
    expiry_date: '2026-11-26',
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
      { path: '/expiry', name: 'expiry', component: ExpiryView },
      { path: '/inventory', name: 'inventory', component: { render: () => null } },
      { path: '/planner', name: 'planner', component: { render: () => null } },
    ],
  })
}

const mountedWrappers: Array<ReturnType<typeof mount>> = []

async function mountExpiry() {
  const router = makeRouter()
  router.push({ name: 'expiry' })
  await router.isReady()
  const w = mount(ExpiryView, { global: { plugins: [router] } })
  mountedWrappers.push(w)
  await flushPromises()
  return { w, router }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})
afterEach(() => {
  while (mountedWrappers.length > 0) {
    mountedWrappers.pop()?.unmount()
  }
  vi.useRealTimers()
})

it('请求不携带 page/page_size', async () => {
  vi.mocked(api.expiring).mockResolvedValue([])
  await mountExpiry()
  expect(api.expiring).toHaveBeenCalledWith()
})

it('按服务端顺序渲染且含过期项不过滤', async () => {
  vi.mocked(api.expiring).mockResolvedValue([
    item({ status: 'expired', expiry_date: '2026-11-20' }),
    item({ id: 'i2', status: 'expiring', expiry_date: '2026-11-26' }),
  ])
  const { w } = await mountExpiry()
  const rows = w.findAll('.expiry-row')
  expect(rows.length).toBe(2)
  expect(rows[0].text()).toContain('已过期')
})

it('状态取 item.status 不客户端重算', async () => {
  vi.mocked(api.expiring).mockResolvedValue([item({ status: 'normal', expiry_date: '2026-11-26' })])
  const { w } = await mountExpiry()
  expect(w.text()).toContain('正常')
})

it('剩余天数用应用时区今天', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-24T00:00:00Z'))
  vi.mocked(api.expiring).mockResolvedValue([item({ expiry_date: '2026-11-24', status: 'expiring' })])
  const { w } = await mountExpiry()
  expect(w.text()).toContain('今天到期')
})

it('空数组友好空态', async () => {
  vi.mocked(api.expiring).mockResolvedValue([])
  const { w } = await mountExpiry()
  expect(w.text()).toContain('暂无临期或过期食材')
})

it('空态给出下一步入口（新用户第一现场：临期清单来自库存，得告诉人去哪）', async () => {
  // 回归：空态原来只有一句「暂无临期或过期食材」，新用户看到后不知道该做什么。
  vi.mocked(api.expiring).mockResolvedValue([])
  const { w, router } = await mountExpiry()
  const box = w.find('.el-empty')
  expect(box.exists()).toBe(true)
  const actions = box.findAll('button').filter((b) => b.text().trim().length > 0)
  expect(actions.length).toBeGreaterThan(0)

  // AI 开启时显示「去膳食规划」，关闭后联动显示「去膳食规划（AI 已关闭）」与提示 title
  const aiSettings = useAiSettingsStore()
  const planBtn = actions.find((b) => b.text().includes('去膳食规划'))
  expect(planBtn).toBeDefined()
  expect(planBtn!.text().trim()).toBe('去膳食规划')
  expect(planBtn!.attributes('title')).toBeUndefined()

  aiSettings.setAiEnabled(false)
  await flushPromises()
  expect(planBtn!.text().trim()).toBe('去膳食规划（AI 已关闭）')
  expect(planBtn!.attributes('title')).toContain('AI 智能助手已关闭')

  // AI 关闭态点击空态规划按钮也可正常前往膳食规划页（引导开启）
  await planBtn!.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('planner')

  // 第二实例验证 AI 开启态下点「查看全部库存」→ 库存页，点「去膳食规划」→ 膳食规划页
  aiSettings.setAiEnabled(true)
  const { w: wOpen, router: routerOpen } = await mountExpiry()
  const openActions = wOpen.find('.el-empty').findAll('button').filter((b) => b.text().trim().length > 0)
  const goStock = openActions.find((b) => b.text().includes('查看全部库存'))
  expect(goStock).toBeDefined()
  await goStock!.trigger('click')
  await flushPromises()
  expect(routerOpen.currentRoute.value.name).toBe('inventory')

  const goPlan = openActions.find((b) => b.text().trim() === '去膳食规划')
  expect(goPlan).toBeDefined()
  await goPlan!.trigger('click')
  await flushPromises()
  expect(routerOpen.currentRoute.value.name).toBe('planner')
})

it('查看库存携带 name 筛选', async () => {
  vi.mocked(api.expiring).mockResolvedValue([item()])
  const { w, router } = await mountExpiry()
  const btn = w.findAll('button').find((b) => b.text().includes('查看库存'))
  await btn!.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.query.name).toBe('牛奶')
})

it('快捷耗尽确认后刷新临期列表', async () => {
  vi.mocked(api.expiring).mockResolvedValueOnce([item()]).mockResolvedValueOnce([])
  vi.mocked(api.update).mockResolvedValue(item({ quantity: '0.000', version: 2 }))
  const { w } = await mountExpiry()
  const consumeBtn = w.findAll('button').find((b) => b.text() === '耗尽')
  expect(consumeBtn).toBeDefined()
  await consumeBtn!.trigger('click')
  await flushPromises()
  const confirmBtn = w.findAll('button').find((b) => b.text().includes('确认耗尽'))
  await confirmBtn!.trigger('click')
  await flushPromises()
  expect(api.update).toHaveBeenCalledWith('i1', { expected_version: 1, quantity: '0', reason: 'consume' })
  expect(api.expiring).toHaveBeenCalledTimes(2)
})

it('快捷耗尽 404 移除后立即剔除并刷新，错误态重试清空旧列表显示骨架', async () => {
  let resolveRetry!: (v: InventoryItem[]) => void
  vi.mocked(api.expiring)
    .mockResolvedValueOnce([item()])
    .mockRejectedValueOnce({ code: 'NETWORK_ERROR', message: 'net', requestId: 'r', status: 0 })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRetry = resolve
        }),
    )
  vi.mocked(api.update).mockRejectedValueOnce({ code: 'RESOURCE_NOT_FOUND', message: 'gone', requestId: 'r', status: 404 })

  const { w } = await mountExpiry()
  const consumeBtn = w.findAll('button').find((b) => b.text() === '耗尽')
  await consumeBtn!.trigger('click')
  await flushPromises()
  const confirmBtn = w.findAll('button').find((b) => b.text().includes('确认耗尽'))
  await confirmBtn!.trigger('click')
  await flushPromises()
  // 刷新失败进入错误态后点击重试：先清空旧数据，显示骨架而非闪烁陈旧行
  const retryBtn = w.findAll('button').find((b) => b.text().includes('重试'))
  expect(retryBtn).toBeDefined()
  await retryBtn!.trigger('click')
  await flushPromises()
  expect(w.findComponent({ name: 'ElSkeleton' }).exists()).toBe(true)
  resolveRetry([])
  await flushPromises()
  expect(w.text()).toContain('暂无临期或过期食材')
})

it('跨午夜后通过 focus/visibilitychange 重拉服务端状态（同日不重复请求）；ConsumeDialog 409 取消只原地同步不闪烁加载/错态；截断含已过期提供入口', async () => {
  // 1) Asia/Shanghai (UTC+8): 2026-11-24T15:59:00Z 为 23:59 -> expiry_date=2026-11-25 显示「1 天后到期」
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-24T15:59:00Z'))
  vi.mocked(api.expiring)
    .mockResolvedValueOnce([item({ expiry_date: '2026-11-25', status: 'expiring' })])
    .mockResolvedValueOnce([item({ expiry_date: '2026-11-24', status: 'expired' })])
  const { w } = await mountExpiry()
  expect(w.text()).toContain('1 天后')

  // 同日聚焦不触发多余请求
  window.dispatchEvent(new Event('focus'))
  await flushPromises()
  expect(api.expiring).toHaveBeenCalledTimes(1)

  // 跨过午夜到 2026-11-25 00:01 -> visibilitychange(visible) 触发重拉并更新服务端新状态
  vi.setSystemTime(new Date('2026-11-24T16:01:00Z'))
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  document.dispatchEvent(new Event('visibilitychange'))
  await flushPromises()
  expect(api.expiring).toHaveBeenCalledTimes(2)
  expect(w.text()).toContain('已过期 1 天')
  vi.useRealTimers()
  w.unmount()

  // 2) ConsumeDialog 409 拉取最新值后点取消：仅原地更新（不触发后台 execute() 避免弹窗背后骨架屏或错态接管）
  vi.mocked(api.expiring).mockResolvedValueOnce([item({ id: 'sync-1', quantity: '5.000', version: 1 })])
  vi.mocked(api.update).mockRejectedValueOnce({ code: 'STATE_CONFLICT', message: 'conflict', requestId: 'r', status: 409 })
  vi.mocked(api.get).mockResolvedValueOnce(item({ id: 'sync-1', quantity: '3.000', version: 2 }))
  const { w: wSync } = await mountExpiry()
  expect(api.expiring).toHaveBeenCalledTimes(3)
  await wSync.findAll('button').find((b) => b.text() === '耗尽')!.trigger('click')
  await flushPromises()
  await wSync.findAll('button').find((b) => b.text().includes('确认耗尽'))!.trigger('click')
  await flushPromises()
  expect(api.expiring).toHaveBeenCalledTimes(3)
  await wSync.findAll('button').find((b) => b.text() === '取消')!.trigger('click')
  await flushPromises()
  expect(wSync.text()).toContain('3盒')
  wSync.unmount()

  // 3) 超过 100 条且存在 expired 条目时提供「查看已过期」跳转 status=expired
  const many = [
    item({ id: 'exp-1', status: 'expired', expiry_date: '2026-11-20' }),
    ...Array.from({ length: 105 }, (_, i) => item({ id: `soon-${i}`, status: 'expiring' })),
  ]
  vi.mocked(api.expiring).mockResolvedValueOnce(many)
  const { w: w2, router } = await mountExpiry()
  const expiredBtn = w2.findAll('button').find((b) => b.text().includes('查看已过期'))
  expect(expiredBtn).toBeDefined()
  await expiredBtn!.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('inventory')
  expect(router.currentRoute.value.query.status).toBe('expired')
  w2.unmount()
})