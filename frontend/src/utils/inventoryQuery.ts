import type { LocationQuery } from 'vue-router'

import type { InventoryFilters } from '@/api/inventory'
import type { InventoryStatus } from '@/types/api'

export const MAX_INVENTORY_NAME_QUERY = 200
export const MAX_INVENTORY_CATEGORY_QUERY = 100

const VALID_STATUSES: ReadonlySet<InventoryStatus> = new Set(['normal', 'expiring', 'expired'])

function firstSingleString(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    return raw
  }
  return undefined
}

function firstStringFromParam(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    return raw
  }
  if (Array.isArray(raw)) {
    const found = raw.find((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    return found
  }
  return undefined
}

/** 规范化筛选对象：去掉空串、超长值、非法状态与 include_archived=false。 */
export function normalizeInventoryFilters(filters: InventoryFilters): InventoryFilters {
  const out: InventoryFilters = {}
  const name = typeof filters.name === 'string' ? filters.name.trim() : ''
  if (name.length > 0 && name.length <= MAX_INVENTORY_NAME_QUERY) {
    out.name = name
  }
  const category = typeof filters.category === 'string' ? filters.category.trim() : ''
  if (category.length > 0 && category.length <= MAX_INVENTORY_CATEGORY_QUERY) {
    out.category = category
  }
  if (typeof filters.status === 'string' && VALID_STATUSES.has(filters.status as InventoryStatus)) {
    out.status = filters.status as InventoryStatus
  }
  if (filters.include_archived === true) {
    out.include_archived = true
  }
  return out
}

/** 从 Vue Router query 安全解析 4 个库存筛选参数（严格拦截 null/数组/非法状态/超长串）。 */
export function parseInventoryQuery(query: LocationQuery): InventoryFilters {
  const rawName = firstStringFromParam(query.name)
  const rawCategory = firstStringFromParam(query.category)
  const rawStatus = firstSingleString(query.status)
  const rawArchived = firstSingleString(query.include_archived)

  return normalizeInventoryFilters({
    name: rawName,
    category: rawCategory,
    status: rawStatus as InventoryStatus | undefined,
    include_archived: rawArchived === 'true' || rawArchived === '1' ? true : undefined,
  })
}

/** 将激活中的筛选条件序列化为干净的 URL query（仅含有效非空键）。 */
export function serializeInventoryQuery(
  filters: InventoryFilters,
  page = 1,
): Record<string, string> {
  const norm = normalizeInventoryFilters(filters)
  const out: Record<string, string> = {}
  if (norm.name) {
    out.name = norm.name
  }
  if (norm.category) {
    out.category = norm.category
  }
  if (norm.status) {
    out.status = norm.status
  }
  if (norm.include_archived) {
    out.include_archived = 'true'
  }
  // 分页页码也镜像到 URL（前端详设 D17）：刷新/分享不丢页码。
  // 第 1 页是默认值，不写进 URL（保持链接短）。
  if (Number.isFinite(page) && page > 1) {
    out.page = String(Math.floor(page))
  }
  return out
}

/** 从 query 解析页码：正整数才认，其余一律回到第 1 页。 */
export function parseInventoryPage(query: LocationQuery): number {
  const raw = firstSingleString(query.page)
  if (!raw) {
    return 1
  }
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 1) {
    return 1
  }
  return parsed
}

export function hasActiveInventoryFilters(filters: InventoryFilters): boolean {
  const norm = normalizeInventoryFilters(filters)
  return Boolean(norm.name || norm.category || norm.status || norm.include_archived)
}

export function areInventoryFiltersEqual(a: InventoryFilters, b: InventoryFilters): boolean {
  const na = normalizeInventoryFilters(a)
  const nb = normalizeInventoryFilters(b)
  return (
    (na.name ?? '') === (nb.name ?? '') &&
    (na.category ?? '') === (nb.category ?? '') &&
    (na.status ?? '') === (nb.status ?? '') &&
    Boolean(na.include_archived) === Boolean(nb.include_archived)
  )
}

/** 判断当前路由 query 是否已与目标序列化 query 完全一致，避免无意义 router.replace。 */
export function isRouteQuerySynced(routeQuery: LocationQuery, target: Record<string, string>): boolean {
  const routeKeys = Object.keys(routeQuery)
  const targetKeys = Object.keys(target)
  if (routeKeys.length !== targetKeys.length) {
    return false
  }
  return targetKeys.every((key) => routeQuery[key] === target[key])
}
