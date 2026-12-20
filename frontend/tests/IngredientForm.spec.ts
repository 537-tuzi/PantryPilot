import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { ElMessageBox } from 'element-plus'

vi.mock('@/api/inventory', () => ({
  list: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  expiring: vi.fn(),
}))
import * as api from '@/api/inventory'
import IngredientFormView from '@/views/IngredientFormView.vue'
import type { InventoryItem, InventoryReason } from '@/types/api'

interface Exposed {
  form: {
    display_name: string
    quantity: string
    unit: string
    purchase_date: string
    expiry_date: string
    storage_location: string
    reason: InventoryReason
  }
  onSubmit: () => Promise<void>
}

const ID_1 = '11111111-1111-4111-8111-111111111111'
const ID_2 = '22222222-2222-4222-8222-222222222222'
const ID_3 = '33333333-3333-4333-8333-333333333333'

function item(over: Partial<InventoryItem> = {}): InventoryItem {
  return {
    id: ID_1,
    ingredient_id: null,
    display_name: '牛奶',
    quantity: '1.000',
    unit: '盒',
    purchase_date: null,
    expiry_date: '2026-11-25',
    storage_location: '冷藏',
    status: 'expiring',
    version: 1,
    archived_at: null,
    created_at: '2026-11-24T00:00:00Z',
    updated_at: '2026-11-24T00:00:00Z',
    ...over,
  }
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/inventory/new', name: 'ingredient-form', component: IngredientFormView },
      { path: '/inventory/:id/edit', name: 'ingredient-edit', component: IngredientFormView },
      { path: '/inventory', name: 'inventory', component: { render: () => null } },
    ],
  })
}

async function mountForm(
  name: string,
  params: Record<string, string> = {},
  query: Record<string, string> = {},
) {
  const router = makeRouter()
  router.push({ name, params, query })
  await router.isReady()
  const w = mount(IngredientFormView, { global: { plugins: [router] } })
  await flushPromises()
  return { w, router, vm: w.vm as unknown as Exposed }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
})

it('创建必填校验阻止提交', async () => {
  const { vm } = await mountForm('ingredient-form')
  vm.form.display_name = ''
  vm.form.quantity = '1.000'
  vm.form.unit = '盒'
  await vm.onSubmit()
  expect(api.create).not.toHaveBeenCalled()
})

it('创建数量拒绝 0 与 4 位小数', async () => {
  const { vm } = await mountForm('ingredient-form')
  vm.form.display_name = '牛奶'
  vm.form.unit = '盒'
  vm.form.quantity = '0'
  await vm.onSubmit()
  vm.form.quantity = '1.2345'
  await vm.onSubmit()
  expect(api.create).not.toHaveBeenCalled()
})

it('创建合法提交', async () => {
  vi.mocked(api.create).mockResolvedValue(item())
  const { vm } = await mountForm('ingredient-form')
  vm.form.display_name = '牛奶'
  vm.form.quantity = '1.000'
  vm.form.unit = '盒'
  await vm.onSubmit()
  expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ display_name: '牛奶', quantity: '1.000', unit: '盒' }))
})

it('创建接受后端允许的长名称（91 字）—— 前端不再自己加严到 80', async () => {
  // 回归（2026-12-19 实测）：前端曾把名称限成 80 字，而后端
  // `InventoryCreatePayload.display_name` 允许 **200** 字（DB 列是 Text）→
  // 用户填 91 字被前端误拒「名称需 1~80 字」，而服务端**实测接受**（HTTP 201）。
  // 同一个名称在「编辑」表单里却能填（限 200）→ 应用自己前后不一致。
  vi.mocked(api.create).mockResolvedValue(item())
  const { vm } = await mountForm('ingredient-form')
  const longName = '长'.repeat(91)
  vm.form.display_name = longName
  vm.form.quantity = '1.000'
  vm.form.unit = '盒'
  await vm.onSubmit()
  expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ display_name: longName }))
})

it('创建仍然拒绝超过后端上限的名称（201 字）', async () => {
  const { vm } = await mountForm('ingredient-form')
  vm.form.display_name = '长'.repeat(201)
  vm.form.quantity = '1.000'
  vm.form.unit = '盒'
  await vm.onSubmit()
  expect(api.create).not.toHaveBeenCalled()
})

it('编辑仅发送变更字段且带 expected_version 与 reason', async () => {
  vi.mocked(api.get).mockResolvedValue(item())
  vi.mocked(api.update).mockResolvedValue(item({ quantity: '0.500', version: 2 }))
  const { vm } = await mountForm('ingredient-edit', { id: ID_1 })
  await flushPromises()
  vm.form.quantity = '0.500'
  await vm.onSubmit()
  expect(api.update).toHaveBeenCalledWith(ID_1, { expected_version: 1, quantity: '0.500', reason: 'consume' })
})

it('编辑数量增加默认 reason add', async () => {
  vi.mocked(api.get).mockResolvedValue(item())
  vi.mocked(api.update).mockResolvedValue(item())
  const { vm } = await mountForm('ingredient-edit', { id: ID_1 })
  await flushPromises()
  vm.form.quantity = '2.000'
  await vm.onSubmit()
  expect(api.update).toHaveBeenCalledWith(ID_1, { expected_version: 1, quantity: '2.000', reason: 'add' })
})

it('编辑无变更不发请求', async () => {
  vi.mocked(api.get).mockResolvedValue(item())
  const { vm } = await mountForm('ingredient-edit', { id: ID_1 })
  await flushPromises()
  await vm.onSubmit()
  expect(api.update).not.toHaveBeenCalled()
})

it('编辑 body 不含 unit（不可改）', async () => {
  vi.mocked(api.get).mockResolvedValue(item())
  vi.mocked(api.update).mockResolvedValue(item())
  const { vm } = await mountForm('ingredient-edit', { id: ID_1 })
  await flushPromises()
  vm.form.quantity = '0.500'
  vm.form.unit = 'kg'
  await vm.onSubmit()
  const body = vi.mocked(api.update).mock.calls[0][1]
  expect(body).not.toHaveProperty('unit')
})

it('编辑仅改日期发送 null 清空与 reason adjust', async () => {
  vi.mocked(api.get).mockResolvedValue(item())
  vi.mocked(api.update).mockResolvedValue(item())
  const { vm } = await mountForm('ingredient-edit', { id: ID_1 })
  await flushPromises()
  vm.form.expiry_date = ''
  await vm.onSubmit()
  expect(api.update).toHaveBeenCalledWith(ID_1, { expected_version: 1, expiry_date: null, reason: 'adjust' })
})

it('新增与编辑返回库存页保留合法筛选 query（并过滤无关参数）', async () => {
  vi.mocked(api.create).mockResolvedValue(item())
  const { vm, router } = await mountForm('ingredient-form', {}, { name: '牛奶', status: 'expiring', junk: 'x' })
  vm.form.display_name = '酸奶'
  vm.form.quantity = '1'
  vm.form.unit = '杯'
  await vm.onSubmit()
  await flushPromises()
  expect(router.currentRoute.value.name).toBe('inventory')
  expect(router.currentRoute.value.query).toEqual({ name: '牛奶', status: 'expiring' })
})

it('编辑 409 后 refetch 404 与直接 404 均清 dirty，不被 RouterView 脏守卫拦截并带原筛选返回库存页', async () => {
  vi.mocked(api.get)
    .mockResolvedValueOnce(item())
    .mockRejectedValueOnce({ code: 'RESOURCE_NOT_FOUND', message: 'gone', requestId: '', status: 404 })
    .mockResolvedValueOnce(item())
  vi.mocked(api.update)
    .mockRejectedValueOnce({ code: 'STATE_CONFLICT', message: 'conflict', requestId: '', status: 409 })
    .mockRejectedValueOnce({ code: 'RESOURCE_NOT_FOUND', message: 'gone', requestId: '', status: 404 })

  // 1) 409 -> 404 在真实 RouterView 内注册 useUnsavedGuard，不应弹离开确认框
  const router1 = makeRouter()
  await router1.push({ name: 'ingredient-edit', params: { id: ID_1 }, query: { category: '乳制品' } })
  await router1.isReady()
  const w1 = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router1] } })
  await flushPromises()
  const vm1 = w1.findComponent(IngredientFormView).vm as unknown as Exposed & { dirty: boolean }
  vm1.form.quantity = '2.000'
  await vm1.onSubmit()
  await flushPromises()
  expect(vm1.dirty).toBe(false)
  expect(ElMessageBox.confirm).not.toHaveBeenCalled()
  expect(router1.currentRoute.value.name).toBe('inventory')
  expect(router1.currentRoute.value.query).toEqual({ category: '乳制品' })

  // 2) 直接 404 同样清 dirty 并放行返回库存页（保留原筛选）
  const router2 = makeRouter()
  await router2.push({ name: 'ingredient-edit', params: { id: ID_1 }, query: { status: 'expiring' } })
  await router2.isReady()
  const w2 = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router2] } })
  await flushPromises()
  const vm2 = w2.findComponent(IngredientFormView).vm as unknown as Exposed & { dirty: boolean }
  vm2.form.quantity = '2.000'
  await vm2.onSubmit()
  await flushPromises()
  expect(vm2.dirty).toBe(false)
  expect(ElMessageBox.confirm).not.toHaveBeenCalled()
  expect(router2.currentRoute.value.name).toBe('inventory')
  expect(router2.currentRoute.value.query).toEqual({ status: 'expiring' })
})

it('同组件复用：edit(i1)->edit(i2)->new 正确重载/重置并拦截脏离开，过期加载响应不覆盖新表单', async () => {
  vi.mocked(api.get).mockResolvedValueOnce(item({ id: ID_1, display_name: '牛奶' }))
  const router = makeRouter()
  await router.push({ name: 'ingredient-edit', params: { id: ID_1 } })
  await router.isReady()
  const w = mount({ components: { RouterView }, template: '<RouterView />' }, { global: { plugins: [router] } })
  await flushPromises()
  const vm = w.findComponent(IngredientFormView).vm as unknown as Exposed & { dirty: boolean }
  expect(vm.form.display_name).toBe('牛奶')

  // 1) 表单脏时切到 i2 取消确认 → 留在 i1 且不触发新 GET
  vm.form.display_name = '改一半的牛奶'
  await flushPromises()
  vi.mocked(ElMessageBox.confirm).mockRejectedValueOnce('cancel')
  await router.push({ name: 'ingredient-edit', params: { id: ID_2 } })
  await flushPromises()
  expect(router.currentRoute.value.params.id).toBe(ID_1)
  expect(vm.form.display_name).toBe('改一半的牛奶')

  // 2) 确认切换 → 重载 i2 且清空 dirty
  vi.mocked(ElMessageBox.confirm).mockResolvedValueOnce('confirm' as never)
  vi.mocked(api.get).mockResolvedValueOnce(item({ id: ID_2, display_name: '番茄', quantity: '3.000', unit: '个', version: 2 }))
  await router.push({ name: 'ingredient-edit', params: { id: ID_2 } })
  await flushPromises()
  expect(router.currentRoute.value.params.id).toBe(ID_2)
  expect(vm.form.display_name).toBe('番茄')
  expect(vm.dirty).toBe(false)

  // 3) 切到 i3 慢请求在途时再切回 /inventory/new → 清空表单；迟到的 i3 响应被丢弃
  let resolveSlow!: (v: InventoryItem) => void
  vi.mocked(api.get).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveSlow = resolve
      }),
  )
  await router.push({ name: 'ingredient-edit', params: { id: ID_3 } })
  await flushPromises()
  await router.push({ name: 'ingredient-form' })
  await flushPromises()
  expect(vm.form.display_name).toBe('')
  expect(vm.dirty).toBe(false)

  resolveSlow(item({ id: ID_3, display_name: '迟到草莓' }))
  await flushPromises()
  expect(vm.form.display_name).toBe('')
  w.unmount()
})

it('409 冲突后再点保存：只发用户真正改过的字段，不把别人的修改静默改回去', async () => {
  // 回归（对抗式审查 P1）：
  // 1) 服务端 qty=1.000 / version=5，用户打开编辑页；
  // 2) 另一端把 qty 改成 2.000（version=6）；用户只改了名称；
  // 3) 用户点保存 → 409 → 前端 refetch 到 version=6；
  // 4) 用户**没有**点「采用服务端最新值」，直接再点一次保存。
  //
  // 旧实现把「diff 基准」和「乐观锁版本号」共用同一个 snapshot，409 时把 snapshot
  // 覆盖成服务端最新值 → 第二次提交把**用户没碰过的 qty** 当成改动发回去，
  // 还带上方向错误的 reason（consume）→ 别人的 +1.000 被静默抹掉，流水多一条假扣减。
  vi.mocked(api.get)
    .mockResolvedValueOnce(item({ display_name: '牛奶', quantity: '1.000', version: 5 }))
    .mockResolvedValueOnce(item({ display_name: '牛奶', quantity: '2.000', version: 6 }))
  vi.mocked(api.update)
    .mockRejectedValueOnce({ code: 'STATE_CONFLICT', message: 'conflict', requestId: 'r409', status: 409 })
    .mockResolvedValueOnce(item({ display_name: '羊奶', quantity: '2.000', version: 7 }))

  const { w, vm } = await mountForm('ingredient-edit', { id: ID_1 })
  vm.form.display_name = '羊奶' // 用户只改名称，没碰数量
  await flushPromises()
  await vm.onSubmit()
  await flushPromises()
  expect(w.text()).toContain('该食材已被其他操作修改')

  // 用户没点「采用服务端最新值」，直接再点一次保存
  await vm.onSubmit()
  await flushPromises()

  expect(api.update).toHaveBeenCalledTimes(2)
  const second = vi.mocked(api.update).mock.calls[1][1]
  // 版本号用服务端当前的 6（乐观锁）
  expect(second.expected_version).toBe(6)
  // 名称是用户改的 → 要发
  expect(second.display_name).toBe('羊奶')
  // 数量用户没碰过 → **不能发**（发了就是把别人的 +1.000 改回去）
  expect(second.quantity).toBeUndefined()
  // 只改元数据 → reason=adjust（不是 consume）
  expect(second.reason).toBe('adjust')
  w.unmount()
})

it('409 冲突后 reason 的方向相对服务端当前值算（否则后端会以方向不符 400 拒绝）', async () => {
  // 场景：服务端 qty 从 1.000 被人改成 **0.500**（version=6），用户把自己的表单填成 0.800。
  // 相对**用户看到的原值**（1.000）算是减少 → reason='consume'；
  // 但后端是拿**当前值**（0.500）算实际增量的：0.500→0.800 是**增加** → 'add'。
  // 方向算错，后端会以 reason 方向不符直接 400（`app/domain/inventory.py::reason_direction_error`）。
  vi.mocked(api.get)
    .mockResolvedValueOnce(item({ display_name: '牛奶', quantity: '1.000', version: 5 }))
    .mockResolvedValueOnce(item({ display_name: '牛奶', quantity: '0.500', version: 6 }))
  vi.mocked(api.update)
    .mockRejectedValueOnce({ code: 'STATE_CONFLICT', message: 'conflict', requestId: 'r409', status: 409 })
    .mockResolvedValueOnce(item({ display_name: '牛奶', quantity: '0.800', version: 7 }))

  const { w, vm } = await mountForm('ingredient-edit', { id: ID_1 })
  vm.form.quantity = '0.800'
  await flushPromises()
  await vm.onSubmit()
  await flushPromises()
  await vm.onSubmit()
  await flushPromises()

  expect(api.update).toHaveBeenCalledTimes(2)
  const second = vi.mocked(api.update).mock.calls[1][1]
  expect(second.quantity).toBe('0.800')
  expect(second.expected_version).toBe(6)
  // 相对服务端当前的 0.500 是**增加** → reason 必须是 add
  expect(second.reason).toBe('add')
  w.unmount()
})

it('编辑加载失败时不落入新增；纯空格存储位置归一；409 展示字段对比并支持采用服务端最新值', async () => {
  // 1) 编辑态加载失败（snapshot=null）提交绝不误调 create
  vi.mocked(api.get).mockRejectedValueOnce({ code: 'NETWORK_ERROR', message: 'net', requestId: 'r1', status: 0 })
  const { vm: errVm, w: errW } = await mountForm('ingredient-edit', { id: ID_1 })
  expect(errW.findAll('button').some((b) => b.text().includes('返回库存'))).toBe(true)
  errVm.form.display_name = '牛奶'
  errVm.form.quantity = '1'
  errVm.form.unit = '盒'
  await errVm.onSubmit()
  expect(api.create).not.toHaveBeenCalled()
  expect(api.update).not.toHaveBeenCalled()
  errW.unmount()

  // 2) storage_location 仅填空格视为未变更，不发幽灵 PATCH
  vi.mocked(api.get).mockResolvedValueOnce(
    item({ display_name: '牛奶', quantity: '1.000', storage_location: null, version: 1 }),
  )
  const { w: noopW, vm: noopVm } = await mountForm('ingredient-edit', { id: ID_1 })
  noopVm.form.storage_location = '   '
  await noopVm.onSubmit()
  expect(api.update).not.toHaveBeenCalled()
  noopW.unmount()

  // 3) 409 后展示字段对比差异且支持一键同步服务端最新值
  vi.mocked(api.get)
    .mockResolvedValueOnce(item({ display_name: '牛奶', quantity: '1.000', storage_location: null, version: 1 }))
    .mockResolvedValueOnce(item({ display_name: '他人牛奶', quantity: '0.500', storage_location: '冷冻', version: 9 }))
  vi.mocked(api.update).mockRejectedValueOnce({ code: 'STATE_CONFLICT', message: 'conflict', requestId: 'r409', status: 409 })

  const { w, vm } = await mountForm('ingredient-edit', { id: ID_1 })
  const typedVm = vm as Exposed & { dirty: boolean; conflict: string }

  vm.form.display_name = '我的牛奶'
  vm.form.quantity = '2.000'
  await flushPromises()
  await vm.onSubmit()
  await flushPromises()

  expect(w.text()).toContain('该食材已被其他操作修改')
  expect(w.text()).toContain('他人牛奶')
  expect(w.text()).toContain('我的牛奶')
  const applyBtn = w.findAll('button').find((b) => b.text().includes('采用服务端最新值'))
  expect(applyBtn).toBeDefined()
  await applyBtn!.trigger('click')
  await flushPromises()

  expect(vm.form.display_name).toBe('他人牛奶')
  expect(vm.form.quantity).toBe('0.500')
  expect(vm.form.storage_location).toBe('冷冻')
  expect(typedVm.dirty).toBe(false)
  expect(typedVm.conflict).toBe('')
  w.unmount()
})

it('编辑非法 UUID / 兄弟路由 / 路径穿越时不发 get 请求并引导返回库存', async () => {
  for (const badId of ['expiring', 'categories', 'not-a-uuid', '../dashboard/summary']) {
    vi.mocked(api.get).mockClear()
    const { w, router } = await mountForm('ingredient-edit', { id: badId })
    expect(api.get).not.toHaveBeenCalled()
    expect(w.find('form').exists()).toBe(false)
    expect(w.text()).toContain('未找到该食材记录')
    const backBtn = w.findAll('button').find((b) => b.text().includes('返回库存'))
    expect(backBtn).toBeDefined()
    await backBtn!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('inventory')
    w.unmount()
  }
})

it('数量粘贴去空格；非法日期格式阻断；校验失败或取消日期确认不抹除 409 冲突面板', async () => {
  // 1) 创建数量带空格自动 trim 提交
  vi.mocked(api.create).mockResolvedValueOnce(item())
  const { vm: createVm, w: createW } = await mountForm('ingredient-form')
  createVm.form.display_name = '牛奶'
  createVm.form.quantity = '  2.5  '
  createVm.form.unit = '盒'
  await createVm.onSubmit()
  expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ quantity: '2.5' }))
  createW.unmount()

  // 2) 编辑遇 409 后若后续提交触发格式校验失败或取消日期确认，仍保留冲突对比面板
  vi.mocked(api.get)
    .mockResolvedValueOnce(item({ version: 1 }))
    .mockResolvedValueOnce(item({ display_name: '他人牛奶', version: 2 }))
  vi.mocked(api.update).mockRejectedValueOnce({ code: 'STATE_CONFLICT', message: 'conflict', requestId: 'r', status: 409 })
  const { vm, w } = await mountForm('ingredient-edit', { id: ID_1 })
  vm.form.quantity = '2.000'
  await vm.onSubmit()
  await flushPromises()
  expect(w.text()).toContain('他人牛奶')

  // 2a) 非法日期格式阻断并保留冲突面板
  vm.form.expiry_date = '20261-01-01'
  await vm.onSubmit()
  await flushPromises()
  expect((vm as Exposed & { validationError: string; conflict: string }).validationError).toContain('YYYY-MM-DD')
  expect(w.text()).toContain('他人牛奶')

  // 2b) 倒挂日期取消确认同样保留冲突面板
  vm.form.purchase_date = '2026-12-10'
  vm.form.expiry_date = '2026-12-01'
  vi.mocked(ElMessageBox.confirm).mockRejectedValueOnce('cancel')
  await vm.onSubmit()
  await flushPromises()
  expect(w.text()).toContain('他人牛奶')
  w.unmount()
})
it('服务端返回的数量格式异常时：拒绝提交并说明原因，绝不猜一个方向错误的 reason', async () => {
  // 回归：`compareDecimal` 对非法十进制返回 NaN，而 `NaN !== 0` 为真、
  // `NaN > 0` 为假 → 旧实现会把 reason 定成 'consume'（方向相反），
  // 或在只改名称时干脆不带 reason → 后端 400 且提示语驴唇不对马嘴。
  vi.mocked(api.get).mockResolvedValue(item({ quantity: 'abc' }))
  const { vm } = await mountForm('ingredient-edit', { id: ID_1 })
  vm.form.quantity = '2.000'
  await vm.onSubmit()
  expect(api.update).not.toHaveBeenCalled()
  const text = (vm as unknown as { validationError: string }).validationError
  expect(text).toContain('服务端返回的数量格式异常')
})

it('服务端数量格式异常时，只改名称也不提交（不能拿猜出来的方向去写流水）', async () => {
  vi.mocked(api.get).mockResolvedValue(item({ quantity: 'abc' }))
  const { vm } = await mountForm('ingredient-edit', { id: ID_1 })
  vm.form.display_name = '牛奶2'
  await vm.onSubmit()
  expect(api.update).not.toHaveBeenCalled()
})

it('携带筛选与 page=2 进入新增/编辑页，保存或取消返回时均保留 page=2', async () => {
  vi.mocked(api.create).mockResolvedValueOnce(item())
  const { vm: createVm, router: createRouter1, w: w1 } = await mountForm(
    'ingredient-form',
    {},
    { status: 'expiring', page: '2' },
  )
  createVm.form.display_name = '番茄'
  createVm.form.quantity = '3'
  createVm.form.unit = '个'
  await createVm.onSubmit()
  await flushPromises()
  expect(createRouter1.currentRoute.value.name).toBe('inventory')
  expect(createRouter1.currentRoute.value.query).toEqual({ status: 'expiring', page: '2' })
  w1.unmount()

  vi.mocked(api.get).mockResolvedValueOnce(item())
  const { router: editRouter, w: w2 } = await mountForm(
    'ingredient-edit',
    { id: ID_1 },
    { category: '乳制品', page: '2' },
  )
  const cancelBtn = w2.findAll('button').find((b) => b.text().trim() === '取消')
  expect(cancelBtn).toBeDefined()
  await cancelBtn!.trigger('click')
  await flushPromises()
  expect(editRouter.currentRoute.value.name).toBe('inventory')
  expect(editRouter.currentRoute.value.query).toEqual({ category: '乳制品', page: '2' })
  w2.unmount()

  // 非法 UUID 空态页返回同样保留 page=2，且非法 page=foo 被剥离
  const { router: badUuidRouter, w: w3 } = await mountForm(
    'ingredient-edit',
    { id: 'not-a-uuid' },
    { status: 'expiring', page: '2' },
  )
  await w3.findAll('button').find((b) => b.text().includes('返回库存'))!.trigger('click')
  await flushPromises()
  expect(badUuidRouter.currentRoute.value.query).toEqual({ status: 'expiring', page: '2' })
  w3.unmount()

  const { router: badPageRouter, w: w4 } = await mountForm(
    'ingredient-form',
    {},
    { status: 'normal', page: 'foo' },
  )
  await w4.findAll('button').find((b) => b.text().trim() === '取消')!.trigger('click')
  await flushPromises()
  expect(badPageRouter.currentRoute.value.query).toEqual({ status: 'normal' })
  w4.unmount()
})
