<script setup lang="ts">
import type { UserPreferences } from '@/types/api'
import { compareDecimal } from '@/utils/decimal'

defineProps<{
  loading: boolean
  firstRun: boolean
  error: { message: string; requestId?: string } | null
  preferences: UserPreferences | null
  clampNotes: string[]
}>()

const emit = defineEmits<{
  retry: []
  'go-preferences': []
}>()

function hasBudget(budget: string): boolean {
  return compareDecimal(budget, '0') > 0
}
</script>

<template>
  <el-card shadow="never" class="prefs-card">
    <template #header>
      <div class="prefs-header">
        <strong>当前饮食偏好</strong>
        <el-button link type="primary" size="small" @click="emit('go-preferences')">
          修改偏好
        </el-button>
      </div>
    </template>

    <el-skeleton v-if="loading" :rows="2" animated />

    <el-alert
      v-else-if="error"
      type="error"
      title="暂时无法加载您的过敏原与忌口设置，为保障饮食安全，请重试后再生成规划。"
      :closable="false"
    >
      <p class="prefs-err-detail">
        {{ error.message }}
      </p>
      <el-button size="small" type="primary" @click="emit('retry')">
        重试加载偏好
      </el-button>
    </el-alert>

    <el-alert
      v-else-if="firstRun"
      type="info"
      title="尚未设置过敏原与忌口，当前将按默认参数（2 人 / 30 分钟）生成规划。"
      :closable="false"
    >
      <el-button size="small" type="primary" class="prefs-cta" @click="emit('go-preferences')">
        前往设置偏好
      </el-button>
    </el-alert>

    <div v-else-if="preferences" class="prefs-body">
      <div class="prefs-row">
        <span class="prefs-label">过敏原：</span>
        <span v-if="preferences.allergens.length > 0" class="chip-group">
          <span v-for="a in preferences.allergens" :key="a" class="chip chip--danger">{{ a }}</span>
        </span>
        <span v-else class="muted">未设置</span>
      </div>
      <div class="prefs-row">
        <span class="prefs-label">忌口食材：</span>
        <span v-if="preferences.disliked_ingredients.length > 0" class="chip-group">
          <span v-for="d in preferences.disliked_ingredients" :key="d" class="chip chip--warn">{{ d }}</span>
        </span>
        <span v-else class="muted">未设置</span>
      </div>
      <div class="prefs-row">
        <span class="prefs-label">饮食偏好：</span>
        <span v-if="preferences.dietary_preferences.length > 0" class="chip-group">
          <span v-for="p in preferences.dietary_preferences" :key="p" class="chip">{{ p }}</span>
        </span>
        <span v-else class="muted">未设置</span>
      </div>
      <div class="prefs-row">
        <span class="prefs-label">默认预算：</span>
        <span v-if="hasBudget(preferences.default_budget)">{{ preferences.default_budget }} 元</span>
        <span v-else class="muted">未设置</span>
      </div>

      <el-alert
        v-if="clampNotes.length > 0"
        type="info"
        :title="clampNotes.join('；')"
        :closable="false"
        class="clamp-alert"
      />
    </div>

    <span v-else class="muted">暂未加载个人偏好</span>
  </el-card>
</template>

<style scoped>
.prefs-card {
  margin-bottom: 16px;
}
.prefs-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.prefs-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
}
.prefs-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.prefs-label {
  color: #475569;
  font-weight: 600;
}
.chip-group {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip {
  font-size: 12px;
  padding: 2px 8px;
  border-radius: 10px;
  background: #eef4fb;
  color: var(--pp-navy);
}
.chip--warn {
  background: #fff1d8;
  color: #8a5a00;
}
.chip--danger {
  background: #fdecec;
  color: #a11;
}
.prefs-err-detail {
  margin: 4px 0 8px;
  font-size: 12px;
  color: var(--pp-muted);
}
.prefs-cta {
  margin-top: 8px;
}
.clamp-alert {
  margin-top: 6px;
}
.muted {
  color: var(--pp-muted);
  font-size: 12px;
}
</style>
