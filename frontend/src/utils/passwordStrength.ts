/**
 * 密码强度判定 —— **逐字符镜像后端**的 Python 语义。
 *
 * 归属：A 组。
 *
 * ## 为什么要单独一个模块
 *
 * 后端 `backend/app/schemas/auth.py::RegisterRequest.validate_password_strength` 用的是
 * **Python 的字符属性**：
 *
 * ```python
 * any(character.islower() for character in value)   # 小写
 * any(character.isupper() for character in value)   # 大写
 * any(character.isdigit() for character in value)   # 数字
 * ```
 *
 * 前端原先用 **JS 的 Unicode 类别正则** `\p{Ll}` / `\p{Lu}` / `\p{Nd}` 判定。
 * 这两套集合**不等价**：类别是「General_Category」，Python 的 `islower()` 认的是
 * 「这个字符有大写/小写形态」。
 *
 * 方向是「**前端更严**」—— 实测（全 Unicode 码位逐个比对，Python 3.10 / Unicode 15.0）：
 *
 * | 判定 | Python 接受但前端不认 | 前端接受但 Python 不认 |
 * |---|---|---|
 * | 小写 | **189** 个 | 0 |
 * | 大写 | **120** 个 | 0 |
 * | 数字 | **128** 个 | 0 |
 *
 * 反向差集是 0 → 前端**只会误拒、不会误放**。但「误拒」同样是违约：
 * CLAUDE.md §4 要求「前端客户端校验必须**完整镜像**后端规则」。
 *
 * 典型误拒：`Password²`（U+00B2，Python `isdigit()` 为真，前端 `\p{Nd}` 不认）、
 * `PASSWORDª`（U+00AA，Python `islower()` 为真）、
 * `PASSWORDⅠ`（U+2160，Python `isupper()` 为真）——
 * 用户会看到「含数字」这一项**始终是 ○**，无论怎么改都注册不了。
 *
 * ## 下面的码位区间是怎么来的
 *
 * 用 Python 逐码位枚举 `str.islower()/isupper()/isdigit()` 与 `unicodedata.category()` 的差集，
 * 再压成连续区间 —— **不是拍脑袋列的**，是实测出来的。
 * Python 与浏览器的 Unicode 版本可能略有差异，但涉及的这些区间都是长期稳定的。
 *
 * ⚠️ **超过 U+FFFF 的码位必须写成 `\u{...}`** ——
 * JS 的 `\uXXXX` 只有 4 位十六进制，`\u1f130` 会被解析成「U+1F13 + 字面量 '0'」，
 * 于是那个区间会**乱匹配 ASCII**。这正是本模块最初写错的地方，
 * 由 `tests/passwordStrengthContract.spec.ts` 的穷尽比对逮住。
 */

/**
 * 把「模式串列表」编译成逐个的字符类正则。
 *
 * 为什么不合成一个大字符类 `[\p{Ll}\u{00aa}-...]`：
 * ① 大字符类里混着组合记号（U+1D6A 等），ESLint 的 `no-misleading-character-class`
 *    会报「Unexpected combined character」；
 * ② 逐个编译后语义更清楚 —— 每个正则就是**一段实测出来的码位区间**。
 */
function compileRanges(patterns: readonly string[]): RegExp[] {
  return patterns.map((pattern) => new RegExp(`[${pattern}]`, 'u'))
}

function matchesAny(value: string, regexes: readonly RegExp[]): boolean {
  return regexes.some((re) => re.test(value))
}

/**
 * 小写：Unicode 类别 `Ll` ∪ Python `islower()` 为真的额外字符（189 个，压成 20 段）。
 * 典型：ª º、修饰字母 ʰ ʲ、带圈小写字母、小写罗马数字。
 */
const LOWER_RES = compileRanges([
  '\\p{Ll}',
  '\\u00aa',
  '\\u00ba',
  '\\u0295',
  '\\u02b0-\\u02b8',
  '\\u02c0-\\u02c1',
  '\\u02e0-\\u02e4',
  '\\u0345',
  '\\u037a',
  '\\u1d2c-\\u1d6a',
  '\\u1d78',
  '\\u1d9b-\\u1dbf',
  '\\u2071',
  '\\u207f',
  '\\u2090-\\u209c',
  '\\u2170-\\u217f',
  '\\u24d0-\\u24e9',
  '\\u2c7c-\\u2c7d',
  '\\ua69c-\\ua69d',
  '\\ua770',
  '\\ua7f8-\\ua7f9',
  '\\uab5c-\\uab5f',
  '\\u{10780}',
  '\\u{10783}-\\u{10785}',
  '\\u{10787}-\\u{107b0}',
  '\\u{107b2}-\\u{107ba}'
])

/**
 * 大写：Unicode 类别 `Lu` ∪ Python `isupper()` 为真的额外字符（120 个，压成 5 段）。
 * 典型：大写罗马数字 Ⅰ Ⅱ、带圈大写字母。
 */
const UPPER_RES = compileRanges([
  '\\p{Lu}',
  '\\u2160-\\u216f',
  '\\u24b6-\\u24cf',
  '\\u{1f130}-\\u{1f149}',
  '\\u{1f150}-\\u{1f169}',
  '\\u{1f170}-\\u{1f189}'
])

/**
 * 数字：Unicode 类别 `Nd` ∪ Python `isdigit()` 为真的额外字符（128 个，压成 20 段）。
 * 典型：上标 ² ³ ¹、带上划线的数字、圈数字、带圈数字。
 */
const DIGIT_RES = compileRanges([
  '\\p{Nd}',
  '\\u00b2-\\u00b3',
  '\\u00b9',
  '\\u1369-\\u1371',
  '\\u19da',
  '\\u2070',
  '\\u2074-\\u2079',
  '\\u2080-\\u2089',
  '\\u2460-\\u2468',
  '\\u2474-\\u247c',
  '\\u2488-\\u2490',
  '\\u24ea',
  '\\u24f5-\\u24fd',
  '\\u24ff',
  '\\u2776-\\u277e',
  '\\u2780-\\u2788',
  '\\u278a-\\u2792',
  '\\u{10a40}-\\u{10a43}',
  '\\u{10e60}-\\u{10e68}',
  '\\u{11052}-\\u{1105a}',
  '\\u{1f100}-\\u{1f10a}'
])

/** 密码里是否有「小写」字符（语义同 Python `str.islower()`）。 */
export function hasLowercaseChar(password: string): boolean {
  return matchesAny(password, LOWER_RES)
}

/** 密码里是否有「大写」字符（语义同 Python `str.isupper()`）。 */
export function hasUppercaseChar(password: string): boolean {
  return matchesAny(password, UPPER_RES)
}

/** 密码里是否有「数字」字符（语义同 Python `str.isdigit()`）。 */
export function hasDigitChar(password: string): boolean {
  return matchesAny(password, DIGIT_RES)
}
