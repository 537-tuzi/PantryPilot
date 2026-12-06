/** 全局应用错误状态（渲染级异常横幅，NFR-008）。归属：A 组。 */
import { ref } from 'vue'

import { hasMappedErrorCode, mapErrorMessage } from '@/utils/errorMap'

export interface AppError {
  message: string
  requestId?: string
}

export const appError = ref<AppError | null>(null)

const CHUNK_LOAD_RE =
  /Failed to fetch dynamically imported module|Importing a module script failed|ChunkLoadError|Unable to preload CSS|error loading dynamically imported module/i
const HAS_CJK_RE = /[\u4e00-\u9fff]/
const UNSAFE_ENGLISH_STACK_RE = /(?:TypeError|ReferenceError|SyntaxError|AxiosError|Cannot read|is not a function|status code \d+)/i

function sanitizeRawMessage(raw: string, isErrorInstance: boolean): string {
  if (CHUNK_LOAD_RE.test(raw)) {
    return '页面资源加载失败，请检查网络后刷新重试'
  }
  if (isErrorInstance || UNSAFE_ENGLISH_STACK_RE.test(raw) || (raw && !HAS_CJK_RE.test(raw))) {
    return '应用发生异常，请刷新重试'
  }
  return raw || '应用发生未知错误，请刷新重试'
}

export function setAppError(err: unknown): void {
  const e = typeof err === 'object' && err !== null ? (err as { code?: unknown; message?: unknown; requestId?: unknown }) : null
  const requestId = typeof e?.requestId === 'string' && e.requestId.trim() ? e.requestId.trim() : undefined
  const raw = typeof err === 'string' ? err.trim() : typeof e?.message === 'string' ? e.message.trim() : ''

  if (typeof e?.code === 'string') {
    const code = e.code.trim()
    if (code && hasMappedErrorCode(code)) {
      appError.value = { message: mapErrorMessage({ code, message: raw, requestId }), requestId }
      return
    }
  }

  appError.value = {
    message: sanitizeRawMessage(raw, err instanceof Error),
    requestId,
  }
}

export function clearAppError(): void {
  appError.value = null
}