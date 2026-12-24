<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'

import * as inventoryApi from '@/api/inventory'
import FourState from '@/components/FourState.vue'
import PageHeader from '@/components/PageHeader.vue'
import QuantityText from '@/components/QuantityText.vue'
import StatusTag from '@/components/StatusTag.vue'
import ConsumeDialog from '@/components/inventory/ConsumeDialog.vue'
import { useAsyncState } from '@/composables/useAsyncState'
import { useAiSettingsStore } from '@/stores/aiSettings'
import type { InventoryItem } from '@/types/api'
import { appToday, expiryDayLabel } from '@/utils/appToday'
import { isPositiveDecimal3 } from '@/utils/decimal'

const router = useRouter()
const aiSettings = useAiSettingsStore()
const { data, loading, error, execute, reset } = useAsyncState<InventoryItem[]>(() => inventoryApi.expiring())
const today = ref(appToday())

const items = computed(() => data.value ?? [])
const expiredCount = computed(() => items.value.filter((i) => i.status === 'expired').length)
const expiringCount = computed(() => items.value.filter((i) => i.status === 'expiring').length)

// 渲染上限：/inventory/expiring 返回**裸数组且无分页**，条目多时一次性渲染会拖慢页面
// （spec D19 登记的延后项）。这里只截断**渲染**，统计口径仍按全部条目计算，
// 并明确告知还有多少条没显示、到哪里去看全部。
const MAX_RENDER = 100
const visibleItems = computed(() => items.value.slice(0, MAX_RENDER))
const hiddenCount = computed(() => items.value.length - visibleItems.value.length)

const consumeVisible = ref(false)
const consumeItem = ref<InventoryItem | null>(null)

function syncTodayOnly(): void {
  today.value = appToday()
}

function onWindowResume(): void {
  const next = appToday()
  if (next !== today.value) {
    today.value = next
    void execute()
  }
}

function onVisibilityChange(): void {
  if (typeof document === 'undefined' || document.visibilityState === 'visible') {
    onWindowResume()
  }
}

onMounted(() => {
  syncTodayOnly()
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', onWindowResume)
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange)
  }
  void execute()
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('focus', onWindowResume)
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
})

function daysLabel(item: InventoryItem): string {
  return expiryDayLabel(item.expiry_date, today.value)
}

function isDepleted(item: InventoryItem): boolean {
  return !isPositiveDecimal3(item.quantity)
}

function viewInventory(item: InventoryItem): void {
  void router.push({ name: 'inventory', query: { name: item.display_name } }).catch(() => {})
}
function onConsume(item: InventoryItem): void {
  consumeItem.value = item
  consumeVisible.value = true
}
function onConsumeConfirmed(updated: InventoryItem): void {
  syncTodayOnly()
  if (data.value) {
    if (!isPositiveDecimal3(updated.quantity)) {
      data.value = data.value.filter((i) => i.id !== updated.id)
    } else {
      data.value = data.value.map((i) => (i.id === updated.id ? updated : i))
    }
  }
  void execute()
}
function onConsumeSynced(fresh: InventoryItem): void {
  syncTodayOnly()
  if (data.value) {
    if (!isPositiveDecimal3(fresh.quantity) || fresh.status === 'normal' || fresh.archived_at !== null) {
      data.value = data.value.filter((i) => i.id !== fresh.id)
    } else {
      data.value = data.value.map((i) => (i.id === fresh.id ? fresh : i))
    }
  }
}
function onConsumeRemoved(id: string): void {
  syncTodayOnly()
  if (data.value) {
    data.value = data.value.filter((i) => i.id !== id)
  }
  void execute()
}
function onRetry(): void {
  syncTodayOnly()
  reset()
  void execute()
}
function goInventoryAll(): void {
  // 到库存页看全部**临期**条目（带上状态筛选，避免用户自己筛）。
  // 注意别写成「查看全部」：服务端的 status='expiring' 谓词是
  // `expiry_date >= today AND <= today+3`，**不含已过期项** ——
  // 而本页列表是过期 + 临期合计，已过期项由旁边那个「查看已过期」按钮覆盖。
  void router.push({ name: 'inventory', query: { status: 'expiring' } }).catch(() => {})
}
function goInventoryExpired(): void {
  void router.push({ name: 'inventory', query: { status: 'expired' } }).catch(() => {})
}
function goPlanner(): void {
  void router.push({ name: 'planner' }).catch(() => {})
}

/** 空态时给新用户一个下一步：临期清单来自库存，去库存看看/添加。 */
function goInventory(): void {
  void router.push({ name: 'inventory' }).catch(() => {})
}
</script>

<template>
  <div>
    <PageHeader title="临期管理" description="及时处理即将到期与已过期的食材，减少浪费" page-id="UI-06">
      <template #actions>
        <el-button
          :title="aiSettings.aiEnabled ? undefined : 'AI 智能助手已关闭，点击查看开启方式'"
          @click="goPlanner"
        >
          {{ aiSettings.aiEnabled ? '去规划' : '去规划（AI 已关闭）' }}
        </el-button>
      </template>
    </PageHeader>
    <FourState
      :loading="loading && items.length === 0"
      :error="error"
      :empty="!loading && !error && items.length === 0"
      empty-text="暂无临期或过期食材"
      @retry="onRetry"
    >
      <template #empty>
        <div class="empty-actions">
          <el-button @click="goInventory">
            查看全部库存
          </el-button>
          <el-button
            :title="aiSettings.aiEnabled ? undefined : 'AI 智能助手已关闭，点击查看开启方式'"
            @click="goPlanner"
          >
            {{ aiSettings.aiEnabled ? '去膳食规划' : '去膳食规划（AI 已关闭）' }}
          </el-button>
        </div>
      </template>
      <div class="expiry-summary">
        已过期 {{ expiredCount }} 项 · 临期 {{ expiringCount }} 项
      </div>
      <el-alert
        v-if="hiddenCount > 0"
        type="info"
        :closable="false"
        class="expiry-truncated"
        :title="`共 ${items.length} 项（已过期 ${expiredCount} · 临期 ${expiringCount}），此处只显示前 ${MAX_RENDER} 项，还有 ${hiddenCount} 项未显示`"
      >
        <div class="truncated-actions">
          <el-button size="small" @click="goInventoryAll">
            到库存页查看临期项
          </el-button>
          <el-button v-if="expiredCount > 0" size="small" @click="goInventoryExpired">
            查看已过期
          </el-button>
        </div>
      </el-alert>
      <div class="expiry-list">
        <div v-for="item in visibleItems" :key="item.id" class="expiry-row">
          <span class="expiry-name" :title="item.display_name">{{ item.display_name }}</span>
          <QuantityText :quantity="item.quantity" :unit="item.unit" />
          <span>{{ item.expiry_date }}</span>
          <span>{{ daysLabel(item) }}</span>
          <StatusTag :status="item.status" />
          <span class="expiry-actions">
            <el-button size="small" :disabled="loading || isDepleted(item)" @click="onConsume(item)">
              耗尽
            </el-button>
            <el-button size="small" @click="viewInventory(item)">
              查看库存
            </el-button>
          </span>
        </div>
      </div>
    </FourState>
    <ConsumeDialog
      v-model="consumeVisible"
      :item="consumeItem"
      @confirmed="onConsumeConfirmed"
      @synced="onConsumeSynced"
      @removed="onConsumeRemoved"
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
.expiry-summary {
  margin-bottom: 12px;
  color: var(--pp-muted);
  font-size: 13px;
}
.expiry-truncated {
  margin-bottom: 12px;
}
.truncated-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.truncated-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
.expiry-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.expiry-row {
  display: grid;
  grid-template-columns: minmax(100px, 1fr) auto auto auto auto auto;
  align-items: center;
  gap: 12px;
  background: #fff;
  border: 1px solid var(--pp-line);
  border-radius: 8px;
  padding: 12px 16px;
}
.expiry-row > :not(.expiry-name) {
  white-space: nowrap;
}
.expiry-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.expiry-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.expiry-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
@media (max-width: 1080px) {
  .expiry-row {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
  .expiry-row > :not(.expiry-name):not(.expiry-actions) {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .expiry-actions {
    grid-column: 1 / -1;
  }
}
</style>