<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'

import type { NormalizedError } from '@/api/client'
import * as inventoryApi from '@/api/inventory'
import DecimalInput from '@/components/DecimalInput.vue'
import QuantityText from '@/components/QuantityText.vue'
import type { InventoryItem } from '@/types/api'
import { compareDecimal, isValidDecimal } from '@/utils/decimal'
import { mapErrorMessage } from '@/utils/errorMap'

const props = defineProps<{ modelValue: boolean; item: InventoryItem | null }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  confirmed: [item: InventoryItem]
  synced: [item: InventoryItem]
  removed: [id: string]
}>()

const target = ref('0')
const submitting = ref(false)
const conflict = ref('')
const currentItem = ref<InventoryItem | null>(null)
let unmounted = false
let opSeq = 0

onBeforeUnmount(() => {
  unmounted = true
  opSeq += 1
})

watch(
  () => props.item,
  (it) => {
    opSeq += 1
    submitting.value = false
    currentItem.value = it
    target.value = '0'
    conflict.value = ''
  },
  { immediate: true },
)

// 每次打开重置目标/冲突态（同一行重开不残留上次输入）
watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      opSeq += 1
      submitting.value = false
      target.value = '0'
      conflict.value = ''
    }
  },
)

watch(target, () => {
  if (conflict.value) {
    conflict.value = ''
  }
})

const noChange = computed(() => {
  if (currentItem.value === null) {
    return false
  }
  const trimmed = target.value.trim()
  return isValidDecimal(trimmed, 3, 9) && compareDecimal(trimmed, currentItem.value.quantity) === 0
})

function deplete(): void {
  if (submitting.value) {
    return
  }
  target.value = '0'
  conflict.value = ''
}

function onUpdateVisible(value: boolean): void {
  if (!value && submitting.value) {
    return
  }
  emit('update:modelValue', value)
}

function onCancel(): void {
  if (submitting.value) {
    return
  }
  emit('update:modelValue', false)
}

async function onConfirm(): Promise<void> {
  const it = currentItem.value
  if (!it || submitting.value) {
    return
  }
  const trimmedTarget = target.value.trim()
  if (!isValidDecimal(trimmedTarget, 3, 9)) {
    conflict.value = '数量格式不正确（最多 3 位小数）'
    return
  }
  if (!isValidDecimal(it.quantity.trim(), 3, 9)) {
    // 服务端给的当前数量不是合法 Decimal —— 与「目标太大」是两回事，别混成一句话
    conflict.value = '当前数量格式异常，请刷新列表后重试'
    return
  }
  if (compareDecimal(trimmedTarget, it.quantity) > 0) {
    conflict.value = '耗尽目标不得大于当前数量'
    return
  }
  if (noChange.value) {
    if (props.item && it.version !== props.item.version) {
      emit('confirmed', it)
    }
    emit('update:modelValue', false)
    return
  }
  const mySeq = ++opSeq
  submitting.value = true
  conflict.value = ''
  try {
    const updated = await inventoryApi.update(it.id, {
      expected_version: it.version,
      quantity: trimmedTarget,
      reason: 'consume',
    })
    if (unmounted || mySeq !== opSeq) {
      return
    }
    currentItem.value = updated
    ElMessage.success('已更新库存')
    emit('confirmed', updated)
    emit('update:modelValue', false)
  } catch (e) {
    if (unmounted || mySeq !== opSeq) {
      return
    }
    const err = e as NormalizedError
    if (err.code === 'UNAUTHENTICATED') {
      emit('update:modelValue', false)
    } else if (err.code === 'STATE_CONFLICT') {
      try {
        const fresh = await inventoryApi.get(it.id)
        if (unmounted || mySeq !== opSeq) {
          return
        }
        if (fresh.archived_at !== null) {
          ElMessage.info('该食材已被删除')
          emit('removed', it.id)
          emit('update:modelValue', false)
          return
        }
        currentItem.value = fresh
        emit('synced', fresh)
        conflict.value = '该食材已被其他操作修改，请核对最新数量后重试'
      } catch (e2) {
        if (unmounted || mySeq !== opSeq) {
          return
        }
        const err2 = e2 as NormalizedError
        if (err2.code === 'UNAUTHENTICATED') {
          emit('update:modelValue', false)
        } else if (err2.code === 'RESOURCE_NOT_FOUND') {
          ElMessage.info('该食材已被删除')
          emit('removed', it.id)
          emit('update:modelValue', false)
        } else {
          conflict.value = mapErrorMessage(err2)
        }
      }
    } else if (err.code === 'RESOURCE_NOT_FOUND') {
      ElMessage.info('该食材已被删除')
      emit('removed', it.id)
      emit('update:modelValue', false)
    } else {
      conflict.value = mapErrorMessage(err)
    }
  } finally {
    if (!unmounted && mySeq === opSeq) {
      submitting.value = false
    }
  }
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="耗尽食材"
    width="min(420px, 92vw)"
    :close-on-click-modal="!submitting"
    :close-on-press-escape="!submitting"
    :show-close="!submitting"
    @update:model-value="onUpdateVisible"
  >
    <div v-if="currentItem" class="consume-body">
      <p class="consume-name">
        {{ currentItem.display_name }}
      </p>
      <p>当前数量：<QuantityText :quantity="currentItem.quantity" :unit="currentItem.unit" /></p>
      <p class="consume-target">
        <label for="consume-target-input" class="consume-label">
          目标数量<span v-if="currentItem">（{{ currentItem.unit }}）</span>：
        </label>
        <DecimalInput id="consume-target-input" v-model="target" :disabled="submitting" />
        <el-button size="small" :disabled="submitting" @click="deplete">
          一键耗尽
        </el-button>
      </p>
      <el-alert v-if="conflict" type="warning" :title="conflict" :closable="false" />
    </div>
    <template #footer>
      <el-button :disabled="submitting" @click="onCancel">
        取消
      </el-button>
      <el-button type="primary" :loading="submitting" :disabled="submitting" @click="onConfirm">
        确认耗尽
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.consume-body {
  min-width: 0;
  overflow-wrap: anywhere;
}
.consume-name {
  font-weight: 600;
  overflow-wrap: anywhere;
}
.consume-target {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.consume-target :deep(.el-input) {
  flex: 1 1 110px;
  min-width: 0;
  max-width: 160px;
}
.consume-label {
  max-width: 100%;
  overflow-wrap: anywhere;
}
</style>