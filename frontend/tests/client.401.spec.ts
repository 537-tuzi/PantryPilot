import { beforeEach, expect, it, vi } from 'vitest'
import type { AxiosAdapter } from 'axios'

import client, {
  clearStoredToken,
  resetUnauthorizedFlag,
  setUnauthorizedHandler,
  writeStoredToken,
} from '@/api/client'

function adapter(
  status: number | null,
  data: unknown,
  opts: { code?: string; headers?: Record<string, string>; onRequest?: () => void } = {},
): AxiosAdapter {
  return ((config: { url?: string }) => {
    opts.onRequest?.()
    return Promise.reject({
      config,
      code: opts.code,
      response: status === null ? undefined : { status, data, headers: opts.headers ?? {} },
    })
  }) as unknown as AxiosAdapter
}

beforeEach(() => {
  resetUnauthorizedFlag()
  clearStoredToken()
  localStorage.clear()
  setUnauthorizedHandler(null)
})

it('业务 401 触发 handler 且并发只一次', async () => {
  const handler = vi.fn()
  setUnauthorizedHandler(handler)
  client.defaults.adapter = adapter(401, { code: 'UNAUTHENTICATED', message: 'x', request_id: 'r' })
  await Promise.allSettled([
    client.get('/inventory'),
    client.get('/dashboard/summary'),
    client.get('/shopping-items'),
  ])
  expect(handler).toHaveBeenCalledTimes(1)
})

it('/auth/login 的 401 不触发 handler（凭据错误须到达表单）', async () => {
  const handler = vi.fn()
  setUnauthorizedHandler(handler)
  client.defaults.adapter = adapter(401, { code: 'UNAUTHENTICATED', message: 'Invalid email or password', request_id: 'r' })
  await expect(client.post('/auth/login', { email: 'a@b.com', password: '12345678' })).rejects.toMatchObject({
    code: 'UNAUTHENTICATED',
  })
  expect(handler).not.toHaveBeenCalled()
})

it('归一化含 status/code/requestId', async () => {
  client.defaults.adapter = adapter(409, { code: 'STATE_CONFLICT', message: 'modified', request_id: 'req-1' })
  await expect(client.patch('/inventory/x', {})).rejects.toMatchObject({
    code: 'STATE_CONFLICT',
    status: 409,
    requestId: 'req-1',
  })
})

it('超时/无响应归一化为 NETWORK_ERROR status 0', async () => {
  client.defaults.adapter = adapter(null, undefined)
  await expect(client.get('/inventory')).rejects.toMatchObject({ code: 'NETWORK_ERROR', status: 0 })
})

it('陈旧令牌 T1 的延迟 401 在切换新令牌 T2 或登出后绝不误触发全局 401 清理', async () => {
  const handler = vi.fn()
  setUnauthorizedHandler(handler)

  // 1) T1 发起请求期间，用户切号写入 T2
  writeStoredToken('T1')
  client.defaults.adapter = adapter(
    401,
    { code: 'UNAUTHENTICATED', message: 'expired', request_id: 'r-stale' },
    { onRequest: () => writeStoredToken('T2') },
  )
  await expect(client.get('/inventory')).rejects.toMatchObject({ code: 'UNAUTHENTICATED', status: 401 })
  expect(handler).not.toHaveBeenCalled()
  expect(localStorage.getItem('pantrypilot.token')).toBe('T2')

  // 2) T2 发起请求期间用户已登出（当前无 token）
  client.defaults.adapter = adapter(
    401,
    { code: 'UNAUTHENTICATED', message: 'expired', request_id: 'r-stale2' },
    { onRequest: () => clearStoredToken() },
  )
  await expect(client.get('/inventory')).rejects.toMatchObject({ code: 'UNAUTHENTICATED', status: 401 })
  expect(handler).not.toHaveBeenCalled()

  // 3) 若仍是当前活跃令牌 T3 返回 401，应正常触发一次 handler
  writeStoredToken('T3')
  client.defaults.adapter = adapter(401, { code: 'UNAUTHENTICATED', message: 'expired', request_id: 'r-cur' })
  await expect(client.get('/inventory')).rejects.toMatchObject({ code: 'UNAUTHENTICATED', status: 401 })
  expect(handler).toHaveBeenCalledTimes(1)
})

it('Axios 客户端超时与非 JSON 反代响应（502/504/401）准确归一化并提取 X-Request-ID', async () => {
  client.defaults.adapter = adapter(null, undefined, { code: 'ECONNABORTED' })
  await expect(client.post('/ai/meal-plans', {})).rejects.toMatchObject({
    code: 'REQUEST_TIMEOUT',
    status: 0,
  })

  client.defaults.adapter = adapter(502, '<html>502 Bad Gateway</html>', {
    headers: { 'x-request-id': 'proxy-502' },
  })
  await expect(client.get('/inventory')).rejects.toMatchObject({
    code: 'SERVICE_UNAVAILABLE',
    status: 502,
    requestId: 'proxy-502',
  })

  client.defaults.adapter = adapter(504, '<html>504 Gateway Time-out</html>', {
    headers: { 'X-Request-ID': 'proxy-504' },
  })
  await expect(client.post('/ai/ingredient-drafts', {})).rejects.toMatchObject({
    code: 'GATEWAY_TIMEOUT',
    status: 504,
    requestId: 'proxy-504',
  })

  const handler = vi.fn()
  setUnauthorizedHandler(handler)
  client.defaults.adapter = adapter(401, '<html>401 Unauthorized</html>')
  await expect(client.get('/inventory')).rejects.toMatchObject({
    code: 'UNAUTHENTICATED',
    status: 401,
  })
  expect(handler).toHaveBeenCalledTimes(1)
})

it('HTTP 408 非 JSON 响应归一化为 REQUEST_TIMEOUT', async () => {
  client.defaults.adapter = adapter(408, 'Request Timeout')
  await expect(client.get('/inventory')).rejects.toMatchObject({
    code: 'REQUEST_TIMEOUT',
    status: 408,
  })
})

it('localStorage.setItem 抛 QuotaExceededError 时 memoryTokenFallback 覆盖陈旧本地令牌', async () => {
  const { readStoredToken, writeStoredToken, clearStoredToken } = await import('@/api/client')
  const origAdapter = client.defaults.adapter
  writeStoredToken('stale-token')
  const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('QuotaExceededError')
  })
  const removeSpy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
    throw new DOMException('SecurityError')
  })
  let capturedAuth: unknown
  try {
    writeStoredToken('fresh-mem-token')
    expect(readStoredToken()).toBe('fresh-mem-token')
    client.defaults.adapter = async (config) => {
      capturedAuth = config.headers?.Authorization
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config }
    }
    await client.get('/inventory')
    expect(capturedAuth).toBe('Bearer fresh-mem-token')
  } finally {
    client.defaults.adapter = origAdapter
    setSpy.mockRestore()
    removeSpy.mockRestore()
    clearStoredToken()
  }
})