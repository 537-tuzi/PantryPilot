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
import { extractTokenSubject } from '@/utils/jwt'

export type { TokenResponse, UserResponse } from '@/types/api'

/**
 * 跨标签页登录态变化回调。
 * `userChanged` = 是否**换了账号**（同一个账号重新登录不算换人）。
 * 换人才需要刷新页面 —— 同一个账号重新登录时数据没变，刷新只会白白丢掉未保存的输入。
 */
let externalSessionChangeHandler: ((loggedOut: boolean, userChanged: boolean) => void) | null = null
let authStorageSyncBound = false

/** 注册跨标签页登录态变化回调（由 main.ts 接线，避免 store 静态依赖 router）。 */
export function setExternalSessionChangeHandler(
  fn: ((loggedOut: boolean, userChanged: boolean) => void) | null,
): void {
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
  /** 取当前账号信息。返回 null 表示会话已被更新/登出，调用方不要用这个结果。 */
  async function fetchMe(): Promise<UserResponse | null> {
    const versionAtStart = sessionVersion
    const tokenAtStart = token.value
    const me = await usersApi.getMe()
    if (sessionVersion !== versionAtStart || token.value !== tokenAtStart) {
      return null
    }
    user.value = me
    return me
  }

  /** 同步来自其他标签页的 TOKEN_KEY 变更。 */
  function syncFromStorage(nextToken: string): void {
    clearMemoryTokenFallback()
    if (nextToken === token.value) {
      return
    }
    // 先记住旧账号与当前版本：刷新页面前要判断「是不是换了人」——
    // 同一个账号在别的标签页重新登录，数据没变，不该刷新（更不该丢掉未保存的输入）。
    const previousUserId = user.value?.id ?? (token.value ? extractTokenSubject(token.value) : null)
    const nextTokenSub = nextToken ? extractTokenSubject(nextToken) : null
    sessionVersion += 1
    authGeneration += 1
    const versionAtSync = sessionVersion
    token.value = nextToken
    user.value = null
    if (!nextToken) {
      externalSessionChangeHandler?.(true, true)
      return
    }
    resetUnauthorizedFlag()
    // 先取新账号身份，再决定要不要刷新；取不到时仅当 JWT sub 一致才按同账号保留输入。
    void fetchMe()
      .then((me) => {
        if (!me || sessionVersion !== versionAtSync) {
          // 会话已被更新或登出，丢弃过期结果，避免误跳转或误弹窗
          return
        }
        // 认不出旧账号就保守按「换了人」处理（会刷新），别拿不准时留下串号数据
        const userChanged = previousUserId === null || previousUserId !== me.id
        externalSessionChangeHandler?.(false, userChanged)
      })
      .catch(() => {
        if (sessionVersion !== versionAtSync) {
          return
        }
        const sameSubject =
          previousUserId !== null && nextTokenSub !== null && previousUserId === nextTokenSub
        externalSessionChangeHandler?.(false, !sameSubject)
      })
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