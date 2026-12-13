<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'

import type { NormalizedError } from '@/api/client'
import * as shoppingApi from '@/api/shopping'
import FourState from '@/components/FourState.vue'
import PageHeader from '@/components/PageHeader.vue'
import ShoppingAddForm from '@/components/shopping/ShoppingAddForm.vue'
import ShoppingItemRow from '@/components/shopping/ShoppingItemRow.vue'
import { useConfirm } from '@/composables/useConfirm'
import { usePagination } from '@/composables/usePagination'
import type { ShoppingItem, ShoppingStatus } from '@/types/api'
import { formatQuantityDisplay } from '@/utils/formatDisplay'
import { mapErrorMessage } from '@/utils/errorMap'

const statusFilter = ref<ShoppingStatus | undefined>(undefined)
const { items, total, page, pageSize, loading, error, load, setPage, setPageSize, refresh } =
  usePagination<ShoppingItem>((p) => shoppingApi.list({ ...p, status: statusFilter.value }))
const pendingIds = ref<Set<string>>(new Set())
let unmounted = false

onMounted(() => {
  void load()
})

onBeforeUnmount(() => {
  unmounted = true
})

function parseFilterValue(value: string | number | boolean | undefined): ShoppingStatus | undefined {
  if (value === 'pending' || value === 'purchased' || value === 'cancelled') {
    return value
  }
  return undefined
}

function onFilter(value: string | number | boolean | undefined): void {
  const next = parseFilterValue(value)
  if (next !== statusFilter.value || error.value) {
    items.value = []
  }
  statusFilter.value = next
  setPage(1)
}

async function refreshAndClampPage(): Promise<void> {
  const filterAtCall = statusFilter.value
  const pageAtCall = page.value
  await refresh()
  if (unmounted || error.value || statusFilter.value !== filterAtCall || page.value !== pageAtCall) {
    return
  }
  if (items.value.length === 0 && page.value > 1) {
    const maxPage = total.value > 0 ? Math.max(1, Math.ceil(total.value / pageSize.value)) : 1
    if (maxPage !== page.value) {
      setPage(maxPage)
    }
  }
}

function removeFromFilteredPage(itemId: string): void {
  items.value = items.value.filter((i) => i.id !== itemId)
  if (items.value.length === 0 && page.value > 1) {
    setPage(page.value - 1)
  } else {
    void refreshAndClampPage()
  }
}

function handleMutationError(err: NormalizedError, itemId: string): void {
  if (err.code === 'UNAUTHENTICATED') {
    return
  }
  if (err.code === 'RESOURCE_NOT_FOUND') {
    removeFromFilteredPage(itemId)
    ElMessage.info('条目不存在，可能已被删除')
    return
  }
  if (err.code === 'STATE_CONFLICT') {
    ElMessage.error(mapErrorMessage(err))
    void refreshAndClampPage()
    return
  }
  ElMessage.error(mapErrorMessage(err))
}

async function onMarkPurchased(item: ShoppingItem): Promise<void> {
  if (item.status !== 'pending' || pendingIds.value.has(item.id)) {
    return
  }
  pendingIds.value.add(item.id)
  const filterAtStart = statusFilter.value
  try {
    const updated = await shoppingApi.updateStatus(item.id, 'purchased')
    if (unmounted) {
      return
    }
    if (statusFilter.value !== filterAtStart) {
      void refreshAndClampPage()
    } else if (statusFilter.value === undefined) {
      const idx = items.value.findIndex((i) => i.id === item.id)
      if (idx >= 0) {
        items.value[idx] = updated
      }
    } else {
      removeFromFilteredPage(item.id)
    }
    ElMessage.success('已标记为已购')
  } catch (e) {
    if (!unmounted) {
      handleMutationError(e as NormalizedError, item.id)
    }
  } finally {
    pendingIds.value.delete(item.id)
  }
}

async function onCancel(item: ShoppingItem): Promise<void> {
  if (item.status === 'cancelled' || pendingIds.value.has(item.id)) {
    return
  }
  pendingIds.value.add(item.id)
  const filterAtStart = statusFilter.value
  try {
    const ok = await useConfirm({
      title: '取消采购条目',
      message: `将「${item.display_name}（${formatQuantityDisplay(item.quantity, item.unit)}）」标记为已取消后无法恢复，条目会保留在「已取消」记录中，后续可在该记录中永久删除。确认取消？`,
      type: 'warning',
    })
    if (!ok || unmounted) {
      return
    }
    await shoppingApi.remove(item.id)
    if (unmounted) {
      return
    }
    if (statusFilter.value !== filterAtStart) {
      void refreshAndClampPage()
    } else if (statusFilter.value === undefined) {
      const idx = items.value.findIndex((i) => i.id === item.id)
      if (idx >= 0) {
        items.value[idx] = { ...items.value[idx], status: 'cancelled' }
      }
      void refreshAndClampPage()
    } else {
      removeFromFilteredPage(item.id)
    }
    ElMessage.success('已取消')
  } catch (e) {
    if (!unmounted) {
      handleMutationError(e as NormalizedError, item.id)
    }
  } finally {
    pendingIds.value.delete(item.id)
  }
}

async function onPermanentDelete(item: ShoppingItem): Promise<void> {
  if (item.status !== 'cancelled' || pendingIds.value.has(item.id)) {
    return
  }
  pendingIds.value.add(item.id)
  const filterAtStart = statusFilter.value
  try {
    const ok = await useConfirm({
      title: '永久删除采购条目',
      message: `确认永久删除已取消条目「${item.display_name}（${formatQuantityDisplay(item.quantity, item.unit)}）」？删除后记录将彻底移除且不可找回。`,
      type: 'warning',
      confirmText: '永久删除',
    })
    if (!ok || unmounted) {
      return
    }
    await shoppingApi.remove(item.id, { hard: true })
    if (unmounted) {
      return
    }
    if (statusFilter.value !== filterAtStart) {
      void refreshAndClampPage()
    } else {
      removeFromFilteredPage(item.id)
    }
    ElMessage.success('已永久删除')
  } catch (e) {
    if (!unmounted) {
      handleMutationError(e as NormalizedError, item.id)
    }
  } finally {
    pendingIds.value.delete(item.id)
  }
}

function onCreated(): void {
  if (statusFilter.value !== undefined || error.value) {
    items.value = []
  }
  statusFilter.value = undefined
  setPage(1)
}

function onRetry(): void {
  items.value = []
  void load()
}
</script>

<template>
  <div>
    <PageHeader
      title="采购清单"
      description="记录并管理家庭日常待购食材"
      page-id="UI-09"
    />
    <ShoppingAddForm @created="onCreated" />
    <el-radio-group :model-value="statusFilter ?? 'all'" class="shop-filter" @change="onFilter">
      <el-radio-button value="all">
        全部
      </el-radio-button>
      <el-radio-button value="pending">
        待购
      </el-radio-button>
      <el-radio-button value="purchased">
        已购
      </el-radio-button>
      <el-radio-button value="cancelled">
        已取消
      </el-radio-button>
    </el-radio-group>
    <FourState
      :loading="loading && items.length === 0"
      :error="error"
      :empty="!loading && !error && items.length === 0"
      :empty-text="statusFilter ? '该状态下暂无条目' : '采购清单还是空的'"
      @retry="onRetry"
    >
      <div class="shop-list">
        <ShoppingItemRow
          v-for="item in items"
          :key="item.id"
          :item="item"
          :pending="pendingIds.has(item.id)"
          @mark-purchased="onMarkPurchased"
          @cancel="onCancel"
          @permanent-delete="onPermanentDelete"
        />
      </div>
      <el-pagination
        :current-page="page"
        :page-size="pageSize"
        :total="total"
        :page-sizes="[10, 20, 50, 100]"
        :pager-count="5"
        layout="total, sizes, ->, prev, pager, next"
        class="shop-pagination"
        @update:current-page="setPage"
        @update:page-size="setPageSize"
      />
    </FourState>
  </div>
</template>

<style scoped>
.shop-filter {
  margin-bottom: 16px;
}
.shop-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.shop-pagination {
  margin-top: 16px;
  justify-content: flex-end;
  flex-wrap: wrap;
  row-gap: 8px;
}
</style>