<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'

import type { NormalizedError } from '@/api/client'
import * as inventoryApi from '@/api/inventory'
import type { InventoryFilters } from '@/api/inventory'
import FourState from '@/components/FourState.vue'
import PageHeader from '@/components/PageHeader.vue'
import ConsumeDialog from '@/components/inventory/ConsumeDialog.vue'
import InventoryPagination from '@/components/inventory/InventoryPagination.vue'
import InventoryTable from '@/components/inventory/InventoryTable.vue'
import InventoryToolbar from '@/components/inventory/InventoryToolbar.vue'
import { useConfirm } from '@/composables/useConfirm'
import { usePagination } from '@/composables/usePagination'
import type { InventoryItem } from '@/types/api'
import { formatQuantityDisplay } from '@/utils/formatDisplay'
import { showErrorToast } from '@/utils/errorMap'
import { filtersToQuery, queryToFilters, sameFilters } from '@/utils/inventoryQuery'

const route = useRoute()
const router = useRouter()
// 深链进入时直接按 URL 还原筛选（刷新不丢、可分享）
const filters = ref<InventoryFilters>(queryToFilters(route.query))

const { items, total, page, pageSize, loading, error, load, setPage, setPageSize, refresh } = usePagination<InventoryItem>(
  (params) => inventoryApi.list({ ...params, ...filters.value }),
)

const consumeVisible = ref(false)
const consumeItem = ref<InventoryItem | null>(null)

onMounted(() => {
  void load()
})

// 外部改变 URL（同一路由下 query 不同）时把筛选同步回来。
//
// 这里**不抑制"自己刚写的"那一次** —— 只靠 sameFilters 判断：
// 自己写入的 query 还原回来必然等于 filters.value，直接跳过即可。
// 曾用一次性标志位抑制"下一次 watch"，但只要有一次写入没有引起路由变化
// （例如重复导航被 vue-router 判为 NAVIGATION_DUPLICATED），
// 标志位就会永久卡住，之后所有外部变更都被静默吞掉。
watch(
  () => route.query,
  (query) => {
    const next = queryToFilters(query)
    if (sameFilters(next, filters.value)) {
      return
    }
    filters.value = next
    setPage(1)
  },
)

function onFilterChange(f: InventoryFilters): void {
  filters.value = f
  setPage(1)
  // 筛选同步到 URL：刷新不丢、链接可分享。
  // 用 replace 而不是 push：搜索框有 300ms 防抖，push 会把历史记录塞满；
  // 代价是**浏览器后退不会撤销筛选**（回到上一个页面，而不是上一个筛选状态）。
  // 这是产品取舍，已登记在 docs/specs 的实现偏差里。
  void router.replace({ query: filtersToQuery(f) })
}

// 带着当前筛选跳到新增/编辑，返回时筛选不丢
function currentQuery(): Record<string, string> {
  return filtersToQuery(filters.value)
}

function onEdit(item: InventoryItem): void {
  router.push({ name: 'ingredient-edit', params: { id: item.id }, query: currentQuery() })
}

function onCreate(): void {
  router.push({ name: 'ingredient-form', query: currentQuery() })
}

function onConsume(item: InventoryItem): void {
  consumeItem.value = item
  consumeVisible.value = true
}

async function onArchive(item: InventoryItem): Promise<void> {
  const ok = await useConfirm({
    title: '删除食材',
    message: `删除后「${item.display_name}（${formatQuantityDisplay(item.quantity, item.unit)}）将归档，不再出现在默认列表，流水保留。确认删除？`,
    type: 'warning',
  })
  if (!ok) {
    return
  }
  try {
    await inventoryApi.archive(item.id)
    ElMessage.success('已归档')
    await refresh()
    if (items.value.length === 0 && page.value > 1) {
      setPage(page.value - 1)
    }
  } catch (e) {
    showErrorToast(e as NormalizedError)
  }
}

function onConfirmed(updated: InventoryItem): void {
  const idx = items.value.findIndex((i) => i.id === updated.id)
  if (idx >= 0) {
    items.value[idx] = updated
  }
}

function onRemoved(id: string): void {
  items.value = items.value.filter((i) => i.id !== id)
  void refresh()
}
</script>

<template>
  <div>
    <PageHeader title="食材库存" description="搜索、分类/状态筛选、分页。耗尽与删除需二次确认并保留流水。" page-id="UI-03" />
    <InventoryToolbar :model-value="filters" @change="onFilterChange" @create="onCreate" />
    <FourState
      :loading="loading && items.length === 0"
      :error="error"
      :empty="!loading && !error && items.length === 0"
      empty-text="暂无食材"
      @retry="load"
    >
      <InventoryTable :items="items" @edit="onEdit" @consume="onConsume" @archive="onArchive" />
      <InventoryPagination
        :page="page"
        :page-size="pageSize"
        :total="total"
        @update:page="setPage"
        @update:page-size="setPageSize"
      />
    </FourState>
    <ConsumeDialog v-model="consumeVisible" :item="consumeItem" @confirmed="onConfirmed" @removed="onRemoved" />
  </div>
</template>