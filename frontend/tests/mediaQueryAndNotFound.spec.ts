import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'

import NotFoundView from '@/views/NotFoundView.vue'
import { useMediaQuery } from '@/composables/useMediaQuery'

/**
 * 补齐前端最后两个零覆盖文件：`useMediaQuery` 与 `NotFoundView`。
 * 补完后 frontend/src 下的组件/组合式/工具/视图都有用例守着。
 */

beforeEach(() => {
  setActivePinia(createPinia())
})

// ---------------------------------------------------------------- useMediaQuery

interface FakeMql {
  matches: boolean
  listeners: ((e: MediaQueryListEvent) => void)[]
  addEventListener: ReturnType<typeof vi.fn>
  removeEventListener: ReturnType<typeof vi.fn>
}

function fakeMatchMedia(initial: boolean): { mql: FakeMql; restore: () => void } {
  const mql: FakeMql = {
    matches: initial,
    listeners: [],
    addEventListener: vi.fn((_t: string, h: (e: MediaQueryListEvent) => void) => {
      mql.listeners.push(h)
    }),
    removeEventListener: vi.fn(),
  }
  const original = window.matchMedia
  window.matchMedia = vi.fn().mockReturnValue(mql) as unknown as typeof window.matchMedia
  return {
    mql,
    restore: () => {
      window.matchMedia = original
    },
  }
}

function mountWithQuery(query: string) {
  let matched: ReturnType<typeof useMediaQuery> | null = null
  const Probe = defineComponent({
    setup() {
      matched = useMediaQuery(query)
      return () => h('div')
    },
  })
  const w = mount(Probe)
  return { w, matched: matched as unknown as ReturnType<typeof useMediaQuery> }
}

let restoreMatchMedia: (() => void) | null = null

afterEach(() => {
  restoreMatchMedia?.()
  restoreMatchMedia = null
})

it('useMediaQuery 初始值取自 matchMedia 的 matches', () => {
  const { mql, restore } = fakeMatchMedia(true)
  restoreMatchMedia = restore
  const { w, matched } = mountWithQuery('(max-width: 760px)')
  expect(matched.value).toBe(true)
  expect(mql.matches).toBe(true)
  w.unmount()
})

it('useMediaQuery 不匹配时为 false', () => {
  const { restore } = fakeMatchMedia(false)
  restoreMatchMedia = restore
  const { w, matched } = mountWithQuery('(max-width: 760px)')
  expect(matched.value).toBe(false)
  w.unmount()
})

it('useMediaQuery 随 change 事件更新', () => {
  const { mql, restore } = fakeMatchMedia(false)
  restoreMatchMedia = restore
  const { w, matched } = mountWithQuery('(max-width: 760px)')
  expect(matched.value).toBe(false)
  // 触发断点变化
  mql.matches = true
  for (const l of mql.listeners) {
    l({ matches: true } as MediaQueryListEvent)
  }
  expect(matched.value).toBe(true)
  w.unmount()
})

it('useMediaQuery 卸载时移除监听（不泄漏）', () => {
  const { mql, restore } = fakeMatchMedia(true)
  restoreMatchMedia = restore
  const { w } = mountWithQuery('(max-width: 760px)')
  expect(mql.addEventListener).toHaveBeenCalled()
  w.unmount()
  expect(mql.removeEventListener).toHaveBeenCalled()
})

it('useMediaQuery 没有 matchMedia 时降级为 false 而不是抛错', () => {
  const original = window.matchMedia
  // @ts-expect-error 故意移除以验证降级路径
  delete window.matchMedia
  const { w, matched } = mountWithQuery('(max-width: 760px)')
  expect(matched.value).toBe(false)
  w.unmount()
  window.matchMedia = original
})

// ---------------------------------------------------------------- NotFoundView

it('NotFoundView 说明页面不存在并提供返回首页', async () => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { render: () => null } },
      { path: '/:pathMatch(.*)*', name: 'not-found', component: NotFoundView },
    ],
  })
  router.push('/nope')
  await router.isReady()
  const w = mount(NotFoundView, { global: { plugins: [router] } })
  await flushPromises()
  expect(w.text()).toContain('页面不存在')
  const btn = w.findAll('button').find((b) => b.text().includes('返回首页'))
  expect(btn).toBeTruthy()
  await btn!.trigger('click')
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('home')
  w.unmount()
})
