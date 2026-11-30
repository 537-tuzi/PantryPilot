/** AI 辅助能力接口封装（仅生成草稿，绝不直接写库存或扣减）。归属：A 组。 */
import client from '@/api/client'
import type { NormalizedError } from '@/api/client'
import { isAiEnabled } from '@/stores/aiSettings'
import type {
  AiIngredientDraftListResponse,
  MealPlanDraftRequest,
  MealPlanDraftResponse,
} from '@/types/api'

// 后端 LLM 单次超时 20s、总预算 60s；此处显式覆盖 client 默认 15s 超时，防止客户端提前截断。
export const AI_REQUEST_TIMEOUT_MS = 65000

function assertAiEnabled(): void {
  if (!isAiEnabled()) {
    const err: NormalizedError = {
      code: 'AI_DISABLED',
      message: 'AI 功能已在本设备关闭',
      requestId: '',
      status: 0,
    }
    throw err
  }
}

export async function createIngredientDrafts(text: string): Promise<AiIngredientDraftListResponse> {
  assertAiEnabled()
  const r = await client.post<AiIngredientDraftListResponse>(
    '/ai/ingredient-drafts',
    { text },
    { timeout: AI_REQUEST_TIMEOUT_MS },
  )
  return r.data
}

export async function createMealPlanDraft(
  payload: MealPlanDraftRequest,
  idempotencyKey?: string,
): Promise<MealPlanDraftResponse> {
  assertAiEnabled()
  const r = await client.post<MealPlanDraftResponse>('/ai/meal-plans', payload, {
    timeout: AI_REQUEST_TIMEOUT_MS,
    headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
  })
  return r.data
}
