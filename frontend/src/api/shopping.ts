/** 采购清单接口封装。PATCH status 为单向状态机（pending→purchased、pending/purchased→cancelled，同状态幂等，禁止回退）；DELETE 默认幂等软删除（置 cancelled 并返回 204），传 `{ hard: true }` 时永久删除已取消条目（非 cancelled 返回 409）；import 需 confirmed 计划。 */
import client from '@/api/client'
import type {
  PageResult,
  ShoppingImportResult,
  ShoppingItem,
  ShoppingItemCreateRequest,
  ShoppingStatus,
} from '@/types/api'

export interface ShoppingListParams {
  page?: number
  page_size?: number
  status?: ShoppingStatus
}

export function list(params: ShoppingListParams = {}): Promise<PageResult<ShoppingItem>> {
  return client.get<PageResult<ShoppingItem>>('/shopping-items', { params }).then((r) => r.data)
}

export function create(payload: ShoppingItemCreateRequest): Promise<ShoppingItem> {
  return client.post<ShoppingItem>('/shopping-items', payload).then((r) => r.data)
}

export function updateStatus(id: string, status: ShoppingStatus): Promise<ShoppingItem> {
  return client.patch<ShoppingItem>(`/shopping-items/${encodeURIComponent(id)}`, { status }).then((r) => r.data)
}

export interface ShoppingRemoveOptions {
  hard?: boolean
}

export function remove(id: string, options?: ShoppingRemoveOptions): Promise<void> {
  const config = options?.hard === true ? { params: { hard: true } } : undefined
  return client.delete(`/shopping-items/${encodeURIComponent(id)}`, config).then(() => undefined)
}

export function importFromMealPlan(mealPlanId: string): Promise<ShoppingImportResult> {
  return client
    .post<ShoppingImportResult>('/shopping-items/import-from-meal-plan', { meal_plan_id: mealPlanId })
    .then((r) => r.data)
}