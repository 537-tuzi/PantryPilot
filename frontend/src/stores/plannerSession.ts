import { defineStore, getActivePinia } from 'pinia'
import { ref, watch } from 'vue'

import { readStoredToken } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import type { MealPlanStatus } from '@/types/api'
import { appToday } from '@/utils/appToday'
import { extractTokenSubject } from '@/utils/jwt'
import { isValidUuid } from '@/utils/uuid'

export { extractTokenSubject } from '@/utils/jwt'

export const PLANNER_SESSION_PREFIX = 'pantrypilot.planner.session.v1:'
export const MAX_RECENT_PLANS = 10

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MAX_MEALS = 7
const MAX_SERVINGS = 12
const MAX_COOKING_MINUTES = 600

export interface PlannerSessionContext {
  owner: string | null
  token: string
  epoch: number
}

export interface PlannerFormDraft {
  plan_date: string
  meals: number | null
  servings: number | null
  limitCookingTime: boolean
  max_cooking_minutes: number | null
  use_expiring_first: boolean
  note: string
  servingsEdited: boolean
  minutesEdited: boolean
}

export interface RecentMealPlanItem {
  id: string
  title: string
  plan_date: string
  status: MealPlanStatus
  ai_provider: string
  savedAt: number
}

interface PersistedPlannerPayload {
  draft: PlannerFormDraft
  activePlanId: string | null
  recentPlans: RecentMealPlanItem[]
}

export function createDefaultPlannerDraft(): PlannerFormDraft {
  return {
    plan_date: appToday(),
    meals: 3,
    servings: 2,
    limitCookingTime: true,
    max_cooking_minutes: 30,
    use_expiring_first: true,
    note: '',
    servingsEdited: false,
    minutesEdited: false,
  }
}

function isValidCalendarDate(raw: string): boolean {
  if (!ISO_DATE_RE.test(raw)) {
    return false
  }
  const [y, m, d] = raw.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

function normalizeUuid(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const normalized = raw.trim().toLowerCase()
  return isValidUuid(normalized) ? normalized : null
}

function getSessionStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : null
  } catch {
    return null
  }
}

function storageKeyFor(ownerKey: string): string {
  return `${PLANNER_SESSION_PREFIX}${ownerKey}`
}

function clearAllPlannerStorageKeys(): void {
  const storage = getSessionStorage()
  if (!storage) {
    return
  }
  try {
    const keys: string[] = []
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i)
      if (key && key.startsWith(PLANNER_SESSION_PREFIX)) {
        keys.push(key)
      }
    }
    for (const key of keys) {
      storage.removeItem(key)
    }
  } catch {
    // 无痕/禁用存储环境下静默忽略
  }
}

function sanitizeBoundedInt(
  raw: unknown,
  min: number,
  max: number,
  fallback: number,
): number | null {
  if (raw === null) {
    return null
  }
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= min && raw <= max) {
    return raw
  }
  return fallback
}

function sanitizeDraft(raw: unknown): PlannerFormDraft {
  const defaults = createDefaultPlannerDraft()
  if (typeof raw !== 'object' || raw === null) {
    return defaults
  }
  const obj = raw as Record<string, unknown>
  const rawDate = obj.plan_date
  const plan_date =
    typeof rawDate === 'string' && (rawDate === '' || isValidCalendarDate(rawDate))
      ? rawDate
      : defaults.plan_date

  return {
    plan_date,
    meals: sanitizeBoundedInt(obj.meals, 1, MAX_MEALS, defaults.meals ?? 3),
    servings: sanitizeBoundedInt(obj.servings, 1, MAX_SERVINGS, defaults.servings ?? 2),
    limitCookingTime:
      typeof obj.limitCookingTime === 'boolean' ? obj.limitCookingTime : defaults.limitCookingTime,
    max_cooking_minutes: sanitizeBoundedInt(
      obj.max_cooking_minutes,
      1,
      MAX_COOKING_MINUTES,
      defaults.max_cooking_minutes ?? 30,
    ),
    use_expiring_first:
      typeof obj.use_expiring_first === 'boolean'
        ? obj.use_expiring_first
        : defaults.use_expiring_first,
    note: typeof obj.note === 'string' ? obj.note : defaults.note,
    servingsEdited:
      typeof obj.servingsEdited === 'boolean' ? obj.servingsEdited : defaults.servingsEdited,
    minutesEdited:
      typeof obj.minutesEdited === 'boolean' ? obj.minutesEdited : defaults.minutesEdited,
  }
}

function sanitizeRecentPlans(raw: unknown): RecentMealPlanItem[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const seen = new Set<string>()
  const result: RecentMealPlanItem[] = []
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) {
      continue
    }
    const obj = entry as Record<string, unknown>
    const normalizedId = normalizeUuid(obj.id)
    if (!normalizedId || seen.has(normalizedId)) {
      continue
    }
    seen.add(normalizedId)
    const rawTitle = typeof obj.title === 'string' ? obj.title.trim() : ''
    result.push({
      id: normalizedId,
      title: rawTitle || 'AI 膳食计划',
      plan_date: typeof obj.plan_date === 'string' ? obj.plan_date : '',
      status: obj.status === 'confirmed' ? 'confirmed' : 'draft',
      ai_provider: typeof obj.ai_provider === 'string' ? obj.ai_provider : '',
      savedAt:
        typeof obj.savedAt === 'number' && Number.isFinite(obj.savedAt)
          ? obj.savedAt
          : Date.now(),
    })
    if (result.length >= MAX_RECENT_PLANS) {
      break
    }
  }
  return result
}

function readPersistedPayload(ownerKey: string): PersistedPlannerPayload | null {
  const storage = getSessionStorage()
  if (!storage) {
    return null
  }
  try {
    const raw = storage.getItem(storageKeyFor(ownerKey))
    if (!raw) {
      return null
    }
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) {
      return null
    }
    const obj = parsed as Record<string, unknown>
    const activePlanId = normalizeUuid(obj.activePlanId)
    return {
      draft: sanitizeDraft(obj.draft),
      activePlanId,
      recentPlans: sanitizeRecentPlans(obj.recentPlans),
    }
  } catch {
    return null
  }
}

function writePersistedPayload(ownerKey: string, payload: PersistedPlannerPayload): void {
  const storage = getSessionStorage()
  if (!storage) {
    return
  }
  const key = storageKeyFor(ownerKey)
  try {
    storage.setItem(key, JSON.stringify(payload))
  } catch {
    // 浏览器配额溢出或隐私模式禁用时，清除可能已陈旧的持久化副本并降级保留内存态
    try {
      storage.removeItem(key)
    } catch {
      // 忽略清理异常
    }
  }
}

export const usePlannerSessionStore = defineStore('plannerSession', () => {
  const draft = ref<PlannerFormDraft>(createDefaultPlannerDraft())
  const activePlanId = ref<string | null>(null)
  const recentPlans = ref<RecentMealPlanItem[]>([])
  const ownerKey = ref<string | null>(null)
  const sessionEpoch = ref(0)

  let suppressPersist = false

  function resolveCurrentOwner(): string | null {
    const auth = useAuthStore()
    const token = auth.token || readStoredToken()
    if (!token) {
      return null
    }
    const sub = extractTokenSubject(token)
    if (sub) {
      return sub
    }
    const userId = auth.user?.id?.trim()
    return userId || null
  }

  function applyDefaultState(): void {
    suppressPersist = true
    try {
      draft.value = createDefaultPlannerDraft()
      activePlanId.value = null
      recentPlans.value = []
    } finally {
      suppressPersist = false
    }
  }

  function persistIfOwned(): void {
    if (suppressPersist || !ownerKey.value) {
      return
    }
    writePersistedPayload(ownerKey.value, {
      draft: { ...draft.value },
      activePlanId: activePlanId.value,
      recentPlans: recentPlans.value.map((item) => ({ ...item })),
    })
  }

  watch(
    [draft, activePlanId, recentPlans],
    () => {
      persistIfOwned()
    },
    { deep: true, flush: 'sync' },
  )

  /** 同步当前登录账号对应的持久态；切换账号时从该账号的 sessionStorage 重新水合。 */
  function syncOwner(): string | null {
    const nextOwner = resolveCurrentOwner()
    if (nextOwner === ownerKey.value) {
      return ownerKey.value
    }
    const prevOwner = ownerKey.value
    ownerKey.value = nextOwner
    if (prevOwner !== null && prevOwner !== nextOwner) {
      sessionEpoch.value += 1
    }
    if (!nextOwner) {
      applyDefaultState()
      return null
    }
    const restored = readPersistedPayload(nextOwner)
    if (restored) {
      suppressPersist = true
      try {
        draft.value = restored.draft
        activePlanId.value = restored.activePlanId
        recentPlans.value = restored.recentPlans
      } finally {
        suppressPersist = false
      }
    } else if (prevOwner === null) {
      // 无 sub 声明的令牌首屏异步拿到 user.id 时，无缝转正保留用户已输入草稿与偏好
      persistIfOwned()
    } else {
      applyDefaultState()
    }
    return ownerKey.value
  }

  function captureSessionContext(): PlannerSessionContext {
    syncOwner()
    const auth = useAuthStore()
    return {
      owner: ownerKey.value,
      token: auth.token,
      epoch: sessionEpoch.value,
    }
  }

  function isSessionContextValid(ctx: PlannerSessionContext): boolean {
    syncOwner()
    if (ctx.epoch !== sessionEpoch.value) {
      return false
    }
    const auth = useAuthStore()
    if (ctx.owner !== null) {
      return ownerKey.value === ctx.owner && auth.isAuthenticated
    }
    return auth.token === ctx.token
  }

  function recordPlan(
    item: Omit<RecentMealPlanItem, 'savedAt'>,
    setActive = true,
  ): void {
    syncOwner()
    const normalizedId = normalizeUuid(item.id)
    if (!normalizedId) {
      return
    }
    const rawTitle = typeof item.title === 'string' ? item.title.trim() : ''
    const nextItem: RecentMealPlanItem = {
      id: normalizedId,
      title: rawTitle || 'AI 膳食计划',
      plan_date: typeof item.plan_date === 'string' ? item.plan_date : '',
      status: item.status === 'confirmed' ? 'confirmed' : 'draft',
      ai_provider: typeof item.ai_provider === 'string' ? item.ai_provider : '',
      savedAt: Date.now(),
    }
    const filtered = recentPlans.value.filter((entry) => entry.id !== normalizedId)
    recentPlans.value = [nextItem, ...filtered].slice(0, MAX_RECENT_PLANS)
    if (setActive) {
      activePlanId.value = normalizedId
    } else if (nextItem.status === 'confirmed' && activePlanId.value === normalizedId) {
      activePlanId.value = null
    }
  }

  function setActivePlan(planId: string | null): void {
    syncOwner()
    if (planId === null) {
      activePlanId.value = null
      return
    }
    const normalizedId = normalizeUuid(planId)
    if (normalizedId) {
      activePlanId.value = normalizedId
    }
  }

  function clearActivePlan(): void {
    setActivePlan(null)
  }

  function removePlan(planId: string): void {
    syncOwner()
    const normalizedId = normalizeUuid(planId)
    if (!normalizedId) {
      return
    }
    recentPlans.value = recentPlans.value.filter((entry) => entry.id !== normalizedId)
    if (activePlanId.value === normalizedId) {
      activePlanId.value = null
    }
  }

  function resetDraft(): void {
    syncOwner()
    draft.value = createDefaultPlannerDraft()
  }

  function clear(): void {
    clearAllPlannerStorageKeys()
    sessionEpoch.value += 1
    ownerKey.value = null
    applyDefaultState()
  }

  return {
    draft,
    activePlanId,
    recentPlans,
    ownerKey,
    sessionEpoch,
    syncOwner,
    captureSessionContext,
    isSessionContextValid,
    recordPlan,
    setActivePlan,
    clearActivePlan,
    removePlan,
    resetDraft,
    clear,
  }
})

/** 将当前激活用户的规划会话重新绑定到最新认证主体。 */
export function syncPlannerSessionOwner(): void {
  if (!getActivePinia()) {
    return
  }
  usePlannerSessionStore().syncOwner()
}

/** 登出、401 过期或跨标签页换号时彻底清空内存与 sessionStorage 里的规划会话。 */
export function clearPlannerSession(): void {
  if (!getActivePinia()) {
    clearAllPlannerStorageKeys()
    return
  }
  usePlannerSessionStore().clear()
}
