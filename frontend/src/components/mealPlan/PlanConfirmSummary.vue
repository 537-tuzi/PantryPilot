<script setup lang="ts">
import QuantityText from '@/components/QuantityText.vue'
import type { MealPlanConfirmResult, MealPlanDetail } from '@/types/api'
import { formatAppDateTime } from '@/utils/appToday'
import { formatQuantityDisplay } from '@/utils/formatDisplay'
import type { StockLookupState } from '@/utils/mealPlanSnapshot'

export interface AggregatedBatch {
  inventoryItemId: string
  names: string[]
  rowCount: number
  totalQuantity: string
  unit: string
  stock: StockLookupState | undefined
  exceedsStock: boolean
}

export interface InlineErrorInfo {
  message: string
  requestId?: string
}

withDefaults(
  defineProps<{
    plan: MealPlanDetail
    aggregatedBatches: AggregatedBatch[]
    selectedCount: number
    blockReason: string
    confirming: boolean
    confirmError: InlineErrorInfo | null
    confirmResult: MealPlanConfirmResult | null
    missingGapCount: number
    unquantifiedMissingCount?: number
    noBindableIngredients?: boolean
    importing: boolean
    importMessage: string
    importAlertType?: 'success' | 'info'
    importError: InlineErrorInfo | null
  }>(),
  { unquantifiedMissingCount: 0, noBindableIngredients: false, importAlertType: 'success' },
)

const emit = defineEmits<{
  'request-confirm': []
  'import-shopping': []
  'go-shopping': []
  'go-inventory-create': []
}>()
</script>

<template>
  <el-card class="summary-card" shadow="never">
    <template v-if="plan.status === 'draft'">
      <h2 class="summary-title">
        扣减汇总（确认前不会扣减库存）
      </h2>
      <div v-if="aggregatedBatches.length > 0" class="batch-list">
        <div
          v-for="b in aggregatedBatches"
          :key="b.inventoryItemId"
          class="batch-row"
          :class="{ 'batch-row--exceed': b.exceedsStock }"
        >
          <span class="batch-name">
            {{ b.names.join(' / ') }}
            <span v-if="b.rowCount > 1" class="batch-shared">（跨菜品合并扣减）</span>
          </span>
          <span class="batch-qty">
            预计扣减：<QuantityText :quantity="b.totalQuantity" :unit="b.unit" />
          </span>
          <span v-if="b.stock?.status === 'ok'" class="batch-stock">
            当前库存：{{ formatQuantityDisplay(b.stock.item.quantity, b.stock.item.unit) }}
            <strong v-if="b.exceedsStock" class="exceed-text">（库存不足）</strong>
          </span>
        </div>
      </div>
      <p v-else class="muted">
        当前未勾选任何可扣减库存项。
      </p>

      <el-alert
        v-if="blockReason"
        type="warning"
        :title="blockReason"
        :closable="false"
        class="summary-alert"
      />
      <el-alert
        v-if="confirmError"
        type="error"
        :title="confirmError.message"
        :closable="false"
        class="summary-alert"
      />

      <div class="summary-actions">
        <el-button
          type="primary"
          :loading="confirming"
          :disabled="Boolean(blockReason) || confirming"
          @click="emit('request-confirm')"
        >
          确认用量并扣减库存（{{ selectedCount }} 项）
        </el-button>
        <template v-if="noBindableIngredients">
          <el-button @click="emit('go-shopping')">
            前往采购清单
          </el-button>
          <el-button @click="emit('go-inventory-create')">
            新增食材
          </el-button>
        </template>
      </div>
    </template>

    <template v-else>
      <h2 class="summary-title">
        计划已确认
      </h2>
      <p v-if="plan.confirmed_at" class="confirmed-time">
        确认时间：{{ formatAppDateTime(plan.confirmed_at) }}
      </p>
      <div v-if="confirmResult && confirmResult.deducted.length > 0" class="deducted-note">
        已完成 {{ confirmResult.deducted.length }} 项食材的库存扣减。
      </div>

      <div class="import-section">
        <div class="summary-actions">
          <el-button
            v-if="missingGapCount > 0"
            type="primary"
            :loading="importing"
            :disabled="importing"
            @click="emit('import-shopping')"
          >
            将缺失食材加入采购清单（{{ missingGapCount }} 项）
          </el-button>
          <span v-else-if="unquantifiedMissingCount > 0" class="muted">
            无自动定量缺口可导入；有 {{ unquantifiedMissingCount }} 项未定量食材，如需补充可前往采购清单手动添加。
          </span>
          <span v-else class="muted">本计划无待补充的缺失食材。</span>
          <el-button @click="emit('go-shopping')">
            前往采购清单
          </el-button>
        </div>

        <el-alert
          v-if="importMessage"
          :type="importAlertType"
          :title="importMessage"
          :closable="false"
          class="summary-alert"
        />
        <el-alert
          v-if="importError"
          type="error"
          :title="importError.message"
          :closable="false"
          class="summary-alert"
        />
      </div>
    </template>
  </el-card>
</template>

<style scoped>
.summary-card {
  margin-top: 16px;
}
.summary-title {
  margin: 0 0 12px;
  font-size: 16px;
  color: var(--pp-ink);
}
.batch-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
}
.batch-row {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--pp-line);
  border-radius: 8px;
  font-size: 13px;
}
.batch-row--exceed {
  border-color: #d93025;
  background: #fff8f8;
}
.batch-name {
  overflow-wrap: anywhere;
  min-width: 0;
}
.batch-shared {
  font-size: 12px;
  color: var(--pp-navy);
}
.batch-stock {
  color: #475569;
}
.exceed-text {
  color: #d93025;
}
.confirmed-time {
  margin: 0 0 8px;
  font-size: 13px;
  color: #475569;
}
.deducted-note {
  margin-bottom: 12px;
  font-size: 13px;
  color: #1e6f30;
}
.summary-alert {
  margin-top: 12px;
}
.summary-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}
.summary-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
.muted {
  color: var(--pp-muted);
  font-size: 13px;
}
</style>
