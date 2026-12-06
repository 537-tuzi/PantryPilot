import { beforeEach, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'

import { sanitizeRedirect, setupGuards } from '@/router/guards'
import { useAuthStore } from '@/stores/auth'
import { appError, clearAppError, setAppError } from '@/utils/appError'

const Stub = { render: () => null }

function makeRouter() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/login', name: 'login', component: Stub },
      { path: '/', name: 'home', component: Stub },
      { path: '/inventory', name: 'inventory', component: Stub },
    ],
  })
  setupGuards(router)
  return router
}

beforeEach(() => {
  setActivePinia(createPinia())
  clearAppError()
  localStorage.clear()
})

it('无 token 访问 /inventory 重定向 login 带 redirect', async () => {
  const router = makeRouter()
  await router.push('/inventory')
  expect(router.currentRoute.value.name).toBe('login')
  expect(router.currentRoute.value.query.redirect).toBe('/inventory')
})

it('已登录访问 /login 重定向 home', async () => {
  const router = makeRouter()
  useAuthStore().setToken('t')
  await router.push('/login')
  expect(router.currentRoute.value.name).toBe('home')
})

it('已登录访问受保护页放行', async () => {
  const router = makeRouter()
  useAuthStore().setToken('t')
  await router.push('/inventory')
  expect(router.currentRoute.value.name).toBe('inventory')
})

it('sanitizeRedirect 拒绝 //、反斜杠、控制字符、绝对 URL 与大小写 /login', () => {
  expect(sanitizeRedirect('//evil.com')).toBe('/')
  expect(sanitizeRedirect('/\\evil.com')).toBe('/')
  expect(sanitizeRedirect('/\t/evil.com')).toBe('/')
  expect(sanitizeRedirect('https://evil.com')).toBe('/')
  expect(sanitizeRedirect('/login')).toBe('/')
  expect(sanitizeRedirect('/Login?next=1')).toBe('/')
  expect(sanitizeRedirect('/inventory')).toBe('/inventory')
  expect(sanitizeRedirect(undefined)).toBe('/')
})

it('router.afterEach 清理全局错误横幅，router.onError 写入净化后的中文提示', async () => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/login', name: 'login', component: Stub },
      { path: '/', name: 'home', component: Stub },
      {
        path: '/broken',
        name: 'broken',
        component: () => Promise.reject(new Error('Failed to fetch dynamically imported module: /assets/x.js')),
      },
    ],
  })
  setupGuards(router)
  useAuthStore().setToken('t')

  setAppError({ message: '渲染异常' })
  await router.push('/')
  expect(appError.value).toBeNull()

  await expect(router.push('/broken')).rejects.toThrow()
  expect(appError.value?.message).toBe('页面资源加载失败，请检查网络后刷新重试')
})