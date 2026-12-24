import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/inventory', () => ({ expiring: vi.fn(), get: vi.fn(), update: vi.fn() }))
import * as api from '@/api/inventory'
import ExpiryView from '@/views/ExpiryView.vue'
import type { InventoryItem } from '@/types/api'

function makeItem(i: number, over: Partial<InventoryItem> = {}): InventoryItem {
  return {
    id: `i${i}`,
    ingredient_id: null,
    display_name: `食材${i}`,
    quantity: '1.000',
    unit: '个',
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
    ],
  })
}

async function mountExpiry() {
  const router = makeRouter()
  router.push({ name: 'expiry' })
  await router.isReady()
  const w = mount(ExpiryView, { global: { plugins: [router] } })
  await flushPromises()
  return { router, w }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

it('条目不超过上限时全部渲染，且不显示截断提示', async () => {
  const items = Array.from({ length: 12 }, (_, i) => makeItem(i))
  vi.mocked(api.expiring).mockResolvedValue(items)
  const { w } = await mountExpiry()
  expect(w.findAll('.expiry-row')).toHaveLength(12)
  expect(w.find('.expiry-truncated').exists()).toBe(false)
  w.unmount()
})

it('超过上限时只渲染前 100 条，并显示还有多少条未显示', async () => {
  const items = Array.from({ length: 137 }, (_, i) => makeItem(i))
  vi.mocked(api.expiring).mockResolvedValue(items)
  const { w } = await mountExpiry()
  expect(w.findAll('.expiry-row')).toHaveLength(100)
  expect(w.find('.expiry-truncated').exists()).toBe(true)
  expect(w.find('.expiry-truncated').text()).toContain('137')
  expect(w.find('.expiry-truncated').text()).toContain('37')
  w.unmount()
})

it('统计口径仍按全部条目计算（不被渲染上限截断）', async () => {
  const items = [
    ...Array.from({ length: 120 }, (_, i) => makeItem(i, { status: 'expiring' })),
    ...Array.from({ length: 20 }, (_, i) => makeItem(1000 + i, { status: 'expired' })),
  ]
  vi.mocked(api.expiring).mockResolvedValue(items)
  const { w } = await mountExpiry()
  expect(w.findAll('.expiry-row')).toHaveLength(100)
  // 摘要里的过期/临期计数必须反映全部 140 条，而不是渲染出来的 100 条
  expect(w.find('.expiry-summary').text()).toContain('120')
  expect(w.find('.expiry-summary').text()).toContain('20')
  w.unmount()
})

it('「到库存页查看临期项」跳到库存页并带上状态筛选', async () => {
  const items = Array.from({ length: 137 }, (_, i) => makeItem(i))
  vi.mocked(api.expiring).mockResolvedValue(items)
  const { router, w } = await mountExpiry()
  const btn = w.findAll('button').find((b) => b.text().includes('到库存页查看临期项'))
  expect(btn).toBeTruthy()
  await btn!.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('inventory')
  expect(router.currentRoute.value.query.status).toBe('expiring')
  w.unmount()
})

it('按钮不叫「查看全部」：status=expiring 不含已过期项，叫「全部」会名不副实', async () => {
  // 服务端 status='expiring' 的谓词是 expiry_date >= today AND <= today+3，
  // **不含已过期项**；而本页列表是过期 + 临期合计。
  // 所以截断横幅里的按钮只能承诺「临期项」，已过期项由「查看已过期」覆盖。
  const items = [
    ...Array.from({ length: 120 }, (_, i) => makeItem(i, { status: 'expiring' })),
    ...Array.from({ length: 20 }, (_, i) => makeItem(1000 + i, { status: 'expired' })),
  ]
  vi.mocked(api.expiring).mockResolvedValue(items)
  const { w } = await mountExpiry()
  const banner = w.find('.expiry-truncated')
  expect(banner.exists()).toBe(true)
  const bannerText = banner.text()
  expect(bannerText).not.toContain('到库存页查看全部')
  expect(bannerText).toContain('到库存页查看临期项')
  // 横幅里的合计要拆开说，否则用户按「共 140 项」去找会以为已过期项也能从该按钮看到
  expect(bannerText).toContain('已过期 20')
  expect(bannerText).toContain('临期 120')
  // 已过期项有独立出口
  expect(bannerText).toContain('查看已过期')
  w.unmount()
})
