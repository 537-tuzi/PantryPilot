/**
 * 常用单位预设。归属：A 组。
 *
 * 用途：食材录入时提供可点选的常用单位，避免同一个单位被写成多种形态
 * （"克" / "g" / "G" 混用会让后端按单位做比较时对不上 —— 见 ADR-0002
 * 的「单位逐字比较」约定与竞品调研里关于单位词表碎片化的结论）。
 *
 * 注意：**只做提示，不做换算**。MVP 明确不做单位自动换算
 * （docs/adr/0002 §5），前端也不会把用户输入的单位改写成别的写法 ——
 * 那样会改变用户看到的数据。这里只是给出建议，最终以用户输入为准。
 *
 * 形式与自由输入并存：输入框仍然是 el-input（见 spec D15，为 jsdom 可测），
 * 预设以可点的标签形式呈现，不强制用户从中选择。
 */

/** 质量类：克、千克、两。 */
export const MASS_UNITS = ['g', 'kg', '克', '千克', '斤'] as const

/** 体积类：毫升、升、勺、杯。 */
export const VOLUME_UNITS = ['ml', 'L', '毫升', '升', '勺', '杯'] as const

/** 计数类：按包装与常见食材形态。 */
export const COUNT_UNITS = [
  '个',
  '只',
  '颗',
  '片',
  '根',
  '块',
  '把',
  '串',
  '份',
  '袋',
  '包',
  '盒',
  '瓶',
  '罐',
] as const

/** 全部预设，按质量 → 体积 → 计数排列。 */
export const UNIT_PRESETS: readonly string[] = [...MASS_UNITS, ...VOLUME_UNITS, ...COUNT_UNITS]

/** 输入的单位是否已经是某个预设（大小写与空白不敏感）。 */
export function isKnownUnit(unit: string): boolean {
  const normalized = unit.trim().toLowerCase()
  return UNIT_PRESETS.some((preset) => preset.toLowerCase() === normalized)
}
