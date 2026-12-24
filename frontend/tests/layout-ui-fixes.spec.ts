import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/inventory', () => ({ categories: vi.fn() }))
vi.mock('@/api/users', () => ({ getMe: vi.fn() }))
import * as inv from '@/api/inventory'
import InventoryToolbar from '@/components/inventory/InventoryToolbar.vue'
import AppLayout from '@/layouts/AppLayout.vue'
import { useAiSettingsStore } from '@/stores/aiSettings'

const stub = { render: () => null }

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/',
        component: AppLayout,
        children: [
          { path: '', name: 'home', component: stub },
          { path: 'inventory', name: 'inventory', component: stub },
          { path: 'inventory/new', name: 'ingredient-form', component: stub },
          { path: 'inventory/:id/edit', name: 'ingredient-edit', component: stub },
          { path: 'ai-entry', name: 'ai-entry', component: stub },
          { path: 'expiry', name: 'expiry', component: stub },
          { path: 'planner', name: 'planner', component: stub },
          { path: 'plans/:id', name: 'plan-result', component: stub },
          { path: 'shopping', name: 'shopping', component: stub },
          { path: 'preferences', name: 'preferences', component: stub },
        ],
      },
    ],
  })
}

async function activeLabels(path: string): Promise<string[]> {
  const router = makeRouter()
  router.push(path)
  await router.isReady()
  const w = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
  await flushPromises()
  return w.findAll('a.nav.nav-active').map((a) => a.text())
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  vi.mocked(inv.categories).mockResolvedValue([])
})

it('侧栏高亮：首页只在 / 高亮', async () => {
  expect(await activeLabels('/')).toEqual(['首页概览'])
})

it('侧栏高亮：库存相关路由只高亮食材库存，首页不常亮', async () => {
  for (const p of ['/inventory', '/inventory/new', '/inventory/i1/edit', '/ai-entry']) {
    expect(await activeLabels(p)).toEqual(['食材库存'])
  }
})

it('侧栏高亮：临期/采购/偏好各自高亮且首页不亮', async () => {
  expect(await activeLabels('/expiry')).toEqual(['临期管理'])
  expect(await activeLabels('/shopping')).toEqual(['采购清单'])
  expect(await activeLabels('/preferences')).toEqual(['个人偏好'])
})

it('侧栏高亮：计划结果页高亮 AI 膳食规划', async () => {
  expect(await activeLabels('/planner')).toEqual(['AI 膳食规划'])
  expect(await activeLabels('/plans/p1')).toEqual(['AI 膳食规划'])
})

it('库存工具栏：按钮文案为新增食材，下拉带固定宽度类', async () => {
  const w = mount(InventoryToolbar, { props: { modelValue: {} } })
  await flushPromises()
  expect(w.text()).toContain('新增食材')
  expect(w.findAll('.toolbar-select').length).toBe(2)
})

it('AppLayout 无障碍语义：nav[aria-label="主导航"]、激活项 aria-current="page" 与 button 账号菜单触发器', async () => {
  const router = makeRouter()
  await router.push('/inventory')
  await router.isReady()
  const w = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
  await flushPromises()

  const nav = w.find('nav.sidebar')
  expect(nav.exists()).toBe(true)
  expect(nav.attributes('aria-label')).toBe('主导航')

  const links = nav.findAll('a.nav')
  const currentLinks = links.filter((a) => a.attributes('aria-current') === 'page')
  expect(currentLinks).toHaveLength(1)
  expect(currentLinks[0].text()).toBe('食材库存')

  const trigger = w.find('.user-trigger')
  expect(trigger.element.tagName).toBe('BUTTON')
  expect(trigger.attributes('type')).toBe('button')
  expect(trigger.attributes('aria-label')).toContain('我的账号')
  expect(trigger.attributes('aria-label')).toContain('账号菜单')
  expect(trigger.find('.user-name').text()).toBe('我的账号')
  expect(trigger.find('.user-arrow').exists()).toBe(true)
  w.unmount()
})

it('AppLayout 超长用户名使用 .user-name 截断并保留完整 title / aria-label 语义', async () => {
  const { useAuthStore } = await import('@/stores/auth')
  const auth = useAuthStore()
  const longUsername = 'very_long_username_'.repeat(4)
  auth.setToken('tok-long')
  auth.user = { id: 'u-long', username: longUsername, email: 'long@example.com', is_active: true }

  const router = makeRouter()
  await router.push('/')
  await router.isReady()
  const w = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
  await flushPromises()

  const trigger = w.find('.user-trigger')
  expect(trigger.attributes('title')).toBe(longUsername)
  expect(trigger.attributes('aria-label')).toContain(longUsername)
  expect(trigger.find('.user-name').text()).toBe(longUsername)
  expect(trigger.find('.user-arrow').exists()).toBe(true)
  w.unmount()
})

it('AI 关闭时侧栏「AI 膳食规划」不再跳到上一个 AI 生成的计划详情', async () => {
  // 回归：AI 关掉后，侧栏这一项还按 activePlanId 跳到计划详情页，
  // 于是「AI 智能助手已关闭 + 前往个人偏好开启」的引导（R-08）**被绕过了**。
  const router = makeRouter()
  await router.push('/inventory')
  await router.isReady()
  const w = mount(AppLayout, { global: { plugins: [router] } })
  await flushPromises()

  // 造一个「上一个 AI 生成的计划」
  const { usePlannerSessionStore } = await import('@/stores/plannerSession')
  const store = usePlannerSessionStore()
  store.activePlanId = '11111111-1111-4111-8111-111111111111'

  // AI 开着 → 仍然跳到计划详情（保持原行为）
  const on = useAiSettingsStore()
  on.setAiEnabled(true)
  await flushPromises()
  const linkOn = w.findAll('a,button').find((el) => el.text().includes('AI 膳食规划'))
  expect(linkOn).toBeDefined()

  // AI 关掉 → 不再跳计划详情
  on.setAiEnabled(false)
  await flushPromises()
  const linkOff = w.findAll('a,button').find((el) => el.text().includes('AI 膳食规划'))
  expect(linkOff).toBeDefined()
  expect(linkOff!.attributes('href') ?? '').not.toContain('/plans/')
})
