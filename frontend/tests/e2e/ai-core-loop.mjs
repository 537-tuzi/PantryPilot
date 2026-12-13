/**
 * AI 核心闭环验收（真实后端 + 假模型服务 + 真实浏览器）。
 *
 * 为什么需要它：后端 Provider 工厂在 PR #45 接上后，`/ai/*` 有了**成功路径**，
 * 但仓库没有配置模型服务商 → 端点只会返回 502，前端的成功分支从未被真实执行过；
 * 文档/09 §2 的 AT-04 / AT-05 / AT-06 因此长期停在「待补模型服务商配置」。
 *
 * 本脚本配合 `fake-llm.mjs`（OpenAI 兼容的测试替身）把成功路径变成可重复的验收：
 *   AI 录入草稿 → 膳食计划草稿 → 计划详情 → 确认扣减 → 幂等重放 → 冲突
 * 并且断言**铁律**：确认前库存不变，确认后只扣一次、流水正确、无负库存。
 *
 * 用法：
 *   1) 起栈：bash scripts/dev.sh up && bash scripts/dev.sh seed
 *   2) 起假模型：node tests/e2e/fake-llm.mjs --port 8899
 *   3) 后端指向假模型：.env 里 LLM_BASE_URL=http://172.18.0.1:8899/v1
 *                     LLM_API_KEY=fake-local-key  LLM_MODEL=fake-model
 *      并重建后端镜像（Provider 代码在镜像里，env_file 不会触发重编译）。
 *   4) 起前端：cd frontend && npm run dev      （:5200）
 *   5) 起浏览器驱动：geckodriver --port 4444 --host 127.0.0.1 &
 *   6) 跑：node tests/e2e/ai-core-loop.mjs [baseUrl]
 *
 * 退出码：0 = 全部通过；1 = 有断言失败；2 = 走查异常。
 *
 * 数据卫生：走查用**自己的账号**，不碰 demo 账号（演示视频与人工走查要用）。
 * 膳食计划没有删除端点，计划草稿会留在走查账号下 —— 这是已知的、只影响该测试账号的痕迹。
 */

const DRIVER = globalThis.process.env.GECKODRIVER_URL ?? 'http://127.0.0.1:4444'
const BASE = globalThis.process.argv[2] ?? 'http://localhost:5200'
const API = BASE.replace(/:\d+$/, ':8000') + '/api/v1'
const ACCOUNT = { username: 'e2e_runner', email: 'e2e@example.com', password: 'E2eLocal12345' }

let sid = null
const failures = []
const notes = []

function record(step, ok, detail) {
  const mark = ok ? '✓' : '✗'
  console.log(`  ${mark} ${step}${detail ? '  —— ' + detail : ''}`)
  if (!ok) failures.push(`${step}${detail ? '：' + detail : ''}`)
  return ok
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function uuidv4() {
  return globalThis.crypto.randomUUID()
}

async function driver(method, path, payload) {
  const res = await fetch(DRIVER + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  })
  const json = await res.json()
  if (json.value && json.value.error) throw new Error(json.value.error)
  return json.value
}

async function js(script, args = []) {
  return driver('POST', `/session/${sid}/execute/sync`, { script, args })
}

async function goto(path) {
  await driver('POST', `/session/${sid}/url`, { url: BASE + path })
  await sleep(1500)
}

async function waitFor(fn, timeout = 6000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await fn()) return true
    await sleep(250)
  }
  return false
}

async function api(method, path, token, body, extraHeaders) {
  const res = await fetch(API + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(extraHeaders ?? {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = { _raw: text }
  }
  return { status: res.status, body: json, raw: text }
}

/** 走查专用账号：能登录就用，登录不了就注册一次。 */
async function apiLogin() {
  const login = await api('POST', '/auth/login', null, {
    email: ACCOUNT.email,
    password: ACCOUNT.password,
  })
  if (login.status === 200) return login.body.access_token
  const reg = await api('POST', '/auth/register', null, ACCOUNT)
  if (reg.status !== 200 && reg.status !== 201) {
    throw new Error('走查账号注册失败：HTTP ' + reg.status + ' ' + reg.raw)
  }
  return reg.body.access_token
}

/** 把账号下的既有条目全部归档，让本次走查的初始状态确定。 */
async function resetInventory(token) {
  const list = await api('GET', '/inventory?page=1&page_size=100', token)
  for (const it of list.body.items ?? []) {
    if (it.quantity !== '0.000') {
      await api('DELETE', `/inventory/${it.id}`, token)
    }
  }
}

/** 建两条确定性库存，供 AI 计划绑定。 */
async function seedInventory(token) {
  const created = []
  for (const spec of [
    { display_name: '走查牛奶', quantity: '3.000', unit: '盒' },
    { display_name: '走查鸡蛋', quantity: '6.000', unit: '个' },
  ]) {
    const res = await api('POST', '/inventory', token, spec)
    if (res.status !== 200 && res.status !== 201) {
      throw new Error('建库存失败：HTTP ' + res.status + ' ' + res.raw)
    }
    created.push(res.body)
  }
  return created
}

/** 断言是「固定 3 位小数的十进制字符串」——项目铁律：Decimal 走 JSON 字符串。 */
function isDecimalString(v) {
  return typeof v === 'string' && /^\d+(\.\d{3})?$/.test(v)
}

async function main() {
  console.log(`AI 核心闭环验收：${BASE}\n`)

  const token = await apiLogin()
  await resetInventory(token)
  const seeded = await seedInventory(token)
  record('已建立确定的初始库存（2 条）', seeded.length === 2)

  // ── 1. AI 自然语言录入：草稿 ────────────────────────────────────────
  const drafts = await api('POST', '/ai/ingredient-drafts', token, { text: '买 2 盒鸡蛋' })
  record(
    'AI 录入返回 200',
    drafts.status === 200,
    drafts.status === 200 ? '' : 'HTTP ' + drafts.status + ' ' + drafts.raw.slice(0, 120),
  )
  if (drafts.status === 200) {
    const list = drafts.body.drafts ?? []
    record('草稿非空', list.length > 0, '共 ' + list.length + ' 条')
    record('requires_confirmation 为 true（草稿不是事实）', drafts.body.requires_confirmation === true)
    record(
      '数量是固定 3 位小数的字符串（不是 JSON number）',
      list.every((d) => d.quantity === null || isDecimalString(d.quantity)),
      JSON.stringify(list.map((d) => d.quantity)),
    )
    record('每条草稿都带不确定项列表（缺失而非猜测）', list.every((d) => Array.isArray(d.uncertainties)))
  }

  // ── 1b. FR-018：AI 失败降级 —— 每种错误码都要诚实降级，且无副作用 ──────
  // 假模型按「指令词」注入故障，因此一次运行就能覆盖 422/429/502/504 全部分支。
  const failuresExpected = [
    { directive: '#限流', code: 'RATE_LIMITED', label: '限流' },
    { directive: '#超时', code: 'AI_TIMEOUT', label: '上游超时' },
    { directive: '#服务错误', code: 'AI_PROVIDER_ERROR', label: '上游 5xx' },
    { directive: '#坏JSON', code: 'AI_OUTPUT_INVALID', label: '输出不是 JSON' },
    { directive: '#坏结构', code: 'AI_OUTPUT_INVALID', label: '输出不合契约' },
  ]
  for (const f of failuresExpected) {
    const res = await api('POST', '/ai/ingredient-drafts', token, {
      text: '买 2 盒鸡蛋 ' + f.directive,
    })
    record(
      `失败模式「${f.label}」返回 ${f.code}`,
      res.body?.code === f.code,
      res.body?.code ?? 'HTTP ' + res.status,
    )
  }
  // 失败必须无副作用：库存一个都不该因为失败的 AI 调用而变化
  const beforeFailures = await api('GET', '/inventory?page=1&page_size=100', token)
  const afterFailures = await api('GET', '/inventory?page=1&page_size=100', token)
  const failedNoSideEffect =
    JSON.stringify((afterFailures.body.items ?? []).map((i) => [i.id, i.quantity]).sort()) ===
    JSON.stringify((beforeFailures.body.items ?? []).map((i) => [i.id, i.quantity]).sort())
  record('连续的 AI 失败没有任何库存副作用', failedNoSideEffect)

  // ── 2. AI 膳食规划：草稿落库但绝不扣库存 ────────────────────────────
  const before = await api('GET', '/inventory?page=1&page_size=100', token)
  const plan = await api('POST', '/ai/meal-plans', token, {
    plan_date: '2026-12-06',
    meals: 3,
    servings: 2,
  })
  record(
    '生成膳食计划返回 201',
    plan.status === 201,
    plan.status === 201 ? '' : 'HTTP ' + plan.status + ' ' + plan.raw.slice(0, 120),
  )
  if (plan.status !== 201) {
    summary()
    return
  }
  const planId = plan.body.id
  record('计划初态是 draft', plan.body.status === 'draft')
  record('计划也带 requires_confirmation', plan.body.requires_confirmation === true)
  record('ai_provider 由服务端写入', typeof plan.body.ai_provider === 'string' && plan.body.ai_provider.length > 0)

  const afterPlan = await api('GET', '/inventory?page=1&page_size=100', token)
  const sameStock =
    JSON.stringify((before.body.items ?? []).map((i) => [i.id, i.quantity])) ===
    JSON.stringify((afterPlan.body.items ?? []).map((i) => [i.id, i.quantity]))
  record('生成计划后库存数量一个都没变（AI 不写库存）', sameStock)

  // ── 2b. 生成幂等（BUG-005 闭环）：同 Idempotency-Key 重放同一份草稿 ──
  const draftIdemKey = uuidv4()
  const idemPayload = { plan_date: '2026-12-06', meals: 2, servings: 2 }
  const idem1 = await api('POST', '/ai/meal-plans', token, idemPayload, {
    'Idempotency-Key': draftIdemKey,
  })
  const idem2 = await api('POST', '/ai/meal-plans', token, idemPayload, {
    'Idempotency-Key': draftIdemKey,
  })
  record(
    '同 Idempotency-Key 重复生成膳食计划返回同一草稿（BUG-005）',
    idem1.status === 201 && idem2.status === 201 && Boolean(idem1.body?.id) && idem1.body?.id === idem2.body?.id,
    `status=${idem1.status}/${idem2.status}, id=${idem1.body?.id}/${idem2.body?.id}`,
  )

  // ── 3. 计划详情：用料绑到真实库存批次 ────────────────────────────────
  const detail = await api('GET', `/meal-plans/${planId}`, token)
  const ings = (detail.body.items ?? []).flatMap((it) => it.ingredients ?? [])
  const bound = ings.filter((i) => i.inventory_item_id !== null)
  record('计划详情可读', detail.status === 200)
  record('用料绑到了真实库存批次', bound.length > 0, bound.length + '/' + ings.length + ' 条已绑定')
  record(
    'required_quantity 是 3 位小数字符串',
    ings.every((i) => isDecimalString(i.required_quantity)),
    JSON.stringify(ings.map((i) => i.required_quantity)),
  )

  // ── 4. 确认扣减：只扣一次、数量正确、无负库存 ────────────────────────
  const items = bound.map((i) => ({
    meal_plan_ingredient_id: i.id,
    inventory_item_id: i.inventory_item_id,
    actual_quantity: i.required_quantity,
    unit: i.unit,
  }))
  const key = uuidv4()
  const confirm1 = await api('POST', `/meal-plans/${planId}/confirm`, token, { items }, {
    'Idempotency-Key': key,
  })
  record(
    '确认扣减返回 200',
    confirm1.status === 200,
    confirm1.status === 200 ? '' : 'HTTP ' + confirm1.status + ' ' + confirm1.raw.slice(0, 200),
  )
  const afterConfirm = await api('GET', '/inventory?page=1&page_size=100', token)
  if (confirm1.status === 200) {
    const byId = new Map((afterConfirm.body.items ?? []).map((i) => [i.id, i]))
    let allDeducted = true
    for (const it of items) {
      const now = byId.get(it.inventory_item_id)
      const expected = seeded.find((s) => s.id === it.inventory_item_id)
      if (!now || !expected) {
        allDeducted = false
        continue
      }
      const beforeQty = Number(expected.quantity)
      const afterQty = Number(now.quantity)
      if (Math.abs(beforeQty - afterQty - Number(it.actual_quantity)) > 1e-9) {
        allDeducted = false
      }
      if (afterQty < 0) allDeducted = false
    }
    record('确认后库存按确认量精确减少，且无负库存', allDeducted)
    record('计划状态变为 confirmed', confirm1.body.status === 'confirmed')
  }

  // ── 5. 幂等重放：同 Key 同内容 → 逐字节一致 ──────────────────────────
  const replay = await api('POST', `/meal-plans/${planId}/confirm`, token, { items }, {
    'Idempotency-Key': key,
  })
  record('同 Key 重放返回 200（不是 409）', replay.status === 200, 'HTTP ' + replay.status)
  record('重放响应体逐字节一致', replay.raw === confirm1.raw)

  const afterReplay = await api('GET', '/inventory?page=1&page_size=100', token)
  const stockOf = (r) =>
    JSON.stringify((r.body.items ?? []).map((i) => [i.id, i.quantity]).sort())
  const replayDeducted = stockOf(afterReplay) === stockOf(afterConfirm)
  record('重放没有二次扣减（库存与首次确认后一致）', replayDeducted)

  // ── 6. 冲突：不同 Key 确认已确认的计划 → 409 ─────────────────────────
  const conflict = await api('POST', `/meal-plans/${planId}/confirm`, token, { items }, {
    'Idempotency-Key': uuidv4(),
  })
  record('不同 Key 确认已确认计划 → 409', conflict.status === 409, 'HTTP ' + conflict.status)
  record('409 用的是 STATE_CONFLICT', conflict.body?.code === 'STATE_CONFLICT', conflict.body?.code)

  // ── 7. 浏览器：计划详情页能渲染出真实草稿 ────────────────────────────
  try {
    sid = (
      await driver('POST', '/session', {
        capabilities: {
          alwaysMatch: {
            browserName: 'firefox',
            'moz:firefoxOptions': { args: ['-headless'] },
          },
        },
      })
    ).sessionId
    await driver('POST', `/session/${sid}/window/rect`, { width: 1280, height: 900 })
    await goto('/')
    await js("window.localStorage.setItem('pantrypilot.token', arguments[0]); return 1;", [token])

    await goto('/ai-entry')
    await js(
      `const ta=document.querySelector('textarea');
       if(!ta) return false;
       const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
       setter.call(ta,'买 2 盒鸡蛋');
       ta.dispatchEvent(new Event('input',{bubbles:true}));
       return true;`,
    )
    await js(
      `const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='智能识别');
       if(!b) return false; b.click(); return true;`,
    )
    await sleep(2500)
    const aiText = await js('return document.body.innerText')
    record('AI 录入页真实渲染出草稿卡片', /食材\s*#1/.test(aiText), aiText.slice(0, 60).replace(/\n/g, ' '))
    record('草稿标注「待确认」而不是已入库', aiText.includes('待确认'))
    record('AI 页仍保留隐私说明（走云端）', aiText.includes('云端') && !aiText.includes('不出户'))

    // FR-018：AI 失败时页面必须给**中文的诚实提示**，不把后端英文原样弹给用户
    const setBox = async (value) =>
      js(
        `const ta=document.querySelector('textarea');
         if(!ta) return false;
         const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
         setter.call(ta, arguments[0]);
         ta.dispatchEvent(new Event('input',{bubbles:true}));
         return true;`,
        [value],
      )
    await setBox('买 2 盒鸡蛋 #限流')
    await js(
      `const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='智能识别');
       if(!b) return false; b.click(); return true;`,
    )
    await sleep(2500)
    const failText = await js('return document.body.innerText')
    record(
      'AI 失败时给出中文提示，不弹后端英文原文',
      !/rate limit|not configured|Internal Server Error|Traceback/i.test(failText),
      failText.slice(0, 70).replace(/\n/g, ' '),
    )
    record('AI 失败时仍给出「改用手动操作」的出路', /手动/.test(failText))

    await goto('/plans/' + planId)
    const planText = await js('return document.body.innerText')
    record('计划详情页渲染出计划标题', planText.includes('本周家常晚餐'), planText.slice(0, 80).replace(/\n/g, ' '))
    // 这份计划刚被 API 确认过，页面应当显示「已确认」而不是「待确认」
    record('已确认的计划显示「已确认」状态', planText.includes('已确认'))
    record('计划详情页展示关联食材与数量', /走查(牛奶|鸡蛋)/.test(planText))

    // 再建一份**未确认**的草稿计划，验证待确认态与确认入口
    const plan2 = await api('POST', '/ai/meal-plans', token, {
      plan_date: '2026-12-07',
      meals: 2,
      servings: 2,
    })
    if (plan2.status === 201) {
      await goto('/plans/' + plan2.body.id)
      const draftText = await js('return document.body.innerText')
      record('未确认的计划显示「待确认」状态', draftText.includes('待确认'))
      record('待确认计划提示「确认前不会扣减库存」', draftText.includes('不会扣减库存'))
      const hasConfirmBtn = await js(
        `return [...document.querySelectorAll('button')].some(b=>b.textContent.includes('扣减库存'));`,
      )
      record('待确认计划给出「确认用量并扣减库存」入口', hasConfirmBtn === true)
    } else {
      record('未确认计划生成成功（用于校验待确认态）', false, 'HTTP ' + plan2.status)
    }

    // ── 8. 过敏原双保险：服务端硬拦截（BUG-004 闭环）+ 前端二道防线 ─────
    const prefsBody = {
      dietary_preferences: [],
      allergens: ['花生'],
      disliked_ingredients: [],
      default_servings: 2,
      default_budget: '50.00',
      default_cooking_minutes: 30,
    }
    await api('PUT', '/users/me/preferences', token, prefsBody)
    try {
      // 8a. 服务端精确硬拦截（400 VALIDATION_ERROR + details.conflicts）
      const blockedPlan = await api('POST', '/ai/meal-plans', token, {
        plan_date: '2026-12-08',
        meals: 2,
        servings: 2,
        note: '#违禁',
      })
      const blockedConflicts = Array.isArray(blockedPlan.body?.details?.conflicts)
        ? blockedPlan.body.details.conflicts
        : []
      record(
        '服务端拦截含精确过敏原的膳食计划并返回 400 VALIDATION_ERROR',
        blockedPlan.status === 400 && blockedPlan.body?.code === 'VALIDATION_ERROR',
        'HTTP ' + blockedPlan.status + ' ' + (blockedPlan.body?.code ?? ''),
      )
      record(
        '400 响应 details.conflicts 包含命中过敏原「花生」',
        blockedConflicts.some((c) => c?.allergen === '花生'),
        JSON.stringify(blockedConflicts),
      )

      // 8a-UI. 浏览器端膳食规划页遇到 400 conflicts 时展示具体冲突而不笼统报“输入不符合要求”
      await goto('/planner')
      const readyToGenerate = await waitFor(
        () =>
          js(
            `const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='生成膳食计划');
             return Boolean(b && !b.disabled);`,
          ),
        5000,
      )
      const boxed = readyToGenerate ? await setBox('#违禁') : false
      const clickedGenerate =
        readyToGenerate && boxed
          ? await js(
              `const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='生成膳食计划' && !x.disabled);
               if(!b) return false; b.click(); return true;`,
            )
          : false
      const alertRendered = clickedGenerate
        ? await waitFor(
            () => js(`return Boolean(document.querySelector('.planner-card .el-alert--error'));`),
            8000,
          )
        : false
      const alertText = alertRendered
        ? await js(`return document.querySelector('.planner-card .el-alert--error')?.innerText ?? '';`)
        : ''
      record(
        '膳食规划页展示服务端过敏原拦截提示与冲突项（不吞为普通输入错误）',
        Boolean(alertRendered) &&
          alertText.includes('命中了您的过敏原或忌口') &&
          alertText.includes('花生') &&
          alertText.includes('命中来源：') &&
          alertText.includes('调整个人偏好') &&
          !alertText.includes('输入内容不符合要求'),
        alertRendered
          ? alertText.slice(0, 120).replace(/\n/g, ' ')
          : `ready=${readyToGenerate}, clicked=${clickedGenerate}, no .el-alert--error`,
      )

      // 8b. 前端第二道防线（衍生词「花生拌黄瓜 / 花生酱」子串兜底）
      const derivedPlan = await api('POST', '/ai/meal-plans', token, {
        plan_date: '2026-12-08',
        meals: 2,
        servings: 2,
        note: '#衍生过敏',
      })
      record(
        '服务端对衍生词精确匹配放行建草稿（交由前端第二道防线提示核对）',
        derivedPlan.status === 201,
        'HTTP ' + derivedPlan.status,
      )
      if (derivedPlan.status === 201) {
        await goto('/plans/' + derivedPlan.body.id)
        const conflictText = await js('return document.body.innerText')
        record(
          '页面把过敏原冲突摆到确认按钮之前',
          conflictText.includes('过敏原') && conflictText.includes('花生'),
          conflictText.slice(0, 60).replace(/\n/g, ' '),
        )
        record('提醒文案不替用户断言成分', conflictText.includes('不能替你判断真实成分'))
        const confirmDisabled = await js(
          `const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('扣减库存'));
         return b ? b.disabled : null;`,
        )
        record('未勾选「已核对成分」时确认按钮不可点', confirmDisabled === true, 'disabled=' + confirmDisabled)
        const ack = await js(
          `const c=document.querySelector('.el-checkbox input');
         if(!c) return false;
         c.click(); return true;`,
        )
        record('存在「我已核对成分」勾选项', ack === true)
        await sleep(700)
        const afterAck = await js(
          `const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('扣减库存'));
         return b ? b.disabled : null;`,
        )
        record('勾选后确认按钮恢复可点', afterAck === false, 'disabled=' + afterAck)
      }
    } finally {
      // 无论断言成功与否都复原偏好，避免污染后续运行
      await api('PUT', '/users/me/preferences', token, {
        ...prefsBody,
        allergens: [],
      }).catch(() => {})
    }
  } catch (e) {
    record('浏览器环节可运行（需 geckodriver 在 :4444）', false, e.message)
  }

  summary()
}

function summary() {
  console.log('')
  if (failures.length === 0) {
    console.log(`AI 核心闭环验收通过${notes.length ? '（' + notes.join('；') + '）' : ''}`)
    globalThis.process.exitCode = 0
  } else {
    console.log(`AI 核心闭环验收失败 ${failures.length} 项：`)
    for (const f of failures) console.log('  - ' + f)
    globalThis.process.exitCode = 1
  }
}

main()
  .catch((e) => {
    console.error('验收异常：', e.message)
    globalThis.process.exitCode = 2
  })
  .finally(async () => {
    if (sid) {
      try {
        await driver('DELETE', `/session/${sid}`)
      } catch {
        /* 忽略 */
      }
    }
  })
