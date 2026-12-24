/** 错误码→中文映射与统一提示。后端 service message 为英文，按 code 分支。归属：A 组。 */
import { ElMessage } from 'element-plus'

import type { NormalizedError } from '@/api/client'

export interface AiAllergenConflictItem {
  allergen: string
  source: string
}

/** 从 AI 400 details 中防御性提取结构化过敏原/忌口冲突列表（仅基于字段结构，不解析 message 文本）。 */
export function extractAiConflicts(details: unknown): AiAllergenConflictItem[] {
  if (!details || typeof details !== 'object' || Array.isArray(details)) {
    return []
  }
  const raw = (details as Record<string, unknown>).conflicts
  if (!Array.isArray(raw) || raw.length === 0) {
    return []
  }
  const seen = new Set<string>()
  const result: AiAllergenConflictItem[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue
    }
    const rec = item as Record<string, unknown>
    const allergen = typeof rec.allergen === 'string' ? rec.allergen.trim() : ''
    if (!allergen) {
      continue
    }
    const source = typeof rec.source === 'string' ? rec.source.trim() : ''
    const key = `${allergen}\u0000${source}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    result.push({ allergen, source })
  }
  return result
}

const MESSAGE_MAP: Record<string, string> = {
  VALIDATION_ERROR: '输入信息不符合要求，请检查后重试',
  UNAUTHENTICATED: '登录已过期，请重新登录',
  FORBIDDEN: '账号已被禁用，请联系管理员',
  RESOURCE_NOT_FOUND: '资源不存在或已被删除',
  STATE_CONFLICT: '数据已被其他操作修改，请核对最新值后重试',
  INSUFFICIENT_STOCK: '库存不足，无法扣减',
  METHOD_NOT_ALLOWED: '当前操作不受支持',
  HTTP_ERROR: '请求未成功，请稍后重试',
  AI_DISABLED: 'AI 功能已关闭，可前往「个人偏好」开启或继续使用手动操作',
  AI_OUTPUT_INVALID: '智能识别结果不完整，请重试或改用手动操作',
  RATE_LIMITED: '操作过于频繁，请稍后再试',
  AI_PROVIDER_ERROR: 'AI 服务暂时不可用，请稍后重试或改用手动操作',
  // 额度/余额不足：重试**没有用**，要充值或换服务商 —— 不能复用「稍后重试」的文案
  AI_QUOTA_EXHAUSTED: 'AI 服务商额度不足，请充值或更换服务商后重试',
  // 本实例**根本没配**模型服务商：要动的是**运营者**（在 .env 配 LLM_* 三项），
  // 不是终端用户能自己解决的 —— 所以不能复用「稍后重试或改用手动操作」。
  AI_NOT_CONFIGURED: '本实例尚未配置 AI 模型服务，请管理员在 .env 设置 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL',
  // 模型服务商的 key 失效：与用户登录状态无关，别跳登录页
  AI_AUTH_FAILED: 'AI 服务商鉴权失败，请检查模型服务的 API Key 是否有效',
  AI_TIMEOUT: 'AI 响应较慢，请稍后重试或改用手动操作',
  REQUEST_TIMEOUT: '请求超时，请稍后重试',
  GATEWAY_TIMEOUT: '服务响应超时，请稍后重试',
  SERVICE_UNAVAILABLE: '服务暂时不可用，请稍后重试',
  NETWORK_ERROR: '网络连接异常，请稍后重试',
  INTERNAL_SERVER_ERROR: '系统繁忙，请稍后重试',
}

/** 判定错误码是否在已知中文映射表中。 */
export function hasMappedErrorCode(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(MESSAGE_MAP, code)
}

/** 按 code 映射中文，未知码回退服务端 message。 */
export function mapErrorMessage(err: { code: string; message: string; requestId?: string }): string {
  return MESSAGE_MAP[err.code] ?? (err.message.trim() || '操作失败，请稍后重试')
}

/** 判断错误是否为 400 校验类错误（5xx 即使误带 VALIDATION_ERROR 也不归为此类）。 */
export function isAiValidationError(err: { code: string; status?: number }): boolean {
  return err.status === 400 || (!err.status && err.code === 'VALIDATION_ERROR')
}

/** AI 端点专用错误映射（严格按 status/code 与结构化 details 分支）。 */
export function mapAiErrorMessage(err: {
  code: string
  message: string
  status?: number
  requestId?: string
  details?: Record<string, unknown>
}): string {
  if (err.code === 'AI_DISABLED') {
    return MESSAGE_MAP.AI_DISABLED
  }
  if (err.status === 404 || err.code === 'RESOURCE_NOT_FOUND') {
    return 'AI 服务暂未开放，请先使用手动操作'
  }
  if (err.status === 422 || err.code === 'AI_OUTPUT_INVALID') {
    return '未能准确识别内容，请调整描述后重试或改用手动操作'
  }
  if (err.status === 429 || err.code === 'RATE_LIMITED') {
    return '请求过于频繁，请稍后再试'
  }
  // 「本实例没配模型」「额度不足」「鉴权失败」都要**单独**提示：
  // 它们都不是「稍后重试」能解决的 —— 给错建议比不给更糟。
  if (err.code === 'AI_NOT_CONFIGURED') {
    return MESSAGE_MAP.AI_NOT_CONFIGURED
  }
  if (err.code === 'AI_QUOTA_EXHAUSTED') {
    return MESSAGE_MAP.AI_QUOTA_EXHAUSTED
  }
  if (err.code === 'AI_AUTH_FAILED') {
    return MESSAGE_MAP.AI_AUTH_FAILED
  }
  if (
    err.status === 502 ||
    err.status === 503 ||
    err.code === 'AI_PROVIDER_ERROR' ||
    err.code === 'SERVICE_UNAVAILABLE'
  ) {
    return 'AI 服务暂时不可用，请稍后重试或改用手动操作'
  }
  if (
    err.status === 504 ||
    err.code === 'AI_TIMEOUT' ||
    err.code === 'REQUEST_TIMEOUT' ||
    err.code === 'GATEWAY_TIMEOUT'
  ) {
    return 'AI 响应较慢，请稍后重试或改用手动操作'
  }
  if (isAiValidationError(err)) {
    if (extractAiConflicts(err.details).length > 0) {
      return '本次 AI 建议命中了您的过敏原或忌口，系统已自动拦截且未生成草稿'
    }
    return '输入内容不符合要求，请调整后重试'
  }
  return mapErrorMessage(err)
}

/** 统一错误提示；UNAUTHENTICATED 由全局 401 处理器提示，此处跳过避免重复。 */
export function showErrorToast(err: NormalizedError): void {
  if (err.code === 'UNAUTHENTICATED') {
    return
  }
  ElMessage.error({ message: mapErrorMessage(err), duration: 5000, showClose: true })
}