import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { ElMessageBox } from 'element-plus'

vi.mock('@/api/ai', () => ({ createMealPlanDraft: vi.fn() }))
vi.mock('@/api/preferences', () => ({ getPreferences: vi.fn() }))
vi.mock('@/api/mealPlans', () => ({ getDetail: vi.fn(), confirm: vi.fn() }))
vi.mock('@/api/inventory', () => ({ get: vi.fn() }))
vi.mock('@/api/shopping', () => ({ importFromMealPlan: vi.fn() }))
vi.mock('@/api/users', () => ({ getMe: vi.fn() }))

import * as aiApi from '@/api/ai'
import client, {
  resetUnauthorizedFlag,
  setUnauthorizedHandler,
  type NormalizedError,
} from '@/api/client'
import * as inventoryApi from '@/api/inventory'
import * as mealPlansApi from '@/api/mealPlans'
import * as preferencesApi from '@/api/preferences'
import * as usersApi from '@/api/users'
import { setupSessionHandlers } from '@/app/sessionWiring'
import AppLayout from '@/layouts/AppLayout.vue'
import { setupGuards } from '@/router/guards'
import { setExternalSessionChangeHandler, useAuthStore } from '@/stores/auth'
import {
  MAX_RECENT_PLANS,
  PLANNER_SESSION_PREFIX,
  clearPlannerSession,
  extractTokenSubject,
  usePlannerSessionStore,
} from '@/stores/plannerSession'
import type { MealPlanDetail, MealPlanDraftResponse, UserPreferences } from '@/types/api'
import { clearAllPlanDraftNotices } from '@/utils/mealPlanSnapshot'
import PlanResultView from '@/views/PlanResultView.vue'
import PlannerView from '@/views/PlannerView.vue'

const USER_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const USER_B_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const PLAN_1 = '11111111-1111-4111-8111-111111111111'
const PLAN_1_UPPER = '11111111-1111-4111-8111-111111111111'.toUpperCase()
const PLAN_2 = '22222222-2222-4222-8222-222222222222'
const ING_1 = '33333333-3333-4333-8333-333333333331'
const INV_1 = '44444444-4444-4444-8444-444444444441'

const origAdapter = client.defaults.adapter
let jwtSeq = 0

function makeJwt(sub: string, jti?: string): string {
  jwtSeq += 1
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
  const payload = btoa(JSON.stringify({ sub, jti: jti ?? `jti-${jwtSeq}` }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
  return `${header}.${payload}.sig`
}

function makePrefs(over: Partial<UserPreferences> = {}): UserPreferences {
  return {
    dietary_preferences: ['清淡'],
    allergens: [],
    disliked_ingredients: [],
    default_servings: 2,
    default_budget: '60.00',
    default_cooking_minutes: 30,
    ...over,
  }
}

function makePlanDetail(over: Partial<MealPlanDetail> = {}): MealPlanDetail {
  return {
    id: PLAN_1,
    plan_date: '2026-12-15',
    title: '清淡三餐计划',
    request_constraints: { meals: 2, servings: 2, max_cooking_minutes: 30, use_expiring_first: true },
    status: 'draft',
    ai_provider: 'deepseek-flash',
    confirmed_at: null,
    created_at: '2026-12-14T08:00:00Z',
    updated_at: '2026-12-14T08:00:00Z',
    items: [
      {
        id: '55555555-5555-4555-8555-555555555551',
        recipe_id: null,
        recipe_snapshot: {
          name: '番茄炒蛋',
          description: '快手家常菜',
          servings: 2,
          estimated_minutes: 10,
          steps: ['打蛋', '下锅翻炒'],
        },
        sort_order: 1,
        recipe: null,
        ingredients: [
          {
            id: ING_1,
            inventory_item_id: INV_1,
            display_name: '鸡蛋',
            required_quantity: '2.000',
            actual_quantity: null,
            unit: '个',
            is_missing: false,
          },
        ],
      },
    ],
    ...over,
  }
}

function makeIntegrationRouter() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/login', name: 'login', component: { render: () => null } },
      {
        path: '/',
        component: AppLayout,
        meta: { requiresAuth: true },
        children: [
          { path: '', name: 'home', component: { render: () => null } },
          { path: 'inventory', name: 'inventory', component: { render: () => null } },
          { path: 'expiry', name: 'expiry', component: { render: () => null } },
          { path: 'planner', name: 'planner', component: PlannerView },
          { path: 'plans/:id', name: 'plan-result', component: PlanResultView },
          { path: 'shopping', name: 'shopping', component: { render: () => null } },
          { path: 'preferences', name: 'preferences', component: { render: () => null } },
        ],
      },
    ],
  })
  setupGuards(router)
  return router
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  clearAllPlanDraftNotices()
  setActivePinia(createPinia())
  resetUnauthorizedFlag()
  vi.clearAllMocks()
  vi.mocked(inventoryApi.get).mockResolvedValue({
    id: INV_1,
    ingredient_id: null,
    display_name: '鸡蛋',
    quantity: '6.000',
    unit: '个',
    purchase_date: '2026-12-10',
    expiry_date: '2026-12-20',
    storage_location: '冷藏',
    status: 'normal',
    version: 1,
    archived_at: null,
    created_at: '2026-12-10T00:00:00Z',
    updated_at: '2026-12-10T00:00:00Z',
  })
})

afterEach(() => {
  setUnauthorizedHandler(null)
  setExternalSessionChangeHandler(null)
  resetUnauthorizedFlag()
  client.defaults.adapter = origAdapter
  sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('plannerSession store', () => {
  it('extractTokenSubject 正确解析 JWT sub 并对非标准 token 返回 null', () => {
    expect(extractTokenSubject(makeJwt(USER_A_ID))).toBe(USER_A_ID)
    expect(extractTokenSubject('token')).toBeNull()
    expect(extractTokenSubject('tok')).toBeNull()
    expect(extractTokenSubject('')).toBeNull()
    expect(extractTokenSubject('a.!!!invalid!!!.c')).toBeNull()
    expect(extractTokenSubject(`h.${btoa('{"foo":1}')}.s`)).toBeNull()
  })

  it('无有效用户标识时退回纯内存，有 JWT sub 时持久隔离，token 优先且空 token 归零', () => {
    const auth = useAuthStore()
    auth.setToken('dummy-token')
    const memStore = usePlannerSessionStore()
    memStore.syncOwner()
    memStore.draft.note = '不落盘'
    memStore.recordPlan({
      id: PLAN_1,
      title: '内存计划',
      plan_date: '2026-12-15',
      status: 'draft',
      ai_provider: 'deepseek-flash',
    })
    expect(memStore.ownerKey).toBeNull()
    expect(sessionStorage.length).toBe(0)

    // token 优先于陈旧 auth.user.id，token 清空后 ownerKey 立即归 null
    setActivePinia(createPinia())
    const authMismatch = useAuthStore()
    authMismatch.user = { id: USER_A_ID, username: 'alice', email: 'a@example.com', is_active: true }
    authMismatch.setToken(makeJwt(USER_B_ID))
    const mismatchStore = usePlannerSessionStore()
    expect(mismatchStore.syncOwner()).toBe(USER_B_ID)
    authMismatch.setToken('')
    expect(mismatchStore.syncOwner()).toBeNull()

    // 切到真实 JWT 用户 A，模拟整页刷新后恢复，切换 B 彻底隔离
    setActivePinia(createPinia())
    const authA = useAuthStore()
    authA.setToken(makeJwt(USER_A_ID))
    const storeA = usePlannerSessionStore()
    storeA.syncOwner()
    storeA.draft.meals = 5
    storeA.draft.note = '少油少盐'
    storeA.recordPlan({
      id: PLAN_1,
      title: '用户A计划',
      plan_date: '2026-12-16',
      status: 'draft',
      ai_provider: 'deepseek-flash',
    })
    expect(sessionStorage.getItem(`${PLANNER_SESSION_PREFIX}${USER_A_ID}`)).not.toBeNull()

    setActivePinia(createPinia())
    useAuthStore().setToken(makeJwt(USER_A_ID))
    const reloadedA = usePlannerSessionStore()
    reloadedA.syncOwner()
    expect(reloadedA.draft.meals).toBe(5)
    expect(reloadedA.draft.note).toBe('少油少盐')
    expect(reloadedA.activePlanId).toBe(PLAN_1)

    useAuthStore().setToken(makeJwt(USER_B_ID))
    reloadedA.syncOwner()
    expect(reloadedA.draft.meals).toBe(3)
    expect(reloadedA.draft.note).toBe('')
    expect(reloadedA.activePlanId).toBeNull()
    expect(reloadedA.recentPlans).toEqual([])
  })

  it('不透明令牌异步拿到 user.id 时无缝转正保留草稿并落盘', () => {
    const auth = useAuthStore()
    auth.setToken('opaque-token')
    const store = usePlannerSessionStore()
    expect(store.syncOwner()).toBeNull()
    store.draft.note = '先输入草稿再拿身份'
    store.draft.servings = 4
    store.draft.servingsEdited = true

    auth.user = { id: USER_A_ID, username: 'alice', email: 'a@example.com', is_active: true }
    expect(store.syncOwner()).toBe(USER_A_ID)
    expect(store.draft.note).toBe('先输入草稿再拿身份')
    expect(store.draft.servings).toBe(4)
    expect(sessionStorage.getItem(`${PLANNER_SESSION_PREFIX}${USER_A_ID}`)).toContain('先输入草稿再拿身份')
  })

  it('recentPlans 去重/大小写归一/上限，QuotaExceeded 清陈旧键，SecurityError 与损坏数据均安全降级', () => {
    useAuthStore().setToken(makeJwt(USER_A_ID))
    sessionStorage.setItem(`${PLANNER_SESSION_PREFIX}${USER_A_ID}`, '{corrupt-json')
    const store = usePlannerSessionStore()
    store.syncOwner()
    expect(store.draft.meals).toBe(3)
    expect(store.recentPlans).toEqual([])

    const ids: string[] = []
    for (let i = 1; i <= 12; i += 1) {
      const id = `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      ids.push(id)
      store.recordPlan({
        id,
        title: `计划 ${i}`,
        plan_date: '2026-12-15',
        status: 'draft',
        ai_provider: 'deepseek',
      })
    }
    expect(store.recentPlans).toHaveLength(MAX_RECENT_PLANS)
    expect(store.recentPlans[0]?.id).toBe(ids[11])

    // 大写 UUID 归一化去重并在确认时清除 activePlanId，404 removePlan 大小写无关移除
    store.recordPlan({
      id: ids[5]!.toUpperCase(),
      title: '计划 6（已确认）',
      plan_date: '2026-12-15',
      status: 'confirmed',
      ai_provider: 'deepseek',
    })
    expect(store.recentPlans).toHaveLength(MAX_RECENT_PLANS)
    expect(store.recentPlans[0]?.id).toBe(ids[5])
    expect(store.recentPlans[0]?.status).toBe('confirmed')
    store.setActivePlan(PLAN_1_UPPER)
    expect(store.activePlanId).toBe(PLAN_1)
    store.removePlan(PLAN_1_UPPER)
    expect(store.activePlanId).toBeNull()

    // 写入配额溢出：不抛异常，且主动清理陈旧持久化键避免刷新复活
    expect(sessionStorage.getItem(`${PLANNER_SESSION_PREFIX}${USER_A_ID}`)).not.toBeNull()
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    })
    expect(() => {
      store.draft.note = '配额溢出测试'
    }).not.toThrow()
    expect(store.draft.note).toBe('配额溢出测试')
    expect(sessionStorage.getItem(`${PLANNER_SESSION_PREFIX}${USER_A_ID}`)).toBeNull()
    setSpy.mockRestore()

    // 禁用 sessionStorage 抛出 SecurityError 时安全降级内存态
    const getterSpy = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError')
    })
    expect(() => {
      store.draft.note = '沙箱隐私测试'
    }).not.toThrow()
    expect(store.draft.note).toBe('沙箱隐私测试')
    getterSpy.mockRestore()

    // 日历非法日期 & 越界小数清洗
    sessionStorage.setItem(
      `${PLANNER_SESSION_PREFIX}${USER_B_ID}`,
      JSON.stringify({
        draft: {
          plan_date: '2026-02-31',
          meals: 99,
          servings: 1.5,
          limitCookingTime: 'yes',
          max_cooking_minutes: -5,
          note: 123,
          servingsEdited: true,
        },
        activePlanId: 'not-a-uuid',
        recentPlans: [
          { id: 'bad-id', title: '应跳过' },
          { id: PLAN_1_UPPER, title: '  ', status: 'unknown', savedAt: 'bad' },
        ],
      }),
    )
    useAuthStore().setToken(makeJwt(USER_B_ID))
    store.syncOwner()
    expect(store.draft.plan_date).not.toBe('2026-02-31')
    expect(store.draft.meals).toBe(3)
    expect(store.draft.servings).toBe(2)
    expect(store.draft.max_cooking_minutes).toBe(30)
    expect(store.draft.servingsEdited).toBe(true)
    expect(store.activePlanId).toBeNull()
    expect(store.recentPlans).toHaveLength(1)
    expect(store.recentPlans[0]?.id).toBe(PLAN_1)
    expect(store.recentPlans[0]?.title).toBe('AI 膳食计划')
  })

  it('无激活 Pinia 时调用 clearPlannerSession 也能安全清理 sessionStorage', () => {
    sessionStorage.setItem(`${PLANNER_SESSION_PREFIX}${USER_A_ID}`, '{"activePlanId":null}')
    setActivePinia(undefined)
    expect(() => clearPlannerSession()).not.toThrow()
    expect(sessionStorage.getItem(`${PLANNER_SESSION_PREFIX}${USER_A_ID}`)).toBeNull()
  })
})

describe('PlannerView + AppLayout + PlanResultView 切换保留与竞态防护', () => {
  it('真实触发控件事件修改表单并在切换 tab 返回后保留，不被偏好覆盖；重置条件恢复偏好默认值', async () => {
    const auth = useAuthStore()
    auth.setToken(makeJwt(USER_A_ID))
    vi.mocked(usersApi.getMe).mockResolvedValue({
      id: USER_A_ID,
      username: 'alice',
      email: 'a@example.com',
      is_active: true,
    })
    vi.mocked(preferencesApi.getPreferences).mockResolvedValue(
      makePrefs({ default_servings: 2, default_cooking_minutes: 25 }),
    )

    const router = makeIntegrationRouter()
    await router.push('/planner')
    await router.isReady()
    const wrapper = mount({ template: '<RouterView />' }, { global: { plugins: [router] } })
    await flushPromises()

    const planner = wrapper.findComponent(PlannerView)
    await planner.find('input[type="date"]').setValue('2026-12-20')
    await planner.find('textarea').setValue('高蛋白、少辣、一锅出菜')

    // 真实触发 ElInputNumber / ElCheckbox / ElSwitch 事件
    const inputNums = planner.findAllComponents({ name: 'ElInputNumber' })
    expect(inputNums.length).toBeGreaterThanOrEqual(3)
    inputNums[0]!.vm.$emit('update:modelValue', 5)
    inputNums[0]!.vm.$emit('change', 5)
    inputNums[1]!.vm.$emit('update:modelValue', 6)
    inputNums[1]!.vm.$emit('change', 6)
    inputNums[2]!.vm.$emit('update:modelValue', 45)
    inputNums[2]!.vm.$emit('change', 45)

    const checkbox = planner.findComponent({ name: 'ElCheckbox' })
    checkbox.vm.$emit('update:modelValue', false)
    checkbox.vm.$emit('change', false)

    const switchComp = planner.findComponent({ name: 'ElSwitch' })
    switchComp.vm.$emit('update:modelValue', false)
    switchComp.vm.$emit('change', false)
    await flushPromises()

    const store = usePlannerSessionStore()
    expect(store.draft.servingsEdited).toBe(true)
    expect(store.draft.minutesEdited).toBe(true)

    // 切去库存页再切回规划页，偏好晚到也不得覆盖用户已修改的值
    await router.push({ name: 'inventory' })
    await flushPromises()
    expect(wrapper.findComponent(PlannerView).exists()).toBe(false)

    vi.mocked(preferencesApi.getPreferences).mockResolvedValueOnce(
      makePrefs({ default_servings: 9, default_cooking_minutes: 50 }),
    )
    const plannerNav = wrapper.findAll('a.nav').find((a) => a.text().includes('AI 膳食规划'))
    expect(plannerNav?.attributes('href')).toBe('/planner')
    await router.push('/planner')
    await flushPromises()

    const remounted = wrapper.findComponent(PlannerView)
    expect((remounted.find('input[type="date"]').element as HTMLInputElement).value).toBe('2026-12-20')
    expect((remounted.find('textarea').element as HTMLTextAreaElement).value).toBe('高蛋白、少辣、一锅出菜')
    expect(store.draft.meals).toBe(5)
    expect(store.draft.servings).toBe(6)
    expect(store.draft.max_cooking_minutes).toBe(45)
    expect(store.draft.limitCookingTime).toBe(false)
    expect(store.draft.use_expiring_first).toBe(false)

    const resetBtn = remounted.findAll('button').find((b) => b.text().includes('重置条件'))
    await resetBtn!.trigger('click')
    await flushPromises()

    expect(store.draft.meals).toBe(3)
    expect(store.draft.servings).toBe(9)
    expect(store.draft.max_cooking_minutes).toBe(50)
    expect(store.draft.limitCookingTime).toBe(true)
    expect(store.draft.use_expiring_first).toBe(true)
    expect(store.draft.note).toBe('')
    wrapper.unmount()
  })

  it('生成草稿、返回激活计划、新建与历史卡片渲染真实 ElTag 无告警、仅草稿设激活及 404 清理', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const auth = useAuthStore()
    auth.setToken(makeJwt(USER_A_ID))
    vi.mocked(usersApi.getMe).mockResolvedValue({
      id: USER_A_ID,
      username: 'alice',
      email: 'a@example.com',
      is_active: true,
    })
    vi.mocked(preferencesApi.getPreferences).mockResolvedValue(makePrefs())
    const draftResp: MealPlanDraftResponse = {
      id: PLAN_1,
      plan_date: '2026-12-18',
      title: 'AI 高蛋白二餐计划',
      status: 'draft',
      ai_provider: 'deepseek-flash',
      warnings: [],
      constraint_notes: [],
      requires_confirmation: true,
      expires_at: null,
    }
    vi.mocked(aiApi.createMealPlanDraft).mockResolvedValue(draftResp)
    vi.mocked(mealPlansApi.getDetail).mockResolvedValue(
      makePlanDetail({ id: PLAN_1, title: 'AI 高蛋白二餐计划', plan_date: '2026-12-18' }),
    )

    const router = makeIntegrationRouter()
    await router.push('/planner')
    await router.isReady()
    const wrapper = mount({ template: '<RouterView />' }, { global: { plugins: [router] } })
    await flushPromises()

    await wrapper.findComponent(PlannerView).findAll('button').find((b) => b.text().includes('生成膳食计划'))!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('plan-result')

    // 切去采购清单，侧边栏回到激活草稿计划；在结果页侧边栏指回 /planner
    await router.push({ name: 'shopping' })
    await flushPromises()
    const navOnShopping = wrapper.findAll('a.nav').find((a) => a.text().includes('AI 膳食规划'))
    expect(navOnShopping?.attributes('href')).toBe(`/plans/${PLAN_1}`)

    await router.push(navOnShopping!.attributes('href')!)
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('plan-result')

    // 点「新建膳食规划」回表单页，最近计划卡片真实渲染 ElTag 且无 Vue 告警
    await wrapper.findAll('button').find((b) => b.text().includes('新建膳食规划'))!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('planner')
    const recentCard = wrapper.find('.recent-plans-card')
    expect(recentCard.exists()).toBe(true)
    expect(recentCard.findAll('.el-tag').length).toBeGreaterThan(0)
    expect(warnSpy.mock.calls.flat().join(' ')).not.toContain('Failed to resolve component: el-tag')

    // 打开已确认历史计划（如从采购清单跳转）不劫持 activePlanId，空标题兜底
    vi.mocked(mealPlansApi.getDetail).mockResolvedValueOnce(
      makePlanDetail({ id: PLAN_2, status: 'confirmed', title: '   ', confirmed_at: '2026-12-13T10:00:00Z' }),
    )
    await router.push({ name: 'plan-result', params: { id: PLAN_2 } })
    await flushPromises()
    const store = usePlannerSessionStore()
    expect(store.activePlanId).toBeNull()
    expect(store.recentPlans[0]?.id).toBe(PLAN_2)
    expect(wrapper.find('.pp-page-title').text()).toBe('AI 膳食计划')

    // 返回表单页并验证 404 REMOVE
    await router.push('/planner')
    await flushPromises()
    const notFoundErr: NormalizedError = {
      status: 404,
      code: 'RESOURCE_NOT_FOUND',
      message: 'not found',
      requestId: 'req-404',
    }
    vi.mocked(mealPlansApi.getDetail).mockRejectedValueOnce(notFoundErr)
    const openFirst = wrapper.find('.recent-plans-card').findAll('button').find((b) => b.text().includes('查看计划'))
    await openFirst!.trigger('click')
    await flushPromises()
    expect(store.recentPlans.find((p) => p.id === PLAN_2)).toBeUndefined()
    wrapper.unmount()
  })

  it('PlanResultView 确认扣减后更新最近计划为已确认并释放 activePlanId', async () => {
    const auth = useAuthStore()
    auth.setToken(makeJwt(USER_A_ID))
    vi.mocked(preferencesApi.getPreferences).mockResolvedValue(makePrefs())
    vi.mocked(mealPlansApi.getDetail)
      .mockResolvedValueOnce(makePlanDetail({ id: PLAN_2, status: 'draft', title: '周末减脂餐' }))
      .mockResolvedValueOnce(
        makePlanDetail({
          id: PLAN_2,
          status: 'confirmed',
          title: '周末减脂餐',
          confirmed_at: '2026-12-14T09:00:00Z',
        }),
      )
    vi.mocked(mealPlansApi.confirm).mockResolvedValue({
      meal_plan_id: PLAN_2,
      status: 'confirmed',
      confirmed_at: '2026-12-14T09:00:00Z',
      deducted: [],
      missing: [],
    })

    const router = makeIntegrationRouter()
    await router.push({ name: 'plan-result', params: { id: PLAN_2 } })
    await router.isReady()
    const wrapper = mount({ template: '<RouterView />' }, { global: { plugins: [router] } })
    await flushPromises()

    const store = usePlannerSessionStore()
    expect(store.recentPlans[0]?.status).toBe('draft')
    expect(store.activePlanId).toBe(PLAN_2)

    await wrapper.findAll('button').find((b) => b.text().includes('确认用量并扣减库存'))!.trigger('click')
    await flushPromises()
    await wrapper.findAll('button').find((b) => b.text() === '确认扣减')!.trigger('click')
    await flushPromises()

    expect(store.recentPlans[0]?.status).toBe('confirmed')
    expect(store.activePlanId).toBeNull()
    wrapper.unmount()
  })

  it('同账号不同 JWT（auth.user=null 及 fetchMe 失败场景）保留草稿；跨标签换号取消刷新时在途请求不串户且视图自动重载新账号', async () => {
    const auth = useAuthStore()
    const jwtA1 = makeJwt(USER_A_ID, 'jti-a1')
    const jwtA2 = makeJwt(USER_A_ID, 'jti-a2')
    const jwtA3 = makeJwt(USER_A_ID, 'jti-a3')
    expect(jwtA1).not.toBe(jwtA2)
    auth.setToken(jwtA1)

    const store = usePlannerSessionStore()
    store.syncOwner()
    store.draft.note = '同号重登保留'
    store.recordPlan({
      id: PLAN_1,
      title: 'A 计划',
      plan_date: '2026-12-15',
      status: 'draft',
      ai_provider: 'deepseek',
    })

    vi.mocked(preferencesApi.getPreferences).mockResolvedValue(
      makePrefs({ allergens: ['花生'] }),
    )
    const router = makeIntegrationRouter()
    await router.push('/inventory')
    await router.isReady()
    setupSessionHandlers(router, vi.fn())
    const wrapper = mount({ template: '<RouterView />' }, { global: { plugins: [router] } })
    await flushPromises()

    // 模拟此前 auth.user 为 null，另一标签以同一账号 A 新签发 JWT jwtA2 登录：草稿、activePlanId 与历史均保留
    auth.user = null
    vi.mocked(usersApi.getMe).mockResolvedValueOnce({
      id: USER_A_ID,
      username: 'alice',
      email: 'a@example.com',
      is_active: true,
    })
    window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: jwtA1, newValue: jwtA2 }))
    await flushPromises()
    expect(usersApi.getMe).toHaveBeenCalledTimes(2) // AppLayout mount 1 + syncFromStorage 1
    expect(store.draft.note).toBe('同号重登保留')
    expect(store.activePlanId).toBe(PLAN_1)
    expect(store.recentPlans[0]?.id).toBe(PLAN_1)

    await router.push('/planner')
    await flushPromises()
    expect(wrapper.text()).toContain('花生')

    // 同号新签发 JWT jwtA3 且 /users/me 短暂失败时，凭 JWT sub 一致仍保留草稿与历史计划
    auth.user = null
    vi.mocked(usersApi.getMe).mockRejectedValueOnce(new Error('network blip'))
    window.dispatchEvent(new StorageEvent('storage', { key: 'pantrypilot.token', oldValue: jwtA2, newValue: jwtA3 }))
    await flushPromises()
    expect(store.draft.note).toBe('同号重登保留')
    expect(store.recentPlans[0]?.id).toBe(PLAN_1)

    // 发起 A 的在途 createMealPlanDraft；请求未返期间跨标签换号为 B 且用户点击「暂不刷新」
    let resolvePendingGen!: (r: MealPlanDraftResponse) => void
    vi.mocked(aiApi.createMealPlanDraft).mockImplementationOnce(
      () => new Promise((r) => (resolvePendingGen = r)),
    )
    await wrapper.findComponent(PlannerView).findAll('button').find((b) => b.text().includes('生成膳食计划'))!.trigger('click')
    await flushPromises()

    vi.mocked(ElMessageBox.confirm).mockRejectedValueOnce(new Error('cancel'))
    vi.mocked(usersApi.getMe).mockResolvedValueOnce({
      id: USER_B_ID,
      username: 'bob',
      email: 'b@example.com',
      is_active: true,
    })
    vi.mocked(preferencesApi.getPreferences).mockResolvedValue(
      makePrefs({ allergens: ['海鲜'], default_servings: 4 }),
    )
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'pantrypilot.token',
        oldValue: jwtA3,
        newValue: makeJwt(USER_B_ID, 'jti-b1'),
      }),
    )
    await flushPromises()

    // 立即切到用户 B，清 A 会话并自动重载 B 的偏好（不再显示 A 的「花生」）
    expect(store.ownerKey).toBe(USER_B_ID)
    expect(store.draft.note).toBe('')
    expect(store.activePlanId).toBeNull()
    expect(sessionStorage.getItem(`${PLANNER_SESSION_PREFIX}${USER_A_ID}`)).toBeNull()
    expect(wrapper.text()).toContain('海鲜')
    expect(wrapper.text()).not.toContain('花生')

    // A 的迟到响应 resolve 时被会话守卫丢弃，绝不写入 B 或跳转 A 计划
    resolvePendingGen({
      id: PLAN_2,
      plan_date: '2026-12-19',
      title: 'A 迟到计划',
      status: 'draft',
      ai_provider: 'deepseek',
      warnings: [],
      constraint_notes: [],
      requires_confirmation: true,
      expires_at: null,
    })
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('planner')
    expect(store.recentPlans).toEqual([])
    expect(store.activePlanId).toBeNull()
    expect(sessionStorage.getItem(`${PLANNER_SESSION_PREFIX}${USER_B_ID}`) ?? '').not.toContain(PLAN_2)

    // 在途 PlanResultView getDetail 遇到 401 时同样丢弃并清态
    let resolveStaleDetail!: (d: MealPlanDetail) => void
    vi.mocked(mealPlansApi.getDetail).mockImplementationOnce(
      () => new Promise((r) => (resolveStaleDetail = r)),
    )
    await router.push({ name: 'plan-result', params: { id: PLAN_2 } })
    await flushPromises()
    client.defaults.adapter = (config) =>
      Promise.reject({
        isAxiosError: true,
        config,
        response: { status: 401, data: { code: 'UNAUTHENTICATED', message: 'expired', request_id: 'r1' } },
      })
    await expect(client.get('/inventory')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' })
    await flushPromises()
    resolveStaleDetail(makePlanDetail({ id: PLAN_2, title: '401 迟到详情' }))
    await flushPromises()
    expect(store.recentPlans).toEqual([])
    expect(sessionStorage.length).toBe(0)

    // 菜单退出登录同样全清
    auth.setToken(makeJwt(USER_A_ID, 'jti-a4'))
    vi.mocked(usersApi.getMe).mockResolvedValue({
      id: USER_A_ID,
      username: 'alice',
      email: 'a@example.com',
      is_active: true,
    })
    vi.mocked(preferencesApi.getPreferences).mockResolvedValue(makePrefs())
    await router.push('/planner')
    await flushPromises()
    store.syncOwner()
    store.draft.note = '登出清理验证'
    expect(sessionStorage.getItem(`${PLANNER_SESSION_PREFIX}${USER_A_ID}`)).not.toBeNull()

    wrapper.findComponent({ name: 'ElDropdown' }).vm.$emit('command', 'logout')
    await flushPromises()
    expect(auth.isAuthenticated).toBe(false)
    expect(store.draft.note).toBe('')
    expect(sessionStorage.length).toBe(0)
    wrapper.unmount()
  })
})
