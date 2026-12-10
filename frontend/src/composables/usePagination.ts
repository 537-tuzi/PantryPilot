/** 分页状态：pageSize/筛选变更重置 page=1，序号守卫丢弃过期响应。归属：A 组。 */
import { ref, type Ref } from 'vue'

import type { NormalizedError } from '@/api/client'
import type { PageResult } from '@/types/api'

export interface Pagination<T> {
  items: Ref<T[]>
  total: Ref<number>
  page: Ref<number>
  pageSize: Ref<number>
  loading: Ref<boolean>
  error: Ref<NormalizedError | null>
  load: () => Promise<void>
  setPage: (p: number) => void
  setPageSize: (s: number) => void
  refresh: () => Promise<void>
}

export function usePagination<T>(
  fetcher: (params: { page: number; page_size: number }) => Promise<PageResult<T>>,
  opts: { pageSize?: number; initialPage?: number } = {},
): Pagination<T> {
  const items = ref<T[]>([]) as Ref<T[]>
  const total = ref(0)
  // initialPage：深链带 ?page=N 时首屏就落在第 N 页（而不是先渲染第 1 页再跳）
  const page = ref(Math.max(1, Math.floor(opts.initialPage ?? 1)))
  const pageSize = ref(opts.pageSize ?? 20)
  // 初值 true：首帧就该是「加载中」，否则首帧会闪一下**空态**
  // （「还没有添加任何食材」/「暂无临期或过期食材」/「采购清单还是空的」），
  // 一帧后才切骨架屏 —— 演示视频里这一帧很扎眼。
  // 所有使用方都在 onMounted 里触发首次 load，所以初值 true 不会造成永久转圈。
  const loading = ref(true)
  const error = ref<NormalizedError | null>(null)
  let seq = 0

  async function runLoad(allowClamp: boolean): Promise<void> {
    const current = ++seq
    loading.value = true
    error.value = null
    try {
      const result = await fetcher({ page: page.value, page_size: pageSize.value })
      if (current !== seq) {
        return
      }
      if (allowClamp && result.items.length === 0 && page.value > 1) {
        const maxPage = result.total > 0 ? Math.max(1, Math.ceil(result.total / pageSize.value)) : 1
        if (maxPage < page.value) {
          page.value = maxPage
          await runLoad(false)
          return
        }
      }
      items.value = result.items
      total.value = result.total
    } catch (e) {
      if (current !== seq) {
        return
      }
      error.value = e as NormalizedError
    } finally {
      if (current === seq) {
        loading.value = false
      }
    }
  }

  async function load(): Promise<void> {
    await runLoad(true)
  }

  function setPage(p: number): void {
    page.value = Number.isFinite(p) ? Math.max(1, Math.floor(p)) : 1
    void runLoad(true)
  }

  function setPageSize(s: number): void {
    pageSize.value = Number.isFinite(s) ? Math.max(1, Math.floor(s)) : pageSize.value
    page.value = 1
    void runLoad(true)
  }

  async function refresh(): Promise<void> {
    await runLoad(true)
  }

  return { items, total, page, pageSize, loading, error, load, setPage, setPageSize, refresh }
}