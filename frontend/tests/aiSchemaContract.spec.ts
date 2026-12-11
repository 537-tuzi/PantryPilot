import { expect, it } from 'vitest'

/**
 * AI 接口的**响应契约**守卫：前端声明的字段必须与后端 schema 一致。
 *
 * 为什么要自动读后端源码：前端最容易出的错不是「少一个字段」，而是
 * **声明了一堆后端根本不返回的字段**。2026-12-07 审计发现 `src/types/api.ts` 里
 * 有 4 个类型（AiMissingIngredient / AiRecipeIngredient / AiRecipeCandidate /
 * AiMealPlanDraft）镜像的是 `backend/app/ai/contracts.py` 的 **Provider 内部输出契约**
 * —— 那不是任何 HTTP 响应的形状：`POST /ai/meal-plans` 返回的
 * `MealPlanDraftResponse` 只有 id，没有 recipes / ingredients / missing_items。
 * 照着这些类型接线会读到一片 undefined。已删除，并用本测试守住不再复活。
 *
 * 同时守住 `MealPlanDraftResponse.status` 必须是字面量 'draft'
 * （后端 schemas/ai.py 是 Literal["draft"]，前端曾宽成 MealPlanStatus）。
 *
 * 用 import.meta.glob 读源码而不是 node:fs —— 本仓未安装 @types/node，
 * node:fs 在 vue-tsc --noEmit 下会报 TS2307。
 */
const backendSources = import.meta.glob('../../backend/app/schemas/ai.py', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

function backendSchemaSource(): string {
  return Object.values(backendSources)[0] ?? ''
}

/** 取出某个 pydantic 模型在源码里声明的字段名。 */
function backendModelFields(modelName: string): string[] {
  const source = backendSchemaSource()
  const start = source.indexOf(`class ${modelName}(BaseModel):`)
  expect(start, `后端 schema 里找不到 ${modelName}`).toBeGreaterThan(-1)
  const body = source.slice(start)
  const end = body.indexOf('\nclass ')
  const block = end > 0 ? body.slice(0, end) : body
  const fields: string[] = []
  for (const line of block.split('\n')) {
    const m = /^\s{4}([a-z_][a-z0-9_]*)\s*:\s*/.exec(line)
    if (m && !['def', 'return', 'model_config'].includes(m[1])) {
      fields.push(m[1])
    }
  }
  return fields
}

/** 读前端 `src/types/api.ts` 里某个 interface 的字段名。 */
function frontendInterfaceFields(interfaceName: string): string[] {
  const source = FRONTEND_TYPES
  const start = source.indexOf(`export interface ${interfaceName} {`)
  expect(start, `前端 types/api.ts 里找不到 ${interfaceName}`).toBeGreaterThan(-1)
  const body = source.slice(start)
  const end = body.indexOf('\n}')
  const block = end > 0 ? body.slice(0, end) : body
  const fields: string[] = []
  for (const line of block.split('\n')) {
    const m = /^\s{2}([a-z_][a-z0-9_]*)\??\s*:/.exec(line)
    if (m) {
      fields.push(m[1])
    }
  }
  return fields
}

const FRONTEND_TYPES =
  (
    import.meta.glob('../src/types/api.ts', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>
  )['../src/types/api.ts'] ?? ''

it('读到了后端 AI schema 源码（测试自身的前置条件）', () => {
  expect(backendSchemaSource()).toContain('class MealPlanDraftResponse')
  expect(backendSchemaSource()).toContain('class AiIngredientDraftListResponse')
  expect(FRONTEND_TYPES).toContain('export interface MealPlanDraftResponse')
})

it('前端声明的字段与后端 MealPlanDraftResponse 完全一致', () => {
  const backend = backendModelFields('MealPlanDraftResponse').sort()
  const frontend = frontendInterfaceFields('MealPlanDraftResponse').sort()
  expect(backend.length).toBeGreaterThan(5)
  expect(frontend).toEqual(backend)
})

it('前端声明的字段与后端 AiIngredientDraftListResponse 完全一致', () => {
  const backend = backendModelFields('AiIngredientDraftListResponse').sort()
  const frontend = frontendInterfaceFields('AiIngredientDraftListResponse').sort()
  expect(backend.length).toBeGreaterThan(3)
  expect(frontend).toEqual(backend)
})

it('MealPlanDraftResponse.status 是字面量 draft（后端是 Literal["draft"]）', () => {
  expect(backendSchemaSource()).toMatch(/status:\s*Literal\["draft"\]/)
  const source = FRONTEND_TYPES
  const start = source.indexOf('export interface MealPlanDraftResponse {')
  const block = source.slice(start, source.indexOf('\n}', start))
  expect(block).toMatch(/status:\s*'draft'/)
  // 不再宽成 MealPlanStatus（那样前端能通过类型检查一个端点永远不会返回的状态）
  expect(block).not.toMatch(/status:\s*MealPlanStatus/)
})

it('前端不再声明 Provider 内部输出契约（那不是任何 HTTP 响应的形状）', () => {
  // 这 4 个类型镜像的是 backend/app/ai/contracts.py（Provider 内部契约），
  // 照着它们接线会读到一片 undefined —— 已删除，守住不再复活。
  for (const dead of [
    'AiMissingIngredient',
    'AiRecipeIngredient',
    'AiRecipeCandidate',
    'AiMealPlanDraft',
  ]) {
    expect(FRONTEND_TYPES, dead).not.toContain(`export interface ${dead}`)
  }
})
