<script setup lang="ts">
import { computed, inject, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { routeLocationKey, routerKey } from 'vue-router'
import { ElMessage } from 'element-plus'

import * as aiApi from '@/api/ai'
import type { NormalizedError } from '@/api/client'
import * as preferencesApi from '@/api/preferences'
import AiPrivacyNotice from '@/components/AiPrivacyNotice.vue'
import PageHeader from '@/components/PageHeader.vue'
import PlannerPrefsCard from '@/components/ai/PlannerPrefsCard.vue'
import { useAiSettingsStore } from '@/stores/aiSettings'
import type { MealPlanDraftRequest, UserPreferences } from '@/types/api'
import { appToday } from '@/utils/appToday'
import { mapAiErrorMessage, mapErrorMessage } from '@/utils/errorMap'
import { stashPlanDraftNotices } from '@/utils/mealPlanSnapshot'
import { generateUuidV4, isValidUuid } from '@/utils/uuid'

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MAX_MEALS = 7
const MAX_SERVINGS = 12
const MAX_COOKING_MINUTES = 600
const MAX_NOTE_LENGTH = 500

const route = inject(routeLocationKey, undefined)
const router = inject(routerKey, undefined)
const aiSettings = useAiSettingsStore()

const prefsLoading = ref(false)
const prefsLoaded = ref(false)
const prefsFirstRun = ref(false)
const prefsError = ref<{ message: string; requestId?: string } | null>(null)
const preferences = ref<UserPreferences | null>(null)
const servingsClampNote = ref('')
const minutesClampNote = ref('')

const clampNotes = computed(() =>
  [servingsClampNote.value, minutesClampNote.value].filter(Boolean),
)

const form = reactive<{
  plan_date: string
  meals: number | null
  servings: number | null
  limitCookingTime: boolean
  max_cooking_minutes: number | null
  use_expiring_first: boolean
  note: string
}>({
  plan_date: appToday(),
  meals: 3,
  servings: 2,
  limitCookingTime: true,
  max_cooking_minutes: 30,
  use_expiring_first: true,
  note: '',
})
const servingsEdited = ref(false)
const minutesEdited = ref(false)
const validationError = ref('')
const generating = ref(false)
const generateError = ref<{ message: string; requestId?: string } | null>(null)
const lastCreatedPlanId = ref<string | null>(null)

let prefsSeq = 0
let genSeq = 0
let unmounted = false
let cachedIdempotency: { fingerprint: string; key: string } | null = null

onBeforeUnmount(() => {
  unmounted = true
  prefsSeq += 1
  genSeq += 1
})

function isValidCalendarDate(raw: string): boolean {
  if (!ISO_DATE_RE.test(raw)) {
    return false
  }
  const [y, m, d] = raw.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

function clearFormErrors(): void {
  validationError.value = ''
  generateError.value = null
}

function onServingsEdit(): void {
  servingsEdited.value = true
  servingsClampNote.value = ''
  clearFormErrors()
}

function onMinutesEdit(): void {
  minutesEdited.value = true
  minutesClampNote.value = ''
  clearFormErrors()
}

async function loadPreferences(): Promise<void> {
  const mySeq = ++prefsSeq
  prefsLoading.value = true
  prefsError.value = null
  try {
    const p = await preferencesApi.getPreferences()
    if (unmounted || mySeq !== prefsSeq || !aiSettings.aiEnabled) {
      return
    }
    preferences.value = p
    prefsFirstRun.value = false
    prefsLoaded.value = true

    if (!servingsEdited.value) {
      if (p.default_servings > MAX_SERVINGS) {
        form.servings = MAX_SERVINGS
        servingsClampNote.value = `个人偏好默认人数为 ${p.default_servings} 人，已按规划上限调整为 ${MAX_SERVINGS} 人`
      } else if (p.default_servings >= 1) {
        form.servings = p.default_servings
        servingsClampNote.value = ''
      }
    }
    if (!minutesEdited.value) {
      if (p.default_cooking_minutes > MAX_COOKING_MINUTES) {
        form.max_cooking_minutes = MAX_COOKING_MINUTES
        minutesClampNote.value = `个人偏好默认时长为 ${p.default_cooking_minutes} 分钟，已按规划上限调整为 ${MAX_COOKING_MINUTES} 分钟`
      } else if (p.default_cooking_minutes >= 1) {
        form.max_cooking_minutes = p.default_cooking_minutes
        minutesClampNote.value = ''
      }
    }
  } catch (e) {
    if (unmounted || mySeq !== prefsSeq || !aiSettings.aiEnabled) {
      return
    }
    const err = e as NormalizedError
    if (err.code === 'UNAUTHENTICATED') {
      return
    }
    if (err.code === 'RESOURCE_NOT_FOUND') {
      preferences.value = null
      prefsFirstRun.value = true
      prefsLoaded.value = true
      servingsClampNote.value = ''
      minutesClampNote.value = ''
    } else {
      preferences.value = null
      prefsFirstRun.value = false
      prefsLoaded.value = false
      prefsError.value = {
        message: mapErrorMessage(err),
        requestId: err.requestId || undefined,
      }
    }
  } finally {
    if (!unmounted && mySeq === prefsSeq) {
      prefsLoading.value = false
    }
  }
}

// 仅在存在路由上下文且开启 AI 时自动加载偏好；关闭 AI 时立即作废在途请求。
watch(
  () => aiSettings.aiEnabled,
  (enabled) => {
    if (!enabled) {
      prefsSeq += 1
      genSeq += 1
      prefsLoading.value = false
      generating.value = false
      generateError.value = null
      lastCreatedPlanId.value = null
      cachedIdempotency = null
      return
    }
    if (route && !prefsLoaded.value && !prefsLoading.value) {
      void loadPreferences()
    }
  },
  { immediate: true },
)

const canSubmit = computed(
  () =>
    aiSettings.aiEnabled &&
    prefsLoaded.value &&
    !prefsLoading.value &&
    !prefsError.value &&
    !generating.value,
)

function buildPayload(): MealPlanDraftRequest {
  const noteTrimmed = form.note.trim()
  return {
    plan_date: form.plan_date.trim(),
    meals: form.meals as number,
    servings: form.servings as number,
    max_cooking_minutes: form.limitCookingTime ? (form.max_cooking_minutes as number) : null,
    use_expiring_first: form.use_expiring_first,
    note: noteTrimmed || null,
  }
}

function validateForm(): string {
  if (!isValidCalendarDate(form.plan_date.trim())) {
    return '请选择有效的计划日期（YYYY-MM-DD）'
  }
  if (form.meals === null || !Number.isInteger(form.meals) || form.meals < 1 || form.meals > MAX_MEALS) {
    return `规划餐数需为 1~${MAX_MEALS} 的整数`
  }
  if (
    form.servings === null ||
    !Number.isInteger(form.servings) ||
    form.servings < 1 ||
    form.servings > MAX_SERVINGS
  ) {
    return `用餐人数需为 1~${MAX_SERVINGS} 的整数`
  }
  if (
    form.limitCookingTime &&
    (form.max_cooking_minutes === null ||
      !Number.isInteger(form.max_cooking_minutes) ||
      form.max_cooking_minutes < 1 ||
      form.max_cooking_minutes > MAX_COOKING_MINUTES)
  ) {
    return `最长烹饪时间需为 1~${MAX_COOKING_MINUTES} 分钟的整数`
  }
  if (form.note.trim().length > MAX_NOTE_LENGTH) {
    return `补充要求不得超过 ${MAX_NOTE_LENGTH} 字`
  }
  return ''
}

function resolveIdempotencyKey(payload: MealPlanDraftRequest): string {
  const fp = JSON.stringify(payload)
  if (cachedIdempotency && cachedIdempotency.fingerprint === fp) {
    return cachedIdempotency.key
  }
  const key = generateUuidV4()
  cachedIdempotency = { fingerprint: fp, key }
  return key
}

async function onGenerate(event?: Event): Promise<void> {
  event?.preventDefault()
  if (generating.value || prefsLoading.value) {
    return
  }
  validationError.value = ''
  generateError.value = null
  lastCreatedPlanId.value = null

  if (!aiSettings.aiEnabled) {
    generateError.value = { message: mapAiErrorMessage({ code: 'AI_DISABLED', message: '' }) }
    return
  }
  if (!prefsLoaded.value || prefsError.value) {
    validationError.value = '请先加载个人偏好设置后再生成规划'
    return
  }
  const vErr = validateForm()
  if (vErr) {
    validationError.value = vErr
    return
  }

  const payload = buildPayload()
  const key = resolveIdempotencyKey(payload)
  const mySeq = ++genSeq
  generating.value = true
  try {
    const res = await aiApi.createMealPlanDraft(payload, key)
    if (unmounted || mySeq !== genSeq || !aiSettings.aiEnabled) {
      return
    }
    if (typeof res?.id !== 'string' || !isValidUuid(res.id)) {
      cachedIdempotency = null
      generateError.value = {
        message: '膳食计划生成异常，请稍后重试',
      }
      return
    }
    cachedIdempotency = null
    stashPlanDraftNotices(res.id, {
      warnings: res.warnings,
      constraintNotes: res.constraint_notes,
    })
    if (router) {
      try {
        const failure = await router.push({ name: 'plan-result', params: { id: res.id } })
        if (!failure) {
          ElMessage.success('膳食计划已生成，请核对用量后确认')
        } else if (!unmounted) {
          lastCreatedPlanId.value = res.id
          generateError.value = { message: '膳食计划已生成，但页面跳转未完成，请点击下方按钮前往查看' }
        }
      } catch {
        if (!unmounted) {
          lastCreatedPlanId.value = res.id
          generateError.value = { message: '膳食计划已生成，但页面跳转失败，请点击下方按钮前往查看' }
        }
      }
    } else {
      ElMessage.success('膳食计划已生成，请核对用量后确认')
    }
  } catch (e) {
    if (unmounted || mySeq !== genSeq || !aiSettings.aiEnabled) {
      return
    }
    const err = e as NormalizedError
    if (err.code === 'UNAUTHENTICATED') {
      return
    }
    if (
      err.status === 400 ||
      err.status === 404 ||
      err.status === 409 ||
      err.status === 422 ||
      err.code === 'STATE_CONFLICT'
    ) {
      cachedIdempotency = null
    }
    // 可重试的失败（超时 / 上游不可用 / 网络断）**不能靠幂等键防重复**：
    // 服务端只在 `POST /meal-plans/{id}/confirm` 兑现 `Idempotency-Key`，
    // `POST /ai/meal-plans` 根本不读它。一次超时的请求可能已经建了草稿，
    // 重试会再建一份 —— 这里如实告知，而不是让用户以为「重试是安全的」。
    const retryable =
      err.status === 502 ||
      err.status === 503 ||
      err.status === 504 ||
      err.code === 'AI_PROVIDER_ERROR' ||
      err.code === 'AI_TIMEOUT' ||
      err.code === 'NETWORK_ERROR' ||
      err.status === 0
    generateError.value = {
      message: retryable
        ? `${mapAiErrorMessage(err)}。上一次请求可能已经生成了一份计划，重试会再生成一份（当前服务端不支持幂等去重）；重复的只是草稿，不会重复扣减库存。`
        : mapAiErrorMessage(err),
      requestId: err.requestId || undefined,
    }
  } finally {
    if (!unmounted && mySeq === genSeq) {
      generating.value = false
    }
  }
}

function goPreferences(): void {
  void router?.push({ name: 'preferences' }).catch(() => {})
}
function goInventory(): void {
  void router?.push({ name: 'inventory' }).catch(() => {})
}
function goExpiry(): void {
  void router?.push({ name: 'expiry' }).catch(() => {})
}
function goCreatedPlan(): void {
  if (lastCreatedPlanId.value) {
    void router?.push({ name: 'plan-result', params: { id: lastCreatedPlanId.value } }).catch(() => {})
  }
}
</script>

<template>
  <div>
    <AiPrivacyNotice />
    <PageHeader
      title="AI 膳食规划"
      description="结合当前库存、临期食材与饮食偏好，智能定制每日餐单"
      page-id="UI-07"
    />

    <el-empty
      v-if="!aiSettings.aiEnabled"
      description="AI 智能助手已关闭，常规库存与临期管理不受影响。如需使用，可前往个人偏好开启。"
    >
      <div class="empty-actions">
        <el-button type="primary" @click="goPreferences">
          前往个人偏好开启
        </el-button>
        <el-button @click="goInventory">
          前往食材库存
        </el-button>
      </div>
    </el-empty>

    <template v-else>
      <PlannerPrefsCard
        :loading="prefsLoading"
        :first-run="prefsFirstRun"
        :error="prefsError"
        :preferences="preferences"
        :clamp-notes="clampNotes"
        @retry="loadPreferences"
        @go-preferences="goPreferences"
      />

      <el-card shadow="never" class="planner-card">
        <el-form label-position="top" novalidate class="planner-form" @submit.prevent="onGenerate">
          <div class="planner-grid">
            <el-form-item label="计划日期 *">
              <el-input
                v-model="form.plan_date"
                type="date"
                max="9999-12-31"
                :disabled="generating"
                @input="clearFormErrors"
              />
            </el-form-item>

            <el-form-item label="规划餐数（1~7 餐）*">
              <el-input-number
                v-model="form.meals"
                :min="1"
                :max="MAX_MEALS"
                :step="1"
                :precision="0"
                :disabled="generating"
                @input="clearFormErrors"
                @change="clearFormErrors"
              />
            </el-form-item>

            <el-form-item label="用餐人数（1~12 人）*">
              <el-input-number
                v-model="form.servings"
                :min="1"
                :max="MAX_SERVINGS"
                :step="1"
                :precision="0"
                :disabled="generating"
                @input="onServingsEdit"
                @change="onServingsEdit"
              />
            </el-form-item>
          </div>

          <el-form-item label="单餐最长烹饪时间">
            <div class="time-row">
              <el-checkbox v-model="form.limitCookingTime" :disabled="generating" @change="onMinutesEdit">
                限制烹饪时长
              </el-checkbox>
              <el-input-number
                v-if="form.limitCookingTime"
                v-model="form.max_cooking_minutes"
                :min="1"
                :max="MAX_COOKING_MINUTES"
                :step="1"
                :precision="0"
                :disabled="generating"
                @input="onMinutesEdit"
                @change="onMinutesEdit"
              />
              <span v-if="form.limitCookingTime" class="muted">分钟（1~600）</span>
              <span v-else class="muted">不限制单餐时长</span>
            </div>
          </el-form-item>

          <el-form-item label="临期优先策略">
            <el-switch
              v-model="form.use_expiring_first"
              active-text="优先消耗临期食材"
              inactive-text="常规搭配"
              :disabled="generating"
              @change="clearFormErrors"
            />
          </el-form-item>

          <el-form-item label="补充要求（可选，≤500 字）">
            <el-input
              v-model="form.note"
              type="textarea"
              :rows="3"
              :maxlength="MAX_NOTE_LENGTH"
              show-word-limit
              :disabled="generating"
              placeholder="例如：清淡少油、尽量一锅出菜"
              @input="clearFormErrors"
            />
          </el-form-item>

          <el-alert
            v-if="validationError"
            type="error"
            :title="validationError"
            :closable="false"
            class="section-alert"
          />

          <div class="planner-actions">
            <el-button
              type="primary"
              :loading="generating"
              :disabled="!canSubmit"
              @click="onGenerate"
            >
              生成膳食计划
            </el-button>
            <el-button :disabled="generating" @click="goExpiry">
              查看临期食材
            </el-button>
          </div>
        </el-form>

        <el-alert
          v-if="generateError"
          type="warning"
          :title="generateError.message"
          :closable="false"
          class="section-alert"
        >
          <div class="fallback-actions">
            <el-button v-if="!lastCreatedPlanId" size="small" :disabled="!canSubmit" @click="onGenerate()">
              重试生成
            </el-button>
            <el-button size="small" type="primary" @click="goInventory">
              查看食材库存
            </el-button>
            <el-button size="small" @click="goExpiry">
              查看临期食材
            </el-button>
          </div>
        </el-alert>

        <el-alert
          v-if="lastCreatedPlanId"
          type="success"
          :closable="false"
          title="最新生成的膳食计划已保存，可直接前往核对确认"
          class="section-alert"
        >
          <div class="fallback-actions">
            <el-button size="small" type="primary" @click="goCreatedPlan">
              查看已生成计划
            </el-button>
          </div>
        </el-alert>
      </el-card>
    </template>
  </div>
</template>

<style scoped>
.planner-card {
  margin-bottom: 16px;
}
.planner-form {
  max-width: 720px;
}
.planner-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.time-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}
.planner-actions,
.fallback-actions,
.empty-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
.planner-actions :deep(.el-button + .el-button),
.fallback-actions :deep(.el-button + .el-button),
.empty-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
.section-alert {
  margin-top: 12px;
  margin-bottom: 12px;
}
.muted {
  color: var(--pp-muted);
  font-size: 12px;
}
@media (max-width: 960px) {
  .planner-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 640px) {
  .planner-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
