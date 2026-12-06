/** 膳食计划接口封装。归属：A 组。confirm 必带 Idempotency-Key(UUID) 与行级 meal_plan_ingredient_id（ADR-0002）。 */
import client from '@/api/client'
import type {
  MealPlanConfirmRequest,
  MealPlanConfirmResult,
  MealPlanDetail,
} from '@/types/api'

export function getDetail(planId: string): Promise<MealPlanDetail> {
  return client.get<MealPlanDetail>(`/meal-plans/${encodeURIComponent(planId)}`).then((r) => r.data)
}

export function confirm(
  planId: string,
  payload: MealPlanConfirmRequest,
  idempotencyKey: string,
): Promise<MealPlanConfirmResult> {
  return client
    .post<MealPlanConfirmResult>(`/meal-plans/${encodeURIComponent(planId)}/confirm`, payload, {
      headers: { 'Idempotency-Key': idempotencyKey },
    })
    .then((r) => r.data)
}
