import { beforeEach, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

// 计划详情页会读用户偏好做过敏原兜底扫描；不 mock 会真的发网络请求。
vi.mock('@/api/preferences', () => ({
  getPreferences: vi.fn().mockRejectedValue({
    code: 'RESOURCE_NOT_FOUND',
    message: 'not found',
    requestId: '',
    status: 404,
  }),
}))

import AiPrivacyNotice from '@/components/AiPrivacyNotice.vue'
import { AI_ENABLED_STORAGE_KEY, isAiEnabled, useAiSettingsStore } from '@/stores/aiSettings'
import AiEntryView from '@/views/AiEntryView.vue'
import PlannerView from '@/views/PlannerView.vue'
import PlanResultView from '@/views/PlanResultView.vue'

beforeEach(() => {
  localStorage.clear()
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

it('跨标签页关闭 AI 时通过 storage 事件与 isAiEnabled 双检立即同步拦截', () => {
  const store = useAiSettingsStore()
  expect(isAiEnabled()).toBe(true)

  // 1) storage 事件关闭与重开同步到活动 store
  window.dispatchEvent(new StorageEvent('storage', { key: AI_ENABLED_STORAGE_KEY, oldValue: 'true', newValue: 'false' }))
  expect(store.aiEnabled).toBe(false)
  window.dispatchEvent(new StorageEvent('storage', { key: AI_ENABLED_STORAGE_KEY, oldValue: 'false', newValue: 'true' }))
  expect(store.aiEnabled).toBe(true)

  // 2) 即使 storage 事件尚未送达，isAiEnabled() 读到 localStorage='false' 也会立即硬拦截并同步 store
  localStorage.setItem(AI_ENABLED_STORAGE_KEY, 'false')
  expect(isAiEnabled()).toBe(false)
  expect(store.aiEnabled).toBe(false)
})

it('QuotaExceededError 时 setAiEnabled(true) 通过 removeItem 与 storageWriteFailedValue 解除陈旧 false 阻塞', async () => {
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  localStorage.setItem(AI_ENABLED_STORAGE_KEY, 'false')
  const store = useAiSettingsStore()
  expect(isAiEnabled()).toBe(false)

  // 场景 A：setItem 抛 QuotaExceededError 时通过 removeItem 清除陈旧 'false'
  const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('QuotaExceededError')
  })
  try {
    store.setAiEnabled(true)
    expect(store.aiEnabled).toBe(true)
    expect(localStorage.getItem(AI_ENABLED_STORAGE_KEY)).toBeNull()
    expect(isAiEnabled()).toBe(true)
  } finally {
    setSpy.mockRestore()
  }

  // 场景 B：即使 removeItem 也失败（localStorage 仍残余 'false'），storageWriteFailedValue 仍解除阻塞
  store.setAiEnabled(false)
  localStorage.setItem(AI_ENABLED_STORAGE_KEY, 'false')
  const setSpy2 = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('QuotaExceededError')
  })
  const removeSpy2 = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
    throw new DOMException('SecurityError')
  })
  try {
    store.setAiEnabled(true)
    expect(store.aiEnabled).toBe(true)
    expect(store.storageWriteFailed).toBe(true)
    expect(isAiEnabled()).toBe(true)

    // 场景 C：在上一实例仍处于 storageWriteFailed=true 时，新建 Pinia 实例不继承该失败态
    setActivePinia(createPinia())
    const freshStore = useAiSettingsStore()
    expect(freshStore.storageWriteFailed).toBe(false)
    expect(isAiEnabled()).toBe(false)
  } finally {
    setSpy2.mockRestore()
    removeSpy2.mockRestore()
    store.setAiEnabled(false)
    localStorage.removeItem(AI_ENABLED_STORAGE_KEY)
  }
})

it('AiEntryView 解析在途期间关闭 AI 开关时，延迟返回的草稿会被丢弃且不写入卡片', async () => {
  const { nextTick } = await import('vue')
  const { createPinia, setActivePinia } = await import('pinia')
  const { mount, flushPromises } = await import('@vue/test-utils')
  const ElementPlus = (await import('element-plus')).default
  const { default: client } = await import('@/api/client')
  const { default: AiEntryView } = await import('@/views/AiEntryView.vue')

  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useAiSettingsStore()
  store.setAiEnabled(true)

  const origAdapter = client.defaults.adapter
  let resolveDrafts!: (data: unknown) => void
  client.defaults.adapter = (config) =>
    new Promise((resolve) => {
      resolveDrafts = (data) =>
        resolve({ data, status: 200, statusText: 'OK', headers: {}, config })
    })

  const w = mount(AiEntryView, {
    global: { plugins: [ElementPlus, pinia] },
  })
  try {
    await w.find('textarea').setValue('两个西红柿和一盒牛奶')
    const parseBtn = w.findAll('button').find((b) => b.text().trim() === '智能识别')
    expect(parseBtn).toBeDefined()
    await parseBtn!.trigger('click')
    expect(resolveDrafts).toBeTypeOf('function')

    // 解析在途期间关闭 AI 开关
    store.setAiEnabled(false)
    await nextTick()
    expect(w.text()).toContain('AI 智能助手已关闭')

    // 迟到的 AI 响应到达
    resolveDrafts({
      drafts: [
        {
          name: '延迟西红柿',
          quantity: 2,
          unit: '个',
          purchase_date: null,
          expiry_date: null,
          storage_location: '常温',
          uncertainties: [],
          confidence: 0.9,
        },
      ],
      requires_confirmation: true,
      provider: 'qwen',
      prompt_version: null,
      warnings: [],
    })
    await flushPromises()

    // 重新开启 AI 后检查卡片仍为空（未被迟到响应写入）
    store.setAiEnabled(true)
    await nextTick()
    expect(w.text()).not.toContain('延迟西红柿')
  } finally {
    w.unmount()
    client.defaults.adapter = origAdapter
    store.setAiEnabled(false)
    localStorage.removeItem(AI_ENABLED_STORAGE_KEY)
  }
})
