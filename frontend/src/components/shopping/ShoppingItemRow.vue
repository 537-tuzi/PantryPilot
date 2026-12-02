<script setup lang="ts">
import { computed, inject } from 'vue'
import { routerKey } from 'vue-router'

import QuantityText from '@/components/QuantityText.vue'
import type { ShoppingItem, ShoppingStatus } from '@/types/api'

const props = withDefaults(defineProps<{ item: ShoppingItem; pending?: boolean }>(), { pending: false })
const emit = defineEmits<{
  toggle: [item: ShoppingItem]
  cancel: [item: ShoppingItem]
  restore: [item: ShoppingItem]
  remove: [item: ShoppingItem]
}>()

const router = inject(routerKey, undefined)
const STATUS_TEXT: Record<ShoppingStatus, string> = { pending: '待购', purchased: '已购', cancelled: '已取消' }
const checked = computed(() => props.item.status === 'purchased')
const checkboxDisabled = computed(() => props.item.status === 'cancelled' || props.pending)

function goSourcePlan(): void {
  if (props.item.source_meal_plan_id) {
    router?.push({ name: 'plan-result', params: { id: props.item.source_meal_plan_id } })
  }
}
</script>

<template>
  <div class="shop-row">
    <el-checkbox :model-value="checked" :disabled="checkboxDisabled" @change="emit('toggle', item)" />
    <span class="shop-name-cell">
      <span class="shop-name" :class="{ done: checked }">{{ item.display_name }}</span>
      <el-button
        v-if="item.source_meal_plan_id"
        link
        size="small"
        type="primary"
        class="shop-source"
        @click="goSourcePlan"
      >
        来自膳食计划
      </el-button>
    </span>
    <span class="shop-qty"><QuantityText :quantity="item.quantity" :unit="item.unit" /></span>
    <span class="shop-status" :class="`shop-status--${item.status}`">{{ STATUS_TEXT[item.status] }}</span>
    <span class="shop-actions">
      <el-button v-if="item.status !== 'cancelled'" size="small" @click="emit('cancel', item)">取消</el-button>
      <el-button v-else size="small" @click="emit('restore', item)">恢复</el-button>
      <el-button size="small" type="danger" @click="emit('remove', item)">删除</el-button>
    </span>
  </div>
</template>

<style scoped>
.shop-row {
  display: grid;
  grid-template-columns: auto minmax(0, 2fr) minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 12px;
  background: #fff;
  border: 1px solid var(--pp-line);
  border-radius: 8px;
  padding: 12px 16px;
}
.shop-name-cell {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
  overflow-wrap: anywhere;
}
.shop-name.done {
  text-decoration: line-through;
  color: #94a3b8;
}
.shop-source {
  font-size: 12px;
  padding: 0;
}
.shop-status {
  display: inline-flex;
  align-items: center;
  width: fit-content;
  justify-self: start;
  white-space: nowrap;
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 12px;
}
.shop-status--pending {
  background: #eef4fb;
  color: #2b4c7e;
}
.shop-status--purchased {
  background: #e8f5e9;
  color: #2b8a3e;
}
.shop-status--cancelled {
  background: #f1f5f9;
  color: #64748b;
}
.shop-actions {
  display: flex;
  gap: 6px;
}
.shop-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
@media (max-width: 960px) {
  .shop-row {
    grid-template-columns: auto auto minmax(0, 1fr);
  }
  .shop-name-cell {
    grid-column: 2 / -1;
  }
  .shop-qty {
    grid-column: 2;
  }
  .shop-status {
    grid-column: 3;
  }
  .shop-actions {
    grid-column: 1 / -1;
  }
}
</style>