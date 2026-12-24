/**
 * 假模型服务（OpenAI 兼容 /chat/completions）。
 *
 * 为什么需要它：后端的 Provider 工厂已在 PR #45 接上真实模型，但仓库里没有
 * 配置 `LLM_API_KEY`，于是**所有 `/ai/*` 调用只会走到 502 降级**——
 * 前端的「AI 成功路径」从没被真实执行过，AT-04/AT-05/AT-06 三个验收场景
 * 因此一直停在「待补模型服务商配置」。
 *
 * 这个脚本扮演一个 OpenAI 兼容端点，让后端在**不接任何真实厂商、不花一分钱**
 * 的前提下走完完整的成功路径，从而把下列场景变成可重复的自动化验收：
 *   - AI 自然语言录入 → 草稿卡片 → 确认入库
 *   - AI 膳食规划 → 计划详情页 → 确认扣减库存
 *   - 幂等重放逐字节一致
 *   - 失败降级：422 / 429 / 502 / 504
 *
 * 它只是**测试替身**，不属于产品代码：
 *   - 不写数据库、不扣库存（铁律：AI 只给建议）
 *   - 不入前端产物（不进 vite 构建，不被业务代码 import）
 *   - 不把任何密钥写进仓库
 *
 * 用法：
 *   node tests/e2e/fake-llm.mjs --port 8899 [--mode ok]
 *   --mode: ok | rate_limited | timeout | invalid_json | invalid_schema | server_error
 *
 * 后端接入方式（本地 docker 栈）：
 *   LLM_BASE_URL=http://172.18.0.1:8899/v1   # 宿主机在 compose 网关上的地址
 *   LLM_API_KEY=fake-local-key              # 占位即可，适配器只把它放进请求头
 *   LLM_MODEL=fake-model
 */

import http from 'node:http'

const args = globalThis.process.argv.slice(2)
function argOf(name, fallback) {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const PORT = Number(argOf('--port', '8899'))
const MODE = argOf('--mode', 'ok')

const INGEST_SYSTEM_MARK = '家庭食材库存助手'
const PLAN_SYSTEM_MARK = '家庭膳食规划助手'

/** 把模型输出包成 OpenAI 兼容的响应信封。 */
function chatContent(content) {
  return {
    id: 'chatcmpl-fake',
    object: 'chat.completion',
    created: 1700000000,
    model: 'fake-model',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content },
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  }
}

/** 从提示词里取回被分隔区包住的用户原始输入。 */
function extractUserData(text) {
  const m = /<<<USER_DATA>>>\n?([\s\S]*?)\n?<<<END_USER_DATA>>>/.exec(text ?? '')
  return m ? m[1].trim() : ''
}

/**
 * 解析提示词里的库存行，格式由 backend/app/ai/prompts.py 固定：
 *   `- 鸡蛋: 12.000 个，到期 2026-12-08（状态 正常）`
 * 名字与单位必须**逐字**回给模型，服务端才能用
 * `(display_name.casefold(), unit)` 绑定到真实库存条目。
 */
function parseInventoryLines(text) {
  const out = []
  for (const raw of (text ?? '').split('\n')) {
    const line = raw.trim()
    if (!line.startsWith('- ')) continue
    const body = line.slice(2)
    // 后缀有两段，缺一不可：「，到期 YYYY-MM-DD」可选，「（状态 X）」总是有
    const head = body.split('，到期 ')[0].split('（状态 ')[0]
    const m = /^([^:]+):\s*(\S+)\s+(.*)$/.exec(head)
    if (!m) continue
    const name = m[1].trim()
    const quantity = m[2].trim()
    const unit = m[3].trim()
    if (!name || !unit) continue
    out.push({ name, quantity, unit })
  }
  return out
}

// 常见单位：中文里「数量 + 单位 + 名称」之间**没有空格**（"2 盒鸡蛋"），
// 靠正则贪婪切分会把「盒鸡」当单位。改成按单位表识别，才能切出 name/unit。
const KNOWN_UNITS = [
  '千克', '公斤', '毫升', '克', '斤', '个', '盒', '袋', '瓶', '罐', '把', '只',
  '条', '头', '颗', '根', '块', '片', '支', '本', '双', '份', '升', 'kg', 'g', 'ml', 'L',
]

/** 从「买 2 盒鸡蛋」这类话里抽出数量与单位，尽量给出可用的草稿。 */
function parsePurchaseIntent(text) {
  const m = /(\d+(?:\.\d+)?)\s*(.*)$/.exec(text ?? '')
  if (!m) return null
  const quantity = m[1]
  let rest = m[2].trim()
  if (!rest) return null
  // 剥掉开头的动词/介词（买、买来、还有、剩……）
  rest = rest.replace(/^(买|买来|还有|剩|有|要|订)\s*/, '')
  let unit = null
  for (const u of KNOWN_UNITS) {
    if (rest.startsWith(u)) {
      unit = u
      rest = rest.slice(u.length)
      break
    }
  }
  const name = rest.replace(/^[的和与跟及\s]+/, '').replace(/[，。,.]$/, '').trim()
  if (!name) return null
  return { name, quantity, unit }
}

function buildIngredientDrafts(userText) {
  const intent = parsePurchaseIntent(userText)
  const drafts = []
  if (intent) {
    drafts.push({
      name: intent.name,
      quantity: intent.quantity,
      unit: intent.unit,
      category: null,
      purchase_date: null,
      expiry_date: null,
      storage_location: null,
      uncertainties: intent.unit ? [] : ['未识别单位，请确认'],
    })
  }
  // 固定再给一条带不确定项的草稿，用来验证前端「不确定项显式展示」的路��
  drafts.push({
    name: '青菜',
    quantity: '1',
    unit: '把',
    category: '蔬菜',
    purchase_date: null,
    expiry_date: null,
    storage_location: '冷藏',
    uncertainties: ['未提及到期日，请按实际购买时间补充'],
  })
  return { drafts }
}

/** 从提示词里取用户声明的过敏原（格式由 prompts.py 固定）。 */
function parseAllergens(text) {
  const m = /过敏原\(严禁使用\):\s*(.*)/.exec(text ?? '')
  if (!m) return []
  const raw = m[1].trim()
  if (!raw || raw === '无') return []
  return raw.split(',').map((s) => s.trim()).filter(Boolean)
}

function buildMealPlan(userText) {
  const inventory = parseInventoryLines(userText)
  const picked = inventory.slice(0, 2)
  const recipes = []
  if (picked.length > 0) {
    recipes.push({
      name: '家常小炒',
      servings: 2,
      estimated_minutes: 20,
      ingredients: picked.map((it) => ({
        name: it.name,
        quantity: '1',
        unit: it.unit,
        optional: false,
      })),
      steps: ['洗净备料', '热锅下油', '翻炒调味', '装盘'],
    })
  } else {
    // 库存为空：给一条无法绑定的用料，验证「缺料」标记
    recipes.push({
      name: '清炒时蔬',
      servings: 2,
      estimated_minutes: 10,
      ingredients: [{ name: '青菜', quantity: '1', unit: '把', optional: false }],
      steps: ['清洗', '爆炒'],
    })
  }
  // 「#违禁」指令：让模型返回用料名**精确等于**过敏原的菜品，验证服务端 BUG-004 精确硬拦截；
  // 「#衍生过敏」指令：返回含过敏原关键词的衍生名（「花生拌黄瓜」「花生酱」），
  // 用于验证服务端精确匹配放行后、前端子串扫描（第二道防线）仍能拦在确认扣减前。
  const allergens = parseAllergens(userText)
  if ((userText ?? '').includes('#违禁') && allergens.length > 0) {
    recipes.push({
      name: allergens[0] + '拌黄瓜',
      servings: 2,
      estimated_minutes: 10,
      ingredients: [{ name: allergens[0], quantity: '1', unit: '克', optional: false }],
      steps: ['处理食材', '拌匀'],
    })
  } else if ((userText ?? '').includes('#衍生过敏') && allergens.length > 0) {
    recipes.push({
      name: allergens[0] + '拌黄瓜',
      servings: 2,
      estimated_minutes: 10,
      ingredients: [{ name: allergens[0] + '酱', quantity: '1', unit: '勺', optional: false }],
      steps: ['处理食材', '拌匀'],
    })
  }
  return {
    title: '本周家常晚餐',
    recipes,
    missing_items: [{ name: '生抽', quantity: '1', unit: '瓶' }],
    constraint_notes: [],
    warnings: [],
  }
}

/**
 * 故障注入：让前端能测到每一种降级分支。
 *
 * 两种触发方式：
 *   1) 进程级 `--mode`：整份服务固定一种故障（适合单独复现某一条）。
 *   2) 请求级「指令词」：用户输入里带 `#限流` / `#超时` / `#服务错误` /
 *      `#坏JSON` / `#坏结构` 时，本次请求返回对应故障。
 *      指令词方式让**同一次运行**里就能把 422/429/502/504 全测一遍，
 *      不必反复重启服务。
 */
const FAULT_DIRECTIVES = [
  { key: '#限流', mode: 'rate_limited' },
  { key: '#rate-limit', mode: 'rate_limited' },
  { key: '#超时', mode: 'timeout' },
  { key: '#timeout', mode: 'timeout' },
  { key: '#服务错误', mode: 'server_error' },
  { key: '#server-error', mode: 'server_error' },
  { key: '#坏JSON', mode: 'invalid_json' },
  { key: '#bad-json', mode: 'invalid_json' },
  { key: '#坏结构', mode: 'invalid_schema' },
  { key: '#bad-schema', mode: 'invalid_schema' },
]

/** 从请求里解析出本次请求生效的故障模式。 */
function resolveMode(userText) {
  for (const d of FAULT_DIRECTIVES) {
    if ((userText ?? '').includes(d.key)) return d.mode
  }
  return MODE
}

function faultResponse(res, mode) {
  switch (mode) {
    case 'rate_limited':
      res.writeHead(429, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'rate limit exceeded' } }))
      return true
    case 'timeout':
      res.writeHead(504, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'gateway timeout' } }))
      return true
    case 'server_error':
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'upstream boom' } }))
      return true
    default:
      return false
  }
}

const server = http.createServer((req, res) => {
  if (req.method !== 'POST' || !req.url.startsWith('/v1/chat/completions')) {
    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { message: 'not found' } }))
    return
  }

  let raw = ''
  req.on('data', (c) => {
    raw += c
  })
  req.on('end', () => {
    let body
    try {
      body = JSON.parse(raw)
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'bad request' } }))
      return
    }

    const messages = Array.isArray(body.messages) ? body.messages : []
    const system = messages.find((m) => m.role === 'system')?.content ?? ''
    const user = messages.find((m) => m.role === 'user')?.content ?? ''

    // 本次请求生效的故障模式：请求级指令词优先于进程级 --mode
    const mode = resolveMode(extractUserData(user))
    if (faultResponse(res, mode)) return

    let payload
    if (system.includes(INGEST_SYSTEM_MARK)) {
      payload = buildIngredientDrafts(extractUserData(user))
    } else if (system.includes(PLAN_SYSTEM_MARK)) {
      payload = buildMealPlan(user)
    } else {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'unknown prompt' } }))
      return
    }

    let content = JSON.stringify(payload)
    if (mode === 'invalid_json') {
      // 非 JSON 文本 → 后端 _extract_json 抛 AIOutputInvalidError
      content = '好的，我来分析一下你刚才说的东西。'
    } else if (mode === 'invalid_schema') {
      // JSON 但结构不合契约 → 后端 pydantic 校验失败，同样是 422
      content = JSON.stringify({ drafts: 'not-a-list' })
    }

    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(chatContent(content)))
  })
})

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[fake-llm] 监听 http://0.0.0.0:${PORT}/v1/chat/completions（mode=${MODE}）`)
})
