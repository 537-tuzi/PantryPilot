import { expect, it } from 'vitest'

/**
 * 演示脚本「逐字引用」的文案守卫。
 *
 * 背景：演示脚本（`docs/specs/2026-12-03-演示脚本.md`）里**逐字引用**了应用会显示的
 * 错误文案。操作视频由 A 组按这个脚本录 —— 脚本里的字和应用显示的字不一致，
 * 录出来的视频就在**说谎**。
 *
 * 真实踩过的坑：服务端兑现 `Idempotency-Key` 之后，PlannerView 的失败文案从
 * 「重试会再生成一份（当前服务端不支持幂等去重）」改成了「沿用本次请求幂等键」，
 * 而演示脚本还留着旧文案 —— **没人发现**，因为抓帧脚本只校验了 AI **录入**页的降级提示，
 * 没有覆盖 AI **规划**页的生成失败提示。
 *
 * 本守卫把「脚本引用的文案」与「代码里真正拼出来的文案」绑在一起：
 * 改 `errorMap.ts` 或 `PlannerView.vue` 的文案 → 这里立刻红 → 演示脚本必须同步。
 *
 * 用 import.meta.glob 读源码而不是 node:fs —— 本仓未安装 @types/node，
 * node:fs 在 vue-tsc --noEmit 下会报 TS2307。
 */
const rawFiles = import.meta.glob(
  ['../../docs/specs/2026-12-03-演示脚本.md', '../src/utils/errorMap.ts', '../src/views/PlannerView.vue'],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>

function read(path: string): string {
  const content = rawFiles[path]
  if (typeof content !== 'string') {
    throw new Error(`读不到源码：${path}（实际拿到 ${Object.keys(rawFiles).join(', ')}）`)
  }
  return content
}

const demoScript = read('../../docs/specs/2026-12-03-演示脚本.md')
const errorMap = read('../src/utils/errorMap.ts')
const plannerView = read('../src/views/PlannerView.vue')

/** 从 errorMap.ts 里取出某个 code 对应的中文文案。 */
function mapText(code: string): string {
  const m = errorMap.match(new RegExp(`\\b${code}:\\s*'([^']+)'`))
  if (!m) {
    throw new Error(`errorMap.ts 里找不到 ${code} 的文案`)
  }
  return m[1]
}

/** 从 PlannerView.vue 里取出「可重试错误」分支追加的那半句。 */
function retrySuffix(): string {
  const m = plannerView.match(/message = `\$\{mapAiErrorMessage\(err\)\}([^`]*)`/)
  if (!m) {
    throw new Error('PlannerView.vue 里找不到「可重试错误」分支的文案拼接')
  }
  return m[1]
}

describe('演示脚本逐字引用的文案与应用实际显示的一致', () => {
  it('AI 规划页生成失败的长提示与代码一致', () => {
    const expected = `${mapText('AI_PROVIDER_ERROR')}${retrySuffix()}`
    expect(expected.length).toBeGreaterThan(20)
    expect(demoScript).toContain(expected)
  })

  it('AI 录入页的降级提示与 code 一致', () => {
    expect(demoScript).toContain(mapText('AI_PROVIDER_ERROR'))
  })

  it('脚本里不再残留「服务端不支持幂等」这种已过时的说法', () => {
    // 服务端已兑现 Idempotency-Key（台账 BUG-005 已关闭），
    // 留着这句会让录出来的视频与实际行为相反。
    expect(demoScript).not.toContain('当前服务端不支持幂等去重')
    expect(demoScript).not.toContain('上一次请求可能已经生成了一份计划')
  })

  it('前端代码本身也不该再出现那句旧文案', () => {
    expect(plannerView).not.toContain('当前服务端不支持幂等去重')
  })

  it('脚本不再说「服务端不做禁忌校验」—— 服务端早已接入硬校验', () => {
    // 台账 BUG-004 已闭环（PR #84）：服务端在落库前按规范化名称精确匹配过敏原/忌口，
    // 命中即 400 + details.conflicts、**不建草稿**。
    // 脚本若还按旧口径念「服务端目前仍不做禁忌校验」，录出来的视频就在**说反**。
    expect(demoScript).not.toContain('服务端目前仍不做禁忌校验')
    expect(demoScript).not.toContain('服务端仍不做禁忌')
    // 前端那一层仍是必要的：精确匹配拦不住「花生」对「花生酱」这类派生词
    expect(demoScript).toContain('派生词')
  })
})
