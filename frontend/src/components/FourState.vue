<script setup lang="ts">
/** 四态容器：加载/错误/空/默认。权限失效由全局 401 处理器满足，不在此内联。 */
import type { NormalizedError } from '@/api/client'
import { mapErrorMessage } from '@/utils/errorMap'

withDefaults(
  defineProps<{
    loading: boolean
    error?: NormalizedError | null
    empty?: boolean
    emptyText?: string
    loadingRows?: number
  }>(),
  { error: null, empty: false, emptyText: '暂无数据', loadingRows: 3 },
)

defineEmits<{ retry: [] }>()
</script>

<template>
  <el-skeleton v-if="loading" :rows="loadingRows" animated />
  <div v-else-if="error" class="pp-four-state-error">
    <el-alert type="error" role="alert" :title="mapErrorMessage(error)" :closable="false" />
    <div class="pp-four-state-actions">
      <el-button type="primary" @click="$emit('retry')">
        重试
      </el-button>
      <slot name="error-actions" />
    </div>
  </div>
  <el-empty v-else-if="empty" :description="emptyText">
    <template v-if="$slots.empty" #default>
      <slot name="empty" />
    </template>
  </el-empty>
  <slot v-else />
</template>

<style scoped>
.pp-four-state-error {
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: flex-start;
}
.pp-four-state-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.pp-four-state-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
</style>