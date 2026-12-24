<script setup lang="ts">
import { computed } from 'vue'

import { MAX_ITEM_NAME, MAX_STORAGE_LOCATION, MAX_UNIT } from '@/constants/limits'
import DecimalInput from '@/components/DecimalInput.vue'

export type DraftCardStatus = 'draft' | 'saving' | 'saved' | 'failed'

export interface EditableDraftCard {
  localId: string
  display_name: string
  quantity: string
  unit: string
  purchase_date: string
  expiry_date: string
  storage_location: string
  uncertainties: string[]
  in_catalog?: boolean
  status: DraftCardStatus
  validationError: string
  saveError: { message: string; requestId?: string } | null
}

const props = withDefaults(
  defineProps<{
    card: EditableDraftCard
    index: number
    busy?: boolean
  }>(),
  { busy: false },
)

const emit = defineEmits<{
  update: [localId: string, patch: Partial<Pick<EditableDraftCard, 'display_name' | 'quantity' | 'unit' | 'purchase_date' | 'expiry_date' | 'storage_location'>>]
  save: [localId: string]
  remove: [localId: string]
}>()

const locked = computed(
  () => props.card.status === 'saved' || props.card.status === 'saving' || props.busy,
)
</script>

<template>
  <el-card
    shadow="never"
    class="draft-card"
    :class="{ 'draft-card--saved': card.status === 'saved', 'draft-card--failed': card.status === 'failed' }"
  >
    <template #header>
      <div class="draft-header">
        <span class="draft-title">食材 #{{ index + 1 }}</span>
        <div class="draft-badges">
          <span v-if="card.status === 'saved'" class="badge badge--saved">已入库</span>
          <span v-else class="badge badge--draft">待确认</span>
        </div>
      </div>
    </template>

    <el-alert
      v-if="card.uncertainties.length > 0 && card.status !== 'saved'"
      type="warning"
      :closable="false"
      title="以下信息建议核对补充："
      class="draft-alert"
    >
      <ul class="uncertainty-list">
        <li v-for="(u, i) in card.uncertainties" :key="i">
          {{ u }}
        </li>
      </ul>
    </el-alert>

    <div class="draft-grid">
      <div class="field">
        <label class="field-label" :for="`${card.localId}-name`">名称 *</label>
        <el-input
          :id="`${card.localId}-name`"
          :model-value="card.display_name"
          :disabled="locked"
          :maxlength="MAX_ITEM_NAME"
          show-word-limit
          placeholder="请输入食材名称"
          @update:model-value="emit('update', card.localId, { display_name: $event })"
        />
      </div>
      <div class="field">
        <label class="field-label" :for="`${card.localId}-quantity`">数量 *</label>
        <DecimalInput
          :id="`${card.localId}-quantity`"
          :model-value="card.quantity"
          :disabled="locked"
          placeholder="请输入数量"
          @update:model-value="emit('update', card.localId, { quantity: $event })"
        />
      </div>
      <div class="field">
        <label class="field-label" :for="`${card.localId}-unit`">单位 *</label>
        <el-input
          :id="`${card.localId}-unit`"
          :model-value="card.unit"
          :disabled="locked"
          :maxlength="MAX_UNIT"
          placeholder="如 g / 个 / 盒"
          @update:model-value="emit('update', card.localId, { unit: $event })"
        />
      </div>
      <div class="field">
        <label class="field-label" :for="`${card.localId}-location`">存储位置</label>
        <el-input
          :id="`${card.localId}-location`"
          :model-value="card.storage_location"
          :disabled="locked"
          :maxlength="MAX_STORAGE_LOCATION"
          placeholder="冷藏/冷冻/常温/自定义"
          @update:model-value="emit('update', card.localId, { storage_location: $event })"
        />
      </div>
      <div class="field">
        <label class="field-label" :for="`${card.localId}-purchase-date`">购买日期</label>
        <el-input
          :id="`${card.localId}-purchase-date`"
          :model-value="card.purchase_date"
          :disabled="locked"
          type="date"
          max="9999-12-31"
          @update:model-value="emit('update', card.localId, { purchase_date: $event })"
        />
      </div>
      <div class="field">
        <label class="field-label" :for="`${card.localId}-expiry-date`">到期日期</label>
        <el-input
          :id="`${card.localId}-expiry-date`"
          :model-value="card.expiry_date"
          :disabled="locked"
          type="date"
          max="9999-12-31"
          @update:model-value="emit('update', card.localId, { expiry_date: $event })"
        />
        <span v-if="!card.expiry_date && card.status !== 'saved'" class="field-hint">
          未识别到到期日，可手动补充
        </span>
      </div>
    </div>

    <el-alert
      v-if="card.validationError"
      type="error"
      :title="card.validationError"
      :closable="false"
      class="draft-alert"
    />
    <el-alert
      v-if="card.saveError"
      type="error"
      :title="card.saveError.message"
      :closable="false"
      class="draft-alert"
    />

    <div v-if="card.status !== 'saved'" class="draft-actions">
      <el-button
        type="primary"
        size="small"
        :loading="card.status === 'saving'"
        :disabled="busy || card.status === 'saving'"
        @click="emit('save', card.localId)"
      >
        {{ card.status === 'failed' ? '重试入库' : '确认入库' }}
      </el-button>
      <el-button
        size="small"
        :disabled="busy || card.status === 'saving'"
        @click="emit('remove', card.localId)"
      >
        移除
      </el-button>
    </div>
  </el-card>
</template>

<style scoped>
.draft-card {
  margin-bottom: 12px;
}
.draft-card--saved {
  border-color: #b7e4c7;
  background: #f6fdf8;
}
.draft-card--failed {
  border-color: #f5c2c7;
}
.draft-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.draft-title {
  font-weight: 600;
  color: var(--pp-ink);
}
.draft-badges {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.badge {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 10px;
  white-space: nowrap;
}
.badge--draft {
  background: #fff1d8;
  color: #8a5a00;
}
.badge--saved {
  background: #e8f5e9;
  color: #1e6f30;
}
.draft-alert {
  margin-bottom: 12px;
}
.uncertainty-list {
  margin: 4px 0 0;
  padding-left: 18px;
  font-size: 12px;
}
.draft-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 12px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.field-label {
  font-size: 12px;
  color: #475569;
  font-weight: 600;
}
.field-hint {
  font-size: 11px;
  color: var(--pp-muted);
}
.draft-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.draft-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
@media (max-width: 960px) {
  .draft-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 640px) {
  .draft-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
