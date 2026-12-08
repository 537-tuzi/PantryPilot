<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'

import type { NormalizedError } from '@/api/client'
import * as preferencesApi from '@/api/preferences'
import FourState from '@/components/FourState.vue'
import PageHeader from '@/components/PageHeader.vue'
import ConstraintNotice from '@/components/preferences/ConstraintNotice.vue'
import TagListField from '@/components/preferences/TagListField.vue'
import { useConfirm } from '@/composables/useConfirm'
import { useUnsavedGuard } from '@/composables/useUnsavedGuard'
import { useAiSettingsStore } from '@/stores/aiSettings'
import type { UserPreferences } from '@/types/api'
import { cents2ToString, isValidBudgetString, parseCents2 } from '@/utils/decimal'
import { mapErrorMessage } from '@/utils/errorMap'

const aiSettings = useAiSettingsStore()

const loading = ref(true)
const loadError = ref<NormalizedError | null>(null)
const firstRun = ref(false)
const saving = ref(false)
const confirmingAllergens = ref(false)
const saveError = ref('')
const baseline = ref<UserPreferences | null>(null)
// 服务端给了一个非法预算时的提示（把原始值显示出来，别让用户对着空框发呆）
const budgetWarning = ref('')
const dirty = ref(false)

let loadSeq = 0
let unmounted = false
let syncingForm = false

onBeforeUnmount(() => {
  unmounted = true
  loadSeq += 1
})

const form = reactive({
  dietary_preferences: [] as string[],
  allergens: [] as string[],
  disliked_ingredients: [] as string[],
  default_servings: 2,
  // 预算在表单里保持**字符串**：后端给的就是 Decimal 字符串，
  // 全程用整数分做中间量（见 utils/decimal.ts 的 parseCents2 / cents2ToString），
  // 不做 parseFloat 往返（开发规范 §契约总则）。
  default_budget: '0.00' as string,
  default_cooking_minutes: 30,
})

/**
 * el-input-number 需要 number 绑定，而规范要求预算全程是字符串。
 * 这里用 computed 在「字符串 ↔ 整数分」之间转：中间量是整数分（精确），
 * 既不 parseFloat 解析十进制串，也不用 toFixed 做浮点格式化。
 */
const budgetNumber = computed<number | undefined>({
  get: () => {
    const cents = parseCents2(form.default_budget)
    return cents === null ? undefined : cents / 100
  },
  set: (value) => {
    form.default_budget =
      typeof value === 'number' && Number.isFinite(value)
        ? cents2ToString(Math.round(value * 100))
        : ''
    budgetWarning.value = ''
  },
})

useUnsavedGuard(dirty)
watch(
  form,
  () => {
    if (!loading.value && !syncingForm) {
      dirty.value = true
    }
  },
  { deep: true },
)

function clearSaveError(): void {
  if (saveError.value) {
    saveError.value = ''
  }
}

async function applyFormValues(fn: () => void, expectedSeq?: number): Promise<void> {
  syncingForm = true
  try {
    fn()
    await nextTick()
    if (!unmounted && (expectedSeq === undefined || expectedSeq === loadSeq)) {
      dirty.value = false
    }
  } finally {
    syncingForm = false
  }
}

function applyBaseline(p: UserPreferences): void {
  form.dietary_preferences = [...p.dietary_preferences]
  form.allergens = [...p.allergens]
  form.disliked_ingredients = [...p.disliked_ingredients]
  form.default_servings = p.default_servings
  // 不静默把非法值当成 0（那会在下次保存时把用户预算悄悄抹掉）：
  // 合法就规整成 2 位小数，非法就保留原文，让用户看得见并改。
  const budgetCents = parseCents2(p.default_budget)
  const rawBudget = typeof p.default_budget === 'string' ? p.default_budget.trim() : ''
  form.default_budget = budgetCents === null ? rawBudget : cents2ToString(budgetCents)
  // el-input-number 只能显示数字 → 非法值在框里是空的，得把原文写出来，
  // 否则用户只看到「预算需在 0~99999999.99」却不知道服务端到底给了什么。
  budgetWarning.value = budgetCents === null ? `服务端返回的预算格式异常（${rawBudget || '空'}），请重新填写` : ''
  form.default_cooking_minutes = p.default_cooking_minutes
}

function applyDefaults(): void {
  form.dietary_preferences = []
  form.allergens = []
  form.disliked_ingredients = []
  form.default_servings = 2
  form.default_budget = '0.00'
  form.default_cooking_minutes = 30
  budgetWarning.value = ''
}

async function load(): Promise<void> {
  const mySeq = ++loadSeq
  loading.value = true
  loadError.value = null
  saveError.value = ''
  try {
    const p = await preferencesApi.getPreferences()
    if (unmounted || mySeq !== loadSeq) {
      return
    }
    baseline.value = p
    firstRun.value = false
    await applyFormValues(() => applyBaseline(p), mySeq)
  } catch (e) {
    if (unmounted || mySeq !== loadSeq) {
      return
    }
    const err = e as NormalizedError
    if (err.code === 'RESOURCE_NOT_FOUND') {
      // 首设态：非错误，UI 默认值 + info 提示
      firstRun.value = true
      baseline.value = null
      await applyFormValues(() => applyDefaults(), mySeq)
    } else {
      loadError.value = err
    }
  } finally {
    if (!unmounted && mySeq === loadSeq) {
      loading.value = false
    }
  }
}
onMounted(load)

function isValidBudget(val: string): boolean {
  return isValidBudgetString(val)
}

function sanitizeTags(tags: string[]): string[] {
  const cleaned: string[] = []
  for (const raw of tags) {
    if (typeof raw !== 'string') {
      continue
    }
    const trimmed = raw.trim()
    if (trimmed && !cleaned.includes(trimmed)) {
      cleaned.push(trimmed)
    }
  }
  return cleaned
}

async function onSave(event?: Event): Promise<void> {
  // el-form 组件 fallthrough 会丢失 .prevent 修饰符，显式阻止默认提交（防页面 reload/凭据进 URL）
  event?.preventDefault()
  if (saving.value || confirmingAllergens.value || loading.value) {
    return
  }
  saveError.value = ''
  if (
    typeof form.default_servings !== 'number' ||
    !Number.isInteger(form.default_servings) ||
    form.default_servings < 1 ||
    form.default_servings > 100
  ) {
    saveError.value = '默认人数需为 1~100 的整数'
    return
  }
  if (
    typeof form.default_cooking_minutes !== 'number' ||
    !Number.isInteger(form.default_cooking_minutes) ||
    form.default_cooking_minutes < 1 ||
    form.default_cooking_minutes > 1440
  ) {
    saveError.value = '烹饪时间需为 1~1440 的整数分钟'
    return
  }
  if (!isValidBudget(form.default_budget)) {
    saveError.value = '预算需在 0~99999999.99 且最多 2 位小数'
    return
  }

  const sanitizedDietary = sanitizeTags(form.dietary_preferences)
  const sanitizedAllergens = sanitizeTags(form.allergens)
  const sanitizedDisliked = sanitizeTags(form.disliked_ingredients)
  const loadSeqAtStart = loadSeq

  // 清空原本非空的过敏原 = 移除硬约束，二次确认
  if (baseline.value && baseline.value.allergens.length > 0 && sanitizedAllergens.length === 0) {
    confirmingAllergens.value = true
    let ok = false
    try {
      ok = await useConfirm({
        title: '清空过敏原',
        message: '清空后，膳食规划将不再自动为您避开相关过敏原，确认保存？',
        type: 'warning',
      })
    } finally {
      confirmingAllergens.value = false
    }
    if (!ok || unmounted || loadSeqAtStart !== loadSeq) {
      return
    }
  }

  const budgetCents = parseCents2(form.default_budget)
  const payload: UserPreferences = {
    dietary_preferences: sanitizedDietary,
    allergens: sanitizedAllergens,
    disliked_ingredients: sanitizedDisliked,
    default_servings: form.default_servings,
    // 提交**字符串**，规整到 2 位小数（整数分 → 字符串，不经浮点格式化）
    default_budget:
      budgetCents === null ? String(form.default_budget ?? '').trim() : cents2ToString(budgetCents),
    default_cooking_minutes: form.default_cooking_minutes,
  }
  saving.value = true
  try {
    const resp = await preferencesApi.putPreferences(payload)
    if (unmounted || loadSeqAtStart !== loadSeq) {
      return
    }
    baseline.value = resp
    firstRun.value = false
    await applyFormValues(() => applyBaseline(resp), loadSeqAtStart)
    if (unmounted || loadSeqAtStart !== loadSeq) {
      return
    }
    ElMessage.success('偏好已保存')
  } catch (e) {
    if (unmounted || loadSeqAtStart !== loadSeq) {
      return
    }
    const err = e as NormalizedError
    if (err.code === 'UNAUTHENTICATED') {
      return
    }
    saveError.value = mapErrorMessage(err)
  } finally {
    if (!unmounted && loadSeqAtStart === loadSeq) {
      saving.value = false
    }
  }
}

async function onReset(): Promise<void> {
  saveError.value = ''
  await applyFormValues(() => {
    if (baseline.value) {
      applyBaseline(baseline.value)
    } else {
      applyDefaults()
    }
  })
}

defineExpose({ form, onSave, onReset, load, firstRun, baseline, dirty, saveError, budgetWarning })
</script>

<template>
  <div>
    <PageHeader title="个人偏好" description="设置饮食忌口与膳食规划默认参数" page-id="UI-10" />
    <el-card shadow="never" class="ai-switch-card">
      <div class="ai-switch-row">
        <div class="ai-switch-copy">
          <strong>AI 智能助手</strong>
          <p class="ai-switch-desc">
            关闭后将停用 AI 录入与 AI 膳食规划（仅保存在当前设备），不影响常规库存、临期与采购管理。
          </p>
        </div>
        <el-switch
          :model-value="aiSettings.aiEnabled"
          active-text="已开启"
          inactive-text="已关闭"
          @update:model-value="aiSettings.setAiEnabled(Boolean($event))"
        />
      </div>
      <el-alert
        v-if="aiSettings.storageWriteFailed"
        type="warning"
        role="alert"
        :closable="false"
        title="当前浏览器存储受限，AI 开关仅在本次会话内生效，刷新页面后将恢复默认开启。"
        class="ai-switch-warn"
      />
    </el-card>
    <FourState :loading="loading" :error="loadError" @retry="load">
      <el-alert
        v-if="firstRun"
        type="info"
        :closable="false"
        title="尚未设置偏好，保存后生效。"
        class="pref-firstrun"
      />
      <el-form label-position="top" novalidate class="pref-form" @submit.prevent="onSave">
        <el-form-item label="过敏原">
          <TagListField
            v-model="form.allergens"
            :disabled="saving || confirmingAllergens"
            placeholder="如 花生、海鲜，回车添加"
            @update:model-value="clearSaveError"
          />
        </el-form-item>
        <el-form-item label="忌口食材">
          <TagListField
            v-model="form.disliked_ingredients"
            :disabled="saving || confirmingAllergens"
            placeholder="如 香菜、内脏，回车添加"
            @update:model-value="clearSaveError"
          />
        </el-form-item>
        <ConstraintNotice />
        <el-form-item label="饮食偏好">
          <TagListField
            v-model="form.dietary_preferences"
            :disabled="saving || confirmingAllergens"
            placeholder="如 素食、低糖，回车添加"
            @update:model-value="clearSaveError"
          />
        </el-form-item>
        <el-form-item label="默认人数">
          <el-input-number
            v-model="form.default_servings"
            :min="1"
            :max="100"
            :step="1"
            :precision="0"
            :disabled="saving || confirmingAllergens"
            @input="clearSaveError"
            @change="clearSaveError"
          />
        </el-form-item>
        <el-form-item label="默认预算（元，0 表示不限）">
          <el-input-number
            v-model="budgetNumber"
            :min="0"
            :max="99999999.99"
            :step="0.01"
            :precision="2"
            :disabled="saving || confirmingAllergens"
            @input="clearSaveError"
            @change="clearSaveError"
          />
          <p v-if="budgetWarning" role="alert" class="budget-warning">
            {{ budgetWarning }}
          </p>
        </el-form-item>
        <el-form-item label="默认烹饪时间（分钟）">
          <el-input-number
            v-model="form.default_cooking_minutes"
            :min="1"
            :max="1440"
            :step="1"
            :precision="0"
            :disabled="saving || confirmingAllergens"
            @input="clearSaveError"
            @change="clearSaveError"
          />
        </el-form-item>
        <el-alert v-if="saveError" type="error" :title="saveError" :closable="false" class="pref-save-error" />
        <div class="pref-actions">
          <el-button :disabled="!dirty || saving || confirmingAllergens" @click="onReset">
            重置
          </el-button>
          <el-button
            type="primary"
            native-type="submit"
            :loading="saving"
            :disabled="saving || confirmingAllergens"
          >
            保存
          </el-button>
        </div>
      </el-form>
    </FourState>
  </div>
</template>

<style scoped>
.ai-switch-card {
  max-width: 640px;
  margin-bottom: 16px;
}
.ai-switch-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.ai-switch-copy {
  flex: 1 1 260px;
}
.ai-switch-desc {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--pp-muted);
  line-height: 1.6;
}
.ai-switch-warn {
  margin-top: 12px;
}
.pref-form {
  max-width: 640px;
}
.pref-firstrun,
.pref-save-error {
  margin-bottom: 12px;
}
.budget-warning {
  margin: 4px 0 0;
  font-size: 12px;
  color: #b45309;
  line-height: 1.6;
}
.pref-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.pref-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
</style>