import { expect, it } from 'vitest'

import { AI_REQUEST_TIMEOUT_MS } from '@/api/ai'

/**
 * AI 请求超时：**后端 < 前端**的跨仓契约守卫。
 *
 * 为什么这是硬约束：后端的模型调用超时（`LLM_TIMEOUT_SECONDS`，部署时由 `.env` 覆盖，
 * 默认见 `backend/app/core/config.py` 的 `llm_timeout_seconds`）一旦**大于**前端的客户端超时，
 * 就会出现最难查的一种故障 ——
 *
 *   服务端还在算（甚至已经把草稿建好了）→ 客户端先放弃 →
 *   用户看到「请求超时」这种笼统提示，而不是服务端那条更准确的「AI 响应较慢」；
 *   用户重试时又可能命中幂等重放，于是「看起来重试也没用」。
 *
 * 这条守卫读后端**源码里的默认值**（不是部署值 —— 那是 `.env`，前端读不到），
 * 所以后端改默认超时而前端没跟上时，前端 CI 立刻红。
 *
 * 用 import.meta.glob 读源码而不是 node:fs —— 本仓未安装 @types/node，
 * node:fs 在 vue-tsc --noEmit 下会报 TS2307。
 */
const backendConfig = (
  import.meta.glob('../../backend/app/core/config.py', {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>
)[
  '../../backend/app/core/config.py'
] ?? ''

function backendDefaultTimeoutSeconds(): number | null {
  const m = backendConfig.match(/llm_timeout_seconds:\s*int\s*=\s*(\d+)/)
  return m ? Number(m[1]) : null
}

it('读到了后端的超时默认值（测试自身的前置条件）', () => {
  // 后端默认 60 秒（台账 BUG-019：思考型模型实测要 13.7~76.7 秒，20 秒会误伤）
  expect(backendDefaultTimeoutSeconds()).toBe(60)
})

it('前端 AI 超时必须大于后端默认值（否则客户端会先于服务端放弃）', () => {
  const backendSeconds = backendDefaultTimeoutSeconds()
  if (backendSeconds === null) {
    // 守卫自身失效也要红 —— 读不到默认值说明后端改了写法，守卫得跟着改
    throw new Error('后端 config.py 里读不到 llm_timeout_seconds 默认值（守卫本身失效）')
  }
  expect(
    AI_REQUEST_TIMEOUT_MS / 1000,
    `前端 AI 超时 ${AI_REQUEST_TIMEOUT_MS / 1000}s 必须大于后端默认超时 ${backendSeconds}s`,
  ).toBeGreaterThan(backendSeconds)
})

it('前端 AI 超时也必须大于 axios 的默认 15s（否则客户端会提前截断）', () => {
  expect(AI_REQUEST_TIMEOUT_MS).toBeGreaterThan(15000)
})
