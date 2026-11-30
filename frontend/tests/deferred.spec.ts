import { expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'

vi.mock('@/api/inventory', () => ({ expiring: vi.fn(), list: vi.fn(), get: vi.fn() }))
import * as api from '@/api/inventory'
import PlannerView from '@/views/PlannerView.vue'

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: { render: () => null } },
    ],
  })
}

it('剩余 AI 规划桩页渲染 Sprint 2 未开放且不调任何 API', async () => {
  const router = makeRouter()
  router.push('/')
  await router.isReady()
  const w = mount(PlannerView, { global: { plugins: [router] } })
  expect(w.text()).toContain('Sprint 2')
  expect(api.expiring).not.toHaveBeenCalled()
  expect(api.list).not.toHaveBeenCalled()
  expect(api.get).not.toHaveBeenCalled()
})