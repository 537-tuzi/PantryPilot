/**
 * 演示分镜抓帧 + 校验（对应 `文档/09` §3 的「操作视频」交付物）。
 *
 * 为什么需要它：演示脚本 `docs/specs/2026-12-03-演示脚本.md` 是**给人看**的分镜，
 * 但「每一屏的预期画面」目前只靠人眼核对 —— 脚本和应用一旦漂移（比如文案改了、
 * 按钮挪了、确认框合并了），**没人会发现**，录出来的片子就会跟文档对不上。
 *
 * 这个脚本把 11 个分镜变成**可重复、可回归**的一次跑：
 *   逐场景驱动真实浏览器 → 断言脚本里承诺的画面确实出现 → 截图存证。
 * 任何一屏对不上就退出非 0，录制前先跑一遍即可确认「脚本与实际一致」。
 *
 * 它不是录屏工具（录屏需要真人和真浏览器窗口），而是**录制前的自检 + 参考帧**。
 *
 * 用法：
 *   1) 起栈：bash scripts/dev.sh up && bash scripts/dev.sh seed
 *   2) 起前端：cd frontend && npm run dev        （:5200）
 *   3) 起浏览器驱动：geckodriver --port 4444 --host 127.0.0.1 &
 *   4) 跑：node tests/e2e/capture-demo-scenes.mjs [baseUrl] [outDir]
 *      默认输出目录：<仓库根>/screenshots/demo-scenes/（已被 .gitignore 的 /screenshots/ 覆盖）
 *
 * 退出码：0 = 全部场景与脚本一致；1 = 有场景对不上。
 *
 * 数据卫生：走查用 **demo 账号**（画面要和演示视频一致），但会**创建并清理**自己造的数据
 * （一条带前缀的食材、一条采购项），不碰 demo 原有的 6 条种子数据。
 * 录制前建议先 `bash scripts/dev.sh seed` 把演示数据恢复到干净状态。
 *
 * ⚠️ 无头浏览器的截图**不含浏览器框**（没有真实地址栏）。脚本会在页面顶部叠加一条
 * 标注清楚的「当前 URL」提示条，方便核对深链 —— 它是**叠加层**，不是浏览器地址栏，
 * 不要把截图当成真实地址栏的证据。
 */

const DRIVER = globalThis.process.env.GECKODRIVER_URL ?? 'http://127.0.0.1:4444'
const BASE = globalThis.process.argv[2] ?? 'http://localhost:5200'
const OUT_DIR = globalThis.process.argv[3] ?? new URL('../../../screenshots/demo-scenes/', import.meta.url).pathname
const API = BASE.replace(/:\d+$/, ':8000') + '/api/v1'

const ACCOUNT = { email: 'demo@example.com', password: 'demo12345' }
const ITEM_NAME = '演示抓帧食材'
const SHOPPING_NAME = '演示抓帧采购'

let sid = null
const failures = []
const frames = []

function record(scene, ok, detail) {
  const mark = ok ? '✓' : '✗'
  console.log(`  ${mark} ${scene}${detail ? '  —— ' + detail : ''}`)
  if (!ok) failures.push(`${scene}${detail ? '：' + detail : ''}`)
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

/** 取当前页面文本（innerText）。 */
async function pageText() {
  return js('return document.body.innerText')
}

/** 跳到某个路径并等待渲染。 */
async function goto(path) {
  await driver('POST', `/session/${sid}/url`, { url: BASE + path })
  await sleep(1600)
}

/** 按可见文本找按钮并点击。 */
async function clickText(text, scope = 'button') {
  const r = await js(
    `const els=[...document.querySelectorAll(${JSON.stringify(scope)})];
     const el=els.find(e=>e.textContent.trim().includes(${JSON.stringify(text)}));
     if(!el) return false;
     el.click(); return true;`,
  )
  await sleep(600)
  return r
}

/** 设置输入框的值（原生 setter + input/change 事件，绕开 Vue 的 v-model 代理）。 */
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
  await sleep(250)
}

/** 按 label 文本找到表单里的输入控件。 */
async function inputByLabel(label) {
  return js(
    `const items=[...document.querySelectorAll('.el-form-item')];
     const it=items.find(i=>i.textContent.includes(arguments[0]));
     return it?it.querySelector('input,textarea'):null;`,
    [label],
  )
}

/**
 * 注入一条「当前 URL」提示条。
 *
 * 无头 Firefox 截图不含浏览器框，看不到地址栏 —— 演示脚本场景 4 的重点恰恰是
 * 「筛选写回地址栏」。这条叠加层让截图能反映真实 URL，但**明确标注**它是叠加层，
 * 避免被误当成浏览器地址栏的截图证据。
 */
async function showUrlOverlay() {
  await js(
    `const old=document.getElementById('__demo_url_overlay__');
     if(old) old.remove();
     const url=window.location.href;
     const bar=document.createElement('div');
     bar.id='__demo_url_overlay__';
     bar.textContent='当前 URL（无头截图无浏览器框，此为叠加层）: '+url;
     bar.style.cssText='position:fixed;left:0;right:0;bottom:0;z-index:99999;'
       +'background:#0f172a;color:#e2e8f0;font:13px/1.6 monospace;padding:6px 12px;';
     document.body.appendChild(bar);
     return url;`,
  )
  await sleep(250)
}

/** 截图存证。注意 geckodriver 的截图端点是 **GET**（不是 W3C 规范的 POST）。 */
async function shot(scene) {
  const b64 = await driver('GET', `/session/${sid}/screenshot`)
  const { writeFile, mkdir } = await import('node:fs/promises')
  await mkdir(OUT_DIR, { recursive: true })
  const file = `${OUT_DIR}${scene}.png`
  // 直接按 base64 落盘 —— 不用 Buffer（本仓 ESLint 未声明 Node 全局，no-undef 会报）
  await writeFile(file, b64, 'base64')
  const url = await driver('GET', `/session/${sid}/url`)
  frames.push({ scene, file, url })
  console.log(`    → 存帧 ${scene}.png`)
  return file
}

async function apiGet(path, token) {
  const res = await fetch(API + path, { headers: { Authorization: 'Bearer ' + token } })
  return res.json()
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

async function main() {
  console.log(`演示分镜抓帧：${BASE}\n输出目录：${OUT_DIR}\n`)

  // ── 0. 前置：登录 demo 账号 ───────────────────────────────────────────
  const login = await api('POST', '/auth/login', null, {
    email: ACCOUNT.email,
    password: ACCOUNT.password,
  })
  if (login.status !== 200) {
    console.error('demo 账号登录失败（先跑 bash scripts/dev.sh seed）：HTTP ' + login.status)
    globalThis.process.exitCode = 1
    return
  }
  const token = login.body.access_token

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

  // ── 场景 1 · 登录（走真实表单，不用注入 token）────────────────────────
  // 必须**真的走登录表单**：注入 token 的话路由守卫会直接放行，
  // 抓到的「登录页」其实是首页 —— 那一帧就没意义了。
  console.log('场景 1 · 登录')
  await goto('/login')
  const emailInput = await js(
    `const it=[...document.querySelectorAll('.el-form-item')].find(i=>i.textContent.includes('邮箱'));
     return it?it.querySelector('input'):null;`,
  )
  const passInput = await js(
    `const it=[...document.querySelectorAll('.el-form-item')].find(i=>i.textContent.includes('密码'));
     return it?it.querySelector('input'):null;`,
  )
  record('登录页有邮箱与密码输入项', Boolean(emailInput && passInput))
  await shot('01-login')
  if (emailInput && passInput) {
    await setInput(emailInput, ACCOUNT.email)
    await setInput(passInput, ACCOUNT.password)
    await clickText('登录')
    await sleep(2000)
  }
  const afterLogin = await driver('GET', `/session/${sid}/url`)
  record('登录后进入首页', afterLogin.includes('/') && !afterLogin.includes('/login'), afterLogin.split('5200')[-1])
  const homeText = await pageText()
  record('首页标注统计口径「不含已用完的食材」', homeText.includes('不含已用完的食材'))
  record('首页显示统计日期', homeText.includes('统计日期'))
  // 演示数据的预期数字（scripts/seed.py 灌的是 1 过期 3 临期）
  //
  // ⚠️ 这里必须**逐张卡**取值，不能用 `homeText.includes('6')` 那种兜底 ——
  // 那是**空断言**：页面上任何地方出现数字 6 都会通过，等于没有校验。
  //
  // 为什么要严格校验三个数：seed 的临期样例是 `today+1/+2/+3` 天，
  // **只在 3 天窗口内是「临期」**，之后全部变成「过期」。
  // 录制时若隔了几天才重跑 seed，页面数字就会是 6/0/4 —— 与脚本写的
  // 「临期 3 / 过期 1」对不上，录出来的视频会跟脚本打架。
  // 这个断言就是那道**过期探测器**：红了就说明该重跑 `bash scripts/dev.sh seed`。
  const homeStats = await js(`
    const out = {}
    for (const card of Array.from(document.querySelectorAll('.stat-card'))) {
      const label = (card.querySelector('.stat-label')?.textContent || '').trim()
      const value = (card.querySelector('.stat-value')?.textContent || '').trim()
      if (label) out[label] = value
    }
    return out
  `)
  const demoStatsOk =
    homeStats?.['当前在库'] === '6' && homeStats?.['临期'] === '3' && homeStats?.['过期'] === '1'
  record('首页统计数字符合演示数据（在库 6 / 临期 3 / 过期 1）', demoStatsOk,
    demoStatsOk
      ? '在库 6 / 临期 3 / 过期 1'
      : `实际 在库 ${homeStats?.['当前在库']} / 临期 ${homeStats?.['临期']} / 过期 ${homeStats?.['过期']}` +
        ' —— 演示数据的临期样例只有 3 天窗口（seed 灌的是 today+1/+2/+3）。' +
        '录制前先 `bash scripts/dev.sh seed` 重灌，别带着过期的数字去录。')
  await shot('02-home')

  // ── 场景 3 · 新增食材 ─────────────────────────────────────────────────
  console.log('场景 3 · 新增食材')
  await goto('/inventory/new')
  await setInput(await inputByLabel('名称'), ITEM_NAME)
  await setInput(await inputByLabel('数量'), '2.000')
  await setInput(await inputByLabel('单位'), '盒')
  await shot('03-add-form')
  await clickText('保存')
  await sleep(1200)
  const created = await apiGet('/inventory?page=1&page_size=100', token)
  const item = (created.items || []).find((i) => i.display_name === ITEM_NAME)
  record('新增的食材出现在列表里', Boolean(item), ITEM_NAME)
  if (item) {
    await goto('/inventory')
    const listText = await pageText()
    // 规范：数量与单位同时展示，且**展示去尾零**（2.000 → 2），原始串保留在接口层
    record('数量与单位同时展示（去尾零）', listText.includes('2盒'), '显示「2盒」而非「2.000盒」')
    await shot('04-inventory-list')
  }

  // ── 场景 4 · 筛选与深链（脚本重点：筛选写回地址栏）────────────────────
  console.log('场景 4 · 筛选与深链')
  await goto('/inventory')
  await js(
    `const el=[...document.querySelectorAll('select,input')].find(e=>e.placeholder&&e.placeholder.includes('搜索'));
     if(!el) return false;
     const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
     setter.call(el,'${ITEM_NAME}');
     el.dispatchEvent(new Event('input',{bubbles:true}));
     return true;`,
  )
  await sleep(1200) // 搜索框有 300ms 防抖
  const urlAfterFilter = await driver('GET', `/session/${sid}/url`)
  record('筛选写回地址栏', urlAfterFilter.includes('name='), urlAfterFilter.split('5200')[-1])
  await showUrlOverlay()
  await shot('05-deeplink-filter')
  await goto('/inventory?' + new URL(urlAfterFilter).search)
  const kept = await pageText()
  record('刷新后筛选仍然生效', kept.includes(ITEM_NAME))

  // ── 场景 5 · 编辑与并发保护 ───────────────────────────────────────────
  console.log('场景 5 · 编辑与并发保护')
  if (item) {
    await goto('/inventory/' + item.id + '/edit')
    const qtyInput = await js(
      `const items=[...document.querySelectorAll('.el-form-item')];
       const it=items.find(i=>i.textContent.includes('数量'));
       return it?it.querySelector('input'):null;`,
    )
    if (qtyInput) {
      await setInput(qtyInput, '1.500')
      await clickText('保存')
      await sleep(1000)
    }
    // 用过期版本号模拟并发冲突：前端 PATCH 必须带 expected_version
    const stale = await api('PATCH', '/inventory/' + item.id, token, {
      quantity: '1.000',
      expected_version: 1,
      reason: 'adjust',
    })
    record('用过期 version 提交返回 409', stale.status === 409, 'HTTP ' + stale.status)
    record('409 用的是 STATE_CONFLICT', stale.body?.code === 'STATE_CONFLICT', stale.body?.code)
    await goto('/inventory')
    await showUrlOverlay()
    await shot('06-inventory-list')
  } else {
    record('编辑与并发保护（未找到新建的食材，跳过）', false)
  }

  // ── 场景 6 · 耗尽 vs 归档（两个确认框文案不同）─────────────────────────
  console.log('场景 6 · 耗尽 vs 归档')
  if (item) {
    await goto('/inventory')
    const openedConsume = await js(
      `const rows=[...document.querySelectorAll('tbody tr,.inv-row,.row')];
       const row=rows.find(r=>r.textContent.includes(arguments[0]));
       const btn=row?[...row.querySelectorAll('button')].find(b=>b.textContent.trim()==='耗尽'):null;
       if(!btn) return false; btn.click(); return true;`,
      [ITEM_NAME],
    )
    await sleep(700)
    if (openedConsume) {
      const consumeText = await pageText()
      record('耗尽确认框有专属文案', consumeText.includes('耗尽食材'), '「耗尽食材」')
      record('耗尽框提供「一键耗尽」', consumeText.includes('一键耗尽'))
      // 破坏性操作的确认界面必须带单位（规范 §5.3「数量必须与单位同时展示」）。
      // 演示脚本场景 6 逐字引用了「目标数量（盒）」，两边必须一起变。
      record(
        '耗尽的目标数量带单位',
        consumeText.includes('（盒）'),
        '演示脚本场景 6 引用了「目标数量（盒）」',
      )
      await shot('07-consume-dialog')
      await clickText('取消')
      await sleep(500)
    } else {
      record('找到「耗尽」按钮', false)
    }

    const openedDelete = await js(
      `const rows=[...document.querySelectorAll('tbody tr,.inv-row,.row')];
       const row=rows.find(r=>r.textContent.includes(arguments[0]));
       const btn=row?[...row.querySelectorAll('button')].find(b=>b.textContent.trim()==='删除'):null;
       if(!btn) return false; btn.click(); return true;`,
      [ITEM_NAME],
    )
    await sleep(700)
    if (openedDelete) {
      const deleteText = await pageText()
      record('删除确认框有专属文案', deleteText.includes('删除食材'), '「删除食材」')
      record('删除框展示条目名称与单位', deleteText.includes(ITEM_NAME) && deleteText.includes('盒'))
      // 后端是**软归档**：文案若说「从列表移除」，开了「显示已删除」的用户会发现它还在 →
      // 演示脚本场景 6 逐字引用了这句话，两边必须一起变。这里把它钉住。
      record(
        '删除确认文案与「显示已删除」自洽（不是「从列表移除」）',
        deleteText.includes('将从列表隐藏') && deleteText.includes('历史流水保留'),
        '演示脚本场景 6 逐字引用了这句话',
      )
      await shot('08-delete-dialog')
      await clickText('取消')
      await sleep(500)
    } else {
      record('找到「删除」按钮', false)
    }
  }

  // ── 场景 7 · 临期管理 ─────────────────────────────────────────────────
  console.log('场景 7 · 临期管理')
  await goto('/expiry')
  const expiryText = await pageText()
  // 同样逐字校验两个数字 —— 演示脚本场景 7 写死了「已过期 1 项 · 临期 3 项」，
  // 数字对不上时录出来的视频会跟脚本打架（详见首页统计那条断言的说明）。
  record('临期页显示过期/临期统计（演示数据 1 过期 3 临期）',
    /已过期\s*1\s*项/.test(expiryText) && /临期\s*3\s*项/.test(expiryText),
    /已过期\s*1\s*项/.test(expiryText) && /临期\s*3\s*项/.test(expiryText)
      ? '已过期 1 项 · 临期 3 项'
      : `实际：${(expiryText.match(/已过期\s*\d+\s*项\s*·\s*临期\s*\d+\s*项/) || ['（没读到摘要）'])[0]}` +
        ' —— 录制前先 `bash scripts/dev.sh seed` 重灌（临期样例只有 3 天窗口）。')
  record('临期页出现剩余天数与状态', expiryText.includes('到期'))
  await shot('09-expiry')

  // ── 场景 8 · AI 三页与隐私说明（诚实演示未开放）───────────────────────
  console.log('场景 8 · AI 三页与隐私说明')
  await goto('/ai-entry')
  const aiText = await pageText()
  record('AI 录入页有隐私说明（说明走云端）', aiText.includes('云端'))
  record('隐私说明不宣称「数据不出户」', !aiText.includes('不出户') && !aiText.includes('本地处理'))
  const ta = await js(`return document.querySelector('textarea')`)
  if (ta) {
    await setInput(ta, '买 2 盒鸡蛋，到期 12 月 20 日')
    await clickText('智能识别')
    await sleep(2500)
    const degraded = await pageText()
    record(
      'AI 未配置时诚实降级（中文提示，非原始英文）',
      degraded.includes('尚未配置 AI 模型服务') &&
        !/not configured|Internal Server Error|AI provider is/i.test(degraded),
      degraded.includes('尚未配置 AI 模型服务')
        ? '提示「本实例尚未配置 AI 模型服务…」'
        : '没找到未配置降级提示 —— 多半是 AI **实际调用成功了**（环境里配了可用的模型）。' +
          '场景 8 要拍的是未配置降级画面，录制环境需让 AI 调用失败：见演示脚本「录制前准备」。' +
          `当前页面文本：${degraded.slice(0, 60)}`,
    )
    record('降级仍给出「重试识别」「改用手动录入」出路', degraded.includes('重试') || degraded.includes('手动'))
  }
  await shot('10-ai-degraded')
  await goto('/planner')
  const plannerText = await pageText()
  record('AI 规划页也有隐私说明', plannerText.includes('云端'))
  await shot('11-planner')

  // ── 场景 9 · 偏好与 AI 关闭入口 ───────────────────────────────────────
  console.log('场景 9 · 偏好与 AI 关闭入口')
  await goto('/preferences')
  const prefText = await pageText()
  record('偏好页展示 AI 功能开关', prefText.includes('AI'))
  await shot('12-preferences')
  const switched = await js(
    `const sw=document.querySelector('.ai-switch-card .el-switch');
     if(!sw) return false; sw.click(); return true;`,
  )
  record('找到 AI 开关并切换', switched === true)
  await sleep(900)
  await goto('/ai-entry')
  const offText = await pageText()
  record('AI 页显示已关闭', offText.includes('已关闭') || offText.includes('关闭'))
  await shot('13-ai-off')
  // 复原开关
  await goto('/preferences')
  await js(
    `const sw=document.querySelector('.ai-switch-card .el-switch');
     if(!sw) return false; sw.click(); return true;`,
  )
  await sleep(800)

  // ── 场景 10 · 采购清单 ────────────────────────────────────────────────
  console.log('场景 10 · 采购清单')
  await goto('/shopping')
  const nameInput = await inputByLabel('名称')
  const qtyInput = await inputByLabel('数量')
  const unitInput = await inputByLabel('单位')
  if (nameInput && qtyInput && unitInput) {
    await setInput(nameInput, SHOPPING_NAME)
    await setInput(qtyInput, '1.000')
    await setInput(unitInput, '个')
    await clickText('新增')
    await sleep(1000)
    const shopList = await apiGet('/shopping-items?page=1&page_size=100', token)
    const shopItem = (shopList.items || []).find((i) => i.display_name === SHOPPING_NAME)
    record('采购项新增成功', Boolean(shopItem), SHOPPING_NAME)
    if (shopItem) {
      // 勾选已购：只改状态，不自动入库
      await api('PATCH', '/shopping-items/' + shopItem.id, token, { status: 'purchased' })
      await sleep(500)
      const stock = await apiGet('/inventory?page=1&page_size=100', token)
      record(
        '勾选已购不会自动写入库存',
        !(stock.items || []).some((i) => i.display_name === SHOPPING_NAME),
      )
    }
    await shot('14-shopping')
  } else {
    record('采购表单有名称/数量/单位输入项', false)
  }

  // ── 场景 11 · 退出登录 ────────────────────────────────────────────────
  console.log('场景 11 · 退出登录')
  await goto('/')
  await js(
    `const t=document.querySelector('.user-trigger');
     if(!t) return false; t.click(); return true;`,
  )
  await sleep(800)
  await js(
    `const it=[...document.querySelectorAll('.el-dropdown-menu__item')].find(x=>x.textContent.includes('退出登录'));
     if(!it) return false; it.click(); return true;`,
  )
  await sleep(1200)
  const afterLogout = await driver('GET', `/session/${sid}/url`)
  const tokenLeft = await js("return localStorage.getItem('pantrypilot.token')")
  record('退出登录后跳回登录页', afterLogout.includes('/login'), afterLogout.split('5200')[-1])
  record('退出登录后清掉本地 token', tokenLeft === null || tokenLeft === '')
  await shot('15-logged-out')

  // ── 清理：删掉自己创建的采购项与食材 ──────────────────────────────────
  //   - 采购 DELETE 先软删除为 status='cancelled'，再用 ?hard=true 永久删除（BUG-007 已闭环）；
  //   - 库存 DELETE 仍是软归档（archived_at）→ 默认列表看不见，但「显示已删除」能翻出来。
  const cleanup = async () => {
    const shops = await apiGet('/shopping-items?page=1&page_size=100', token)
    for (const it of shops.items || []) {
      if (it.display_name === SHOPPING_NAME) {
        if (it.status !== 'cancelled') {
          await api('DELETE', '/shopping-items/' + encodeURIComponent(it.id), token)
        }
        await api('DELETE', '/shopping-items/' + encodeURIComponent(it.id) + '?hard=true', token)
      }
    }
    const inv = await apiGet('/inventory?page=1&page_size=100', token)
    for (const it of inv.items || []) {
      if (it.display_name === ITEM_NAME) {
        await api('DELETE', '/inventory/' + encodeURIComponent(it.id), token)
      }
    }
  }
  await cleanup()
  console.log('\n已清理本次抓帧创建的采购项（硬删除）与食材（软归档）')
  console.log(
    '若要彻底清掉演示账号下被软归档的历史食材（「显示已删除」中不再出现），可执行：\n' +
      "  docker exec pantrypilot-db psql -U pantry -d pantrypilot -c \"\n" +
      "    DELETE FROM inventory_transactions WHERE inventory_item_id IN (\n" +
      "      SELECT id FROM inventory_items WHERE display_name = '演示抓帧食材');\n" +
      "    DELETE FROM inventory_items WHERE display_name = '演示抓帧食材';\"",
  )

  // ── 汇总 ──────────────────────────────────────────────────────────────
  console.log('')
  console.log(`共抓帧 ${frames.length} 张 → ${OUT_DIR}`)
  if (failures.length === 0) {
    console.log('演示分镜与实际一致：可以按脚本录制。')
    globalThis.process.exitCode = 0
  } else {
    console.log(`演示分镜与实际有 ${failures.length} 处不一致：`)
    for (const f of failures) console.log('  - ' + f)
    globalThis.process.exitCode = 1
  }
}

main()
  .catch((e) => {
    console.error('抓帧异常：', e.message)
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
