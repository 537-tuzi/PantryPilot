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

/**
 * 生成膳食计划草稿。
 *
 * ⚠️ 关于 `idempotencyKey`：**服务端目前不读这个头**。
 * 全仓只有 `POST /meal-plans/{id}/confirm` 兑现 `Idempotency-Key`
 * （`backend/app/api/v1/endpoints/meal_plans.py:45`），
 * `POST /ai/meal-plans`（`backend/app/api/v1/endpoints/ai.py`）没有 Header 参数、没有幂等存储。
 *
 * 所以这个头**不提供任何去重保证**。这里仍然把它发出去，是为了服务端将来补上幂等时
 * 客户端无需改动；但**调用方不得依赖它防重复** —— 一次超时的请求可能已经建了草稿，
 * 重试会再建一份（重复的只是草稿，不会重复扣库存）。
 */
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
