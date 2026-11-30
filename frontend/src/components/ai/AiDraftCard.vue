<script setup lang="ts">
import { computed } from 'vue'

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
        <span class="draft-title">草稿 #{{ index + 1 }}</span>
        <div class="draft-badges">
          <span v-if="card.status === 'saved'" class="badge badge--saved">已入库（只读）</span>
          <span v-else class="badge badge--draft">AI 解析草稿 · 尚未入库</span>
          <span v-if="card.in_catalog === false" class="badge badge--muted">未在食材库收录</span>
        </div>
      </div>
    </template>

    <el-alert
      v-if="card.uncertainties.length > 0 && card.status !== 'saved'"
      type="warning"
      :closable="false"
      title="以下字段存在不确定信息，请核对后补填："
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
        <label class="field-label">名称 *</label>
        <el-input
          :model-value="card.display_name"
          :disabled="locked"
          maxlength="80"
          show-word-limit
          placeholder="1~80 字"
          @update:model-value="emit('update', card.localId, { display_name: $event })"
        />
      </div>
      <div class="field">
        <label class="field-label">数量 *</label>
        <DecimalInput
          :model-value="card.quantity"
          :disabled="locked"
          placeholder="大于 0，最多 3 位小数"
          @update:model-value="emit('update', card.localId, { quantity: $event })"
        />
      </div>
      <div class="field">
        <label class="field-label">单位 *</label>
        <el-input
          :model-value="card.unit"
          :disabled="locked"
          maxlength="32"
          placeholder="如 g / 个 / 盒"
          @update:model-value="emit('update', card.localId, { unit: $event })"
        />
      </div>
      <div class="field">
        <label class="field-label">存储位置</label>
        <el-input
          :model-value="card.storage_location"
          :disabled="locked"
          maxlength="100"
          placeholder="冷藏/冷冻/常温/自定义"
          @update:model-value="emit('update', card.localId, { storage_location: $event })"
        />
      </div>
      <div class="field">
        <label class="field-label">购买日期</label>
        <el-input
          :model-value="card.purchase_date"
          :disabled="locked"
          type="date"
          @update:model-value="emit('update', card.localId, { purchase_date: $event })"
        />
      </div>
      <div class="field">
        <label class="field-label">到期日期</label>
        <el-input
          :model-value="card.expiry_date"
          :disabled="locked"
          type="date"
          @update:model-value="emit('update', card.localId, { expiry_date: $event })"
        />
        <span v-if="!card.expiry_date && card.status !== 'saved'" class="field-hint">
          未提供到期日（AI 不会代为猜测）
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
      :description="card.saveError.requestId ? `请求 ID：${card.saveError.requestId}` : undefined"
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
  color: #2b8a3e;
}
.badge--muted {
  background: #f1f5f9;
  color: #64748b;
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
  color: #64748b;
}
.draft-actions {
  display: flex;
  gap: 8px;
}
@media (max-width: 760px) {
  .draft-grid {
    grid-template-columns: 1fr;
  }
}
</style>
