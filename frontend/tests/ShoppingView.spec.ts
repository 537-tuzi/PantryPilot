import { nextTick } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ElMessage, ElMessageBox, ElPagination } from 'element-plus'

vi.mock('@/api/shopping', () => ({
  list: vi.fn(),
  create: vi.fn(),
  updateStatus: vi.fn(),
  remove: vi.fn(),
}))

import * as shopApi from '@/api/shopping'
import ShoppingAddForm from '@/components/shopping/ShoppingAddForm.vue'
import ShoppingItemRow from '@/components/shopping/ShoppingItemRow.vue'
import type { ShoppingItem } from '@/types/api'
import ShoppingView from '@/views/ShoppingView.vue'

function makeItem(over: Partial<ShoppingItem> = {}): ShoppingItem {
  return {
    id: 's-1',
    display_name: '番茄',
    ingredient_id: null,
    quantity: '500.000',
    unit: 'g',
    status: 'pending',
    source_meal_plan_id: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    ...over,
  }
}

describe('ShoppingItemRow & ShoppingView 状态机与软删除契约', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('pending 勾选触发 PATCH purchased，purchased 态复选框禁用且不可回退为 pending', async () => {
    const pendingItem = makeItem({ id: 's-1', status: 'pending' })
    const purchasedItem = makeItem({ id: 's-1', status: 'purchased' })
    vi.mocked(shopApi.list).mockResolvedValue({
      items: [pendingItem],
      total: 1,
      page: 1,
      page_size: 20,
    })
    vi.mocked(shopApi.updateStatus).mockResolvedValueOnce(purchasedItem)

    const w = mount(ShoppingView)
    await flushPromises()

    const checkbox = w.find('input[type="checkbox"]')
    expect((checkbox.element as HTMLInputElement).disabled).toBe(false)
    expect(w.find('.el-checkbox').attributes('aria-label')).toBeUndefined()
    expect(w.find('.el-checkbox .sr-only').text()).toBe('将 番茄 标记为已购')

    await checkbox.setValue(true)
    await flushPromises()

    expect(shopApi.updateStatus).toHaveBeenCalledTimes(1)
    expect(shopApi.updateStatus).toHaveBeenCalledWith('s-1', 'purchased')
    expect(ElMessage.success).toHaveBeenCalledWith('已标记为已购')

    const updatedCheckbox = w.find('input[type="checkbox"]')
    expect((updatedCheckbox.element as HTMLInputElement).checked).toBe(true)
    expect((updatedCheckbox.element as HTMLInputElement).disabled).toBe(true)
    expect(w.find('.el-checkbox').attributes('title')).toBe('已购条目不可撤销为待购')
    expect(w.find('.el-checkbox .sr-only').text()).toBe('番茄（已购）')

    await updatedCheckbox.setValue(false)
    w.findComponent({ name: 'ElCheckbox' }).vm.$emit('change', true)
    await flushPromises()
    expect(shopApi.updateStatus).toHaveBeenCalledTimes(1)
  })

  it('cancelled 条目禁用复选框、提供只读无障碍标签并渲染永久删除按钮', async () => {
    const cancelledItem = makeItem({ id: 's-c', status: 'cancelled' })
    const row = mount(ShoppingItemRow, { props: { item: cancelledItem } })

    const checkbox = row.find('input[type="checkbox"]')
    expect((checkbox.element as HTMLInputElement).disabled).toBe(true)
    expect(row.find('.el-checkbox').attributes('aria-label')).toBeUndefined()
    expect(row.find('.el-checkbox').attributes('title')).toBe('已取消条目不可修改状态')
    expect(row.find('.el-checkbox .sr-only').text()).toBe('番茄（已取消）')

    const btnTexts = row.findAll('button').map((b) => b.text().trim())
    expect(btnTexts).not.toContain('恢复')
    expect(btnTexts).not.toContain('取消')
    expect(btnTexts).toContain('永久删除')
    expect(row.find('.shop-actions--empty').exists()).toBe(false)

    // 即使通过子组件直接发射 change(true) 或 change(false)，disabled 守卫仍阻止发出 mark-purchased
    row.findComponent({ name: 'ElCheckbox' }).vm.$emit('change', true)
    row.findComponent({ name: 'ElCheckbox' }).vm.$emit('change', false)
    expect(row.emitted('mark-purchased')).toBeUndefined()

    const delBtn = row.findAll('button').find((b) => b.text().trim() === '永久删除')!
    await delBtn.trigger('click')
    expect(row.emitted('permanent-delete')).toEqual([[cancelledItem]])

    await row.setProps({ pending: true })
    expect(delBtn.attributes('disabled')).toBeDefined()
  })

  it('pending 与 purchased 均允许二次确认后软取消，取消弹窗时零请求并恢复可用', async () => {
    const pendingItem = makeItem({ id: 's-1', display_name: '番茄', status: 'pending' })
    const purchasedItem = makeItem({ id: 's-2', display_name: '牛奶', status: 'purchased' })
    vi.mocked(shopApi.list)
      .mockResolvedValueOnce({
        items: [pendingItem, purchasedItem],
        total: 2,
        page: 1,
        page_size: 20,
      })
      .mockResolvedValue({
        items: [
          { ...pendingItem, status: 'cancelled' },
          { ...purchasedItem, status: 'cancelled' },
        ],
        total: 2,
        page: 1,
        page_size: 20,
      })
    vi.mocked(shopApi.remove).mockResolvedValue(undefined)

    const w = mount(ShoppingView)
    await flushPromises()

    // 1) 弹窗点击取消：不发 DELETE，行按钮恢复可用
    vi.mocked(ElMessageBox.confirm).mockRejectedValueOnce('cancel')
    const cancelBtns = w.findAll('button').filter((b) => b.text().trim() === '取消')
    expect(cancelBtns).toHaveLength(2)
    await cancelBtns[0].trigger('click')
    await flushPromises()
    expect(shopApi.remove).not.toHaveBeenCalled()
    expect(cancelBtns[0].attributes('disabled')).toBeUndefined()

    // 2) purchased 条目确认取消：调用 DELETE 并提示已取消
    await cancelBtns[1].trigger('click')
    await flushPromises()
    expect(shopApi.remove).toHaveBeenCalledWith('s-2')
    expect(ElMessage.success).toHaveBeenCalledWith('已取消')
  })

  it('待购筛选页签标记已购或取消会移出列表，尾页清空自动回退到上一页', async () => {
    const p1Items = Array.from({ length: 20 }, (_, i) =>
      makeItem({ id: `p1-${i}`, display_name: `食材${i}`, status: 'pending' }),
    )
    const p2Purchase = makeItem({ id: 'p2-last', display_name: '最后一项待购', status: 'pending' })
    const p2Cancel = makeItem({ id: 'p2-cancel', display_name: '最后一项取消', status: 'pending' })
    vi.mocked(shopApi.list)
      // 初次全部列表
      .mockResolvedValueOnce({ items: p1Items, total: 21, page: 1, page_size: 20 })
      // 切到待购第 1 页
      .mockResolvedValueOnce({ items: p1Items, total: 21, page: 1, page_size: 20 })
      // 待购第 2 页（1 项）
      .mockResolvedValueOnce({ items: [p2Purchase], total: 21, page: 2, page_size: 20 })
      // 勾选已购后回退第 1 页
      .mockResolvedValueOnce({ items: p1Items, total: 21, page: 1, page_size: 20 })
      // 再切到待购第 2 页（1 项用于取消）
      .mockResolvedValueOnce({ items: [p2Cancel], total: 21, page: 2, page_size: 20 })
      // 取消后回退第 1 页
      .mockResolvedValueOnce({ items: p1Items, total: 20, page: 1, page_size: 20 })
    vi.mocked(shopApi.updateStatus).mockResolvedValueOnce({ ...p2Purchase, status: 'purchased' })
    vi.mocked(shopApi.remove).mockResolvedValueOnce(undefined)

    const w = mount(ShoppingView)
    await flushPromises()

    await w.find('input[value="pending"]').setValue(true)
    await flushPromises()
    expect(shopApi.list).toHaveBeenLastCalledWith({ page: 1, page_size: 20, status: 'pending' })

    w.findComponent(ElPagination).vm.$emit('update:current-page', 2)
    await flushPromises()
    expect(shopApi.list).toHaveBeenLastCalledWith({ page: 2, page_size: 20, status: 'pending' })
    expect(w.text()).toContain('最后一项待购')

    // 1) 勾选最后一项触发回退到 page 1
    await w.find('input[type="checkbox"]').setValue(true)
    await flushPromises()
    expect(shopApi.updateStatus).toHaveBeenCalledWith('p2-last', 'purchased')
    expect(shopApi.list).toHaveBeenLastCalledWith({ page: 1, page_size: 20, status: 'pending' })

    // 2) 尾页取消最后一项同样自动回退到 page 1
    w.findComponent(ElPagination).vm.$emit('update:current-page', 2)
    await flushPromises()
    expect(w.text()).toContain('最后一项取消')
    await w.findAll('button').find((b) => b.text().trim() === '取消')!.trigger('click')
    await flushPromises()
    expect(shopApi.remove).toHaveBeenCalledWith('p2-cancel')
    expect(shopApi.list).toHaveBeenLastCalledWith({ page: 1, page_size: 20, status: 'pending' })
  })

  it('切页与新增立即清空旧页签陈旧列表；弹窗/请求在途切页不误改新页签列表', async () => {
    const pendingItem = makeItem({ id: 's-1', display_name: '待购番茄', status: 'pending' })
    const purchasedOther = makeItem({ id: 's-2', display_name: '已购鸡蛋', status: 'purchased' })
    const cancelledOther = makeItem({ id: 's-3', display_name: '已取消牛奶', status: 'cancelled' })
    let resolveTabLoad!: (v: { items: ShoppingItem[]; total: number; page: number; page_size: number }) => void
    let resolveCreateLoad!: (v: { items: ShoppingItem[]; total: number; page: number; page_size: number }) => void
    let resolveConfirm!: (v: string) => void

    vi.mocked(shopApi.list)
      // 1) 初次全部页
      .mockResolvedValueOnce({ items: [pendingItem], total: 1, page: 1, page_size: 20 })
      // 2) 切到已购页（慢请求）
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveTabLoad = resolve
          }),
      )
      // 3) 切到已取消页
      .mockResolvedValueOnce({ items: [cancelledOther], total: 1, page: 1, page_size: 20 })
      // 4) cancel 在途切到已取消页后触发刷新
      .mockResolvedValueOnce({
        items: [cancelledOther, { ...pendingItem, status: 'cancelled' }],
        total: 2,
        page: 1,
        page_size: 20,
      })
      // 5) 新增条目重置为全部页（慢请求，确保在途时已清空旧列表）
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveCreateLoad = resolve
          }),
      )
    vi.mocked(shopApi.remove).mockResolvedValueOnce(undefined)

    const w = mount(ShoppingView)
    await flushPromises()
    expect(w.text()).toContain('待购番茄')

    // 1) 切到已购页签加载中，旧“待购番茄”行应立即清空不留在界面
    await w.find('input[value="purchased"]').setValue(true)
    expect(w.text()).not.toContain('待购番茄')
    resolveTabLoad({ items: [purchasedOther], total: 1, page: 1, page_size: 20 })
    await flushPromises()
    expect(w.text()).toContain('已购鸡蛋')

    // 2) 在已购页打开确认弹窗期间若筛选切到已取消页，随后确认取消不会从已取消页误移除，且刷新对齐
    vi.mocked(ElMessageBox.confirm).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConfirm = resolve
        }) as unknown as ReturnType<typeof ElMessageBox.confirm>,
    )
    await w.findAll('button').find((b) => b.text().trim() === '取消')!.trigger('click')
    await w.find('input[value="cancelled"]').setValue(true)
    await flushPromises()
    expect(w.text()).toContain('已取消牛奶')

    resolveConfirm('confirm')
    await flushPromises()
    expect(shopApi.remove).toHaveBeenCalledWith('s-2')
    expect(shopApi.list).toHaveBeenLastCalledWith({ page: 1, page_size: 20, status: 'cancelled' })

    // 3) 从非全部页签新增成功，清空旧页签列表并切回全部（status: undefined）
    w.findComponent(ShoppingAddForm).vm.$emit('created')
    await nextTick()
    expect(w.text()).not.toContain('已取消牛奶')
    resolveCreateLoad({ items: [pendingItem], total: 1, page: 1, page_size: 20 })
    await flushPromises()
    expect(shopApi.list).toHaveBeenLastCalledWith({ page: 1, page_size: 20, status: undefined })
    expect(w.text()).toContain('待购番茄')
  })

  it('并发防重入：提交或确认弹窗期间禁用本行操作且忽略重复触发', async () => {
    const item = makeItem({ id: 's-1', status: 'pending' })
    let resolvePatch!: (val: ShoppingItem) => void
    let resolveConfirm!: (val: string) => void

    vi.mocked(shopApi.list).mockResolvedValue({ items: [item], total: 1, page: 1, page_size: 20 })
    vi.mocked(shopApi.updateStatus).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePatch = resolve
        }),
    )

    const w = mount(ShoppingView)
    await flushPromises()

    // 1) updateStatus 在途期间本行禁用，重复调用被拦截
    const checkbox = w.find('input[type="checkbox"]')
    const cancelBtn = w.findAll('button').find((b) => b.text().trim() === '取消')!
    await checkbox.setValue(true)
    expect((checkbox.element as HTMLInputElement).disabled).toBe(true)
    expect(cancelBtn.attributes('disabled')).toBeDefined()

    const rowComp = w.findComponent(ShoppingItemRow)
    rowComp.vm.$emit('mark-purchased', item)
    rowComp.vm.$emit('cancel', item)
    await flushPromises()
    expect(shopApi.updateStatus).toHaveBeenCalledTimes(1)
    expect(ElMessageBox.confirm).not.toHaveBeenCalled()

    resolvePatch({ ...item, status: 'purchased' })
    await flushPromises()

    // 2) confirm 弹窗期间已占锁，再点取消不会弹第二个确认框
    vi.mocked(ElMessageBox.confirm).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConfirm = resolve
        }) as unknown as ReturnType<typeof ElMessageBox.confirm>,
    )
    vi.mocked(shopApi.remove).mockResolvedValueOnce(undefined)

    await cancelBtn.trigger('click')
    expect(cancelBtn.attributes('disabled')).toBeDefined()
    rowComp.vm.$emit('cancel', { ...item, status: 'purchased' })
    await flushPromises()
    expect(ElMessageBox.confirm).toHaveBeenCalledTimes(1)

    resolveConfirm('confirm')
    await flushPromises()
    expect(shopApi.remove).toHaveBeenCalledTimes(1)
  })

  it('错误自愈：409 刷新同步并在空尾页自动钳位页码，404 移出并刷新，401 静默', async () => {
    const p1Items = Array.from({ length: 20 }, (_, i) =>
      makeItem({ id: `p1-${i}`, display_name: `第1页-${i}`, status: 'pending' }),
    )
    const itemP2 = makeItem({ id: 's-p2', display_name: '第2页番茄', status: 'pending' })
    const itemSingle = makeItem({ id: 's-1', display_name: '单页番茄', status: 'pending' })
    const itemForAuthAnd404 = makeItem({ id: 's-2', display_name: '待购萝卜', status: 'pending' })

    vi.mocked(shopApi.list)
      // 1) 初次全部列表
      .mockResolvedValueOnce({ items: p1Items, total: 21, page: 1, page_size: 20 })
      // 2) 切到待购第 1 页 -> 第 2 页
      .mockResolvedValueOnce({ items: p1Items, total: 21, page: 1, page_size: 20 })
      .mockResolvedValueOnce({ items: [itemP2], total: 21, page: 2, page_size: 20 })
      // 3) 待购第 2 页遇到 409，refresh 返回空第 2 页（total=20） -> 自动钳位回第 1 页
      .mockResolvedValueOnce({ items: [], total: 20, page: 2, page_size: 20 })
      .mockResolvedValueOnce({ items: p1Items, total: 20, page: 1, page_size: 20 })
      // 4) 切回全部页测 409 状态同步
      .mockResolvedValueOnce({ items: [itemSingle], total: 1, page: 1, page_size: 20 })
      .mockResolvedValueOnce({
        items: [{ ...itemSingle, status: 'cancelled' }],
        total: 1,
        page: 1,
        page_size: 20,
      })
      // 5) 切待购页测 401 静默与 404 移出
      .mockResolvedValueOnce({ items: [itemForAuthAnd404], total: 1, page: 1, page_size: 20 })
      .mockResolvedValueOnce({ items: [], total: 0, page: 1, page_size: 20 })

    const w = mount(ShoppingView)
    await flushPromises()

    await w.find('input[value="pending"]').setValue(true)
    await flushPromises()
    w.findComponent(ElPagination).vm.$emit('update:current-page', 2)
    await flushPromises()

    vi.mocked(shopApi.updateStatus).mockRejectedValueOnce({
      code: 'STATE_CONFLICT',
      message: 'conflict',
      requestId: 'r-409-page2',
      status: 409,
    })
    await w.find('input[type="checkbox"]').setValue(true)
    await flushPromises()
    expect(ElMessage.error).toHaveBeenCalledWith('数据已被其他操作修改，请核对最新值后重试')
    expect(shopApi.list).toHaveBeenLastCalledWith({ page: 1, page_size: 20, status: 'pending' })
    expect(w.text()).toContain('第1页-0')

    // 切回全部页，409 后 refresh 返回已取消，UI 同步最新状态且禁用后续操作
    await w.find('input[value="all"]').setValue(true)
    await flushPromises()
    vi.mocked(ElMessage.error).mockClear()
    vi.mocked(shopApi.updateStatus).mockRejectedValueOnce({
      code: 'STATE_CONFLICT',
      message: 'conflict',
      requestId: 'r-409',
      status: 409,
    })
    await w.find('input[type="checkbox"]').setValue(true)
    await flushPromises()
    expect(ElMessage.error).toHaveBeenCalledWith('数据已被其他操作修改，请核对最新值后重试')
    expect(w.text()).toContain('已取消')
    expect(w.findAll('button').filter((b) => b.text().trim() === '取消')).toHaveLength(0)

    // 切待购页，验证 401 静默与 404 移出并刷新
    await w.find('input[value="pending"]').setValue(true)
    await flushPromises()

    vi.mocked(ElMessage.error).mockClear()
    vi.mocked(shopApi.updateStatus).mockRejectedValueOnce({
      code: 'UNAUTHENTICATED',
      message: 'unauth',
      requestId: 'r-401',
      status: 401,
    })
    await w.find('input[type="checkbox"]').setValue(true)
    await flushPromises()
    expect(ElMessage.error).not.toHaveBeenCalled()

    vi.mocked(shopApi.remove).mockRejectedValueOnce({
      code: 'RESOURCE_NOT_FOUND',
      message: 'not found',
      requestId: 'r-404',
      status: 404,
    })
    await w.findAll('button').find((b) => b.text().trim() === '取消')!.trigger('click')
    await flushPromises()
    expect(ElMessage.info).toHaveBeenCalledWith('条目不存在，可能已被删除')
    expect(w.text()).not.toContain('待购萝卜')
  })

  it('BUG-007 cancelled 条目二次确认后永久删除（?hard=true），取消弹窗零请求，尾页清空自动回退', async () => {
    const cAll = makeItem({ id: 'c-all', display_name: '番茄酱', quantity: '500.000', unit: 'g', status: 'cancelled' })
    const cP1 = Array.from({ length: 20 }, (_, i) =>
      makeItem({ id: `c1-${i}`, display_name: `已取消-${i}`, status: 'cancelled' }),
    )
    const cP2Last = makeItem({ id: 'c2-last', display_name: '尾页已取消牛奶', quantity: '2.000', unit: '盒', status: 'cancelled' })

    vi.mocked(shopApi.list)
      // 1) 全部页含 1 条已取消
      .mockResolvedValueOnce({ items: [cAll], total: 1, page: 1, page_size: 20 })
      // 2) 全部页硬删后刷新为空
      .mockResolvedValueOnce({ items: [], total: 0, page: 1, page_size: 20 })
      // 3) 切到已取消第 1 页
      .mockResolvedValueOnce({ items: cP1, total: 21, page: 1, page_size: 20 })
      // 4) 切到已取消第 2 页
      .mockResolvedValueOnce({ items: [cP2Last], total: 21, page: 2, page_size: 20 })
      // 5) 第 2 页硬删后自动回退第 1 页
      .mockResolvedValueOnce({ items: cP1, total: 20, page: 1, page_size: 20 })
    vi.mocked(shopApi.remove).mockResolvedValue(undefined)

    const w = mount(ShoppingView)
    await flushPromises()

    // 1) 弹窗点取消：零请求、按钮恢复可用
    vi.mocked(ElMessageBox.confirm).mockRejectedValueOnce('cancel')
    const delBtn = w.findAll('button').find((b) => b.text().trim() === '永久删除')!
    await delBtn.trigger('click')
    await flushPromises()
    expect(vi.mocked(ElMessageBox.confirm)).toHaveBeenCalledWith(
      expect.stringContaining('番茄酱（500g）'),
      '永久删除采购条目',
      expect.objectContaining({ type: 'warning', confirmButtonText: '永久删除' }),
    )
    expect(shopApi.remove).not.toHaveBeenCalled()
    expect(delBtn.attributes('disabled')).toBeUndefined()

    // 2) 全部页签确认永久删除：带 { hard: true }，立即移除并提示成功
    await delBtn.trigger('click')
    await flushPromises()
    expect(shopApi.remove).toHaveBeenCalledWith('c-all', { hard: true })
    expect(ElMessage.success).toHaveBeenCalledWith('已永久删除')
    expect(w.text()).not.toContain('番茄酱')

    // 3) 已取消页签第 2 页删光最后一项，自动回退第 1 页
    await w.find('input[value="cancelled"]').setValue(true)
    await flushPromises()
    w.findComponent(ElPagination).vm.$emit('update:current-page', 2)
    await flushPromises()
    expect(w.text()).toContain('尾页已取消牛奶')

    await w.findAll('button').find((b) => b.text().trim() === '永久删除')!.trigger('click')
    await flushPromises()
    expect(shopApi.remove).toHaveBeenCalledWith('c2-last', { hard: true })
    expect(shopApi.list).toHaveBeenLastCalledWith({ page: 1, page_size: 20, status: 'cancelled' })
    expect(w.text()).toContain('已取消-0')
  })

  it('BUG-007 永久删除并发锁、在途切页签隔离、卸载丢弃及 409/404/401 错误自愈', async () => {
    const c1 = makeItem({ id: 'c-1', display_name: '已取消菜油', status: 'cancelled' })
    const c2 = makeItem({ id: 'c-2', display_name: '已取消鸡蛋', status: 'cancelled' })
    const pendingOther = makeItem({ id: 'p-1', display_name: '待购酱油', status: 'pending' })
    let resolveConfirm!: (v: string) => void
    let resolveRemove!: () => void

    vi.mocked(shopApi.list)
      // 1) 初次全部页
      .mockResolvedValueOnce({ items: [c1, c2], total: 2, page: 1, page_size: 20 })
      // 2) 切到待购
      .mockResolvedValueOnce({ items: [pendingOther], total: 1, page: 1, page_size: 20 })
      // 3) 切页期间硬删完成后刷新待购列表
      .mockResolvedValueOnce({ items: [pendingOther], total: 1, page: 1, page_size: 20 })
      // 4) 切回全部页测 409
      .mockResolvedValueOnce({ items: [c2], total: 1, page: 1, page_size: 20 })
      // 5) 409 刷新同步为 pending
      .mockResolvedValueOnce({ items: [{ ...c2, status: 'pending' }], total: 1, page: 1, page_size: 20 })
      // 6) 切到已取消页测 401 与 404
      .mockResolvedValueOnce({ items: [c2], total: 1, page: 1, page_size: 20 })
      // 7) 404 移出后刷新
      .mockResolvedValueOnce({ items: [], total: 0, page: 1, page_size: 20 })

    const w = mount(ShoppingView)
    await flushPromises()

    // 1) 确认弹窗在途禁止二次弹框；若期间切页到 pending，确认后只刷新当前页，不误删 pending 项
    vi.mocked(ElMessageBox.confirm).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConfirm = resolve
        }) as unknown as ReturnType<typeof ElMessageBox.confirm>,
    )
    vi.mocked(shopApi.remove).mockResolvedValueOnce(undefined)

    const delBtn = w.findAll('button').find((b) => b.text().trim() === '永久删除')!
    await delBtn.trigger('click')
    expect(delBtn.attributes('disabled')).toBeDefined()
    w.findComponent(ShoppingItemRow).vm.$emit('permanent-delete', c1)
    await flushPromises()
    expect(ElMessageBox.confirm).toHaveBeenCalledTimes(1)

    await w.find('input[value="pending"]').setValue(true)
    await flushPromises()
    expect(w.text()).toContain('待购酱油')

    resolveConfirm('confirm')
    await flushPromises()
    expect(shopApi.remove).toHaveBeenCalledWith('c-1', { hard: true })
    expect(shopApi.list).toHaveBeenLastCalledWith({ page: 1, page_size: 20, status: 'pending' })
    expect(w.text()).toContain('待购酱油')

    // 2) 切回全部页测 409 刷新同步，随后切已取消页测 401 与 404
    await w.find('input[value="all"]').setValue(true)
    await flushPromises()

    vi.mocked(ElMessage.error).mockClear()
    vi.mocked(shopApi.remove).mockRejectedValueOnce({
      code: 'STATE_CONFLICT',
      message: 'Only cancelled shopping items can be permanently deleted',
      requestId: 'r-409',
      status: 409,
    })
    await w.findAll('button').find((b) => b.text().trim() === '永久删除')!.trigger('click')
    await flushPromises()
    expect(ElMessage.error).toHaveBeenCalledWith('数据已被其他操作修改，请核对最新值后重试')
    expect(w.findAll('button').filter((b) => b.text().trim() === '永久删除')).toHaveLength(0)

    await w.find('input[value="cancelled"]').setValue(true)
    await flushPromises()

    vi.mocked(ElMessage.error).mockClear()
    vi.mocked(shopApi.remove).mockRejectedValueOnce({
      code: 'UNAUTHENTICATED',
      message: 'unauth',
      requestId: 'r-401',
      status: 401,
    })
    await w.findAll('button').find((b) => b.text().trim() === '永久删除')!.trigger('click')
    await flushPromises()
    expect(ElMessage.error).not.toHaveBeenCalled()

    vi.mocked(shopApi.remove).mockRejectedValueOnce({
      code: 'RESOURCE_NOT_FOUND',
      message: 'not found',
      requestId: 'r-404',
      status: 404,
    })
    await w.findAll('button').find((b) => b.text().trim() === '永久删除')!.trigger('click')
    await flushPromises()
    expect(ElMessage.info).toHaveBeenCalledWith('条目不存在，可能已被删除')
    expect(w.text()).not.toContain('已取消鸡蛋')
    w.unmount()

    // 3) 卸载后丢弃迟到成功提示
    vi.mocked(ElMessage.success).mockClear()
    vi.mocked(shopApi.list).mockResolvedValueOnce({ items: [c1], total: 1, page: 1, page_size: 20 })
    vi.mocked(shopApi.remove).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRemove = resolve
        }),
    )
    const w2 = mount(ShoppingView)
    await flushPromises()
    const clickP = w2.findAll('button').find((b) => b.text().trim() === '永久删除')!.trigger('click')
    await flushPromises()
    w2.unmount()
    resolveRemove()
    await clickP
    await flushPromises()
    expect(ElMessage.success).not.toHaveBeenCalled()
  })
})
