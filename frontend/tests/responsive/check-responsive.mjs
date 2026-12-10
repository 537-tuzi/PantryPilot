/**
 * 响应式走查：375 / 768 / 1280 三档下检查横向溢出与元素越界。
 *
 * 为什么需要它：项目末端的门禁要求「响应式浏览器验证 375/768/1280」，
 * 而 CI 的前端 job 无浏览器（lint→typecheck→vitest→build），这类验证只能人工跑。
 * 把探测脚本固化下来，验证就可重复、可留证，而不是靠"我记得看过了"。
 *
 * 用法：
 *   1) 起后端与前端：bash scripts/dev.sh up ；cd frontend && npm run dev
 *   2) 起 geckodriver：geckodriver --port 4444 --host 127.0.0.1 &
 *   3) 跑本脚本：node tests/responsive/check-responsive.mjs [baseUrl] [token]
 *
 * 不进 vitest：它需要浏览器与运行中的服务，不是单元测试。
 * 用原生 fetch 走 W3C WebDriver HTTP 协议，不引入任何新依赖。
 */

const DRIVER = globalThis.process.env.GECKODRIVER_URL ?? 'http://127.0.0.1:4444'
const BASE = globalThis.process.argv[2] ?? 'http://localhost:5200'
const TOKEN = globalThis.process.argv[3] ?? ''
const OUT_DIR = globalThis.process.argv[4] ?? '/tmp'

const WIDTHS = [375, 768, 1280]
const AUTH_PAGES = [
  ['home', '/'],
  ['inventory', '/inventory'],
  ['ingredient-form', '/inventory/new'],
  ['expiry', '/expiry'],
  ['shopping', '/shopping'],
  ['preferences', '/preferences'],
  ['ai-entry', '/ai-entry'],
  ['planner', '/planner'],
  ['plan-invalid', '/plans/not-a-uuid'],
  ['not-found', '/does-not-exist'],
]

/** 在页面里跑的检测：文档级横向溢出 + 越出视口右边界且自身可见的元素。 */
const PROBE = `const vw = window.innerWidth;
const doc = document.documentElement;
const overflow = Math.max(doc.scrollWidth, document.body.scrollWidth) - vw;
const bad = [];
for (const el of document.querySelectorAll('body *')) {
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) continue;
  const cs = getComputedStyle(el);
  if (cs.visibility === 'hidden' || cs.display === 'none') continue;
  if (r.right <= vw + 1 && r.left >= -1) continue;
  // 排除"可横向滚动容器内部"的元素 —— 那是有意为之，不是缺陷
  let p = el.parentElement;
  let scrollable = false;
  while (p && p !== document.body) {
    const pcs = getComputedStyle(p);
    if (pcs.overflowX === 'auto' || pcs.overflowX === 'scroll') { scrollable = true; break; }
    p = p.parentElement;
  }
  if (scrollable) continue;
  const cls = typeof el.className === 'string' ? el.className : (el.className.baseVal ?? '');
  bad.push({
    tag: el.tagName.toLowerCase(),
    cls: String(cls).slice(0, 60),
    left: Math.round(r.left),
    right: Math.round(r.right),
    vw,
    text: (el.textContent || '').trim().slice(0, 30),
  });
}
return { vw, docScrollWidth: doc.scrollWidth, overflow, bad: bad.slice(0, 6), badCount: bad.length };`

async function call(method, path, payload) {
  const res = await fetch(DRIVER + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: payload === undefined ? undefined : JSON.stringify(payload),
  })
  const json = await res.json()
  if (json.value?.error) {
    throw new Error(`${method} ${path}: ${json.value.error}`)
  }
  return json.value
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const session = await call('POST', '/session', {
    capabilities: {
      alwaysMatch: {
        browserName: 'firefox',
        'moz:firefoxOptions': { args: ['-headless'] },
        acceptInsecureCerts: true,
      },
    },
  })
  const sid = session.sessionId
  console.log(`session ${sid}  base ${BASE}  ${TOKEN ? '（已带登录态）' : '（未带登录态）'}`)
  if (!TOKEN) {
    console.warn('警告：未传入 TOKEN 参数，受保护页面将被路由守卫重定向至 /login。')
  }
  let problems = 0
  try {
    for (const width of WIDTHS) {
      await call('POST', `/session/${sid}/window/rect`, { width, height: 900 })
      console.log(`\n===== ${width}px =====`)
      const probePage = async (name, path) => {
        await call('POST', `/session/${sid}/url`, { url: BASE + path })
        await sleep(900)
        let info
        try {
          info = await call('POST', `/session/${sid}/execute/sync`, { script: PROBE, args: [] })
        } catch (e) {
          console.log(`  ? ${name.padEnd(16)} 探测失败：${e.message}`)
          problems += 1
          return
        }
        const bad = info.overflow > 1 || info.badCount > 0
        if (bad) problems += 1
        const detail = []
        if (info.overflow > 1) detail.push(`文档横向溢出 ${info.overflow}px`)
        if (info.badCount) {
          const b = info.bad[0]
          detail.push(
            `越界元素 ${info.badCount} 个，例：<${b.tag} class="${b.cls}"> right=${b.right} > ${b.vw}`,
          )
        }
        console.log(`  ${bad ? '✗' : '✓'} ${name.padEnd(16)} ${detail.join(' | ') || '无横向溢出'}`)
        const shot = await call('GET', `/session/${sid}/screenshot`)
        const fs = await import('node:fs/promises')
        await fs.mkdir(OUT_DIR, { recursive: true })
        await fs.writeFile(`${OUT_DIR}/responsive-${name}-${width}.png`, globalThis.Buffer.from(shot, 'base64'))
      }

      // 先清理登录态探测 /login，再在同源下先写入 token，最后逐一探测受保护页
      await call('POST', `/session/${sid}/url`, { url: BASE + '/login' })
      await call('POST', `/session/${sid}/execute/sync`, {
        script: "window.localStorage.removeItem('pantrypilot.token'); return 1;",
        args: [],
      })
      await probePage('login', '/login')

      if (TOKEN) {
        await call('POST', `/session/${sid}/execute/sync`, {
          script: "window.localStorage.setItem('pantrypilot.token', arguments[0]); return 1;",
          args: [TOKEN],
        })
      }
      for (const [name, path] of AUTH_PAGES) {
        await probePage(name, path)
      }
    }
  } finally {
    await call('DELETE', `/session/${sid}`).catch(() => {})
  }
  console.log(`\n截图目录：${OUT_DIR}/responsive-<页面>-<宽度>.png`)
  if (problems === 0) {
    console.log('结论：三档宽度下所有页面均无横向溢出。')
  } else {
    console.log(`结论：发现 ${problems} 处需要处理。`)
    globalThis.process.exitCode = 1
  }
}

main().catch((e) => {
  console.error('走查失败：', e.message)
  console.error('提示：需要 geckodriver 在 4444 端口、前后端都在运行。')
  globalThis.process.exitCode = 2
})
