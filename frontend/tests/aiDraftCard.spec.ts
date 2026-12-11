import { nextTick } from 'vue'
import { beforeEach, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

import AiDraftCard from '@/components/ai/AiDraftCard.vue'
import type { EditableDraftCard } from '@/components/ai/AiDraftCard.vue'

/**
 * AiDraftCard 是「AI 只给建议、必须用户确认才生效」这条项目铁律的落点：
 * 草稿的每个字段都可改、可删、不确定项要显式告知、入库后才锁定。
 *
 * 本组件此前**没有任何测试覆盖**，是前端最后一个无守卫的组件。
 */

function card(over: Partial<EditableDraftCard> = {}): EditableDraftCard {
  return {
    localId: 'lc-1',
    display_name: '牛奶',
    quantity: '2.000',
    unit: '盒',
    purchase_date: '2026-12-02',
    expiry_date: '2026-12-10',
    storage_location: '冷藏',
    uncertainties: [],
    in_catalog: true,
    status: 'draft',
    validationError: '',
    saveError: null,
    ...over,
  }
}

function mountCard(over: Partial<EditableDraftCard> = {}, props: Record<string, unknown> = {}) {
  return mount(AiDraftCard, { props: { card: card(over), index: 0, ...props } })
}

beforeEach(() => {
  setActivePinia(createPinia())
})

it('渲染草稿的各个字段', () => {
  const w = mountCard()
  const labels = w.findAll('.field-label').map((l) => l.text())
  expect(labels).toContain('名称 *')
  expect(labels).toContain('数量 *')
  expect(labels).toContain('单位 *')
  // 输入框的 value 不在 innerText 里，要读 DOM
  expect((w.findAll('.field input')[0].element as HTMLInputElement).value).toBe('牛奶')
  w.unmount()
})

it('AI 给出的不确定项要显式展示（不能悄悄吞掉）', () => {
  const w = mountCard({ uncertainties: ['保质期未提及，按常见冷藏 7 天估算'] })
  expect(w.find('.uncertainty-list').exists()).toBe(true)
  expect(w.text()).toContain('保质期未提及')
  w.unmount()
})

it('已入库的卡片不再展示不确定项', () => {
  const w = mountCard({ uncertainties: ['某项不确定'], status: 'saved' })
  expect(w.find('.uncertainty-list').exists()).toBe(false)
  expect(w.find('.badge--saved').exists()).toBe(true)
  w.unmount()
})

it('待确认的卡片显示「待确认」标记', () => {
  const w = mountCard({ status: 'draft' })
  expect(w.find('.badge--draft').exists()).toBe(true)
  expect(w.find('.badge--saved').exists()).toBe(false)
  w.unmount()
})

it('编辑字段时把 localId 与改动一起 emit 出去', async () => {
  const w = mountCard()
  const nameInput = w.findAll('.field input')[0]
  await nameInput.setValue('酸奶')
  const emitted = w.emitted('update')
  expect(emitted).toBeTruthy()
  expect(emitted![0]).toEqual(['lc-1', { display_name: '酸奶' }])
  w.unmount()
})

it('确认入库 / 删除都带上 localId', async () => {
  const w = mountCard()
  const buttons = w.findAll('button')
  const save = buttons.find((b) => b.text().includes('确认入库'))!
  await save.trigger('click')
  expect(w.emitted('save')![0]).toEqual(['lc-1'])

  const remove = buttons.find((b) => b.text().includes('移除'))!
  await remove.trigger('click')
  expect(w.emitted('remove')![0]).toEqual(['lc-1'])
  w.unmount()
})

it('入库失败时按钮文案变为「重试入库」', () => {
  const w = mountCard({ status: 'failed' })
  expect(w.text()).toContain('重试入库')
  w.unmount()
})

it('已入库后操作区隐藏、字段锁定', () => {
  const w = mountCard({ status: 'saved' })
  expect(w.find('.draft-actions').exists()).toBe(false)
  for (const input of w.findAll('.field input')) {
    expect((input.element as HTMLInputElement).disabled).toBe(true)
  }
  w.unmount()
})

it('保存中或父级 busy 时字段锁定', () => {
  // saving 是卡片自身的状态，busy 是父级属性 —— 两条路径都要锁
  const cases: [Partial<EditableDraftCard>, Record<string, unknown>][] = [
    [{ status: 'saving' }, {}],
    [{}, { busy: true }],
  ]
  for (const [over, props] of cases) {
    const w = mountCard(over, props)
    for (const input of w.findAll('.field input')) {
      expect((input.element as HTMLInputElement).disabled).toBe(true)
    }
    w.unmount()
  }
})

it('校验错误与入库失败原因都要显示给用户', () => {
  const w = mountCard({
    validationError: '数量需大于 0',
    saveError: { message: '库存不足，无法扣减', requestId: 'req-9' },
  })
  const alerts = w.findAll('.draft-alert')
  expect(alerts.length).toBeGreaterThanOrEqual(2)
  expect(w.text()).toContain('数量需大于 0')
  expect(w.text()).toContain('库存不足，无法扣减')
  w.unmount()
})

it('没填到期日时给出提示（不静默留空）', () => {
  const w = mountCard({ expiry_date: '' })
  expect(w.find('.field-hint').exists()).toBe(true)
  w.unmount()
})

it('6 个表单 label[for] 与对应 input[id] 精确绑定，且多卡 ID 互不冲突', async () => {
  const w1 = mountCard({ localId: 'lc-1' })
  const w2 = mountCard({ localId: 'lc-2' })
  await nextTick()
  const checkBindings = (w: ReturnType<typeof mountCard>): string[] => {
    const fields = w.findAll('.field')
    expect(fields).toHaveLength(6)
    return fields.map((f) => {
      const labelFor = f.find('label.field-label').attributes('for')
      const inputId = f.find('input').attributes('id')
      expect(labelFor).toBeTruthy()
      expect(inputId).toBe(labelFor)
      return inputId!
    })
  }
  const ids1 = checkBindings(w1)
  const ids2 = checkBindings(w2)
  expect(new Set([...ids1, ...ids2]).size).toBe(12)
  w1.unmount()
  w2.unmount()
})
