import { expect, it } from 'vitest'

import { MAX_ITEM_NAME, MAX_STORAGE_LOCATION, MAX_UNIT } from '@/constants/limits'

/**
 * 字段长度上限的**跨仓契约守卫**。
 *
 * 背景（2026-12-19 实测发现）：食材「新增」表单把名称限成 **80** 字，
 * 而后端 `InventoryCreatePayload.display_name` 允许 **200** 字
 * （DB 列是 `Text`，无上限）→ 前端**误拒合法输入**：
 *
 *   - 用户填 91 字的名称 → 前端弹「名称需 1~80 字」，**提交不了**；
 *   - 服务端实测**接受**同样的 91 字名称（HTTP 201）；
 *   - 偏偏同一个名称在「编辑」表单里能填（那里限 200）→ 应用自己前后不一致。
 *
 * 规范 CLAUDE.md §4：「**前端客户端校验必须完整镜像后端规则**」。
 * 前端比后端**严**就是违约（误拒合法输入）；前端比后端**松**只是把 400 留给后端去回。
 *
 * 为什么读源码而不是手写清单：手写清单会漏更新 —— 上一次漂移就是这么发生的。
 * 这里**直接读后端 schema 源码**提取 `max_length`，后端一改长度上限，前端立刻红。
 *
 * 用 import.meta.glob 读源码而不是 node:fs —— 本仓未安装 @types/node，
 * node:fs 在 vue-tsc --noEmit 下会报 TS2307。
 */
const backendSources = import.meta.glob(
  ['../../backend/app/schemas/inventory.py', '../../backend/app/schemas/shopping.py'],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>

/**
 * 从后端 schema 源码里提取 `字段名 → max_length`。
 *
 * 形如 `display_name: str = Field(min_length=1, max_length=200)` → `display_name` → 200。
 * 同一字段在多个类里出现时（例如 update payload 也声明了 display_name）取**最大值** ——
 * 因为前端要满足**所有**写入路径里最宽松的那个。
 */
function backendMaxLengths(): Map<string, number> {
  const out = new Map<string, number>()
  const re = /^\s{4}(\w+):\s*[^=\n]+=\s*Field\([^)]*max_length=(\d+)/gm
  for (const source of Object.values(backendSources)) {
    for (const m of source.matchAll(re)) {
      const [, field, len] = m
      const value = Number(len)
      const prev = out.get(field)
      out.set(field, prev === undefined ? value : Math.max(prev, value))
    }
  }
  return out
}

const limits = backendMaxLengths()

it('读到了后端 schema 的长度上限（测试自身的前置条件）', () => {
  // inventory.py + shopping.py 里带 max_length 的字段去重后正好这 3 个：
  // display_name（inventory 200 / shopping 200）、unit（32）、storage_location（100）。
  expect([...limits.keys()].sort()).toEqual(['display_name', 'storage_location', 'unit'])
  expect(limits.get('display_name')).toBe(200)
  expect(limits.get('unit')).toBe(32)
  expect(limits.get('storage_location')).toBe(100)
})

it('前端的长度上限与后端 schema 逐项一致（前端更严 = 误拒合法输入）', () => {
  const mismatches: string[] = []
  const check = (field: string, frontendValue: number): void => {
    const backendValue = limits.get(field)
    if (backendValue === undefined) {
      mismatches.push(`${field}: 后端 schema 里没读到这个字段（守卫本身失效）`)
      return
    }
    if (frontendValue !== backendValue) {
      mismatches.push(`${field}: 前端 ${frontendValue} / 后端 ${backendValue}`)
    }
  }
  check('display_name', MAX_ITEM_NAME)
  check('unit', MAX_UNIT)
  check('storage_location', MAX_STORAGE_LOCATION)

  expect(
    mismatches,
    `前端长度上限与后端不一致：\n  ${mismatches.join('\n  ')}\n` +
      '前端比后端严会误拒合法输入（规范要求「完整镜像后端规则」）。',
  ).toEqual([])
})

it('前端的长度上限不得小于后端（方向性守卫：宁可松，不可严）', () => {
  for (const [field, backendValue] of limits) {
    const frontendValue =
      field === 'display_name' ? MAX_ITEM_NAME : field === 'unit' ? MAX_UNIT : field === 'storage_location' ? MAX_STORAGE_LOCATION : undefined
    if (frontendValue === undefined) {
      continue
    }
    expect(frontendValue, `${field} 前端上限不得严于后端`).toBeGreaterThanOrEqual(backendValue)
  }
})
