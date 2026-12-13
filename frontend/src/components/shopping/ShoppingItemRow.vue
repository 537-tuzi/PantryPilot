<script setup lang="ts">
import { computed, inject } from 'vue'
import { routerKey } from 'vue-router'

import QuantityText from '@/components/QuantityText.vue'
import type { ShoppingItem, ShoppingStatus } from '@/types/api'

const props = withDefaults(defineProps<{ item: ShoppingItem; pending?: boolean }>(), { pending: false })
const emit = defineEmits<{
  'mark-purchased': [item: ShoppingItem]
  cancel: [item: ShoppingItem]
  'permanent-delete': [item: ShoppingItem]
}>()

const router = inject(routerKey, undefined)
const STATUS_TEXT: Record<ShoppingStatus, string> = { pending: '待购', purchased: '已购', cancelled: '已取消' }
const checked = computed(() => props.item.status === 'purchased')
const checkboxDisabled = computed(() => props.item.status !== 'pending' || props.pending)
const checkboxTitle = computed(() => {
  if (props.item.status === 'purchased') {
    return '已购条目不可撤销为待购'
  }
  if (props.item.status === 'cancelled') {
    return '已取消条目不可修改状态'
  }
  return undefined
})
const checkboxAriaLabel = computed(() =>
  props.item.status === 'pending'
    ? `将 ${props.item.display_name} 标记为已购`
    : `${props.item.display_name}（${STATUS_TEXT[props.item.status]}）`,
)

function onCheckboxChange(val: string | number | boolean): void {
  if (val === true && !checkboxDisabled.value) {
    emit('mark-purchased', props.item)
  }
}

function goSourcePlan(): void {
  if (props.item.source_meal_plan_id) {
    void router?.push({ name: 'plan-result', params: { id: props.item.source_meal_plan_id } }).catch(() => {})
  }
}
</script>

<template>
  <div class="shop-row">
    <el-checkbox
      class="shop-checkbox"
      :model-value="checked"
      :disabled="checkboxDisabled"
      :title="checkboxTitle"
      @change="onCheckboxChange"
    >
      <span class="sr-only">{{ checkboxAriaLabel }}</span>
    </el-checkbox>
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
      <el-button
        v-if="item.status !== 'cancelled'"
        size="small"
        type="danger"
        plain
        :disabled="pending"
        @click="emit('cancel', item)"
      >
        取消
      </el-button>
      <el-button
        v-else
        size="small"
        type="danger"
        plain
        :disabled="pending"
        @click="emit('permanent-delete', item)"
      >
        永久删除
      </el-button>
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
  color: var(--pp-muted);
}
.shop-source {
  font-size: 12px;
  padding: 0;
}
.shop-checkbox :deep(.el-checkbox__label) {
  padding-left: 0;
  font-size: 0;
  line-height: 0;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
.shop-qty {
  min-width: 0;
  overflow-wrap: anywhere;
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
  color: #1e6f30;
}
.shop-status--cancelled {
  background: #f1f5f9;
  color: var(--pp-muted);
}
.shop-actions {
  display: flex;
  gap: 6px;
  min-width: 76px;
  flex-shrink: 0;
  white-space: nowrap;
  justify-content: flex-end;
}
@media (max-width: 960px) {
  .shop-row {
    grid-template-columns: auto minmax(0, 1fr) auto;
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
    justify-content: flex-start;
  }
}
</style>