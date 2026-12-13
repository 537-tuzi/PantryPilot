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
 * `idempotencyKey`（UUID）：PR #84 起后端已在 `POST /ai/meal-plans` 兑现 `Idempotency-Key`
 * （校验 UUID 格式 + PostgreSQL 事务级互斥锁 + 持久化去重；详情接口会剥离内部存储字段）。
 * 同一 Key 重复提交会直接返回原草稿，不重复调用模型；若原计划已确认则返回 409 `STATE_CONFLICT`。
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
