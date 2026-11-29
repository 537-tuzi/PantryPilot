<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'

import { categories } from '@/api/inventory'
import type { InventoryFilters } from '@/api/inventory'
import type { InventoryStatus } from '@/types/api'

const props = defineProps<{ modelValue: InventoryFilters }>()
const emit = defineEmits<{ change: [filters: InventoryFilters]; create: [] }>()

const local = reactive<InventoryFilters>({ ...props.modelValue })

// 同步父级 filters（深链注入 name/status 时 toolbar 可见）
//
// 必须是"先清后赋"：父级传进来的对象可能**少几个键**（例如从
// ?name=牛奶&status=expiring 导航到 ?status=expired，name 不再存在）。
// 只 Object.assign 的话旧键会留在 local 里 —— 工具栏显示的筛选与列表/URL 不一致，
// 用户动一下工具栏就会把陈旧筛选原样发回去，旧筛选"复活"。
watch(
  () => props.modelValue,
  (v) => {
    for (const key of Object.keys(local) as (keyof typeof local)[]) {
      delete local[key]
    }
    Object.assign(local, v)
  },
  { deep: true },
)

// 分类选项来自后端真实食材库（无硬编码）
const categoryOptions = ref<string[]>([])
onMounted(() => {
  categories()
    .then((list) => {
      categoryOptions.value = list
    })
    .catch(() => {
      categoryOptions.value = []
    })
})

let timer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => {
  clearTimeout(timer)
})

function emitChange(): void {
  emit('change', { ...local })
}
function onNameInput(value: string): void {
  clearTimeout(timer)
  timer = setTimeout(() => {
    local.name = value.trim() || undefined
    emitChange()
  }, 300)
}
function onCategory(value: string): void {
  local.category = value || undefined
  emitChange()
}
function onStatus(value: InventoryStatus | ''): void {
  local.status = value || undefined
  emitChange()
}
function onArchived(value: boolean): void {
  local.include_archived = value
  emitChange()
}
</script>

<template>
  <div class="toolbar">
    <el-input
      :model-value="local.name"
      placeholder="搜索名称"
      clearable
      class="toolbar-search"
      @input="onNameInput"
    />
    <el-select :model-value="local.category" placeholder="分类" clearable @change="onCategory">
      <el-option v-for="c in categoryOptions" :key="c" :label="c" :value="c" />
    </el-select>
    <span class="category-hint">分类仅匹配已关联食材库的条目</span>
    <el-select :model-value="local.status" placeholder="状态" clearable @change="onStatus">
      <el-option label="正常" value="normal" />
      <el-option label="临期" value="expiring" />
      <el-option label="过期" value="expired" />
    </el-select>
    <el-checkbox :model-value="local.include_archived" @change="onArchived">
      显示已归档
    </el-checkbox>
    <el-button type="primary" @click="emit('create')">
      新增
    </el-button>
  </div>
</template>

<style scoped>
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-bottom: 16px;
}
.toolbar-search {
  width: 200px;
}
</style>