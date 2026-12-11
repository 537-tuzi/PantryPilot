import axios, { type AxiosError, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios'

/** 本地存储的令牌键名。 */
export const TOKEN_KEY = 'pantrypilot.token'

let memoryTokenFallback: string | null = null

/** 读取认证令牌（兼容隐私模式/受限存储的内存回退）。 */
export function readStoredToken(): string {
  if (memoryTokenFallback !== null) {
    return memoryTokenFallback
  }
  try {
    return localStorage.getItem(TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

/** 写入认证令牌；若 localStorage 抛错则回退当前会话内存态并清理旧存储值。 */
export function writeStoredToken(value: string): void {
  if (value) {
    resetUnauthorizedFlag()
  }
  try {
    localStorage.setItem(TOKEN_KEY, value)
    memoryTokenFallback = null
  } catch {
    memoryTokenFallback = value
    try {
      localStorage.removeItem(TOKEN_KEY)
    } catch {
      // 忽略受限环境存储异常
    }
  }
}

/** 仅清理内存回退令牌（供跨标签页 StorageEvent 同步调用）。 */
export function clearMemoryTokenFallback(): void {
  memoryTokenFallback = null
}

/** 清理本地与内存回退令牌。 */
export function clearStoredToken(): void {
  memoryTokenFallback = null
  try {
    localStorage.removeItem(TOKEN_KEY)
  } catch {
    // 忽略受限环境存储异常
  }
}

/** 后端统一错误结构（文档/05 §5，core/errors.py）。 */
export interface ApiError {
  code: string
  message: string
  request_id: string
  details?: Record<string, unknown>
}

/** 归一化后的错误，供页面统一提示。status 供 403/401 等分支。 */
export interface NormalizedError {
  code: string
  message: string
  requestId: string
  status: number
  details?: Record<string, unknown>
}

interface TrackedRequestConfig extends InternalAxiosRequestConfig {
  _authToken?: string
}

const client: AxiosInstance = axios.create({
  baseURL: import.meta.env.VITE_API_BASE ?? '/api/v1',
  timeout: 15000,
})

// 注册式全局 401 处理器：避免 client 静态 import router/store 造成循环依赖。
let onUnauthorized: (() => void) | null = null
let handling401 = false

/** 由 main.ts 接线（清 token + 提示 + 跳登录）。 */
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn
}

/** 重置并发去重标志（router.afterEach 调用；测试 beforeEach 调用）。 */
export function resetUnauthorizedFlag(): void {
  handling401 = false
}

function extractHeaderRequestId(headers: unknown): string {
  if (!headers || typeof headers !== 'object') {
    return ''
  }
  const h = headers as { get?: (name: string) => unknown } & Record<string, unknown>
  const raw = typeof h.get === 'function' ? h.get('x-request-id') : (h['x-request-id'] ?? h['X-Request-ID'])
  return typeof raw === 'string' ? raw.trim() : ''
}

function fallbackErrorByResponse(
  status: number,
  axiosCode: string | undefined,
): { code: string; message: string } {
  if (status === 401) {
    return { code: 'UNAUTHENTICATED', message: '登录已过期，请重新登录' }
  }
  if (status === 403) {
    return { code: 'FORBIDDEN', message: '无权访问' }
  }
  if (status === 404) {
    return { code: 'RESOURCE_NOT_FOUND', message: '资源不存在或已被删除' }
  }
  if (status === 408) {
    return { code: 'REQUEST_TIMEOUT', message: '请求超时，请稍后重试' }
  }
  if (status === 429) {
    return { code: 'RATE_LIMITED', message: '请求过于频繁，请稍后再试' }
  }
  if (status === 504) {
    return { code: 'GATEWAY_TIMEOUT', message: '服务响应超时，请稍后重试' }
  }
  if (status === 502 || status === 503) {
    return { code: 'SERVICE_UNAVAILABLE', message: '服务暂时不可用，请稍后重试' }
  }
  if (status >= 500) {
    return { code: 'INTERNAL_SERVER_ERROR', message: '系统繁忙，请稍后重试' }
  }
  if (status >= 400) {
    return { code: 'HTTP_ERROR', message: '请求未成功，请稍后重试' }
  }
  if (axiosCode === 'ECONNABORTED' || axiosCode === 'ETIMEDOUT') {
    return { code: 'REQUEST_TIMEOUT', message: '请求超时，请稍后重试' }
  }
  return { code: 'NETWORK_ERROR', message: '网络异常，请稍后重试' }
}

client.interceptors.request.use((config) => {
  const token = readStoredToken()
  ;(config as TrackedRequestConfig)._authToken = token
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

client.interceptors.response.use(
  (response) => response,
  (error: AxiosError<ApiError>) => {
    const rawData = error.response?.data
    const payloadObj =
      typeof rawData === 'object' && rawData !== null && !Array.isArray(rawData)
        ? (rawData as Partial<ApiError>)
        : undefined
    const payloadCode =
      typeof payloadObj?.code === 'string' && payloadObj.code.trim() ? payloadObj.code.trim() : undefined
    const status = error.response?.status ?? 0
    const fallback = fallbackErrorByResponse(status, error.code)
    const normalized: NormalizedError = {
      code: payloadCode ?? fallback.code,
      message: payloadCode && typeof payloadObj?.message === 'string' ? payloadObj.message : fallback.message,
      requestId:
        (typeof payloadObj?.request_id === 'string' ? payloadObj.request_id.trim() : '') ||
        extractHeaderRequestId(error.response?.headers),
      status,
      details: payloadObj?.details,
    }
    // 业务 401（非 /auth/*）且失败请求令牌仍与当前活跃令牌一致时才触发全局会话失效，避免误杀新登录态。
    const cfg = error.config as TrackedRequestConfig | undefined
    const url = cfg?.url ?? ''
    const isAuthEndpoint = url.startsWith('/auth/') || url.startsWith('auth/')
    const sentToken = cfg?._authToken ?? ''
    const currentToken = readStoredToken()
    if (status === 401 && !isAuthEndpoint && !handling401 && sentToken === currentToken) {
      handling401 = true
      onUnauthorized?.()
    }
    return Promise.reject(normalized)
  },
)

export default client