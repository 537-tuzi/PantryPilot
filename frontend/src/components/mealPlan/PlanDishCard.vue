<script setup lang="ts">
import { computed } from 'vue'

import DecimalInput from '@/components/DecimalInput.vue'
import QuantityText from '@/components/QuantityText.vue'
import type {
  MealPlanIngredientDetail,
  MealPlanItemDetail,
  MealPlanStatus,
} from '@/types/api'
import { isPositiveDecimal3, isZeroDecimal3 } from '@/utils/decimal'
import { formatQuantityDisplay } from '@/utils/formatDisplay'
import {
  calculateMissingGap,
  formatUnitForMismatch,
  hasValidPlanUnit,
  isUnquantifiedMissingIngredient,
  parseRecipeSnapshot,
} from '@/utils/mealPlanSnapshot'
import type { StockLookupState } from '@/utils/mealPlanSnapshot'

export interface DraftIngredientRow {
  included: boolean
  actualQuantity: string
}

const props = withDefaults(
  defineProps<{
    item: MealPlanItemDetail
    status: MealPlanStatus
    draftRows: Record<string, DraftIngredientRow>
    stockMap: Record<string, StockLookupState>
    shortBatchIds: ReadonlySet<string>
    hasBindableIngredients?: boolean
    disabled?: boolean
  }>(),
  { hasBindableIngredients: true, disabled: false },
)

const emit = defineEmits<{
  'update-row': [ingredientId: string, patch: Partial<DraftIngredientRow>]
  'retry-stock': [inventoryItemId: string]
}>()

const snapshot = computed(() => parseRecipeSnapshot(props.item.recipe_snapshot))
const dishName = computed(() => props.item.recipe?.name || snapshot.value.name || '未命名菜品')
const dishDescription = computed(() => props.item.recipe?.description || snapshot.value.description || '')
const dishServings = computed(() => props.item.recipe?.servings ?? snapshot.value.servings)
const dishMinutes = computed(() => props.item.recipe?.estimated_minutes ?? snapshot.value.estimated_minutes)

function isUnquantified(ing: MealPlanIngredientDetail): boolean {
  return isZeroDecimal3(ing.required_quantity)
}

function isInvalidRequiredQuantity(ing: MealPlanIngredientDetail): boolean {
  return !isPositiveDecimal3(ing.required_quantity) && !isZeroDecimal3(ing.required_quantity)
}

function rowOf(ing: MealPlanIngredientDetail): DraftIngredientRow {
  return props.draftRows[ing.id] ?? {
    included: false,
    actualQuantity: isPositiveDecimal3(ing.required_quantity) ? ing.required_quantity : '',
  }
}

function stockOf(ing: MealPlanIngredientDetail): StockLookupState | undefined {
  return ing.inventory_item_id ? props.stockMap[ing.inventory_item_id] : undefined
}

function stockUnit(ing: MealPlanIngredientDetail): string {
  const s = stockOf(ing)
  return s?.status === 'ok' ? s.item.unit : ''
}

function stockDisplay(ing: MealPlanIngredientDetail): string {
  const s = stockOf(ing)
  return s?.status === 'ok' ? formatQuantityDisplay(s.item.quantity, s.item.unit) : ''
}

function hasBlankUnit(ing: MealPlanIngredientDetail): boolean {
  return !ing.unit.trim()
}

function hasUnitWhitespace(ing: MealPlanIngredientDetail): boolean {
  return Boolean(ing.unit.trim()) && ing.unit !== ing.unit.trim()
}

function isUnitMismatch(ing: MealPlanIngredientDetail): boolean {
  const s = stockOf(ing)
  return hasValidPlanUnit(ing.unit) && s?.status === 'ok' && s.item.unit !== ing.unit
}

function isHardBlocked(ing: MealPlanIngredientDetail): boolean {
  if (!hasValidPlanUnit(ing.unit)) {
    return true
  }
  const s = stockOf(ing)
  if (!s) {
    return false
  }
  return s.status === 'not_found' || (s.status === 'ok' && s.item.unit !== ing.unit)
}

function isZeroStock(ing: MealPlanIngredientDetail): boolean {
  const s = stockOf(ing)
  return s?.status === 'ok' && s.item.unit === ing.unit && !isPositiveDecimal3(s.item.quantity)
}

function rowValidationError(ing: MealPlanIngredientDetail): string {
  if (props.status !== 'draft' || !ing.inventory_item_id) {
    return ''
  }
  const row = rowOf(ing)
  if (!row.included) {
    return ''
  }
  if (isHardBlocked(ing)) {
    return '该项不可扣减，请取消勾选'
  }
  if (!isPositiveDecimal3(row.actualQuantity)) {
    return '用量需大于 0，最多 3 位小数'
  }
  return ''
}

function missingGap(ing: MealPlanIngredientDetail): string | null {
  return calculateMissingGap(ing)
}

function onToggle(ing: MealPlanIngredientDetail, checked: boolean): void {
  emit('update-row', ing.id, { included: checked })
}

function onQuantityChange(ing: MealPlanIngredientDetail, value: string): void {
  emit('update-row', ing.id, { actualQuantity: value })
}
</script>

<template>
  <el-card class="dish-card" shadow="never">
    <template #header>
      <div class="dish-header">
        <strong class="dish-name">{{ dishName }}</strong>
        <div class="dish-meta">
          <span v-if="dishServings !== null" class="dish-chip">{{ dishServings }} 人份</span>
          <span v-if="dishMinutes !== null" class="dish-chip">约 {{ dishMinutes }} 分钟</span>
        </div>
      </div>
      <p v-if="dishDescription" class="dish-desc">
        {{ dishDescription }}
      </p>
    </template>

    <div class="ing-list">
      <div v-if="item.ingredients.length === 0" class="muted">
        该菜品暂无用料明细
      </div>
      <div
        v-for="ing in item.ingredients"
        :key="ing.id"
        class="ing-row"
        :class="{
          'ing-row--short':
            status === 'draft' &&
            rowOf(ing).included &&
            ing.inventory_item_id !== null &&
            shortBatchIds.has(ing.inventory_item_id),
        }"
      >
        <div class="ing-main">
          <span class="ing-name">{{ ing.display_name }}</span>
          <span class="ing-req">
            需求：<template v-if="isUnquantified(ing)">适量（未定量）</template><template v-else-if="isInvalidRequiredQuantity(ing)">用量异常（请核对）</template><QuantityText v-else :quantity="ing.required_quantity" :unit="ing.unit" />
          </span>
        </div>

        <template v-if="status === 'draft'">
          <div v-if="!ing.inventory_item_id" class="ing-status-note">
            <span class="tag tag--muted">
              {{
                isUnquantified(ing)
                  ? '库存暂无（未定量，需手动补充采购）'
                  : isInvalidRequiredQuantity(ing)
                    ? '库存暂无（需求用量格式异常）'
                    : hasBindableIngredients
                      ? '库存暂无（确认后可加入采购清单）'
                      : '库存暂无（当前计划无关联库存，可前往采购清单手动添加）'
              }}
            </span>
          </div>
          <div v-else class="ing-draft-controls">
            <div class="ing-stock-line">
              <span v-if="hasBlankUnit(ing)" class="tag tag--danger">
                计划食材缺少有效单位，无法扣减
              </span>
              <span v-else-if="hasUnitWhitespace(ing)" class="tag tag--danger">
                计划食材单位含首尾空格（{{ formatUnitForMismatch(ing.unit) }}），无法扣减
              </span>
              <span v-else-if="stockOf(ing)?.status === 'loading'" class="muted">查询库存中…</span>
              <span v-else-if="stockOf(ing)?.status === 'not_found'" class="tag tag--danger">
                库存记录已不存在，无法扣减
              </span>
              <span v-else-if="isUnitMismatch(ing)" class="tag tag--danger">
                单位不一致（库存 {{ formatUnitForMismatch(stockUnit(ing)) }} ≠ 计划 {{ formatUnitForMismatch(ing.unit) }}，不支持换算）
              </span>
              <span v-else-if="isZeroStock(ing)" class="tag tag--warn">
                当前库存为 0<template v-if="rowOf(ing).included">，无法扣减，请取消勾选</template>
              </span>
              <span v-else-if="stockOf(ing)?.status === 'ok'" class="stock-ok">
                当前库存：{{ stockDisplay(ing) }}
              </span>
              <span v-else-if="stockOf(ing)?.status === 'error'" class="stock-error-inline muted">
                库存余量暂未加载
                <el-button
                  link
                  type="primary"
                  size="small"
                  :disabled="disabled"
                  @click="emit('retry-stock', ing.inventory_item_id!)"
                >
                  重试
                </el-button>
              </span>
            </div>

            <div class="ing-edit-bar">
              <el-checkbox
                :model-value="rowOf(ing).included"
                :aria-label="`扣减 ${ing.display_name}`"
                :disabled="disabled || (isHardBlocked(ing) && !rowOf(ing).included)"
                @change="onToggle(ing, Boolean($event))"
              >
                扣减
              </el-checkbox>
              <DecimalInput
                :model-value="rowOf(ing).actualQuantity"
                :aria-label="`${ing.display_name} 实际用量`"
                :disabled="disabled || isHardBlocked(ing) || !rowOf(ing).included"
                placeholder="实际用量"
                class="ing-qty-input"
                @update:model-value="onQuantityChange(ing, $event)"
              />
              <span class="ing-unit">{{ ing.unit }}</span>
            </div>
            <p v-if="rowValidationError(ing)" class="ing-error">
              {{ rowValidationError(ing) }}
            </p>
          </div>
        </template>

        <template v-else>
          <div class="ing-confirmed-info">
            <span>
              实际扣减：
              <strong v-if="ing.actual_quantity !== null">
                <QuantityText :quantity="ing.actual_quantity" :unit="ing.unit" />
              </strong>
              <span v-else class="muted">未扣减</span>
            </span>
            <span v-if="isUnquantifiedMissingIngredient(ing)" class="tag tag--warn">
              未定量（需手动补充采购）
            </span>
            <span v-else-if="missingGap(ing)" class="tag tag--warn">
              缺失（缺 {{ formatQuantityDisplay(missingGap(ing), ing.unit) }}）
            </span>
          </div>
        </template>
      </div>
    </div>

    <div v-if="snapshot.steps.length > 0" class="dish-steps">
      <div class="steps-title">
        烹饪步骤
      </div>
      <ol class="steps-list">
        <li v-for="(step, idx) in snapshot.steps" :key="idx">
          {{ step }}
        </li>
      </ol>
    </div>
  </el-card>
</template>

<style scoped>
.dish-card {
  margin-bottom: 16px;
}
.dish-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dish-name {
  font-size: 16px;
  color: var(--pp-ink);
  overflow-wrap: anywhere;
  min-width: 0;
}
.dish-meta {
  display: flex;
  gap: 8px;
}
.dish-chip {
  font-size: 12px;
  color: var(--pp-navy);
  background: #eef4fb;
  padding: 2px 8px;
  border-radius: 10px;
  white-space: nowrap;
}
.dish-desc {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--pp-muted);
}
.ing-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ing-row {
  border: 1px solid var(--pp-line);
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ing-row--short {
  border-color: #d93025;
  background: #fff8f8;
}
.ing-main {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.ing-name {
  font-weight: 600;
  overflow-wrap: anywhere;
  min-width: 0;
}
.stock-error-inline {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ing-req {
  font-size: 13px;
  color: #475569;
  white-space: nowrap;
}
.ing-draft-controls {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ing-stock-line {
  font-size: 12px;
}
.stock-ok {
  color: #475569;
}
.ing-edit-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ing-qty-input {
  width: 140px;
}
.ing-unit {
  font-size: 13px;
  color: var(--pp-ink);
  white-space: nowrap;
}
.ing-error {
  margin: 0;
  font-size: 12px;
  color: #d93025;
}
.ing-confirmed-info {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 13px;
}
.tag {
  display: inline-block;
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 10px;
}
.tag--muted {
  background: #f1f5f9;
  color: var(--pp-muted);
}
.tag--warn {
  background: #fff1d8;
  color: #8a5a00;
}
.tag--danger {
  background: #fdecec;
  color: #a11;
}
.dish-steps {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed var(--pp-line);
}
.steps-title {
  font-size: 13px;
  font-weight: 600;
  margin-bottom: 6px;
}
.steps-list {
  margin: 0;
  padding-left: 20px;
  font-size: 13px;
  line-height: 1.7;
  color: #334155;
}
.muted {
  color: var(--pp-muted);
  font-size: 12px;
}
</style>
