/** AI 辅助能力接口封装（仅生成草稿，绝不直接写库存或扣减）。归属：A 组。 */
import client from '@/api/client'
import type { NormalizedError } from '@/api/client'
import { isAiEnabled } from '@/stores/aiSettings'
import type {
  AiIngredientDraftListResponse,
  MealPlanDraftRequest,
  MealPlanDraftResponse,
} from '@/types/api'

/**
 * AI 请求的客户端超时 —— 必须**大于**后端的模型调用超时，否则客户端会先于服务端放弃：
 * 服务端其实还在算（甚至已经建好草稿），用户却只看到笼统的「请求超时」，
 * 拿不到服务端那条更准确的「AI 响应较慢」。
 *
 * 后端的超时由 `backend/app/core/config.py` 的 `llm_timeout_seconds` 决定，
 * **部署时被 `.env` 的 `LLM_TIMEOUT_SECONDS` 覆盖**（.env 里当前是 60；
 * 思考型模型的真实耗时实测 13.7~76.7 秒，见台账 BUG-019）。
 *
 * 所以两边的关系是：**后端 < 前端**。后端把超时调大时，这里必须同步抬。
 * `tests/aiTimeoutContract.spec.ts` 会读后端源码里的**默认值**做守卫 ——
 * 后端改了默认值而前端没跟上，前端 CI 立刻红。
 *
 * 另外这个值也要**大于** client 的默认 15s（axios 默认），否则客户端会提前截断。
 */
export const AI_REQUEST_TIMEOUT_MS = 75000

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
