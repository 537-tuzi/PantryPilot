import { expect, it, vi } from 'vitest'
import type { AxiosAdapter } from 'axios'

import client from '@/api/client'
import * as auth from '@/api/auth'
import * as inventory from '@/api/inventory'
import * as users from '@/api/users'
import * as dashboard from '@/api/dashboard'
import * as mealPlans from '@/api/mealPlans'
import * as preferences from '@/api/preferences'
import * as shopping from '@/api/shopping'
import * as ai from '@/api/ai'
import { useAiSettingsStore } from '@/stores/aiSettings'

interface CapturedConfig {
  method?: string
  url?: string
  data?: string
  timeout?: number
  params?: Record<string, unknown>
  headers?: { get?: (name: string) => unknown } & Record<string, unknown>
}

let lastConfig: CapturedConfig = {}

function captureAdapter(data: unknown): AxiosAdapter {
  return ((config: CapturedConfig) => {
    lastConfig = config
    return Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config })
  }) as unknown as AxiosAdapter
}

it('inventory.expiring 返回裸数组且路径正确', async () => {
  client.defaults.adapter = captureAdapter([])
  const result = await inventory.expiring()
  expect(result).toEqual([])
  expect(lastConfig.url).toBe('/inventory/expiring')
})

it('inventory.update 携带 expected_version', async () => {
  client.defaults.adapter = captureAdapter({})
  await inventory.update('x', { expected_version: 1, quantity: '0', reason: 'consume' })
  expect(lastConfig.url).toBe('/inventory/x')
  expect(JSON.parse(lastConfig.data ?? '{}')).toEqual({ expected_version: 1, quantity: '0', reason: 'consume' })
})

it('inventory.list 传递筛选参数', async () => {
  client.defaults.adapter = captureAdapter({ items: [], total: 0, page: 1, page_size: 20 })
  await inventory.list({ page: 2, status: 'expiring' })
  expect(lastConfig.url).toBe('/inventory')
  expect(lastConfig.params).toMatchObject({ page: 2, status: 'expiring' })
})

it('users.getMe 路径无尾斜杠', async () => {
  client.defaults.adapter = captureAdapter({})
  await users.getMe()
  expect(lastConfig.url).toBe('/users/me')
})

it('auth.login 提交 email+password', async () => {
  client.defaults.adapter = captureAdapter({})
  await auth.login({ email: 'a@b.com', password: '12345678' })
  expect(lastConfig.url).toBe('/auth/login')
  expect(JSON.parse(lastConfig.data ?? '{}')).toEqual({ email: 'a@b.com', password: '12345678' })
})

it('dashboard.summary 路径正确', async () => {
  client.defaults.adapter = captureAdapter({ statistics_date: '2026-11-24', inventory_count: 0, expiring_count: 0, expired_count: 0 })
  const result = await dashboard.summary()
  expect(lastConfig.url).toBe('/dashboard/summary')
  expect(result.statistics_date).toBe('2026-11-24')
})

it('mealPlans.getDetail 与 confirm 携带 Idempotency-Key 头和行级 payload', async () => {
  const pid = '11111111-1111-4111-8111-111111111111'
  const key = '22222222-2222-4222-8222-222222222222'
  client.defaults.adapter = captureAdapter({ id: pid })
  await mealPlans.getDetail(pid)
  expect(lastConfig.url).toBe(`/meal-plans/${pid}`)

  const body = {
    items: [
      {
        meal_plan_ingredient_id: '33333333-3333-4333-8333-333333333333',
        inventory_item_id: '44444444-4444-4444-8444-444444444444',
        actual_quantity: '2.000',
        unit: '个',
      },
    ],
  }
  client.defaults.adapter = captureAdapter({ meal_plan_id: pid, status: 'confirmed', confirmed_at: '2026-11-30T01:00:00Z', deducted: [], missing: [] })
  await mealPlans.confirm(pid, body, key)
  expect(lastConfig.url).toBe(`/meal-plans/${pid}/confirm`)
  const headerKey = lastConfig.headers?.get?.('Idempotency-Key') ?? lastConfig.headers?.['Idempotency-Key']
  expect(headerKey).toBe(key)
  expect(JSON.parse(lastConfig.data ?? '{}')).toEqual(body)
})

it('shopping.importFromMealPlan 提交 meal_plan_id', async () => {
  const pid = '11111111-1111-4111-8111-111111111111'
  client.defaults.adapter = captureAdapter({ meal_plan_id: pid, created_count: 2, skipped_count: 1 })
  const res = await shopping.importFromMealPlan(pid)
  expect(lastConfig.url).toBe('/shopping-items/import-from-meal-plan')
  expect(JSON.parse(lastConfig.data ?? '{}')).toEqual({ meal_plan_id: pid })
  expect(res.created_count).toBe(2)
})

it('ai.createIngredientDrafts 使用 65s 超时，关闭 AI 开关时硬拦截不发请求', async () => {
  lastConfig = {}
  client.defaults.adapter = captureAdapter({ drafts: [], requires_confirmation: true })
  await ai.createIngredientDrafts('买了 2 盒牛奶')
  expect(lastConfig.url).toBe('/ai/ingredient-drafts')
  expect(lastConfig.timeout).toBe(ai.AI_REQUEST_TIMEOUT_MS)
  expect(JSON.parse(lastConfig.data ?? '{}')).toEqual({ text: '买了 2 盒牛奶' })

  const store = useAiSettingsStore()
  store.setAiEnabled(false)
  lastConfig = {}
  await expect(ai.createIngredientDrafts('买了牛奶')).rejects.toMatchObject({ code: 'AI_DISABLED' })
  expect(lastConfig.url).toBeUndefined()
})

it('ai.createMealPlanDraft 使用 65s 超时并可选透传 Idempotency-Key；隐私模式 localStorage 异常仍拦截', async () => {
  lastConfig = {}
  const body = { plan_date: '2026-11-30', meals: 3, servings: 2, use_expiring_first: true }
  client.defaults.adapter = captureAdapter({ id: '11111111-1111-4111-8111-111111111111', plan_date: '2026-11-30', title: 't', status: 'draft', ai_provider: 'gpt' })
  await ai.createMealPlanDraft(body, '22222222-2222-4222-8222-222222222222')
  expect(lastConfig.url).toBe('/ai/meal-plans')
  expect(lastConfig.timeout).toBe(ai.AI_REQUEST_TIMEOUT_MS)
  const headerKey = lastConfig.headers?.get?.('Idempotency-Key') ?? lastConfig.headers?.['Idempotency-Key']
  expect(headerKey).toBe('22222222-2222-4222-8222-222222222222')

  // 隐私模式 localStorage.setItem 抛错时，内存态开关仍能硬拦截（S1-2 回归）
  const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('QuotaExceededError')
  })
  try {
    const store = useAiSettingsStore()
    store.setAiEnabled(false)
    lastConfig = {}
    await expect(ai.createMealPlanDraft(body)).rejects.toMatchObject({ code: 'AI_DISABLED' })
    expect(lastConfig.url).toBeUndefined()
  } finally {
    setSpy.mockRestore()
  }
})

it('preferences / auth.register / inventory CRUD / shopping CRUD 与路径参数编码完整对齐', async () => {
  const prefPayload = {
    dietary_preferences: ['清淡'],
    allergens: ['花生'],
    disliked_ingredients: [],
    default_servings: 2,
    default_budget: '100.00',
    default_cooking_minutes: 30,
  }
  client.defaults.adapter = captureAdapter(prefPayload)
  await preferences.getPreferences()
  expect(lastConfig.method?.toLowerCase()).toBe('get')
  expect(lastConfig.url).toBe('/users/me/preferences')

  await preferences.putPreferences(prefPayload)
  expect(lastConfig.method?.toLowerCase()).toBe('put')
  expect(lastConfig.url).toBe('/users/me/preferences')
  expect(JSON.parse(lastConfig.data ?? '{}')).toEqual(prefPayload)

  client.defaults.adapter = captureAdapter({})
  await auth.register({ username: 'alice', email: 'a@b.com', password: 'Password1' })
  expect(lastConfig.method?.toLowerCase()).toBe('post')
  expect(lastConfig.url).toBe('/auth/register')

  await inventory.create({ display_name: '番茄', quantity: '2.000', unit: '个' })
  expect(lastConfig.method?.toLowerCase()).toBe('post')
  expect(lastConfig.url).toBe('/inventory')

  await inventory.get('../dashboard/summary')
  expect(lastConfig.method?.toLowerCase()).toBe('get')
  expect(lastConfig.url).toBe('/inventory/..%2Fdashboard%2Fsummary')

  await inventory.update('a/b', { expected_version: 1, quantity: '1.000', reason: 'consume' })
  expect(lastConfig.method?.toLowerCase()).toBe('patch')
  expect(lastConfig.url).toBe('/inventory/a%2Fb')

  await inventory.archive('a/b')
  expect(lastConfig.method?.toLowerCase()).toBe('delete')
  expect(lastConfig.url).toBe('/inventory/a%2Fb')

  client.defaults.adapter = captureAdapter(['蔬菜'])
  expect(await inventory.categories()).toEqual(['蔬菜'])
  expect(lastConfig.url).toBe('/inventory/categories')

  client.defaults.adapter = captureAdapter({})
  await mealPlans.getDetail('../inventory/expiring')
  expect(lastConfig.url).toBe('/meal-plans/..%2Finventory%2Fexpiring')

  await shopping.list({ page: 1, status: 'pending' })
  expect(lastConfig.method?.toLowerCase()).toBe('get')
  expect(lastConfig.url).toBe('/shopping-items')
  expect(lastConfig.params).toEqual({ page: 1, status: 'pending' })

  await shopping.create({ display_name: '盐', quantity: '1', unit: '袋' })
  expect(lastConfig.method?.toLowerCase()).toBe('post')
  expect(lastConfig.url).toBe('/shopping-items')

  await shopping.updateStatus('../x', 'purchased')
  expect(lastConfig.method?.toLowerCase()).toBe('patch')
  expect(lastConfig.url).toBe('/shopping-items/..%2Fx')

  await shopping.remove('../x')
  expect(lastConfig.method?.toLowerCase()).toBe('delete')
  expect(lastConfig.url).toBe('/shopping-items/..%2Fx')
  expect(lastConfig.params).toBeUndefined()

  await shopping.remove('../x', { hard: true })
  expect(lastConfig.method?.toLowerCase()).toBe('delete')
  expect(lastConfig.url).toBe('/shopping-items/..%2Fx')
  expect(lastConfig.params).toEqual({ hard: true })
})