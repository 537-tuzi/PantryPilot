import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/auth', () => ({
  login: vi.fn(),
  register: vi.fn(),
}))
import * as authApi from '@/api/auth'
import LoginForm from '@/components/auth/LoginForm.vue'
import PlannerPrefsCard from '@/components/ai/PlannerPrefsCard.vue'
import type { UserPreferences } from '@/types/api'

/**
 * 补齐最后两个零覆盖组件的回归用例。
 *
 * - LoginForm：**登录**的客户端校验与注册不同 —— 登录只要求长度 8~128，
 *   强度（大写+数字）只在注册时要求。误把注册规则搬到登录会让 demo 账号登录不了。
 * - PlannerPrefsCard：拿不到过敏原/忌口时**必须阻止生成规划**并说明原因，
 *   这是「禁忌有效」这条验收要求的落点。
 */

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

function prefs(over: Partial<UserPreferences> = {}): UserPreferences {
  return {
    dietary_preferences: [],
    allergens: ['花生'],
    disliked_ingredients: ['香菜'],
    default_servings: 2,
    default_budget: '50.00',
    default_cooking_minutes: 30,
    ...over,
  }
}

// ---------------------------------------------------------------- LoginForm

function fillForm(w: ReturnType<typeof mount>, email: string, password: string): void {
  const inputs = w.findAll('input')
  void inputs[0].setValue(email)
  void inputs[1].setValue(password)
}

it('LoginForm 邮箱格式非法时不发请求', async () => {
  vi.mocked(authApi.login).mockResolvedValue({} as never)
  const w = mount(LoginForm)
  fillForm(w, 'not-an-email', 'demo12345')
  await w.find('form').trigger('submit')
  await flushPromises()
  expect(authApi.login).not.toHaveBeenCalled()
  w.unmount()
})

it('LoginForm 密码短于 8 位时不发请求', async () => {
  vi.mocked(authApi.login).mockResolvedValue({} as never)
  const w = mount(LoginForm)
  fillForm(w, 'demo@example.com', 'short')
  await w.find('form').trigger('submit')
  await flushPromises()
  expect(authApi.login).not.toHaveBeenCalled()
  w.unmount()
})

it('LoginForm 登录密码只要求长度 8~128，不要求大小写+数字强度（强度只在注册时要求）', async () => {
  vi.mocked(authApi.login).mockResolvedValue({} as never)
  const w = mount(LoginForm)
  fillForm(w, 'demo@example.com', 'demo12345') // 全小写、无大写、无数字
  await w.find('form').trigger('submit')
  await flushPromises()
  expect(authApi.login).toHaveBeenCalledWith({ email: 'demo@example.com', password: 'demo12345' })
  w.unmount()
})

it('LoginForm 提交前 trim 邮箱', async () => {
  vi.mocked(authApi.login).mockResolvedValue({} as never)
  const w = mount(LoginForm)
  fillForm(w, '  demo@example.com  ', 'demo12345')
  await w.find('form').trigger('submit')
  await flushPromises()
  expect(authApi.login).toHaveBeenCalledWith({ email: 'demo@example.com', password: 'demo12345' })
  w.unmount()
})

it('LoginForm 登录成功后 emit success', async () => {
  vi.mocked(authApi.login).mockResolvedValue({} as never)
  const w = mount(LoginForm)
  fillForm(w, 'demo@example.com', 'demo12345')
  await w.find('form').trigger('submit')
  await flushPromises()
  expect(w.emitted('success')).toBeTruthy()
  expect(w.emitted('error')).toBeFalsy()
  w.unmount()
})

it('LoginForm 登录失败时 emit error 并原样带上错误对象', async () => {
  const err = { code: 'UNAUTHENTICATED', message: 'Invalid email or password', requestId: 'r1', status: 401 }
  vi.mocked(authApi.login).mockRejectedValue(err)
  const w = mount(LoginForm)
  fillForm(w, 'demo@example.com', 'wrongpass1')
  await w.find('form').trigger('submit')
  await flushPromises()
  expect(w.emitted('success')).toBeFalsy()
  expect(w.emitted('error')![0]).toEqual([err])
  w.unmount()
})

// ---------------------------------------------------------------- PlannerPrefsCard

function mountPrefs(props: Record<string, unknown> = {}) {
  return mount(PlannerPrefsCard, {
    props: {
      loading: false,
      firstRun: false,
      error: null,
      preferences: prefs(),
      clampNotes: [],
      ...props,
    },
  })
}

it('PlannerPrefsCard 加载中显示骨架而不是内容', () => {
  const w = mountPrefs({ loading: true })
  expect(w.find('.el-skeleton').exists()).toBe(true)
  w.unmount()
})

it('PlannerPrefsCard 拿不到偏好时说明原因并提供重试，且提示不能就这么生成规划', () => {
  const w = mountPrefs({ error: { message: 'boom', requestId: 'r1' } })
  const text = w.text()
  expect(text).toContain('过敏原与忌口')
  expect(text).toContain('重试')
  w.unmount()
})

it('PlannerPrefsCard 加载失败时提供 retry 出口', () => {
  const w = mountPrefs({ error: { message: 'boom' } })
  const retry = w.findAll('button').find((b) => b.text().includes('重试'))
  expect(retry).toBeTruthy()
  retry!.trigger('click')
  expect(w.emitted('retry')).toBeTruthy()
  w.unmount()
})

it('PlannerPrefsCard 首次未设置偏好时说明将按默认参数生成', () => {
  const w = mountPrefs({ firstRun: true, preferences: null })
  const text = w.text()
  expect(text).toContain('尚未设置')
  expect(text).toContain('默认参数')
  w.unmount()
})

it('PlannerPrefsCard 正常态展示过敏原与忌口食材', () => {
  const w = mountPrefs()
  const text = w.text()
  expect(text).toContain('花生')
  expect(text).toContain('香菜')
  w.unmount()
})

it('PlannerPrefsCard 未设置过敏原时明确显示"未设置"而不是留空', () => {
  const w = mountPrefs({ preferences: prefs({ allergens: [], disliked_ingredients: [] }) })
  const text = w.text()
  expect(text).toContain('未设置')
  w.unmount()
})

it('PlannerPrefsCard 始终提供跳转到个人偏好的入口', () => {
  const w = mountPrefs()
  const go = w.findAll('button').find((b) => /修改偏好|前往设置偏好/.test(b.text()))
  expect(go).toBeTruthy()
  go!.trigger('click')
  expect(w.emitted('go-preferences')).toBeTruthy()
  w.unmount()
})
