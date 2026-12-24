/**
 * 从三段式 JWT 中提取 `sub` 作为用户隔离键；
 * 非标准 token（如单测占位 `'token'`）返回 `null`。
 */
export function extractTokenSubject(token: string): string | null {
  if (!token) {
    return null
  }
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1]) {
    return null
  }
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=')
    const binary = globalThis.atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    const json = new TextDecoder().decode(bytes)
    const parsed: unknown = JSON.parse(json)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'sub' in parsed &&
      typeof (parsed as { sub?: unknown }).sub === 'string'
    ) {
      const sub = (parsed as { sub: string }).sub.trim()
      return sub ? sub : null
    }
    return null
  } catch {
    return null
  }
}
