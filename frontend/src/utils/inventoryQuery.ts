/** 库存筛选 ⇄ URL query 互转。归属：A 组。 */
import type { InventoryFilters } from '@/api/inventory'
import type { InventoryStatus } from '@/types/api'

const STATUSES: readonly InventoryStatus[] = ['normal', 'expiring', 'expired']

// 与后端查询参数上限保持一致（backend/app/api/v1/endpoints/inventory.py）：
//   name: Query(max_length=200)、category: Query(max_length=100)
// 超长值会让后端直接 400，表现为"整页列表报错"而不是"无结果"，
// 所以前端先按同一规则丢弃。
const MAX_NAME = 200
const MAX_CATEGORY = 100

/** 重复参数（?name=a&name=b）会被 vue-router 解析成数组，取第一个字符串值。 */
function firstString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value
  }
  if (Array.isArray(value)) {
    const first = value.find((v) => typeof v === 'string')
    return typeof first === 'string' ? first : undefined
  }
  return undefined
}

/**
 * 筛选写入 URL query 的形态。
 *
 * 空值一律**省略**（而不是写成空串），这样清空全部筛选时 URL 回到干净状态，
 * 深链也不会带上无意义的 `?name=&status=`。
 */
export function filtersToQuery(filters: InventoryFilters): Record<string, string> {
  const query: Record<string, string> = {}
  if (filters.name) {
    query.name = filters.name
  }
  if (filters.category) {
    query.category = filters.category
  }
  if (filters.status) {
    query.status = filters.status
  }
  if (filters.include_archived) {
    query.include_archived = 'true'
  }
  return query
}

/**
 * URL query 还原为筛选。
 *
 * 只接受合法值，非法值一律**丢弃**而不是原样透传：
 * - status 必须是三个已知状态之一（后端枚举校验会 400）
 * - name / category 不得超过后端的 max_length（否则整页列表 400）
 * - include_archived 只认 'true'
 * 深链是用户可编辑的 URL，不能把任意字符串直接塞进后端请求参数。
 */
export function queryToFilters(query: Record<string, unknown>): InventoryFilters {
  const filters: InventoryFilters = {}
  const name = firstString(query.name)
  if (name && name.length <= MAX_NAME) {
    filters.name = name
  }
  const category = firstString(query.category)
  if (category && category.length <= MAX_CATEGORY) {
    filters.category = category
  }
  // status 只接受单值：重复参数视为非法
  if (typeof query.status === 'string' && STATUSES.includes(query.status as InventoryStatus)) {
    filters.status = query.status as InventoryStatus
  }
  if (query.include_archived === 'true') {
    filters.include_archived = true
  }
  return filters
}

/** 两份筛选是否等价（用于避免 query 同步时来回触发加载）。 */
export function sameFilters(a: InventoryFilters, b: InventoryFilters): boolean {
  return JSON.stringify(filtersToQuery(a)) === JSON.stringify(filtersToQuery(b))
}
