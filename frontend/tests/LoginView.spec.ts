import { beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'

vi.mock('@/api/auth', () => ({ login: vi.fn(), register: vi.fn() }))
vi.mock('@/api/users', () => ({ getMe: vi.fn().mockResolvedValue(null) }))
import * as authApi from '@/api/auth'
import { clearStoredToken, TOKEN_KEY } from '@/api/client'
import { validateTrimmedEmail } from '@/utils/authValidation'
import LoginView from '@/views/LoginView.vue'
import type { TokenResponse } from '@/types/api'

const tokenResp: TokenResponse = {
  access_token: 't',
  token_type: 'bearer',
  expires_in: 3600,
  user: { id: 'u', username: 'n', email: 'e@x.com', is_active: true },
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/login', name: 'login', component: LoginView },
      { path: '/', name: 'home', component: { render: () => null } },
      { path: '/inventory', name: 'inventory', component: { render: () => null } },
    ],
  })
}

beforeEach(() => {
  setActivePinia(createPinia())
  clearStoredToken()
  localStorage.clear()
  vi.clearAllMocks()
  vi.mocked(authApi.login).mockReset()
  vi.mocked(authApi.register).mockReset()
})

async function mountLogin(query: Record<string, string> = {}) {
  const router = makeRouter()
  router.push({ name: 'login', query })
  await router.isReady()
  const w = mount(LoginView, { global: { plugins: [router] } })
  await flushPromises()
  return { w, router }
}

async function fillLogin(w: VueWrapper, email: string, password: string) {
  const inputs = w.findAll('input')
  await inputs[0].setValue(email)
  await inputs[1].setValue(password)
}

it('登录 401 显示统一错误不泄露账号存在', async () => {
  vi.mocked(authApi.login).mockRejectedValue({ code: 'UNAUTHENTICATED', message: 'Invalid email or password', requestId: 'r', status: 401 })
  const { w } = await mountLogin()
  await fillLogin(w, 'e@x.com', '12345678')
  await w.find('form').trigger('submit')
  await vi.waitFor(() => expect(w.text()).toContain('邮箱或密码错误'))
  expect(w.text()).not.toContain('未注册')
})

it('登录成功跳转 redirect', async () => {
  vi.mocked(authApi.login).mockResolvedValue(tokenResp)
  const { w, router } = await mountLogin({ redirect: '/inventory' })
  await fillLogin(w, 'e@x.com', '12345678')
  await w.find('form').trigger('submit')
  await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('inventory'))
})

it('非法 redirect 回退首页', async () => {
  vi.mocked(authApi.login).mockResolvedValue(tokenResp)
  const { w, router } = await mountLogin({ redirect: '//evil.com' })
  await fillLogin(w, 'e@x.com', '12345678')
  await w.find('form').trigger('submit')
  await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('home'))
})

it('登录密码仅长度校验不校验强度', async () => {
  vi.mocked(authApi.login).mockResolvedValue(tokenResp)
  const { w } = await mountLogin()
  await fillLogin(w, 'e@x.com', 'abcd1234')
  await w.find('form').trigger('submit')
  await vi.waitFor(() => expect(authApi.login).toHaveBeenCalled())
})

it('注册密码缺大写阻止提交', async () => {
  const { w } = await mountLogin()
  const tabs = w.findAll('.el-tabs__item')
  await tabs[1].trigger('click')
  await flushPromises()
  const inputs = w.findAll('input')
  await inputs[0].setValue('newuser')
  await inputs[1].setValue('new@x.com')
  await inputs[2].setValue('abcd1234')
  await inputs[3].setValue('abcd1234')
  await w.find('form').trigger('submit')
  await flushPromises()
  expect(authApi.register).not.toHaveBeenCalled()
})

it('注册请求在途切回登录 Tab 时作废旧请求结果且不向登录页错吐注册错误；登录成功走 replace；密码按 Unicode 码点计长并带非颜色前缀', async () => {
  let rejectReg!: (e: unknown) => void
  vi.mocked(authApi.register).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectReg = reject
      }),
  )

  const { w, router } = await mountLogin({ redirect: '/inventory' })
  const tabs = w.findAll('.el-tabs__item')
  await tabs[1].trigger('click')
  await flushPromises()

  // 1) 非颜色符号：初始含 ○，输入后实时变 ✓；UTF-16 length=9 但码点=6（Aa1😀😀😀）阻止提交
  expect(w.text()).toContain('○ 8~128 位')
  const inputs = w.findAll('input')
  await inputs[0].setValue('newuser')
  await inputs[1].setValue('  new@x.com  ')
  await inputs[2].setValue('Aa1😀😀😀')
  await inputs[3].setValue('Aa1😀😀😀')
  await w.find('form').trigger('submit')
  await flushPromises()
  expect(authApi.register).not.toHaveBeenCalled()

  // validateTrimmedEmail 对带首尾空格的合法邮箱通过
  let ruleErr: Error | undefined
  validateTrimmedEmail(null, '  new@x.com  ', (e) => {
    ruleErr = e
  })
  expect(ruleErr).toBeUndefined()

  // 2) 合法码点长度 >=8 提交注册并在在途切回登录 Tab，随后旧注册 409 不污染登录页
  await inputs[2].setValue('Aa1😀😀😀😀😀')
  await inputs[3].setValue('Aa1😀😀😀😀😀')
  await flushPromises()
  expect(w.text()).toContain('✓ 8~128 位')
  await w.find('form').trigger('submit')
  await flushPromises()
  expect(authApi.register).toHaveBeenCalledTimes(1)

  await tabs[0].trigger('click')
  await flushPromises()
  rejectReg({ code: 'STATE_CONFLICT', message: 'duplicate', requestId: 'r-reg', status: 409 })
  await flushPromises()
  expect(w.text()).not.toContain('用户名或邮箱已被注册')
  expect(w.text()).not.toContain('其他操作修改')

  // 3) 登录成功调用 router.replace 而非 push
  const replaceSpy = vi.spyOn(router, 'replace')
  vi.mocked(authApi.login).mockResolvedValueOnce(tokenResp)
  await fillLogin(w, 'e@x.com', '12345678')
  await w.find('form').trigger('submit')
  await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/inventory'))
})

it('LoginForm/RegisterForm 在途期间收到 StorageEvent 切换会话时即使组件未卸载也不触发 success', async () => {
  const { default: LoginForm } = await import('@/components/auth/LoginForm.vue')
  const { default: RegisterForm } = await import('@/components/auth/RegisterForm.vue')
  const { useAuthStore } = await import('@/stores/auth')

  const pinia = createPinia()
  setActivePinia(pinia)
  const authStore = useAuthStore()

  // 1) LoginForm 在途被跨标签登录 StorageEvent 取代
  let resolveLogin!: (val: typeof tokenResp) => void
  vi.mocked(authApi.login).mockImplementationOnce(
    () => new Promise((r) => (resolveLogin = r)),
  )
  const lw = mount(LoginForm, { global: { plugins: [pinia] } })
  try {
    const inputs = lw.findAll('input')
    await inputs[0].setValue('e@x.com')
    await inputs[1].setValue('12345678')
    await lw.find('form').trigger('submit')
    await flushPromises()
    expect(resolveLogin).toBeTypeOf('function')

    window.dispatchEvent(
      new StorageEvent('storage', { key: TOKEN_KEY, oldValue: null, newValue: 'other-tab-jwt' }),
    )
    resolveLogin(tokenResp)
    await flushPromises()
    expect(lw.emitted('success')).toBeUndefined()
  } finally {
    lw.unmount()
    clearStoredToken()
  }

  // 2) RegisterForm 在途被跨标签登出 StorageEvent 取代
  let resolveReg!: (val: typeof tokenResp) => void
  vi.mocked(authApi.register).mockImplementationOnce(
    () => new Promise((r) => (resolveReg = r)),
  )
  authStore.setToken('other-tab-jwt')
  const rw = mount(RegisterForm, { global: { plugins: [pinia] } })
  try {
    const inputs = rw.findAll('input')
    await inputs[0].setValue('alice')
    await inputs[1].setValue('alice@x.com')
    await inputs[2].setValue('Aa123456')
    await inputs[3].setValue('Aa123456')
    await rw.find('form').trigger('submit')
    await flushPromises()
    expect(resolveReg).toBeTypeOf('function')

    window.dispatchEvent(
      new StorageEvent('storage', { key: TOKEN_KEY, oldValue: 'other-tab-jwt', newValue: null }),
    )
    resolveReg(tokenResp)
    await flushPromises()
    expect(rw.emitted('success')).toBeUndefined()
  } finally {
    rw.unmount()
    clearStoredToken()
  }
})

it('LoginForm 拒绝纯空格邮箱、按码点校验四字节 emoji 密码（4 码点拦截、128 码点放行），且 RegisterForm 渲染 .sr-only 满足状态', async () => {
  const { default: LoginForm } = await import('@/components/auth/LoginForm.vue')
  const { default: RegisterForm } = await import('@/components/auth/RegisterForm.vue')

  const pinia = createPinia()
  setActivePinia(pinia)

  // 1) 纯空格邮箱被拦截，且 ElForm 规则含 whitespace: true 与 Unicode 码点密码校验
  vi.mocked(authApi.login).mockClear()
  const lw = mount(LoginForm, { global: { plugins: [pinia] } })
  try {
    const rules = lw.findComponent({ name: 'ElForm' }).props('rules') as Record<
      string,
      Array<{
        required?: boolean
        whitespace?: boolean
        message?: string
        validator?: (_r: unknown, v: unknown, cb: (e?: Error) => void) => void
      }>
    >
    expect(rules.email[0]).toMatchObject({ required: true, whitespace: true, message: '请输入邮箱' })
    const pwdValidator = rules.password[1].validator
    expect(pwdValidator).toBeTypeOf('function')
    const checkPwdRule = (val: string): Error | undefined => {
      let out: Error | undefined
      pwdValidator!(null, val, (err?: Error) => {
        out = err
      })
      return out
    }
    expect(checkPwdRule('😀'.repeat(128))).toBeUndefined()
    expect(checkPwdRule('😀'.repeat(4))?.message).toBe('密码长度 8~128 位')
    expect(checkPwdRule('😀'.repeat(129))?.message).toBe('密码长度 8~128 位')

    const inputs = lw.findAll('input')
    await inputs[0].setValue('   ')
    await inputs[1].setValue('12345678')
    await lw.find('form').trigger('submit')
    await flushPromises()
    expect(authApi.login).not.toHaveBeenCalled()

    // 2) 4 码点（UTF-16 length=8）四字节 emoji 被阻止提交；128 码点（UTF-16 length=256）可正常提交
    await inputs[0].setValue('e@x.com')
    await inputs[1].setValue('😀'.repeat(4))
    await lw.find('form').trigger('submit')
    await flushPromises()
    expect(authApi.login).not.toHaveBeenCalled()

    const emoji128 = '😀'.repeat(128)
    vi.mocked(authApi.login).mockResolvedValueOnce(tokenResp)
    await inputs[0].setValue('e@x.com')
    await inputs[1].setValue(emoji128)
    await lw.find('form').trigger('submit')
    await vi.waitFor(() =>
      expect(authApi.login).toHaveBeenCalledWith({ email: 'e@x.com', password: emoji128 }),
    )
  } finally {
    lw.unmount()
    clearStoredToken()
  }

  // 3) RegisterForm .sr-only 文本正确反映未满足与已满足状态
  const rw = mount(RegisterForm, { global: { plugins: [pinia] } })
  try {
    const initialSr = rw.findAll('.sr-only').map((el) => el.text()).join('|')
    expect(initialSr).toContain('（未满足）')
    expect(initialSr).not.toContain('（已满足）')

    const inputs = rw.findAll('input')
    await inputs[2].setValue('Aa123456')
    await flushPromises()
    const satisfiedSr = rw.findAll('.sr-only').map((el) => el.text()).join('|')
    expect(satisfiedSr).toContain('（已满足）')
  } finally {
    rw.unmount()
    clearStoredToken()
  }
})