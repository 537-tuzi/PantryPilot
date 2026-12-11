import { expect, it } from 'vitest'

/**
 * 全量响应契约守卫：前端 `src/types/api.ts` 的每个接口都必须与后端 schema 的
 * **字段集合完全一致**。
 *
 * 为什么需要它：规范说「**后端代码是契约权威**」，而前端的 TS 类型是手抄的 ——
 * 后端加一个字段、改一个字段名，前端不会报错，只会在运行时读到 undefined。
 * 本测试**直接读后端 schema 源码**（不是读 OpenAPI，因为 CI 的前端 job 没有后端），
 * 后端一改字段，这里立刻红。
 *
 * 只比**字段名**，不比类型：后端的 `str | None` 对应前端的 `string | null`、
 * `UUID`/`date`/`datetime` 都映射成 string，逐字段比对类型会变成噪音。
 * 字段**增删**才是真漂移 —— 那正是「响应 TS 接口用必填可空键」这条规则要防的事。
 *
 * 用 import.meta.glob 读源码而不是 node:fs —— 本仓未安装 @types/node，
 * node:fs 在 vue-tsc --noEmit 下会报 TS2307。
 */
const backendSources = import.meta.glob('../../backend/app/schemas/*.py', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const frontendTypes =
  (
    import.meta.glob('../src/types/api.ts', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>
  )['../src/types/api.ts'] ?? ''

/** 取出后端某个 pydantic 模型（含继承来的）字段名集合。 */
function backendFields(modelName: string): string[] {
  const all = Object.values(backendSources).join('\n')
  const classes = new Map<string, { parent: string | null; body: string }>()
  // ⚠️ 锚点只能用 `$(?![\s\S])`（字符串绝对末尾）；`\Z` 是 Python 的写法，
  // 在 JS 里它匹配**字面量 'Z'** —— 用它会让文件里最后一个类永远解析不到。
  const re = /^class (\w+)\(([^)]*)\):\n([\s\S]*?)(?=^class |$(?![\s\S]))/gm
  for (const m of all.matchAll(re)) {
    classes.set(m[1], { parent: m[2].split(',')[0].trim(), body: m[3] })
  }
  const collect = (name: string, seen = new Set<string>()): string[] => {
    if (seen.has(name)) return []
    seen.add(name)
    const def = classes.get(name)
    if (!def) {
      throw new Error(`后端 schema 里找不到 ${name}`)
    }
    const own: string[] = []
    for (const line of def.body.split('\n')) {
      const m = /^ {4}([a-z_][a-z0-9_]*)\s*:/.exec(line)
      if (m && !['def', 'return', 'model_config'].includes(m[1])) {
        own.push(m[1])
      }
    }
    const inherited = def.parent && def.parent !== 'BaseModel' ? collect(def.parent, seen) : []
    return [...inherited, ...own]
  }
  return [...new Set(collect(modelName))].sort()
}

/** 取出前端某个 interface 的字段名集合。 */
function frontendFields(interfaceName: string): string[] {
  const start = frontendTypes.search(
    new RegExp(`export interface ${interfaceName}(<[^>]*>)? \\{`, 'm'),
  )
  expect(start, `前端 types/api.ts 里找不到 ${interfaceName}`).toBeGreaterThan(-1)
  const body = frontendTypes.slice(start)
  const end = body.indexOf('\n}')
  const block = end > 0 ? body.slice(0, end) : body
  const fields: string[] = []
  for (const line of block.split('\n')) {
    const m = /^ {2}([a-z_][a-z0-9_]*)\??\s*:/.exec(line)
    if (m) fields.push(m[1])
  }
  return [...new Set(fields)].sort()
}

/** 前端 interface → 后端 schema 类的对应关系。 */
const MAPPING: [frontend: string, backend: string][] = [
  ['InventoryItem', 'InventoryResponse'],
  ['InventoryCreateRequest', 'InventoryCreatePayload'],
  ['InventoryUpdateRequest', 'InventoryUpdatePayload'],
  ['PageResult', 'InventoryListResponse'],
  ['PageResult', 'ShoppingItemListResponse'],
  ['DashboardSummary', 'DashboardSummaryResponse'],
  ['UserPreferences', 'PreferencePayload'],
  ['UserPreferences', 'PreferenceResponse'],
  ['UserResponse', 'UserResponse'],
  ['TokenResponse', 'TokenResponse'],
  ['ShoppingItem', 'ShoppingItemResponse'],
  ['ShoppingItemCreateRequest', 'ShoppingItemCreatePayload'],
  ['ShoppingStatusUpdateRequest', 'ShoppingItemStatusUpdatePayload'],
  ['ShoppingImportRequest', 'ShoppingImportFromMealPlanPayload'],
  ['ShoppingImportResult', 'ShoppingImportFromMealPlanResponse'],
  ['AiIngredientDraft', 'AiIngredientDraftResponse'],
  ['AiIngredientDraftRequest', 'AiIngredientDraftRequest'],
  ['AiIngredientDraftListResponse', 'AiIngredientDraftListResponse'],
  ['MealPlanDraftRequest', 'MealPlanDraftRequest'],
  ['MealPlanDraftResponse', 'MealPlanDraftResponse'],
  ['Recipe', 'RecipeResponse'],
  ['MealPlanIngredientDetail', 'MealPlanIngredientDetailResponse'],
  ['MealPlanItemDetail', 'MealPlanItemDetailResponse'],
  ['MealPlanDetail', 'MealPlanDetailResponse'],
  ['MealPlanConfirmItem', 'ConfirmItemPayload'],
  ['MealPlanConfirmRequest', 'MealPlanConfirmPayload'],
  ['MealPlanConfirmResult', 'MealPlanConfirmResponse'],
  ['DeductedItem', 'DeductedItem'],
  ['MealPlanMissingItem', 'MissingItem'],
]

it('读到了后端 schema 源码与前端类型文件（测试自身的前置条件）', () => {
  expect(Object.keys(backendSources).length).toBeGreaterThanOrEqual(5)
  expect(frontendTypes).toContain('export interface InventoryItem')
})

describe('前端响应类型与后端 schema 的字段集合一致', () => {
  for (const [frontend, backend] of MAPPING) {
    it(`${frontend} ↔ ${backend}`, () => {
      const expected = backendFields(backend)
      const actual = frontendFields(frontend)
      expect(
        actual.filter((f) => !expected.includes(f)),
        `前端多出后端没有的字段：${actual.filter((f) => !expected.includes(f)).join(', ')}`,
      ).toEqual([])
      expect(
        expected.filter((f) => !actual.includes(f)),
        `前端缺少后端已有的字段：${expected.filter((f) => !actual.includes(f)).join(', ')}`,
      ).toEqual([])
    })
  }
})

it('后端加/删字段时这个守卫会失败（守卫非空转）', () => {
  // 证明守卫真的在比对：拿一个前端类型去比一个**故意不同**的后端类，差异必须被算出来
  const inventory = backendFields('InventoryResponse')
  const shopping = backendFields('ShoppingItemResponse')
  const onlyInventory = inventory.filter((f) => !shopping.includes(f))
  expect(onlyInventory.length).toBeGreaterThan(0)
  expect(shopping.filter((f) => !inventory.includes(f)).length).toBeGreaterThan(0)
})
