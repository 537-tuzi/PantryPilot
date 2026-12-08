<script setup lang="ts">
import QuantityText from '@/components/QuantityText.vue'
import StatusTag from '@/components/StatusTag.vue'
import type { InventoryItem } from '@/types/api'
import { isPositiveDecimal3 } from '@/utils/decimal'

const props = defineProps<{
  items: InventoryItem[]
  pendingIds?: ReadonlySet<string>
}>()
const emit = defineEmits<{
  edit: [item: InventoryItem]
  consume: [item: InventoryItem]
  archive: [item: InventoryItem]
}>()

function isArchived(item: InventoryItem): boolean {
  return Boolean(item.archived_at)
}
function isPending(item: InventoryItem): boolean {
  return Boolean(props.pendingIds?.has(item.id))
}
function isDepleted(item: InventoryItem): boolean {
  return !isPositiveDecimal3(item.quantity)
}
</script>

<template>
  <div class="inv-list">
    <div v-for="item in items" :key="item.id" class="inv-row" :class="{ 'inv-row--archived': isArchived(item) }">
      <span class="inv-name" :title="item.display_name">
        <span class="inv-name-text">{{ item.display_name }}</span>
        <span v-if="isArchived(item)" class="archived-badge">已删除</span>
      </span>
      <span class="inv-qty"><QuantityText :quantity="item.quantity" :unit="item.unit" /></span>
      <span class="inv-status"><StatusTag :status="item.status" /></span>
      <span class="inv-date">{{ item.expiry_date ?? '—' }}</span>
      <span class="inv-location" :title="item.storage_location ?? '未设置'">
        {{ item.storage_location ?? '—' }}
      </span>
      <span class="inv-actions">
        <el-button size="small" :disabled="isArchived(item) || isPending(item)" @click="emit('edit', item)">编辑</el-button>
        <el-button size="small" :disabled="isArchived(item) || isPending(item) || isDepleted(item)" @click="emit('consume', item)">
          耗尽
        </el-button>
        <el-button size="small" type="danger" :disabled="isArchived(item) || isPending(item)" @click="emit('archive', item)">删除</el-button>
      </span>
    </div>
  </div>
</template>

<style scoped>
.inv-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.inv-row {
  display: grid;
  /* 状态/到期日/存储位置用固定宽度：auto 会按各行内容各自撑开，
     导致同一列在不同行错位（截图上一眼看过去很毛躁）。 */
  grid-template-columns: minmax(120px, 1fr) minmax(64px, auto) 4.5em 7.5em 5.5em auto;
  align-items: center;
  gap: 12px;
  background: #fff;
  border: 1px solid var(--pp-line);
  border-radius: 8px;
  padding: 12px 16px;
}
.inv-row--archived {
  background: #f8fafc;
  color: var(--pp-muted);
}
.archived-badge {
  display: inline-block;
  flex-shrink: 0;
  padding: 1px 6px;
  border-radius: 8px;
  font-size: 11px;
  background: #e2e8f0;
  color: #475569;
  white-space: nowrap;
}
.inv-name {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.inv-name-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.inv-qty,
.inv-status,
.inv-date,
.inv-actions {
  white-space: nowrap;
}
.inv-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.inv-location {
  min-width: 0;
  font-size: 13px;
  color: #475569;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.inv-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
@media (max-width: 1080px) {
  .inv-row {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
  .inv-qty {
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .inv-actions {
    grid-column: 1 / -1;
  }
}
</style>