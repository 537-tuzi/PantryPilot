import { beforeEach, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

import AiPrivacyNotice from '@/components/AiPrivacyNotice.vue'
import AiEntryView from '@/views/AiEntryView.vue'
import PlannerView from '@/views/PlannerView.vue'
import PlanResultView from '@/views/PlanResultView.vue'

beforeEach(() => {
  setActivePinia(createPinia())
})

it('隐私说明明确写出使用云端智能服务', () => {
  const w = mount(AiPrivacyNotice)
  const text = w.text()
  expect(text).toContain('云端')
})

it('隐私说明列出发送范围且不发送账号密码等隐私信息', () => {
  const text = mount(AiPrivacyNotice).text()
  expect(text).toContain('食材信息')
  expect(text).toContain('不会发送账号密码')
  expect(text).not.toContain('数据库连接串')
  expect(text).not.toContain('《AI 技术设计与评测方案》')
})

it('隐私说明声明 AI 只产出建议草稿、需用户确认', () => {
  expect(mount(AiPrivacyNotice).text()).toContain('确认')
})

it('隐私说明不得出现"数据不出户"这类不实宣称（R-08）', () => {
  const text = mount(AiPrivacyNotice).text()
  expect(text).not.toContain('数据不出户')
  expect(text).not.toContain('不出户')
  expect(text).not.toContain('本地处理')
  expect(text).not.toContain('离线运行')
})

it('三个 AI 相关页面都展示隐私说明', () => {
  for (const view of [AiEntryView, PlannerView, PlanResultView]) {
    const w = mount(view)
    expect(w.findComponent({ name: 'AiPrivacyNotice' }).exists()).toBe(true)
  }
})
