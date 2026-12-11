import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { ElMessage, ElMessageBox } from 'element-plus'

vi.mock('@/api/users', () => ({ getMe: vi.fn() }))

import client, {
  resetUnauthorizedFlag,
  setUnauthorizedHandler,
} from '@/api/client'
import * as usersApi from '@/api/users'
import { setupSessionHandlers } from '@/app/sessionWiring'
import AppLayout from '@/layouts/AppLayout.vue'
import prodRouter from '@/router'
import { setupGuards } from '@/router/guards'
import { setExternalSessionChangeHandler, useAuthStore } from '@/stores/auth'
import { appError, setAppError } from '@/utils/appError'
import {
  clearAllPlanDraftNotices,
  readPlanDraftNotices,
  stashPlanDraftNotices,
} from '@/utils/mealPlanSnapshot'

const origAdapter = client.defaults.adapter

function makeTestRouter() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/login', name: 'login', component: { render: () => null } },
      { path: '/', name: 'home', component: { render: () => null } },
      { path: '/inventory', name: 'inventory', component: { render: () => null } },
      { path: '/expiry', name: 'expiry', component: { render: () => null } },
      { path: '/planner', name: 'planner', component: { render: () => null } },
      { path: '/shopping', name: 'shopping', component: { render: () => null } },
      { path: '/preferences', name: 'preferences', component: { render: () => null } },
    ],
  })
  setupGuards(router)
  return router
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  resetUnauthorizedFlag()
  clearAllPlanDraftNotices()
  setAppError('')
  appError.value = null
})

afterEach(() => {
  setUnauthorizedHandler(null)
  setExternalSessionChangeHandler(null)
  resetUnauthorizedFlag()
  clearAllPlanDraftNotices()
  appError.value = null
  client.defaults.adapter = origAdapter
})

it('setupSessionHandlers：401 清态/清草稿提示并跳回登录保留 redirect', async () => {
  const auth = useAuthStore()
  auth.setToken('tok-1')
  stashPlanDraftNotices('11111111-1111-4111-8111-111111111111', { warnings: ['w1'] })
  setAppError('旧错误')

  const router = makeTestRouter()
  await router.push('/inventory?status=expiring')
  await router.isReady()
  setupSessionHandlers(router, vi.fn())

  client.defaults.adapter = (config) =>
    Promise.reject({
      isAxiosError: true,
      config,
      response: { status: 401, data: { code: 'UNAUTHENTICATED', message: 'expired', request_id: 'r1' } },
    })

  await expect(client.get('/inventory')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
  await flushPromises()

  expect(auth.isAuthenticated).toBe(false)
  expect(readPlanDraftNotices('11111111-1111-4111-8111-111111111111')).toBeNull()
  expect(appError.value).toBeNull()
  expect(ElMessage.warning).toHaveBeenCalledWith('登录已过期，请重新登录')
  expect(router.currentRoute.value.name).toBe('login')
  expect(router.currentRoute.value.query.redirect).toBe('/inventory?status=expiring')

  // 已在 /login 页触发 401（含无 token 或已有 token 过期）不崩溃并重置并发标志
  await expect(client.get('/inventory')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('login')
})

it('setupSessionHandlers：跨标签 StorageEvent 登出跳 login；在 login 页收新 token 净化跳转；业务页换号触发 reloadPage', async () => {
  const auth = useAuthStore()
  const reloadSpy = vi.fn()
  const router = makeTestRouter()

  // 1) 在 /login?redirect=//evil.com 收到真实 StorageEvent 登录事件 -> 净化并跳转 '/'
  await router.push('/login?redirect=//evil.com')
  await router.isReady()
  setupSessionHandlers(router, reloadSpy)
  vi.mocked(usersApi.getMe).mockResolvedValue({
    id: 'u2',
    username: 'bob',
    email: 'b@x.com',
    is_active: true,
  })

  window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: null, newValue: 'tok-tab2' }))
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('home')
  expect(reloadSpy).not.toHaveBeenCalled()

  // 2) 在 /login?redirect=/preferences 收到其它标签页登录事件 -> 跳回 /preferences
  auth.clear()
  await router.push('/login?redirect=/preferences')
  await flushPromises()
  window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: null, newValue: 'tok-tab2-pref' }))
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('preferences')
  expect(reloadSpy).not.toHaveBeenCalled()

  // 3) 已在业务页时另一标签切换为**其它账号** token -> 清理草稿提示，
  //    并在确认后 reloadPage 重置表单状态（不确认则不刷新，避免静默丢掉未保存的输入）
  vi.mocked(usersApi.getMe).mockResolvedValue({
    id: 'u3',
    username: 'carol',
    email: 'c@x.com',
    is_active: true,
  })
  stashPlanDraftNotices('11111111-1111-4111-8111-111111111111', { warnings: ['old-user-warn'] })
  window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: 'tok-tab2-pref', newValue: 'tok-user-b' }))
  await flushPromises()
  expect(readPlanDraftNotices('11111111-1111-4111-8111-111111111111')).toBeNull()
  expect(ElMessageBox.confirm).toHaveBeenCalled()
  expect(reloadSpy).toHaveBeenCalledTimes(1)
  // 换号时必须真的去取新账号身份，否则分不清「同号重登」与「换人」
  expect(usersApi.getMe).toHaveBeenCalled()

  // 4) 已在业务页时另一标签退出登录 -> 跳回 /login
  window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: 'tok-user-b', newValue: null }))
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('login')
})

it('同一账号在别的标签页重新登录：数据没变 → 不刷新、不确认（不静默丢掉未保存的输入）', async () => {
  // 回归：原来这里无条件 reloadPage()，别的标签页一登录就把当前页没保存的输入冲掉，
  // 而且没有任何提示。现在只有**换了账号**才需要刷新，且刷新前要先确认。
  const auth = useAuthStore()
  const reloadSpy = vi.fn()
  const router = makeTestRouter()
  await router.push('/inventory')
  await router.isReady()
  setupSessionHandlers(router, reloadSpy)

  vi.mocked(usersApi.getMe).mockResolvedValue({
    id: 'u2',
    username: 'bob',
    email: 'b@x.com',
    is_active: true,
  })
  // 先建立登录态（u2）
  window.dispatchEvent(
    new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: null, newValue: 'tok-1' }),
  )
  await flushPromises()
  expect(auth.user?.id).toBe('u2')

  // 同一个账号（仍是 u2）在别的标签页重新登录 → 换了 token 但没换人
  window.dispatchEvent(
    new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: 'tok-1', newValue: 'tok-2' }),
  )
  await flushPromises()

  expect(reloadSpy).not.toHaveBeenCalled()
  expect(ElMessageBox.confirm).not.toHaveBeenCalled()
  expect(auth.user?.id).toBe('u2')
})

it('换了账号但用户取消确认：保持当前页面，不刷新（不静默吞掉未保存内容）', async () => {
  const reloadSpy = vi.fn()
  const router = makeTestRouter()
  await router.push('/inventory')
  await router.isReady()
  setupSessionHandlers(router, reloadSpy)

  vi.mocked(usersApi.getMe).mockResolvedValue({
    id: 'u2',
    username: 'bob',
    email: 'b@x.com',
    is_active: true,
  })
  window.dispatchEvent(
    new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: null, newValue: 'tok-1' }),
  )
  await flushPromises()

  // 换成另一个账号，但用户点了「暂不刷新」
  vi.mocked(usersApi.getMe).mockResolvedValue({
    id: 'u9',
    username: 'dave',
    email: 'd@x.com',
    is_active: true,
  })
  vi.mocked(ElMessageBox.confirm).mockRejectedValueOnce(new Error('cancel'))
  window.dispatchEvent(
    new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: 'tok-1', newValue: 'tok-9' }),
  )
  await flushPromises()

  expect(ElMessageBox.confirm).toHaveBeenCalled()
  expect(reloadSpy).not.toHaveBeenCalled()
})

it('生产 router 表具备全部 UI-01~UI-10 命名路由且 catch-all 置最后', () => {
  const names = prodRouter.getRoutes().map((r) => r.name)
  for (const required of [
    'login',
    'home',
    'inventory',
    'ingredient-form',
    'ingredient-edit',
    'ai-entry',
    'expiry',
    'planner',
    'plan-result',
    'shopping',
    'preferences',
    'not-found',
  ]) {
    expect(names).toContain(required)
  }
  expect(prodRouter.resolve('/non-existent-xyz').name).toBe('not-found')
})

it('AppLayout：下拉打开兜底重试 fetchMe、跳转偏好与退出登录清态', async () => {
  const auth = useAuthStore()
  auth.setToken('tok-layout')
  stashPlanDraftNotices('22222222-2222-4222-8222-222222222222', { warnings: ['draft-warn'] })

  vi.mocked(usersApi.getMe)
    .mockRejectedValueOnce(new Error('transient'))
    .mockResolvedValueOnce({ id: 'u1', username: 'alice', email: 'a@x.com', is_active: true })

  const router = makeTestRouter()
  await router.push('/')
  await router.isReady()

  const w = mount(AppLayout, { global: { plugins: [router] } })
  await flushPromises()
  expect(w.text()).toContain('我的账号')

  // 展开账号菜单时若 user 仍为空则自动重试 fetchMe
  w.findComponent({ name: 'ElDropdown' }).vm.$emit('visible-change', true)
  await flushPromises()
  expect(w.text()).toContain('alice')

  // 选择偏好跳转
  w.findComponent({ name: 'ElDropdown' }).vm.$emit('command', 'preferences')
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('preferences')

  // 退出登录清理 token/草稿提示并跳 login
  setAppError('temp')
  w.findComponent({ name: 'ElDropdown' }).vm.$emit('command', 'logout')
  await flushPromises()
  expect(auth.isAuthenticated).toBe(false)
  expect(appError.value).toBeNull()
  expect(readPlanDraftNotices('22222222-2222-4222-8222-222222222222')).toBeNull()
  expect(router.currentRoute.value.name).toBe('login')
  expect(ElMessage.success).toHaveBeenCalledWith('已退出登录')
  w.unmount()
})

it('跨标签页 fetchMe 挂起期间另一标签已登出：旧请求 resolve/reject 均被丢弃；确认框防叠弹且登出再重登后作废不刷新', async () => {
  const auth = useAuthStore()
  const reloadSpy = vi.fn()
  const router = makeTestRouter()
  await router.push('/inventory')
  await router.isReady()
  setupSessionHandlers(router, reloadSpy)

  // 1) 建立 u1 登录态
  vi.mocked(usersApi.getMe).mockResolvedValueOnce({
    id: 'u1',
    username: 'alice',
    email: 'a@x.com',
    is_active: true,
  })
  window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: null, newValue: 'tok-1' }))
  await flushPromises()

  // 2a) 另一标签切换新 token（fetchMe 挂起）→ 紧接着另一标签登出 → 原 fetchMe reject 被丢弃
  let rejectStale!: (err: unknown) => void
  vi.mocked(usersApi.getMe).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectStale = reject
      }),
  )
  window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: 'tok-1', newValue: 'tok-2' }))
  window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: 'tok-2', newValue: null }))
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('login')
  expect(ElMessageBox.confirm).not.toHaveBeenCalled()

  rejectStale(new Error('late reject'))
  await flushPromises()
  expect(ElMessageBox.confirm).not.toHaveBeenCalled()
  expect(reloadSpy).not.toHaveBeenCalled()

  // 2b) 另一标签切换新 token（fetchMe 挂起）→ 紧接着另一标签登出 → 原 fetchMe 迟到 resolve 同样被丢弃
  auth.setToken('tok-u1b')
  await router.push('/inventory')
  await flushPromises()
  let resolveStale!: (v: { id: string; username: string; email: string; is_active: boolean }) => void
  vi.mocked(usersApi.getMe).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveStale = resolve
      }),
  )
  window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: 'tok-u1b', newValue: 'tok-2b' }))
  window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: 'tok-2b', newValue: null }))
  await flushPromises()
  resolveStale({ id: 'u2', username: 'bob', email: 'b@x.com', is_active: true })
  await flushPromises()
  expect(ElMessageBox.confirm).not.toHaveBeenCalled()
  expect(reloadSpy).not.toHaveBeenCalled()

  // 3) 回到业务页：先验证取消确认后可再次弹出确认框，再验证连续换号不叠弹及登出重登后作废
  auth.setToken('tok-u1')
  vi.mocked(usersApi.getMe).mockResolvedValueOnce({
    id: 'u1',
    username: 'alice',
    email: 'a@x.com',
    is_active: true,
  })
  await auth.fetchMe()
  await router.push('/inventory')
  await flushPromises()

  vi.mocked(ElMessageBox.confirm).mockRejectedValueOnce(new Error('cancel'))
  vi.mocked(usersApi.getMe).mockResolvedValueOnce({
    id: 'u2',
    username: 'bob',
    email: 'b@x.com',
    is_active: true,
  })
  window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: 'tok-u1', newValue: 'tok-u2' }))
  await flushPromises()
  expect(ElMessageBox.confirm).toHaveBeenCalledTimes(1)
  expect(reloadSpy).not.toHaveBeenCalled()

  // 取消后 confirmingSwitch 已复位，再次换号可正常弹出第 2 个确认框，并在未关闭前屏蔽第 3 次连续换号
  let resolveConfirm!: (v: string) => void
  vi.mocked(ElMessageBox.confirm).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveConfirm = resolve as (v: string) => void
      }) as unknown as ReturnType<typeof ElMessageBox.confirm>,
  )
  vi.mocked(usersApi.getMe)
    .mockResolvedValueOnce({ id: 'u3', username: 'carol', email: 'c@x.com', is_active: true })
    .mockResolvedValueOnce({ id: 'u4', username: 'dave', email: 'd@x.com', is_active: true })
    .mockResolvedValueOnce({ id: 'u5', username: 'eve', email: 'e@x.com', is_active: true })

  window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: 'tok-u2', newValue: 'tok-u3' }))
  await flushPromises()
  window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: 'tok-u3', newValue: 'tok-u4' }))
  await flushPromises()
  expect(ElMessageBox.confirm).toHaveBeenCalledTimes(2)

  // 确认框挂起期间另一标签登出并重新登录为 C 账号：关闭旧弹窗且即使用户点确认也不刷新
  window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: 'tok-u4', newValue: null }))
  await flushPromises()
  expect(ElMessageBox.close).toHaveBeenCalledTimes(1)
  window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: null, newValue: 'tok-u5' }))
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('home')

  resolveConfirm('confirm')
  await flushPromises()
  expect(reloadSpy).not.toHaveBeenCalled()
})
