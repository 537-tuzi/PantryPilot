import { expect, it } from 'vitest'
import type { AxiosAdapter } from 'axios'

import client from '@/api/client'
import * as auth from '@/api/auth'
import * as inventory from '@/api/inventory'
import * as users from '@/api/users'
import * as dashboard from '@/api/dashboard'
import * as mealPlans from '@/api/mealPlans'
import * as shopping from '@/api/shopping'

interface CapturedConfig {
  url?: string
  data?: string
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