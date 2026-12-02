import { expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import StatusTag from '@/components/StatusTag.vue'
import QuantityText from '@/components/QuantityText.vue'
import DecimalInput from '@/components/DecimalInput.vue'
import FourState from '@/components/FourState.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'

it('StatusTag 渲染文字非纯色', () => {
  const w = mount(StatusTag, { props: { status: 'expired' } })
  expect(w.text()).toContain('已过期')
  expect(w.classes()).toContain('pp-status--expired')
})

it('StatusTag 支持自定义 label', () => {
  const w = mount(StatusTag, { props: { status: 'expiring', label: '3 天后到期' } })
  expect(w.text()).toBe('3 天后到期')
})

it('QuantityText 数量单位同屏去尾零', () => {
  const w = mount(QuantityText, { props: { quantity: '1.500', unit: 'g' } })
  expect(w.text()).toBe('1.5g')
})

it('DecimalInput 发射字符串', async () => {
  const w = mount(DecimalInput, { props: { modelValue: '' } })
  await w.find('input').setValue('1.5')
  expect(w.emitted('update:modelValue')?.[0]).toEqual(['1.5'])
})

it('FourState loading 渲染骨架', () => {
  const w = mount(FourState, { props: { loading: true } })
  expect(w.findComponent({ name: 'ElSkeleton' }).exists()).toBe(true)
})

it('FourState error 渲染重试', async () => {
  const w = mount(FourState, {
    props: { loading: false, error: { code: 'NETWORK_ERROR', message: '网络异常', requestId: 'r', status: 0 } },
  })
  const btn = w.findAll('button').find((b) => b.text().includes('重试'))
  await btn!.trigger('click')
  expect(w.emitted('retry')).toHaveLength(1)
})

it('FourState empty 渲染空态；未传 #empty 不渲染 el-empty__bottom，传了则渲染插槽与 #error-actions', () => {
  const wDefault = mount(FourState, { props: { loading: false, empty: true } })
  expect(wDefault.findComponent({ name: 'ElEmpty' }).exists()).toBe(true)
  expect(wDefault.find('.el-empty__bottom').exists()).toBe(false)

  const wSlot = mount(FourState, {
    props: { loading: false, empty: true },
    slots: { empty: '<button class="custom-empty-btn">清空</button>' },
  })
  expect(wSlot.find('.el-empty__bottom').exists()).toBe(true)
  expect(wSlot.find('.custom-empty-btn').exists()).toBe(true)

  const wErr = mount(FourState, {
    props: { loading: false, error: { code: 'RESOURCE_NOT_FOUND', message: 'not found', requestId: '', status: 404 } },
    slots: { 'error-actions': '<button class="back-btn">返回</button>' },
  })
  expect(wErr.find('.back-btn').exists()).toBe(true)
})

it('ConfirmDialog loading 时禁用双按钮并阻止关闭/重复提交', async () => {
  const w = mount(ConfirmDialog, {
    props: { modelValue: true, title: '确认扣减', loading: true },
    slots: { default: '<p>牛奶 1盒</p>' },
  })
  await flushPromises()
  const btns = w.findAll('button')
  const cancel = btns.find((b) => b.text().includes('取消'))
  const confirm = btns.find((b) => b.text().includes('确认'))
  expect(cancel!.attributes('disabled')).toBeDefined()
  expect(confirm!.attributes('disabled')).toBeDefined()
  await cancel!.trigger('click')
  await confirm!.trigger('click')
  w.findComponent({ name: 'ElDialog' }).vm.$emit('update:modelValue', false)
  await flushPromises()
  expect(w.emitted('cancel')).toBeFalsy()
  expect(w.emitted('confirm')).toBeFalsy()
  expect(w.emitted('update:modelValue')).toBeFalsy()
})

it('ConfirmDialog 非 loading 时确认与取消正常派发', async () => {
  const w = mount(ConfirmDialog, {
    props: { modelValue: true, title: '确认扣减', loading: false },
    slots: { default: '<p>牛奶 1盒</p>' },
  })
  await flushPromises()
  const btns = w.findAll('button')
  const confirm = btns.find((b) => b.text().includes('确认'))
  const cancel = btns.find((b) => b.text().includes('取消'))
  await confirm!.trigger('click')
  expect(w.emitted('confirm')).toHaveLength(1)
  await cancel!.trigger('click')
  expect(w.emitted('cancel')).toHaveLength(1)
  expect(w.emitted('update:modelValue')?.[0]).toEqual([false])
})