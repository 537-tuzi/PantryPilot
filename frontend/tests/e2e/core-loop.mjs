/**
 * 核心闭环端到端走查（真实后端 + 真实浏览器）。
 *
 * 为什么需要它：`文档/09` §2 的验收场景 AT-01~AT-08 目前靠人工按清单点，
 * 不可重复、留不下机器可读的证据。这个脚本把它变成**可重复、可回归**的一条命令。
 *
 * 覆盖的核心闭环：
 *   登录 → 首页 → 新增食材 → 筛选与深链 → 耗尽 vs 归档 → 临期 →
 *   AI 降级 → 偏好与 AI 关闭入口 → 采购清单 → 退出登录
 *
 * 用法：
 *   1) 起栈：bash scripts/dev.sh up && bash scripts/dev.sh seed
 *   2) 起前端：cd frontend && npm run dev      （:5200）
 *   3) 起浏览器驱动：geckodriver --port 4444 --host 127.0.0.1 &
 *   4) 跑：node tests/e2e/core-loop.mjs [baseUrl]
 *
 * 退出码：0 = 全部通过；1 = 有步骤失败。
 * 脚本会清理自己创建的食材与采购项，不留垃圾数据。
 *
 * 依赖：只用 node 内置 fetch + WebDriver 原生 HTTP 协议，不引入新依赖。
 */

const DRIVER = globalThis.process.env.GECKODRIVER_URL ?? 'http://127.0.0.1:4444'
const BASE = globalThis.process.argv[2] ?? 'http://localhost:5200'
const API = BASE.replace(/:\d+$/, ':8000') + '/api/v1'
// 走查用**自己的账号**，不去动 demo 账号 —— demo 是演示视频与人工走查要用的，
// 走查产生的归档条目留在 demo 上会污染演示数据。
// 账号不存在就注册（注册要求密码含大小写与数字）。
const E2E_ACCOUNT = { username: 'e2e_runner', email: 'e2e@example.com', password: 'E2eLocal12345' }
const RUN_ID = 'e2e' + Date.now().toString().slice(-6)

let sid = null
const failures = []
const notes = []

function record(step, ok, detail) {
  const mark = ok ? '✓' : '✗'
  const line = `  ${mark} ${step}${detail ? '  —— ' + detail : ''}`
  console.log(line)
  if (!ok) failures.push(`${step}${detail ? '：' + detail : ''}`)
  return ok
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 在页面里执行脚本。 */
function js(script, args = []) {
  return driver('POST', `/session/${sid}/execute/sync`, { script, args })
}

/** 按文本找按钮并点击。 */
async function clickText(text, scope = 'button') {
  const r = await js(
    `const els=[...document.querySelectorAll(${JSON.stringify(scope)})];
     const el=els.find(e=>e.textContent.trim().includes(${JSON.stringify(text)}));
     if(!el) return false;
     el.click(); return true;`,
  )
  await sleep(500)
  return r
}

/** 设置输入框的值（走原生 setter + input/change 事件，绕开 Vue 的 v-model 代理问题）。 */
async function setInput(el, value) {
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
}

async function goto(path) {
  await driver('POST', `/session/${sid}/url`, { url: BASE + path })
  await sleep(1400)
}

/** 走查专用账号：能登录就用，登录不了就注册一次。 */
async function apiLogin() {
  const login = await fetch(API + '/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: E2E_ACCOUNT.email, password: E2E_ACCOUNT.password }),
  })
  if (login.ok) return (await login.json()).access_token
  const reg = await fetch(API + '/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(E2E_ACCOUNT),
  })
  if (!reg.ok) throw new Error('走查账号注册失败：HTTP ' + reg.status)
  return (await reg.json()).access_token
}

async function apiGet(path, token) {
  const res = await fetch(API + path, { headers: { Authorization: 'Bearer ' + token } })
  return res.json()
}

/** 等待某个条件成立，返回是否成立。 */
async function waitFor(fn, timeout = 6000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await fn()) return true
    await sleep(250)
  }
  return false
}

async function main() {
  console.log(`核心闭环走查：${BASE}\n`)

  // ── 0. 前置：demo 登录 + 浏览器注入 token ────────────────────────────
  const token = await apiLogin()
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

  const name = '走查食材' + RUN_ID
  const shopName = '走查采购' + RUN_ID
  const findInventoryByName = async (targetName) => {
    const res = await apiGet(`/inventory?page=1&page_size=100&name=${encodeURIComponent(targetName)}`, token)
    return (res.items || []).filter((i) => i.display_name === targetName)
  }
  const listAllShopping = async () => {
    const all = []
    for (let p = 1; p <= 20; p++) {
      const res = await apiGet(`/shopping-items?page=${p}&page_size=100`, token)
      const batch = res.items || []
      all.push(...batch)
      if (batch.length < 100 || all.length >= (res.total ?? all.length)) {
        break
      }
    }
    return all
  }
  const cleanup = async () => {
    const shopList = await listAllShopping()
    for (const it of shopList) {
      if (it.display_name === shopName) {
        if (it.status !== 'cancelled') {
          await fetch(API + '/shopping-items/' + encodeURIComponent(it.id), {
            method: 'DELETE',
            headers: { Authorization: 'Bearer ' + token },
          })
        }
        await fetch(API + '/shopping-items/' + encodeURIComponent(it.id) + '?hard=true', {
          method: 'DELETE',
          headers: { Authorization: 'Bearer ' + token },
        })
      }
    }
    const invList = await findInventoryByName(name)
    for (const it of invList) {
      await fetch(API + '/inventory/' + encodeURIComponent(it.id), {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + token },
      })
    }
  }

  try {
    // ── 1. 登录态与首页 ────────────────────────────────────────────────
    await goto('/')
    const homeText = await js('return document.body.innerText')
    record('首页显示统计卡与统计日期', /当前在库/.test(homeText) && /统计日期/.test(homeText))
    record('首页标注了统计口径（不含已用完的食材）', homeText.includes('不含已用完的食材'))

    // ── 2. 新增食材 ────────────────────────────────────────────────────
    await goto('/inventory/new')
    const inputs = await js(
      `const items=[...document.querySelectorAll('.el-form-item')];
       const get=(label)=>{const it=items.find(i=>i.textContent.includes(label));
         return it?it.querySelector('input,textarea'):null;};
       const r=[];
       for(const l of ['名称','数量','单位']){const el=get(l); r.push(el?el.tagName:null);}
       return r;`,
    )
    record('新增表单有名称/数量/单位三个输入项', inputs.every((t) => t !== null), JSON.stringify(inputs))
    const setByLabel = async (label, value) => {
      const el = await js(
        `const items=[...document.querySelectorAll('.el-form-item')];
         const it=items.find(i=>i.textContent.includes(arguments[0]));
         return it?it.querySelector('input,textarea'):null;`,
        [label],
      )
      if (!el) return false
      await setInput(el, value)
      return true
    }
    await setByLabel('名称', name)
    await setByLabel('数量', '3.000')
    await setByLabel('单位', '个')
    await clickText('保存')
    const created = await waitFor(async () => (await findInventoryByName(name)).length > 0)
    record('新增的食材出现在列表里', created, name)
    const item = created ? (await findInventoryByName(name))[0] : null

  // ── 3. 筛选与深链 ──────────────────────────────────────────────────
  await goto('/inventory')
  await js(
    `const el=[...document.querySelectorAll('input')].find(i=>i.placeholder&&i.placeholder.includes('搜索'));
     if(!el) return false;
     const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
     setter.call(el,${JSON.stringify(name)});
     el.dispatchEvent(new Event('input',{bubbles:true}));
     return true;`,
  )
  await sleep(900) // 搜索框有 300ms 防抖
  const url1 = await driver('GET', `/session/${sid}/url`)
  record('筛选写回地址栏（可分享）', url1.includes('name='), url1.split('/inventory')[1] || '(无 query)')
  await goto('/inventory' + new URL(url1).search)
  const kept = await waitFor(async () => {
    const domState = await js(
      `const inp=[...document.querySelectorAll('input')].find(i=>i.placeholder&&i.placeholder.includes('搜索'));
       const rows=[...document.querySelectorAll('.inv-row')];
       return { val: inp ? inp.value : '', hasRow: rows.some(r=>r.textContent.includes(arguments[0])) };`,
      [name],
    )
    return domState.val === name && domState.hasRow
  })
  record('深链刷新后筛选仍然生效', kept)

  // ── 4. 耗尽 vs 归档 ────────────────────────────────────────────────
  if (item) {
    await goto('/inventory')
    // 先把筛选清掉，否则目标条目不在当前列表里
    await js(
      `const el=[...document.querySelectorAll('input')].find(i=>i.placeholder&&i.placeholder.includes('搜索'));
       if(!el) return false;
       const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
       setter.call(el,'');
       el.dispatchEvent(new Event('input',{bubbles:true}));
       return true;`,
    )
    await sleep(900)
    // 「耗尽」是每一行一个按钮，必须点**目标食材那一行**的（列表里有多行同名按钮）
    const opened = await js(
      `const rows=[...document.querySelectorAll('.inv-row, .inv-table .row, tbody tr, .row')];
       const row=rows.find(r=>r.textContent.includes(arguments[0]));
       const btn=row?[...row.querySelectorAll('button')].find(b=>b.textContent.trim()==='耗尽'):null;
       if(!btn) return false;
       btn.click(); return true;`,
      [name],
    )
    await sleep(700)
    // 对话框里先把目标数量一键置 0，再确认
    if (opened) {
      await clickText('一键耗尽')
      await clickText('确认耗尽')
    }
    const consumed = await waitFor(async () => {
      const l = await findInventoryByName(name)
      const it = l.find((i) => i.id === item.id)
      return it && it.quantity === '0.000'
    }, 4000)
    record('耗尽后数量归 0（条目仍在，只是不再计入在库）', consumed)
  } else {
    record('耗尽后数量归 0（条目仍在，只是不再计入在库）', false, '未找到新建的食材')
  }

  // ── 5. 临期页 ──────────────────────────────────────────────────────
  await goto('/expiry')
  const expiryText = await js('return document.body.innerText')
  record(
    '临期页显示过期/临期统计或空态',
    /已过期\s+\d+\s*项\s*·\s*临期\s+\d+\s*项|暂无临期或过期食材/.test(expiryText),
  )

  // ── 6. AI 降级（后端未接模型时必须诚实降级，不能弹原始英文） ─────────
  await goto('/ai-entry')
  await js(
    `const ta=document.querySelector('textarea');
     if(!ta) return false;
     const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
     setter.call(ta,'买 2 盒鸡蛋');
     ta.dispatchEvent(new Event('input',{bubbles:true}));
     return true;`,
  )
  await clickText('智能识别')
  await sleep(1500)
  const aiText = await js('return document.body.innerText')
  record(
    'AI 不可用时诚实降级（不弹原始英文错误）',
    !/AI provider is not configured|not configured|Internal Server Error/.test(aiText),
    aiText.includes('暂不可用') ? '提示「暂不可用」' : aiText.slice(0, 60).replace(/\n/g, ' '),
  )
  record(
    'AI 页面有隐私说明：说明走云端模型且不宣称"数据不出户"',
    aiText.includes('云端') && !aiText.includes('不出户') && !aiText.includes('本地处理'),
  )

  // ── 7. AI 关闭入口（R-08） ─────────────────────────────────────────
  await goto('/preferences')
  await js(
    `const sw=document.querySelector('.ai-switch-card .el-switch');
     if(!sw) return false;
     sw.click(); return true;`,
  )
  await sleep(800)
  await goto('/ai-entry')
  const offText = await js('return document.body.innerText')
  record('关掉 AI 开关后，AI 页显示已关闭', offText.includes('已关闭') || offText.includes('关闭'))
  await goto('/preferences')
  await js(
    `const sw=document.querySelector('.ai-switch-card .el-switch');
     if(!sw) return false;
     sw.click(); return true;`,
  )
  await sleep(800)

    // ── 8. 采购清单：勾选已购不自动入库 ─────────────────────────────────
    await goto('/shopping')
    const shopOk = await js(
      `const items=[...document.querySelectorAll('.el-form-item')];
       const get=(l)=>{const it=items.find(i=>i.textContent.includes(l));
         return it?it.querySelector('input'):null;};
       const n=get('名称'), q=get('数量'), u=get('单位');
       if(!n||!q||!u) return false;
       const set=(el,v)=>{Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(el,v);
         el.dispatchEvent(new Event('input',{bubbles:true}));};
       set(n,${JSON.stringify(shopName)}); set(q,'2.000'); set(u,'个');
       return true;`,
    )
    if (shopOk) await clickText('新增')
    await sleep(900)
    const shopCreated = await waitFor(async () => {
      const list = await listAllShopping()
      return list.some((i) => i.display_name === shopName)
    }, 4000)
    record('采购项新增成功', shopCreated, shopName)
    if (shopCreated) {
      const checked = await js(
        `const rows=[...document.querySelectorAll('.shop-row')];
         const row=rows.find(r=>r.textContent.includes(arguments[0]));
         const cb=row?row.querySelector('input[type="checkbox"]'):null;
         if(!cb) return false;
         cb.click(); return true;`,
        [shopName],
      )
      const purchased = checked
        ? await waitFor(async () => {
            const list = await listAllShopping()
            return list.some((i) => i.display_name === shopName && i.status === 'purchased')
          }, 4000)
        : false
      record('采购项可勾选为已购', purchased, shopName)
    } else {
      record('采购项可勾选为已购', false, '前置新增失败')
    }
    const inStock = await findInventoryByName(shopName)
    record('采购项勾选已购后仍未自动写入库存', inStock.length === 0)

    // ── 9. 退出登录 ────────────────────────────────────────────────────
    await goto('/')
    await js(
      `const t=document.querySelector('.user-trigger');
       if(!t) return false;
       t.click(); return true;`,
    )
    await sleep(900)
    await js(
      `const it=[...document.querySelectorAll('.el-dropdown-menu__item')].find(x=>x.textContent.includes('退出登录'));
       if(!it) return false;
       it.click(); return true;`,
    )
    await sleep(1200)
    const afterLogout = await driver('GET', `/session/${sid}/url`)
    const tokenLeft = await js("return localStorage.getItem('pantrypilot.token')")
    record('退出登录后跳回登录页', afterLogout.includes('/login'), afterLogout.split('5200').pop())
    record('退出登录后清掉本地 token', tokenLeft === null || tokenLeft === '')
  } catch (e) {
    // 异常也要进汇总：否则前面 record() 收集到的失败会被一起丢掉 ——
    // CI 里只看到一句「走查异常」，看不到到底哪几步挂了。
    failures.push(`走查异常：${e?.message || e}`)
  } finally {
    await cleanup().catch((err) => {
      console.warn('清理失败：', err?.message || err)
    })
  }
  notes.push('已清理本次走查创建的食材与采购项')

  // ── 汇总 ───────────────────────────────────────────────────────────
  console.log('')
  if (failures.length === 0) {
    console.log(`核心闭环走查通过（${notes.join('；')}）`)
    globalThis.process.exitCode = 0
  } else {
    console.log(`核心闭环走查失败 ${failures.length} 项：`)
    for (const f of failures) console.log('  - ' + f)
    globalThis.process.exitCode = 1
  }
}

main()
  .catch(async (e) => {
    console.error('走查异常：', e.message)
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
