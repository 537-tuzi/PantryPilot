<script setup lang="ts">
/**
 * 计划与用户过敏原 / 忌口的冲突提醒。归属：A 组。
 *
 * 背景：后端已在 PR #84 接入精确匹配硬拦截（BUG-004 闭环），但服务端仅按规范化名称精确比对，
 * 对于「花生」与「花生酱」「花生拌黄瓜」等派生词/子串仍可能进入草稿。
 * 这个组件作为前端第二道防线，把冲突摆在确认按钮**之前**，让用户确认前先看见。
 *
 * 两条设计原则：
 *   1. **不替用户断言成分**。命中只是「出现了你设置的关键词」，成分仍要人核对。
 *   2. **过敏原与忌口分开对待**。过敏原是安全项 → 必须勾选确认才能继续；
 *      忌口只是偏好项 → 只提醒，不阻断。
 */
import { computed } from 'vue'

import type { ConstraintConflict } from '@/utils/constraintScan'
import { hasAllergenConflict } from '@/utils/constraintScan'

const props = defineProps<{
  conflicts: readonly ConstraintConflict[]
  /** 用户已勾选「我已核对成分」 */
  acknowledged?: boolean
}>()

const emit = defineEmits<{ (e: 'update:acknowledged', value: boolean): void }>()

const allergenConflicts = computed(() => props.conflicts.filter((c) => c.kind === 'allergen'))
const dislikeConflicts = computed(() => props.conflicts.filter((c) => c.kind === 'dislike'))
const isAllergen = computed(() => hasAllergenConflict(props.conflicts))

function whereLabel(where: 'dish' | 'ingredient'): string {
  return where === 'dish' ? '菜名' : '用料'
}
</script>

<template>
  <div v-if="conflicts.length > 0" class="constraint-alerts">
    <el-alert
      v-if="isAllergen"
      type="error"
      :closable="false"
      class="constraint-alert"
    >
      <template #title>
        计划中出现了你设置的过敏原，请先核对成分再确认扣减
      </template>
      <div class="constraint-alert-body">
        <ul class="conflict-list">
          <li v-for="c in allergenConflicts" :key="`a-${c.term}`">
            <strong>过敏原「{{ c.term }}」</strong>
            出现在：
            <span v-for="(h, i) in c.hits" :key="`${h.label}-${i}`">
              {{ whereLabel(h.where) }}「{{ h.label }}」<span v-if="i < c.hits.length - 1">、</span>
            </span>
          </li>
        </ul>
        <p class="conflict-note">
          系统只比对名称关键词，<strong>不能替你判断真实成分</strong>。
          若菜品确实含该过敏原，请先取消该用量或在「个人偏好」里调整设置。
        </p>
        <el-checkbox
          :model-value="acknowledged"
          class="conflict-ack"
          @update:model-value="(v: boolean | string | number) => emit('update:acknowledged', v === true)"
        >
          我已逐项核对上述菜品的成分，确认不含我的过敏原
        </el-checkbox>
      </div>
    </el-alert>

    <el-alert
      v-if="dislikeConflicts.length > 0"
      type="warning"
      :closable="false"
      class="constraint-alert"
    >
      <template #title>
        计划中出现了你设置的忌口食材
      </template>
      <div class="constraint-alert-body">
        <ul class="conflict-list">
          <li v-for="c in dislikeConflicts" :key="`d-${c.term}`">
            <strong>忌口「{{ c.term }}」</strong>
            出现在：
            <span v-for="(h, i) in c.hits" :key="`${h.label}-${i}`">
              {{ whereLabel(h.where) }}「{{ h.label }}」<span v-if="i < c.hits.length - 1">、</span>
            </span>
          </li>
        </ul>
        <p class="conflict-note">
          如不需要，可在下方取消对应用量的勾选。
        </p>
      </div>
    </el-alert>
  </div>
</template>

<style scoped>
.constraint-alerts {
  margin-bottom: 12px;
}
.constraint-alert {
  margin-bottom: 8px;
}
.constraint-alert-body {
  font-size: 13px;
  line-height: 1.7;
}
.conflict-list {
  margin: 0 0 6px;
  padding-left: 20px;
}
.conflict-note {
  margin: 0 0 6px;
  opacity: 0.85;
}
.conflict-ack {
  margin-top: 4px;
}
</style>
