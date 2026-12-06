import { defineStore, getActivePinia } from 'pinia'
import { computed, ref } from 'vue'

import {
  clearMemoryTokenFallback,
  clearStoredToken,
  readStoredToken,
  resetUnauthorizedFlag,
  TOKEN_KEY,
  writeStoredToken,
} from '@/api/client'
import * as authApi from '@/api/auth'
import * as usersApi from '@/api/users'
import type { UserResponse } from '@/types/api'

export type { TokenResponse, UserResponse } from '@/types/api'

let externalSessionChangeHandler: ((loggedOut: boolean) => void) | null = null
let authStorageSyncBound = false

/** 注册跨标签页登录态变化回调（由 main.ts 接线，避免 store 静态依赖 router）。 */
export function setExternalSessionChangeHandler(fn: ((loggedOut: boolean) => void) | null): void {
  externalSessionChangeHandler = fn
}

/** 登录态。归属：A 组。登出仅客户端清态（无服务端登出端点）；router.push 由调用方执行。 */
export const useAuthStore = defineStore('auth', () => {
  const token = ref<string>(readStoredToken())
  const user = ref<UserResponse | null>(null)
  const isAuthenticated = computed(() => !!token.value)
  let sessionVersion = 0
  let authGeneration = 0

  function setToken(value: string): void {
    sessionVersion += 1
    const next = typeof value === 'string' ? value : ''
    token.value = next
    if (next) {
      writeStoredToken(next)
    } else {
      clearStoredToken()
    }
  }

  function clear(): void {
    sessionVersion += 1
    authGeneration += 1
    token.value = ''
    user.value = null
    clearStoredToken()
  }

  /** 获取当前认证请求代次（供登录/注册表单判定提交是否已被取消或跨标签覆盖）。 */
  function getAuthGeneration(): number {
    return authGeneration
  }

  /** 作废在途的认证/拉取用户信息请求（如登录注册 Tab 切换）。 */
  function cancelPendingAuth(): void {
    sessionVersion += 1
    authGeneration += 1
  }

  /** 登录使用 email（后端 LoginRequest 要求 email + password）。捕获响应中的 user。 */
  async function login(email: string, password: string): Promise<UserResponse> {
    const versionAtStart = sessionVersion
    const genAtStart = authGeneration
    const data = await authApi.login({ email, password })
    if (sessionVersion !== versionAtStart || authGeneration !== genAtStart) {
      return data.user
    }
    setToken(data.access_token)
    user.value = data.user ?? null
    return data.user
  }

  /** 注册需要 username + email + password（密码需含大小写字母与数字）。 */
  async function register(username: string, email: string, password: string): Promise<UserResponse> {
    const versionAtStart = sessionVersion
    const genAtStart = authGeneration
    const data = await authApi.register({ username, email, password })
    if (sessionVersion !== versionAtStart || authGeneration !== genAtStart) {
      return data.user
    }
    setToken(data.access_token)
    user.value = data.user ?? null
    return data.user
  }

  /** 应用启动时拉取当前用户（GET /users/me）；若期间登出/换号则丢弃过期响应。 */
  async function fetchMe(): Promise<void> {
    const versionAtStart = sessionVersion
    const tokenAtStart = token.value
    const me = await usersApi.getMe()
    if (sessionVersion !== versionAtStart || token.value !== tokenAtStart) {
      return
    }
    user.value = me
  }

  /** 同步来自其他标签页的 TOKEN_KEY 变更。 */
  function syncFromStorage(nextToken: string): void {
    clearMemoryTokenFallback()
    if (nextToken === token.value) {
      return
    }
    sessionVersion += 1
    authGeneration += 1
    token.value = nextToken
    user.value = null
    if (!nextToken) {
      externalSessionChangeHandler?.(true)
    } else {
      resetUnauthorizedFlag()
      externalSessionChangeHandler?.(false)
      void fetchMe().catch(() => {})
    }
  }

  /** 仅清态；跳转由 AppLayout 下拉处理器执行，避免 store→router 循环。 */
  function logout(): void {
    clear()
  }

  if (typeof window !== 'undefined' && !authStorageSyncBound) {
    authStorageSyncBound = true
    window.addEventListener('storage', (event: StorageEvent) => {
      if (event.key !== null && event.key !== TOKEN_KEY) {
        return
      }
      if (!getActivePinia()) {
        return
      }
      const next = event.key === null ? '' : (event.newValue ?? '')
      useAuthStore().syncFromStorage(next)
    })
  }

  return {
    token,
    user,
    isAuthenticated,
    setToken,
    clear,
    getAuthGeneration,
    cancelPendingAuth,
    login,
    register,
    fetchMe,
    syncFromStorage,
    logout,
  }
})