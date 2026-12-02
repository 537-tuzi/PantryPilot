import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/inventory', () => ({
  list: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  expiring: vi.fn(),
}))
import { COUNT_UNITS, MASS_UNITS, UNIT_PRESETS, VOLUME_UNITS, isKnownUnit } from '@/constants/units'
import IngredientFormView from '@/views/IngredientFormView.vue'

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

// ---------------------------------------------------------------- 常量

it('单位预设覆盖质量、体积、计数三类', () => {
  expect(MASS_UNITS.length).toBeGreaterThan(0)
  expect(VOLUME_UNITS.length).toBeGreaterThan(0)
  expect(COUNT_UNITS.length).toBeGreaterThan(0)
  expect(UNIT_PRESETS.length).toBe(MASS_UNITS.length + VOLUME_UNITS.length + COUNT_UNITS.length)
})

it('预设里没有重复项', () => {
  expect(new Set(UNIT_PRESETS).size).toBe(UNIT_PRESETS.length)
})

it('预设里没有空串', () => {
  expect(UNIT_PRESETS.every((u) => u.trim().length > 0)).toBe(true)
})

it('isKnownUnit 认得常见单位', () => {
  expect(isKnownUnit('g')).toBe(true)
  expect(isKnownUnit('克')).toBe(true)
  expect(isKnownUnit('个')).toBe(true)
  expect(isKnownUnit('  盒 ')).toBe(true)
  expect(isKnownUnit('KG')).toBe(true)
})

it('isKnownUnit 不认得的单位返回 false（自由输入仍然允许）', () => {
  expect(isKnownUnit('斤')).toBe(true)
  expect(isKnownUnit('某种未收录单位')).toBe(false)
  expect(isKnownUnit('')).toBe(false)
})

// ---------------------------------------------------------------- 表单里的单位预设

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/inventory/new', name: 'ingredient-form', component: IngredientFormView },
      { path: '/inventory', name: 'inventory', component: { render: () => null } },
    ],
  })
}

it('新增时可点选常用单位预设，点一下就填进单位输入框', async () => {
  const router = makeRouter()
  router.push({ name: 'ingredient-form' })
  await router.isReady()
  const w = mount(IngredientFormView, { global: { plugins: [router] } })
  await flushPromises()
  const presets = w.findAll('.unit-preset')
  expect(presets.length).toBe(UNIT_PRESETS.length)
  await presets.find((p) => p.text() === '克')!.trigger('click')
  await flushPromises()
  expect((w.find('input[maxlength="32"]').element as HTMLInputElement).value).toBe('克')
  w.unmount()
})
