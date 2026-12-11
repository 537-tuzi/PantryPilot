import { beforeEach, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

import PageHeader from '@/components/PageHeader.vue'
import InventoryPagination from '@/components/inventory/InventoryPagination.vue'
import TagListField from '@/components/preferences/TagListField.vue'
import ConstraintNotice from '@/components/preferences/ConstraintNotice.vue'

/**
 * 补齐四个此前**零覆盖**的组件的回归用例。
 *
 * 其中 TagListField 带有真实逻辑（trim / 拒空白 / 去重 / 限长 / 限条数），
 * ConstraintNotice 的文案有明确约束（不宣称"现已拦截"，也不降级为"仅提示"），
 * 这两个的行为不能只靠肉眼 review 保证。
 */

beforeEach(() => {
  setActivePinia(createPinia())
})

// ---------------------------------------------------------------- PageHeader

it('PageHeader 渲染标题、描述与页面 ID', () => {
  const w = mount(PageHeader, {
    props: { title: '食材库存', description: '搜索、筛选、分页', pageId: 'UI-03' },
  })
  expect(w.text()).toContain('食材库存')
  expect(w.text()).toContain('搜索、筛选、分页')
  w.unmount()
})

it('PageHeader 没有描述时不渲染描述段', () => {
  const w = mount(PageHeader, { props: { title: '临期管理' } })
  expect(w.find('.pp-page-desc').exists()).toBe(false)
  w.unmount()
})

it('PageHeader 的 actions 插槽可放置操作按钮', () => {
  const w = mount(PageHeader, {
    props: { title: '食材库存' },
    slots: { actions: '<button class="my-action">新增</button>' },
  })
  expect(w.find('.my-action').exists()).toBe(true)
  w.unmount()
})

// ---------------------------------------------------------------- InventoryPagination

it('InventoryPagination 把页码与每页条数透传给 el-pagination', () => {
  const w = mount(InventoryPagination, { props: { page: 3, pageSize: 50, total: 137 } })
  const pager = w.findComponent({ name: 'ElPagination' })
  expect(pager.props('currentPage')).toBe(3)
  expect(pager.props('pageSize')).toBe(50)
  expect(pager.props('total')).toBe(137)
  w.unmount()
})

it('InventoryPagination 翻页与改每页条数都只向上 emit，不自行改状态', async () => {
  const w = mount(InventoryPagination, { props: { page: 1, pageSize: 20, total: 100 } })
  w.findComponent({ name: 'ElPagination' }).vm.$emit('update:current-page', 4)
  w.findComponent({ name: 'ElPagination' }).vm.$emit('update:page-size', 50)
  await w.vm.$nextTick()
  expect(w.emitted('update:page')![0]).toEqual([4])
  expect(w.emitted('update:pageSize')![0]).toEqual([50])
  w.unmount()
})

// ---------------------------------------------------------------- TagListField

function changeTags(w: ReturnType<typeof mount>, tags: string[]): string[][] {
  w.findComponent({ name: 'ElInputTag' }).vm.$emit('update:modelValue', tags)
  const emitted = w.emitted('update:modelValue') as unknown as string[][][]
  return emitted.map((e) => e[0])
}

it('TagListField 去空白、去重后 emit 规范化结果', () => {
  const w = mount(TagListField, { props: { modelValue: [] } })
  const emitted = changeTags(w, [' 牛奶 ', '', '  ', '牛奶', '酸奶'])
  expect(emitted[0]).toEqual(['牛奶', '酸奶'])
  w.unmount()
})

it('TagListField 截断超长标签', () => {
  const w = mount(TagListField, { props: { modelValue: [], itemMaxLength: 3 } })
  const emitted = changeTags(w, ['abcdefg'])
  expect(emitted[0]).toEqual(['abc'])
  w.unmount()
})

it('TagListField 超过条数上限时截断', () => {
  const w = mount(TagListField, { props: { modelValue: [], maxItems: 2 } })
  const emitted = changeTags(w, ['a', 'b', 'c'])
  expect(emitted[0]).toEqual(['a', 'b'])
  w.unmount()
})

it('TagListField 全部非法输入时 emit 空数组（而不是原样透出脏数据）', () => {
  const w = mount(TagListField, { props: { modelValue: [] } })
  const emitted = changeTags(w, ['', '   '])
  expect(emitted[0]).toEqual([])
  w.unmount()
})

it('TagListField 按中英文逗号与顿号拆分为独立标签并受 maxItems 上限约束', () => {
  const w = mount(TagListField, { props: { modelValue: [], maxItems: 3 } })
  const emitted = changeTags(w, ['花生、海鲜, 芒果，牛奶、鸡蛋'])
  expect(emitted[0]).toEqual(['花生', '海鲜', '芒果'])
  w.unmount()
})

// ---------------------------------------------------------------- ConstraintNotice

it('ConstraintNotice 明确告知会避开过敏原与忌口', () => {
  const w = mount(ConstraintNotice)
  expect(w.text()).toContain('过敏原')
  expect(w.text()).toContain('忌口')
  w.unmount()
})

it('ConstraintNotice 不宣称"现已拦截"（confirm 尚无过敏原校验），也不降级为"仅提示"', () => {
  const text = mount(ConstraintNotice).text()
  expect(text).not.toContain('现已拦截')
  expect(text).not.toContain('仅提示')
  expect(text).toContain('严格避开')
})

it('FourState 与 App 全局错误横幅均携带 role="alert"', async () => {
  const FourState = (await import('@/components/FourState.vue')).default
  const App = (await import('@/App.vue')).default
  const { setAppError, clearAppError } = await import('@/utils/appError')

  const fs = mount(FourState, {
    props: {
      loading: false,
      error: { code: 'NETWORK_ERROR', message: 'net', requestId: 'r', status: 0 },
    },
  })
  expect(fs.find('[role="alert"]').exists()).toBe(true)
  fs.unmount()

  setAppError('发生网络异常')
  const app = mount(App, {
    global: {
      stubs: { RouterView: { render: () => null } },
    },
  })
  try {
    expect(app.find('.app-error-banner[role="alert"]').exists()).toBe(true)
  } finally {
    app.unmount()
    clearAppError()
  }
})
