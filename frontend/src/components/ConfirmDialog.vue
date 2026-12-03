<script setup lang="ts">
/** 富内容二次确认对话框（扣减确认逐项展示数量+单位）。 */
const props = withDefaults(
  defineProps<{
    modelValue: boolean
    title: string
    confirmText?: string
    cancelText?: string
    loading?: boolean
  }>(),
  { confirmText: '确认', cancelText: '取消', loading: false },
)

const emit = defineEmits<{ 'update:modelValue': [value: boolean]; confirm: []; cancel: [] }>()

function onUpdateVisible(value: boolean): void {
  if (!value && props.loading) {
    return
  }
  if (!value) {
    emit('cancel')
  }
  emit('update:modelValue', value)
}
function onCancel(): void {
  if (props.loading) {
    return
  }
  emit('cancel')
  emit('update:modelValue', false)
}
function onConfirm(): void {
  if (props.loading) {
    return
  }
  emit('confirm')
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    width="min(460px, 92vw)"
    :close-on-click-modal="!loading"
    :close-on-press-escape="!loading"
    :show-close="!loading"
    @update:model-value="onUpdateVisible"
  >
    <div class="confirm-dialog-body">
      <slot />
    </div>
    <template #footer>
      <el-button :disabled="loading" @click="onCancel">
        {{ cancelText }}
      </el-button>
      <el-button type="primary" :loading="loading" :disabled="loading" @click="onConfirm">
        {{ confirmText }}
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.confirm-dialog-body {
  max-height: 55vh;
  overflow-y: auto;
}
</style>