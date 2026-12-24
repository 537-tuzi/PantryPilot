<script setup lang="ts">
import { onBeforeUnmount, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'

import type { NormalizedError } from '@/api/client'
import * as shoppingApi from '@/api/shopping'
import { MAX_ITEM_NAME, MAX_UNIT } from '@/constants/limits'
import DecimalInput from '@/components/DecimalInput.vue'
import { compareDecimal, isValidDecimal } from '@/utils/decimal'
import { mapErrorMessage } from '@/utils/errorMap'

const emit = defineEmits<{ created: [] }>()
const form = reactive({ display_name: '', quantity: '', unit: '' })
const submitting = ref(false)
const error = ref('')
let unmounted = false

onBeforeUnmount(() => {
  unmounted = true
})

async function onSubmit(event?: Event): Promise<void> {
  event?.preventDefault()
  if (submitting.value) {
    return
  }
  error.value = ''
  const name = form.display_name.trim()
  const qty = form.quantity.trim()
  const unit = form.unit.trim()
  if (name.length < 1 || name.length > MAX_ITEM_NAME) {
    error.value = `名称需 1~${MAX_ITEM_NAME} 字`
    return
  }
  if (!isValidDecimal(qty, 3, 9) || compareDecimal(qty, '0') <= 0) {
    error.value = '数量需大于 0 且最多 3 位小数'
    return
  }
  if (unit.length < 1 || unit.length > MAX_UNIT) {
    error.value = `单位需 1~${MAX_UNIT} 字`
    return
  }
  submitting.value = true
  try {
    await shoppingApi.create({ display_name: name, quantity: qty, unit })
    if (unmounted) {
      return
    }
    ElMessage.success('已新增')
    form.display_name = ''
    form.quantity = ''
    form.unit = ''
    emit('created')
  } catch (e) {
    if (unmounted) {
      return
    }
    const err = e as NormalizedError
    if (err.code === 'UNAUTHENTICATED') {
      return
    }
    error.value = mapErrorMessage(err)
  } finally {
    if (!unmounted) {
      submitting.value = false
    }
  }
}

defineExpose({ form, onSubmit, error })
</script>

<template>
  <el-form label-position="top" novalidate class="shopping-add" @submit.prevent="onSubmit">
    <el-form-item label="名称">
      <el-input v-model="form.display_name" :maxlength="MAX_ITEM_NAME" show-word-limit placeholder="输入食材名称" />
    </el-form-item>
    <el-form-item label="数量">
      <DecimalInput v-model="form.quantity" placeholder="请输入数量" />
    </el-form-item>
    <el-form-item label="单位">
      <el-input v-model="form.unit" :maxlength="MAX_UNIT" placeholder="如 g / 个 / 盒" />
    </el-form-item>
    <el-alert v-if="error" type="error" :title="error" :closable="false" class="shopping-add-error" />
    <el-button type="primary" native-type="submit" :loading="submitting" :disabled="submitting">
      新增
    </el-button>
  </el-form>
</template>

<style scoped>
.shopping-add {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: flex-end;
  margin-bottom: 16px;
}
.shopping-add :deep(.el-form-item) {
  margin-bottom: 0;
}
.shopping-add-error {
  width: 100%;
}
@media (max-width: 640px) {
  .shopping-add :deep(.el-form-item) {
    flex: 1 1 100%;
  }
}
</style>