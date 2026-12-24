import { expect, it } from 'vitest'

import { extractAiConflicts, mapAiErrorMessage, mapErrorMessage } from '@/utils/errorMap'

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
  query: '?raw',
  import: 'default',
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

it('「本实例没配模型」要给运营者能照着做的指引（不是让终端用户重试）', () => {
  // 「没配模型」与「配了但调用失败」是两回事：
  //   - 没配 → 要**运营者**去 .env 配 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL
  //   - 调用失败 → 查余额/密钥/网络
  // 前端按 code 分支（规范：不按 message 文本分支），所以后端给了专属错误码
  // AI_NOT_CONFIGURED，这里确保它**不会**被渲染成「稍后重试」。
  const msg = mapAiErrorMessage({
    code: 'AI_NOT_CONFIGURED',
    message: 'AI provider is not configured',
    status: 502,
  })
  expect(msg).toContain('LLM_BASE_URL')
  expect(msg).toContain('LLM_API_KEY')
  expect(msg).toContain('LLM_MODEL')
  expect(msg).not.toContain('稍后重试')
  expect(msg).not.toContain('改用手动操作')
})

it('额度不足与鉴权失败要**单独**提示（重试没有用，台账 BUG-013）', () => {
  // 厂商回 402（余额不足）/ 401（key 失效）时，后端已映射成专属错误码。
  // 这两种情况「稍后重试」**没有用** —— 要充值或换 key。
  const quota = mapAiErrorMessage({
    code: 'AI_QUOTA_EXHAUSTED',
    message: '模型服务额度或余额不足',
    status: 402,
  })
  expect(quota).toContain('额度')
  expect(quota).toContain('充值')
  expect(quota).not.toContain('稍后重试')

  const auth = mapAiErrorMessage({
    code: 'AI_AUTH_FAILED',
    message: '模型服务鉴权失败',
    status: 502,
  })
  expect(auth).toContain('API Key')
  expect(auth).not.toContain('登录')
  expect(auth).not.toContain('稍后重试')

  // 普通的「服务不可用」仍然保留「稍后重试」的建议
  const generic = mapAiErrorMessage({
    code: 'AI_PROVIDER_ERROR',
    message: 'AI provider returned HTTP 500',
    status: 502,
  })
  expect(generic).toContain('稍后重试')
})

it('extractAiConflicts 与 mapAiErrorMessage：400 + details.conflicts 精确识别与防御性降级', () => {
  const conflicts = extractAiConflicts({
    conflicts: [
      { allergen: '花生', source: '用料：花生（宫保鸡丁）' },
      { allergen: '花生', source: '用料：花生（宫保鸡丁）' },
      { allergen: '香菜', source: '菜谱：香菜拌牛肉' },
      { allergen: '芝麻' },
      { allergen: '大豆', source: 123 },
      { allergen: 123, source: '菜谱：测试' },
      { allergen: { bad: true }, source: '菜谱：测试' },
      null,
      [],
      { allergen: '   ', source: '无效空名' },
      { source: '缺少 allergen' },
    ],
  })
  expect(conflicts).toEqual([
    { allergen: '花生', source: '用料：花生（宫保鸡丁）' },
    { allergen: '香菜', source: '菜谱：香菜拌牛肉' },
    { allergen: '芝麻', source: '' },
    { allergen: '大豆', source: '' },
  ])

  // 畸形与空值容错
  expect(extractAiConflicts(undefined)).toEqual([])
  expect(extractAiConflicts(null)).toEqual([])
  expect(extractAiConflicts(['not-object'])).toEqual([])
  expect(extractAiConflicts({ conflicts: 'not-array' })).toEqual([])
  expect(extractAiConflicts({ conflicts: [] })).toEqual([])

  // 400 + 有效 conflicts → 过敏原拦截中文提示
  expect(
    mapAiErrorMessage({
      code: 'VALIDATION_ERROR',
      message: 'Allergen conflict',
      status: 400,
      details: { conflicts: [{ allergen: '花生', source: '用料：花生' }] },
    }),
  ).toContain('过敏原或忌口')

  // 空 conflicts / 畸形 details / 即使 message 带过敏原字样也不按文本分支 → 普通输入提示
  for (const details of [undefined, { conflicts: [] }, { conflicts: [{ allergen: '' }] }, { conflicts: 'bad' }]) {
    expect(
      mapAiErrorMessage({
        code: 'VALIDATION_ERROR',
        message: '命中过敏原',
        status: 400,
        details: details as Record<string, unknown> | undefined,
      }),
    ).toBe('输入内容不符合要求，请调整后重试')
  }

  // 非 400 错误（含 502 / 409 / 矛盾 500+VALIDATION_ERROR）即使带 details.conflicts 也不误判为过敏原拦截
  expect(
    mapAiErrorMessage({
      code: 'AI_PROVIDER_ERROR',
      message: 'down',
      status: 502,
      details: { conflicts: [{ allergen: '花生', source: '菜谱：花生' }] },
    }),
  ).toContain('AI 服务暂时不可用')
  expect(
    mapAiErrorMessage({
      code: 'STATE_CONFLICT',
      message: 'confirmed',
      status: 409,
      details: { conflicts: [{ allergen: '花生', source: '菜谱：花生' }] },
    }),
  ).not.toContain('过敏原或忌口')
  expect(
    mapAiErrorMessage({
      code: 'VALIDATION_ERROR',
      message: 'server boom',
      status: 500,
      details: { conflicts: [{ allergen: '花生', source: '菜谱：花生' }] },
    }),
  ).not.toContain('过敏原或忌口')
})
