/** 错误码→中文映射与统一提示。后端 service message 为英文，按 code 分支。归属：A 组。 */
import { ElMessage } from 'element-plus'

import type { NormalizedError } from '@/api/client'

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

/** AI 端点专用错误映射（严格按 status/code 分支）。 */
export function mapAiErrorMessage(err: {
  code: string
  message: string
  status?: number
  requestId?: string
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
  if (err.status === 400 || err.code === 'VALIDATION_ERROR') {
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