/**
 * 首次使用走查：新账号逐页看**空态**。
 *
 * 为什么需要它：到目前为止所有验收都跑在**有数据的账号**上（demo 6 条 / e2e 账号若干条），
 * 所以每个页面的**空态**从未被当作第一现场检查过 —— 而新用户落地后看到的**全是空态**。
 * 项目末端门禁里有「易用性走查」，这是其中最容易被漏掉的一段。
 *
 * 它检查两件事：
 *   1. 新账号注册后能不能**自己走完核心闭环**（新增 → 看到 → 筛选 → 耗尽 → 归档）；
 *   2. 每个空态**有没有说清「现在该做什么」** —— 空态只写「暂无数据」而没有下一步指引，
 *      就是一次用户流失。
 *
 * 用法：
 *   1) 起栈 + 前端（:5200）
 *   2) geckodriver --port 4444 --host 127.0.0.1 &
 *   3) node tests/e2e/first-run-empty-states.mjs [baseUrl]
 *
 * 退出码：0 = 全通过；1 = 有问题；2 = 走查异常。
 *
 * 数据卫生：走查用**每次随机的新账号**，跑完把自己建的条目删掉；
 * 账号本身留着无害（后端没有删账号的端点），但条目会被清理。
 */

const DRIVER = globalThis.process.env.GECKODRIVER_URL ?? 'http://127.0.0.1:4444'
const BASE = globalThis.process.argv[2] ?? 'http://localhost:5200'
const API = BASE.replace(/:\d+$/, ':8000') + '/api/v1'
const RUN = Date.now().toString().slice(-8)
const ACCOUNT = {
  username: 'firstrun' + RUN,
  email: `firstrun${RUN}@example.com`,
  password: 'FirstRun12345',
}
const ITEM_NAME = '首次走查食材' + RUN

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

async function api(method, path, token, body) {
  const res = await fetch(API + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null }
}

async function pageText() {
  return js('return document.body.innerText')
}

/**
 * 逐页记录空态文案与「下一步指引」。
 *
 * `actionIn` 说明这一页的「下一步」长在哪 —— 三页形态不同，不能一把尺子量：
 *   - `empty`：空态组件内部就该给出路（库存、临期）；
 *   - `form` ：新增表单常驻在列表上方（采购清单），空态里没有按钮也算有出路；
 *   - `alert`：设置页本来就不是列表，没有空态容器，首设态用提示条说明（个人偏好）。
 */
const EMPTY_PAGES = [
  { path: '/inventory', expect: ['还没有添加任何食材'], name: '库存列表', actionIn: 'empty' },
  { path: '/expiry', expect: ['暂无临期或过期食材'], name: '临期管理', actionIn: 'empty' },
  { path: '/shopping', expect: ['采购清单还是空的'], name: '采购清单', actionIn: 'form' },
  { path: '/preferences', expect: ['尚未设置偏好'], name: '个人偏好', actionIn: 'alert' },
]

let phase = '启动'
async function main() {
  console.log(`首次使用走查：${BASE}\n新账号：${ACCOUNT.email}\n`)

  // ── 注册 ──────────────────────────────────────────────────────────────
  const reg = await api('POST', '/auth/register', null, ACCOUNT)
  if (reg.status !== 200 && reg.status !== 201) {
    console.error('注册失败：HTTP ' + reg.status)
    globalThis.process.exitCode = 2
    return
  }
  const token = reg.body.access_token
  record('新账号注册成功', true, ACCOUNT.email)

  phase = '创建浏览器会话'
  const cleanup = async () => {
    const inv = await api('GET', '/inventory?page=1&page_size=100', token)
    for (const it of inv.body?.items ?? []) {
      if (it.display_name === ITEM_NAME) {
        await api('DELETE', '/inventory/' + encodeURIComponent(it.id), token)
      }
    }
  }

  let cleaned = true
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
    await driver('POST', `/session/${sid}/window/rect`, { width: 1440, height: 900 })
    phase = '注入 token'
    await goto('/')
    await js("window.localStorage.setItem('pantrypilot.token', arguments[0]); return 1;", [token])

    // ── 空态逐页检查 ──────────────────────────────────────────────────────
    console.log('空态检查（新用户第一现场）')
    for (const page of EMPTY_PAGES) {
      phase = `空态 ${page.path}`
      await goto(page.path)
      const text = await pageText()
      const matched = page.expect.some((e) => text.includes(e))
      record(`${page.name} 空态文案可识别`, matched, matched ? '' : text.slice(0, 60).replace(/\n/g, ' '))
      // 空态有没有给出下一步指引 —— 必须按页面形态分别判定，
      // 否则页面头部随便一个按钮就会把这个断言变成空转。
      const emptyInfo = await js(
        `const box=document.querySelector('.el-empty');
         const acts=box?[...box.querySelectorAll('button,a')].filter(b=>b.textContent.trim().length>0 && !b.disabled):[];
         const form=document.querySelector('.shop-add-form, form, .el-form');
         return {
           present: Boolean(box),
           action: acts.length>0,
           actions: acts.map(b=>b.textContent.trim()),
           hasForm: Boolean(form && form.querySelector('input,textarea')),
         };`,
      )
      if (page.actionIn === 'empty') {
        record(`${page.name} 有空态容器`, emptyInfo.present === true)
        record(
          `${page.name} 空态给出下一步入口`,
          emptyInfo.action === true,
          emptyInfo.action ? (emptyInfo.actions || []).join('、') : '空态里没有任何可点的下一步',
        )
      } else if (page.actionIn === 'form') {
        record(`${page.name} 有空态容器`, emptyInfo.present === true)
        record(`${page.name} 常驻新增表单可直接填写`, emptyInfo.hasForm === true)
      } else {
        // 设置页不是列表：没有空态容器，首设态用提示条说明即可
        record(`${page.name} 首设态有说明`, matched)
      }
    }

    // ── 新用户能不能自己走完核心闭环 ──────────────────────────────────────
    console.log('核心闭环（以新用户身份）')
    phase = '新增表单'
    await goto('/inventory/new')
    const setByLabel = async (label, value) => {
      const el = await js(
        `const items=[...document.querySelectorAll('.el-form-item')];
         const it=items.find(i=>i.textContent.includes(arguments[0]));
         return it?it.querySelector('input,textarea'):null;`,
        [label],
      )
      if (!el) return false
      await js(
        `const el=arguments[0]; const v=arguments[1];
         const proto=el.tagName==='TEXTAREA'?window.HTMLTextAreaElement.prototype:window.HTMLInputElement.prototype;
         Object.getOwnPropertyDescriptor(proto,'value').set.call(el,v);
         el.dispatchEvent(new Event('input',{bubbles:true}));
         el.dispatchEvent(new Event('change',{bubbles:true}));
         return el.value;`,
        [el, value],
      )
      await sleep(200)
      return true
    }
    record('新增表单能填名称', await setByLabel('名称', ITEM_NAME))
    record('新增表单能填数量', await setByLabel('数量', '2.000'))
    record('新增表单能填单位', await setByLabel('单位', '盒'))
    await js(
      `const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='保存');
       if(!b) return false; b.click(); return true;`,
    )
    await sleep(1500)
    const list = await api('GET', '/inventory?page=1&page_size=100', token)
    const created = (list.body?.items ?? []).find((i) => i.display_name === ITEM_NAME)
    record('新用户新增的条目出现在列表里', Boolean(created), ITEM_NAME)

    // 新增后是否立刻能看到（不必手动刷新）
    await goto('/inventory')
    const afterAdd = await pageText()
    record('新增后列表里能看到它', afterAdd.includes(ITEM_NAME))
    // 数量与单位同屏
    record('数量与单位同时展示', afterAdd.includes('2盒'), '2 + 盒')

    // 筛选：自定义名称未收录在标准食材库，真实带分类参数筛选仍为空且页面给出诚实提示（BUG-010 已支持按标准名称自动关联）
    const cats = await api('GET', '/inventory/categories', token)
    if (cats.status === 200 && Array.isArray(cats.body) && cats.body.length > 0) {
      await goto('/inventory?category=' + encodeURIComponent(cats.body[0]))
      await sleep(500)
      const filteredText = await pageText()
      record(
        '按分类筛选未收录食材库的自定义名称，页面给出诚实提示并显示空态',
        filteredText.includes('已关联食材库') && filteredText.includes('没有符合筛选条件的食材'),
        'category=' + cats.body[0],
      )
      await goto('/inventory')
    } else {
      notes.push('食材库尚无分类，跳过分类筛选验证')
    }

    // 耗尽
    const consumed = await js(
      `const rows=[...document.querySelectorAll('tbody tr,.inv-row,.row')];
       const row=rows.find(r=>r.textContent.includes(arguments[0]));
       const btn=row?[...row.querySelectorAll('button')].find(b=>b.textContent.trim()==='耗尽'):null;
       if(!btn) return false; btn.click(); return true;`,
      [ITEM_NAME],
    )
    if (consumed) {
      await sleep(700)
      const dialog = await pageText()
      record('耗尽弹窗显示当前数量与单位', dialog.includes('2盒'), '当前数量：2盒')
      record('耗尽弹窗的目标数量也带单位', dialog.includes('（盒）'))
      await js(
        `const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='一键耗尽');
         if(!b) return false; b.click(); return true;`,
      )
      await sleep(500)
      await js(
        `const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()==='确认耗尽');
         if(!b) return false; b.click(); return true;`,
      )
      await sleep(1500)
      const after = await api('GET', '/inventory?page=1&page_size=100', token)
      const item = (after.body?.items ?? []).find((i) => i.display_name === ITEM_NAME)
      record('耗尽后数量归 0（条目仍在列表里）', item && item.quantity === '0.000')
    } else {
      record('找到耗尽按钮', false)
    }
  } finally {
    await cleanup().catch((err) => {
      cleaned = false
      console.warn('清理失败：', err?.message || err)
    })
  }
  notes.push(cleaned ? '已清理本次走查创建的条目' : '注意：本次走查条目自动清理未完成')
  console.log(
    '\n注意：库存删除是**软归档**（采购支持 ?hard=true 硬删除，但本脚本未建采购项） —— ' +
      '所以这次走查在库里留下的是「已归档」条目与一个一次性账号。彻底还原用：\n' +
      "  docker exec pantrypilot-db psql -U pantry -d pantrypilot -c \"\n" +
      "    DELETE FROM inventory_transactions WHERE inventory_item_id IN (\n" +
      "      SELECT id FROM inventory_items WHERE display_name LIKE '首次走查食材%');\n" +
      "    DELETE FROM inventory_items WHERE display_name LIKE '首次走查食材%';\n" +
      "    DELETE FROM users WHERE email LIKE 'firstrun%@example.com';\"",
  )

  console.log('')
  if (failures.length === 0) {
    console.log(`首次使用走查通过（${notes.join('；')}）`)
    globalThis.process.exitCode = 0
  } else {
    console.log(`首次使用走查发现 ${failures.length} 处问题：`)
    for (const f of failures) console.log('  - ' + f)
    globalThis.process.exitCode = 1
  }
}

main()
  .catch((e) => {
    console.error(`走查异常（阶段：${phase}）：`, e.message)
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
