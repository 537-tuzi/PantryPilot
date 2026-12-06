import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/auth', () => ({ login: vi.fn(), register: vi.fn() }))
vi.mock('@/api/users', () => ({ getMe: vi.fn() }))

import { clearStoredToken, readStoredToken, TOKEN_KEY } from '@/api/client'
import * as authApi from '@/api/auth'
import * as usersApi from '@/api/users'
import { setExternalSessionChangeHandler, useAuthStore } from '@/stores/auth'
import type { TokenResponse, UserResponse } from '@/types/api'

const tokenResp: TokenResponse = {
  access_token: 'tok',
  token_type: 'bearer',
  expires_in: 3600,
  user: { id: 'u1', username: 'n', email: 'e@x.com', is_active: true },
}

beforeEach(() => {
  setActivePinia(createPinia())
  clearStoredToken()
  setExternalSessionChangeHandler(null)
  localStorage.clear()
  vi.clearAllMocks()
})

it('login 存 token 与 user', async () => {
  vi.mocked(authApi.login).mockResolvedValue(tokenResp)
  const store = useAuthStore()
  await store.login('e@x.com', '12345678')
  expect(store.token).toBe('tok')
  expect(store.user?.id).toBe('u1')
  expect(localStorage.getItem(TOKEN_KEY)).toBe('tok')
})

it('register 存 token 与 user', async () => {
  vi.mocked(authApi.register).mockResolvedValue(tokenResp)
  const store = useAuthStore()
  await store.register('n', 'e@x.com', '12345678')
  expect(store.token).toBe('tok')
  expect(store.user?.id).toBe('u1')
})

it('fetchMe 写 user', async () => {
  vi.mocked(usersApi.getMe).mockResolvedValue(tokenResp.user)
  const store = useAuthStore()
  await store.fetchMe()
  expect(store.user?.id).toBe('u1')
})

it('logout 清 token/user/localStorage', async () => {
  vi.mocked(authApi.login).mockResolvedValue(tokenResp)
  const store = useAuthStore()
  await store.login('e@x.com', '12345678')
  store.logout()
  expect(store.token).toBe('')
  expect(store.user).toBeNull()
  expect(localStorage.getItem(TOKEN_KEY)).toBeNull()
})

it('isAuthenticated 随 token', () => {
  const store = useAuthStore()
  expect(store.isAuthenticated).toBe(false)
  store.setToken('t')
  expect(store.isAuthenticated).toBe(true)
  store.clear()
  expect(store.isAuthenticated).toBe(false)
})

it('fetchMe 在登出或换号后晚到时丢弃旧用户信息；cancelPendingAuth 作废在途登录', async () => {
  let resolveMe!: (u: UserResponse) => void
  vi.mocked(usersApi.getMe).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveMe = resolve
      }),
  )

  const store = useAuthStore()
  store.setToken('tok-A')
  const pendingMe = store.fetchMe()

  // 在途切换用户 B
  store.setToken('tok-B')
  resolveMe({ id: 'user-A', username: 'A', email: 'a@x.com', is_active: true })
  await pendingMe
  expect(store.user).toBeNull()

  // cancelPendingAuth 后在途 login 不写入 token/user
  let resolveLogin!: (r: TokenResponse) => void
  vi.mocked(authApi.login).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveLogin = resolve
      }),
  )
  const pendingLogin = store.login('e@x.com', '12345678')
  store.cancelPendingAuth()
  resolveLogin(tokenResp)
  await pendingLogin
  expect(store.token).toBe('tok-B')
  expect(store.user).toBeNull()
})

it('跨标签页 StorageEvent 清空/切换 TOKEN_KEY 时同步状态并通知外部处理器；隐私模式写入抛错安全回退内存态', async () => {
  const onExternal = vi.fn()
  setExternalSessionChangeHandler(onExternal)
  const store = useAuthStore()
  store.setToken('tok-1')
  store.user = tokenResp.user

  // 1) 他标签登出
  localStorage.removeItem(TOKEN_KEY)
  window.dispatchEvent(new StorageEvent('storage', { key: TOKEN_KEY, oldValue: 'tok-1', newValue: null }))
  expect(store.token).toBe('')
  expect(store.user).toBeNull()
  // 登出：loggedOut=true，userChanged=true（页面要回到登录态）
  expect(onExternal).toHaveBeenCalledWith(true, true)

  // 2) 他标签切换为另一账户令牌
  vi.mocked(usersApi.getMe).mockResolvedValueOnce({ id: 'u2', username: 'u2', email: 'u2@x.com', is_active: true })
  localStorage.setItem(TOKEN_KEY, 'tok-2')
  window.dispatchEvent(new StorageEvent('storage', { key: TOKEN_KEY, oldValue: null, newValue: 'tok-2' }))
  await vi.waitFor(() => expect(store.user?.id).toBe('u2'))
  // 换成了另一个账号（u1 → u2）→ userChanged=true，页面需要刷新
  expect(onExternal).toHaveBeenLastCalledWith(false, true)

  // 3) 隐私模式 localStorage.setItem 抛错时不崩溃，内存令牌仍可读写
  const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('QuotaExceededError')
  })
  try {
    store.setToken('mem-tok')
    expect(store.isAuthenticated).toBe(true)
    expect(store.token).toBe('mem-tok')
  } finally {
    setSpy.mockRestore()
    store.clear()
  }
})

it('跨标签 StorageEvent 登出清除 memoryTokenFallback，且 syncFromStorage 递增 authGeneration', async () => {
  const store = useAuthStore()

  store.setToken('disk-tok')
  const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('QuotaExceededError')
  })
  try {
    store.setToken('mem-tok')
    expect(readStoredToken()).toBe('mem-tok')
  } finally {
    setSpy.mockRestore()
  }

  const genBeforeLogout = store.getAuthGeneration()
  localStorage.removeItem(TOKEN_KEY)
  window.dispatchEvent(
    new StorageEvent('storage', {
      key: TOKEN_KEY,
      oldValue: 'disk-tok',
      newValue: null,
    }),
  )
  expect(store.isAuthenticated).toBe(false)
  expect(store.token).toBe('')
  expect(readStoredToken()).toBe('')
  expect(store.getAuthGeneration()).toBeGreaterThan(genBeforeLogout)

  const genBeforeLogin = store.getAuthGeneration()
  vi.mocked(usersApi.getMe).mockResolvedValueOnce(tokenResp.user)
  store.syncFromStorage('other-tab-tok')
  expect(store.getAuthGeneration()).toBeGreaterThan(genBeforeLogin)
  expect(store.token).toBe('other-tab-tok')
  store.clear()
})

it('login/register 在途期间若 syncFromStorage 切换会话，应丢弃陈旧响应', async () => {
  const store = useAuthStore()
  vi.mocked(usersApi.getMe).mockResolvedValue(tokenResp.user)

  let resolveLogin!: (val: TokenResponse) => void
  vi.mocked(authApi.login).mockImplementationOnce(
    () => new Promise((r) => (resolveLogin = r)),
  )
  const genAtLoginStart = store.getAuthGeneration()
  const loginPromise = store.login('a@x.com', '12345678')
  store.syncFromStorage('other-tab-tok')
  expect(store.getAuthGeneration()).toBeGreaterThan(genAtLoginStart)
  resolveLogin({ ...tokenResp, access_token: 'stale-jwt' })
  await loginPromise
  expect(store.token).toBe('other-tab-tok')
  expect(store.isAuthenticated).toBe(true)

  let resolveRegister!: (val: TokenResponse) => void
  vi.mocked(authApi.register).mockImplementationOnce(
    () => new Promise((r) => (resolveRegister = r)),
  )
  const genAtRegStart = store.getAuthGeneration()
  const regPromise = store.register('alice', 'a@x.com', '12345678')
  store.syncFromStorage('')
  expect(store.getAuthGeneration()).toBeGreaterThan(genAtRegStart)
  resolveRegister({ ...tokenResp, access_token: 'stale-jwt' })
  await regPromise
  expect(store.token).toBe('')
  expect(store.isAuthenticated).toBe(false)
  store.clear()
})