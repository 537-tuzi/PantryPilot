<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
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
import { useAiSettingsStore } from '@/stores/aiSettings'
import type { InventoryItem } from '@/types/api'
import { showErrorToast } from '@/utils/errorMap'
import { formatQuantityDisplay } from '@/utils/formatDisplay'
import {
  areInventoryFiltersEqual,
  hasActiveInventoryFilters,
  isRouteQuerySynced,
  normalizeInventoryFilters,
  parseInventoryQuery,
  serializeInventoryQuery,
} from '@/utils/inventoryQuery'

const route = useRoute()
const router = useRouter()
const aiSettings = useAiSettingsStore()
const filters = ref<InventoryFilters>(parseInventoryQuery(route.query))
const hasActiveFilters = computed(() => hasActiveInventoryFilters(filters.value))

const { items, total, page, pageSize, loading, error, load, setPage, setPageSize, refresh } = usePagination<InventoryItem>(
  (params) => inventoryApi.list({ ...params, ...filters.value }),
)

const consumeVisible = ref(false)
const consumeItem = ref<InventoryItem | null>(null)
const archivingIds = ref<Set<string>>(new Set())
let unmounted = false

onBeforeUnmount(() => {
  unmounted = true
})

onMounted(() => {
  // 深链里带了非法/超长的筛选值时，parseInventoryQuery 会把它们丢弃
  // （例如 ?status=not-a-status、?name=<201 字>）。此时列表是"未筛选"的，
  // 但地址栏还显示着那个筛选值 —— 语义不一致，转把这个链接分享出去，
  // 对方看到的也是未筛选，却以为有筛选。这里把地址栏改写成规范形式。
  const canonical = serializeInventoryQuery(filters.value)
  if (!isRouteQuerySynced(route.query, canonical)) {
    void router.replace({ name: 'inventory', query: canonical }).catch(() => {})
  }
  void load()
})

// 仅在仍位于库存页时响应外部路由 query 变更（如点击侧栏“食材库存”重置或浏览器前进/后退），
// 防止离页时 route.query 变空触发幽灵请求。
watch(
  () => route.query,
  (q) => {
    if (route.name !== 'inventory') {
      return
    }
    const parsed = parseInventoryQuery(q)
    if (areInventoryFiltersEqual(parsed, filters.value)) {
      return
    }
    filters.value = parsed
    setPage(1)
  },
)

let replaceSeq = 0
let pendingReplace = false

function onFilterChange(f: InventoryFilters): void {
  const next = normalizeInventoryFilters(f)
  const changed = !areInventoryFiltersEqual(next, filters.value)
  filters.value = next
  const nextQuery = serializeInventoryQuery(next)
  if (pendingReplace || !isRouteQuerySynced(route.query, nextQuery)) {
    const seq = ++replaceSeq
    pendingReplace = true
    void router
      .replace({ name: 'inventory', query: nextQuery })
      .catch(() => {})
      .finally(() => {
        if (seq === replaceSeq) {
          pendingReplace = false
        }
      })
  }
  if (changed) {
    if (error.value) {
      items.value = []
    }
    setPage(1)
  }
}

function onClearFilters(): void {
  onFilterChange({})
}

function onCreate(): void {
  const q = serializeInventoryQuery(filters.value)
  if (Object.keys(q).length > 0) {
    void router.push({ name: 'ingredient-form', query: q }).catch(() => {})
  } else {
    void router.push({ name: 'ingredient-form' }).catch(() => {})
  }
}

function onEdit(item: InventoryItem): void {
  const q = serializeInventoryQuery(filters.value)
  if (Object.keys(q).length > 0) {
    void router.push({ name: 'ingredient-edit', params: { id: item.id }, query: q }).catch(() => {})
  } else {
    void router.push({ name: 'ingredient-edit', params: { id: item.id } }).catch(() => {})
  }
}

function goAiEntry(): void {
  void router.push({ name: 'ai-entry' }).catch(() => {})
}

function onConsume(item: InventoryItem): void {
  consumeItem.value = item
  consumeVisible.value = true
}

async function onArchive(item: InventoryItem): Promise<void> {
  if (archivingIds.value.has(item.id)) {
    return
  }
  archivingIds.value.add(item.id)
  try {
    const ok = await useConfirm({
      title: '删除食材',
      // 后端是**软归档**（置 archived_at）：开了「显示已删除」时这一行仍在列表里，
      // 只是打了「已删除」徽标。说「将从列表移除」会让人以为删除失败、反复点。
      message: `确认删除「${item.display_name}（${formatQuantityDisplay(item.quantity, item.unit)}）」？删除后将从列表隐藏，历史流水保留，可在「显示已删除」中查看。`,
      type: 'warning',
    })
    if (!ok || unmounted) {
      return
    }
    await inventoryApi.archive(item.id)
    if (unmounted) {
      return
    }
    ElMessage.success('已删除')
    await refresh()
  } catch (e) {
    if (unmounted) {
      return
    }
    const err = e as NormalizedError
    if (err.code === 'UNAUTHENTICATED') {
      return
    }
    if (err.code === 'RESOURCE_NOT_FOUND') {
      ElMessage.info('该食材已被删除')
      await refresh()
      return
    }
    showErrorToast(err)
    if (err.code === 'STATE_CONFLICT') {
      await refresh()
    }
  } finally {
    archivingIds.value.delete(item.id)
  }
}

function onConfirmed(updated: InventoryItem): void {
  const idx = items.value.findIndex((i) => i.id === updated.id)
  if (idx >= 0) {
    items.value[idx] = updated
  }
}

async function onRemoved(id: string): Promise<void> {
  items.value = items.value.filter((i) => i.id !== id)
  if (items.value.length === 0 && page.value > 1) {
    setPage(page.value - 1)
    return
  }
  await refresh()
}

function onRetry(): void {
  items.value = []
  void load()
}
</script>

<template>
  <div>
    <PageHeader title="食材库存" description="管理家中食材余量与保质期" page-id="UI-03" />
    <InventoryToolbar
      :model-value="filters"
      :ai-enabled="aiSettings.aiEnabled"
      @change="onFilterChange"
      @create="onCreate"
      @ai-entry="goAiEntry"
    />
    <FourState
      :loading="loading && items.length === 0"
      :error="error"
      :empty="!loading && !error && items.length === 0"
      :empty-text="hasActiveFilters ? '没有符合筛选条件的食材' : '还没有添加任何食材'"
      @retry="onRetry"
    >
      <template #empty>
        <el-button v-if="hasActiveFilters" @click="onClearFilters">
          清空筛选
        </el-button>
        <div v-else class="empty-actions">
          <el-button type="primary" @click="onCreate">
            新增食材
          </el-button>
          <el-button
            :title="aiSettings.aiEnabled ? undefined : 'AI 智能助手已关闭，点击查看开启方式'"
            @click="goAiEntry"
          >
            {{ aiSettings.aiEnabled ? 'AI 智能录入' : 'AI 智能录入（已关闭）' }}
          </el-button>
        </div>
      </template>
      <InventoryTable
        :items="items"
        :pending-ids="archivingIds"
        @edit="onEdit"
        @consume="onConsume"
        @archive="onArchive"
      />
      <InventoryPagination
        :page="page"
        :page-size="pageSize"
        :total="total"
        @update:page="setPage"
        @update:page-size="setPageSize"
      />
    </FourState>
    <ConsumeDialog
      v-model="consumeVisible"
      :item="consumeItem"
      @confirmed="onConfirmed"
      @synced="onConfirmed"
      @removed="onRemoved"
    />
  </div>
</template>

<style scoped>
.empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
}
.empty-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
</style>