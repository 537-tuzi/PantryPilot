<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'

import type { NormalizedError } from '@/api/client'
import { categories } from '@/api/inventory'
import type { InventoryFilters } from '@/api/inventory'
import type { InventoryStatus } from '@/types/api'
import {
  areInventoryFiltersEqual,
  MAX_INVENTORY_NAME_QUERY,
  normalizeInventoryFilters,
} from '@/utils/inventoryQuery'

const props = withDefaults(
  defineProps<{ modelValue: InventoryFilters; aiEnabled?: boolean }>(),
  { aiEnabled: true },
)
const emit = defineEmits<{ change: [filters: InventoryFilters]; create: []; aiEntry: [] }>()

const initial = normalizeInventoryFilters(props.modelValue)
const local = reactive<InventoryFilters>({ ...initial })
const nameDraft = ref(initial.name ?? '')

let timer: ReturnType<typeof setTimeout> | undefined

// 仅当父级筛选与 local 不等时才视为外部变更（如清空筛选、浏览器前进/后退、侧栏重置）：
// 取消任何悬挂防抖并同步 4 键；自身 emit 的回显直接跳过，避免打断末尾空格输入。
watch(
  () => props.modelValue,
  (v) => {
    const next = normalizeInventoryFilters(v)
    if (areInventoryFiltersEqual(next, local)) {
      return
    }
    clearTimeout(timer)
    nameDraft.value = next.name ?? ''
    local.name = next.name
    local.category = next.category
    local.status = next.status
    local.include_archived = next.include_archived
  },
  { deep: true },
)

// 分类选项来自后端真实食材库（无硬编码）
const categoryOptions = ref<string[]>([])
// 加载失败要**看得见**：静默把下拉清空，用户只会以为「没有分类」，
// 不知道是接口挂了（分类下拉失败 → 列表筛选看着像没生效）。
const categoryError = ref('')
let categorySeq = 0
let unmounted = false

function loadCategories(): void {
  const seq = ++categorySeq
  categoryError.value = ''
  categories()
    .then((list) => {
      if (unmounted || seq !== categorySeq) {
        return
      }
      categoryOptions.value = list
    })
    .catch((e: unknown) => {
      if (unmounted || seq !== categorySeq) {
        return
      }
      categoryOptions.value = []
      const err = e as NormalizedError | undefined
      if (err?.code === 'UNAUTHENTICATED') {
        return
      }
      categoryError.value = '分类选项加载失败，分类筛选暂时不可用'
    })
}

onMounted(loadCategories)

onBeforeUnmount(() => {
  unmounted = true
  categorySeq += 1
  clearTimeout(timer)
})

function emitChange(): void {
  emit('change', normalizeInventoryFilters(local))
}
function parseDraftName(raw: string): string | undefined {
  const trimmed = raw.trim()
  return trimmed.length > 0 && trimmed.length <= MAX_INVENTORY_NAME_QUERY ? trimmed : undefined
}
function flushNameDraft(): void {
  clearTimeout(timer)
  local.name = parseDraftName(nameDraft.value)
}
function onNameInput(value: string): void {
  nameDraft.value = value
  clearTimeout(timer)
  const nextName = parseDraftName(value)
  if (nextName === local.name) {
    return
  }
  timer = setTimeout(() => {
    local.name = nextName
    emitChange()
  }, 300)
}
function onNameClear(): void {
  clearTimeout(timer)
  nameDraft.value = ''
  if (local.name !== undefined) {
    local.name = undefined
    emitChange()
  }
}
function onCategory(value: string | undefined): void {
  flushNameDraft()
  local.category = value || undefined
  emitChange()
}
function onStatus(value: InventoryStatus | '' | undefined): void {
  flushNameDraft()
  local.status = value || undefined
  emitChange()
}
function onArchived(value: string | number | boolean): void {
  flushNameDraft()
  local.include_archived = value ? true : undefined
  emitChange()
}
</script>

<template>
  <div class="toolbar">
    <el-input
      :model-value="nameDraft"
      aria-label="搜索食材名称"
      placeholder="搜索名称"
      :maxlength="MAX_INVENTORY_NAME_QUERY"
      clearable
      class="toolbar-search"
      @input="onNameInput"
      @clear="onNameClear"
    />
    <el-select
      :model-value="local.category"
      aria-label="按分类筛选"
      placeholder="分类"
      clearable
      class="toolbar-select"
      @change="onCategory"
    >
      <el-option v-for="c in categoryOptions" :key="c" :label="c" :value="c" />
    </el-select>
    <el-select
      :model-value="local.status"
      aria-label="按状态筛选"
      placeholder="状态"
      clearable
      class="toolbar-select"
      @change="onStatus"
    >
      <el-option label="正常" value="normal" />
      <el-option label="临期" value="expiring" />
      <el-option label="过期" value="expired" />
    </el-select>
    <el-checkbox :model-value="Boolean(local.include_archived)" @change="onArchived">
      显示已删除
    </el-checkbox>
    <div class="toolbar-actions">
      <el-button type="primary" @click="emit('create')">
        新增食材
      </el-button>
      <el-button
        :title="aiEnabled ? undefined : 'AI 智能助手已关闭，点击查看开启方式'"
        @click="emit('aiEntry')"
      >
        {{ aiEnabled ? 'AI 录入' : 'AI 录入（已关闭）' }}
      </el-button>
    </div>
    <span v-if="categoryError" role="alert" class="toolbar-hint toolbar-hint--error">
      {{ categoryError }}
      <el-button link type="primary" size="small" @click="loadCategories">
        重试
      </el-button>
    </span>
    <span v-else-if="local.category" class="toolbar-hint">
      分类筛选仅匹配<strong>已关联食材库</strong>的条目（名称命中标准食材库会自动关联，未收录的自定义名称暂不参与分类筛选）。
    </span>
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
.toolbar-actions {
  display: inline-flex;
  gap: 8px;
  flex-wrap: nowrap;
}
.toolbar-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
.toolbar-search {
  width: 200px;
}
.toolbar-hint {
  flex-basis: 100%;
  font-size: 12px;
  line-height: 1.6;
  color: var(--pp-ink);
  opacity: 0.75;
  max-width: none;
}
.toolbar-hint--error {
  color: #b45309;
  opacity: 1;
}
.toolbar-select {
  width: 130px;
}
@media (max-width: 640px) {
  .toolbar-search {
    width: 100%;
  }
  .toolbar-select {
    flex: 1 1 calc(50% - 4px);
    width: auto;
  }
  .toolbar-actions {
    width: 100%;
    flex-wrap: wrap;
  }
}
</style>