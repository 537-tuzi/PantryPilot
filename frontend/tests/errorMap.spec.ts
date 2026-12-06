import { expect, it } from 'vitest'

import { mapAiErrorMessage, mapErrorMessage } from '@/utils/errorMap'

/**
 * 错误码契约测试：后端会抛的**每一个**错误码都必须有中文映射。
 *
 * 为什么要自动读后端源码：后端新增错误类时，如果前端没同步加映射，
 * 未映射的码会**把后端的英文 message 直接显示给用户**
 * （规范 CLAUDE.md §4：按 code/status 分支，不按 message 文本）。
 * 手写清单会漏更新，读源码就不会。
 *
 * 用 import.meta.glob 读源码而不是 node:fs —— 本仓未安装 @types/node，
 * node:fs 在 vue-tsc --noEmit 下会报 TS2307。
 */
const backendSources = import.meta.glob('../../backend/app/core/errors.py', {
  as: 'raw',
  eager: true,
}) as Record<string, string>

function backendErrorCodes(): string[] {
  const source = Object.values(backendSources)[0] ?? ''
  const codes = source.match(/code = "([A-Z_]+)"/g) ?? []
  return [...new Set(codes.map((c) => c.replace(/code = "|"/g, '')))]
}

it('读到了后端错误码定义（测试自身的前置条件）', () => {
  expect(backendErrorCodes().length).toBeGreaterThanOrEqual(12)
  expect(backendErrorCodes()).toContain('VALIDATION_ERROR')
  expect(backendErrorCodes()).toContain('AI_TIMEOUT')
})

it('后端每个错误码都有中文映射（漏一个就会把英文 message 显示给用户）', () => {
  const unmapped: string[] = []
  for (const code of backendErrorCodes()) {
    const message = mapErrorMessage({ code, message: 'raw english message from backend' })
    if (message === 'raw english message from backend') {
      unmapped.push(code)
    }
  }
  expect(unmapped, `这些后端错误码没有中文映射：${unmapped.join(', ')}`).toEqual([])
})

it('未知错误码回退到服务端 message，不会显示空白', () => {
  expect(mapErrorMessage({ code: 'SOME_FUTURE_CODE', message: 'server says so' })).toBe('server says so')
})

it('未知错误码且 message 为空时给出兜底文案（不是空 toast）', () => {
  expect(mapErrorMessage({ code: 'SOME_FUTURE_CODE', message: '' })).not.toBe('')
  expect(mapErrorMessage({ code: 'SOME_FUTURE_CODE', message: '' })).toBeTruthy()
})

it('超时与网关不可用错误在通用页与 AI 页均映射为可读中文', () => {
  expect(mapErrorMessage({ code: 'REQUEST_TIMEOUT', message: '' })).toContain('超时')
  expect(mapErrorMessage({ code: 'GATEWAY_TIMEOUT', message: '' })).toContain('超时')
  expect(mapErrorMessage({ code: 'SERVICE_UNAVAILABLE', message: '' })).toContain('不可用')

  expect(mapAiErrorMessage({ code: 'REQUEST_TIMEOUT', message: '', status: 0 })).toContain('AI 响应较慢')
  expect(mapAiErrorMessage({ code: 'GATEWAY_TIMEOUT', message: '', status: 504 })).toContain('AI 响应较慢')
  expect(mapAiErrorMessage({ code: 'SERVICE_UNAVAILABLE', message: '', status: 502 })).toContain('AI 服务暂时不可用')
  expect(mapAiErrorMessage({ code: 'HTTP_ERROR', message: '', status: 503 })).toContain('AI 服务暂时不可用')
})
