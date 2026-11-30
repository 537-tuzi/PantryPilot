<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref } from 'vue'
import { routeLocationKey, routerKey } from 'vue-router'
import { ElMessage } from 'element-plus'

import * as aiApi from '@/api/ai'
import type { NormalizedError } from '@/api/client'
import * as inventoryApi from '@/api/inventory'
import AiPrivacyNotice from '@/components/AiPrivacyNotice.vue'
import PageHeader from '@/components/PageHeader.vue'
import AiDraftCard from '@/components/ai/AiDraftCard.vue'
import type { EditableDraftCard } from '@/components/ai/AiDraftCard.vue'
import { useConfirm } from '@/composables/useConfirm'
import { useUnsavedGuard } from '@/composables/useUnsavedGuard'
import { useAiSettingsStore } from '@/stores/aiSettings'
import type { AiIngredientDraft } from '@/types/api'
import { compareDecimal, isValidDecimal } from '@/utils/decimal'
import { mapAiErrorMessage, mapErrorMessage } from '@/utils/errorMap'

const EXAMPLES = [
  '今天买了 2 盒牛奶放冷藏，保质期到 2026-12-05，还有 500g 番茄放常温',
  '刚买了一袋菠菜和 6 个鸡蛋',
]
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

const route = inject(routeLocationKey, undefined)
const router = inject(routerKey, undefined)
const aiSettings = useAiSettingsStore()

const inputText = ref('')
const inputError = ref('')
const parsing = ref(false)
const parseError = ref<{ message: string; requestId?: string } | null>(null)
const hasParsed = ref(false)
const wasEmptyParse = ref(false)
const parseMeta = ref<{ provider?: string; promptVersion?: string; warnings: string[] }>({
  warnings: [],
})

const cards = ref<EditableDraftCard[]>([])
const savingBatch = ref(false)
const confirmingAction = ref(false)
const batchSummary = ref<{ type: 'success' | 'warning' | 'error'; message: string } | null>(null)

let localCardSeq = 0
let parseSeq = 0
let saveSeq = 0
let unmounted = false

onBeforeUnmount(() => {
  unmounted = true
  parseSeq += 1
  saveSeq += 1
})

const pendingCards = computed(() =>
  cards.value.filter((c) => c.status === 'draft' || c.status === 'failed'),
)
const failedCards = computed(() => cards.value.filter((c) => c.status === 'failed'))
const savedCount = computed(() => cards.value.filter((c) => c.status === 'saved').length)
const hasSavingCard = computed(() => cards.value.some((c) => c.status === 'saving'))
const anyBusy = computed(
  () => parsing.value || savingBatch.value || hasSavingCard.value || confirmingAction.value,
)
const hasUnsavedDrafts = computed(
  () =>
    aiSettings.aiEnabled &&
    cards.value.some((c) => c.status === 'draft' || c.status === 'failed' || c.status === 'saving'),
)

if (route) {
  useUnsavedGuard(hasUnsavedDrafts)
}

function normalizeDateInput(raw: string | null | undefined): string {
  if (!raw) {
    return ''
  }
  const trimmed = raw.trim()
  return ISO_DATE_RE.test(trimmed) ? trimmed : ''
}

function toEditableCard(d: AiIngredientDraft): EditableDraftCard {
  return {
    localId: `draft-${++localCardSeq}`,
    display_name: d.name ?? '',
    quantity: d.quantity === null || d.quantity === undefined ? '' : String(d.quantity),
    unit: d.unit ?? '',
    purchase_date: normalizeDateInput(d.purchase_date),
    expiry_date: normalizeDateInput(d.expiry_date),
    storage_location: d.storage_location ?? '',
    uncertainties: Array.isArray(d.uncertainties) ? d.uncertainties : [],
    in_catalog: d.in_catalog,
    status: 'draft',
    validationError: '',
    saveError: null,
  }
}

function fillExample(text: string): void {
  if (anyBusy.value) {
    return
  }
  inputText.value = text
  inputError.value = ''
}

function validateCard(card: EditableDraftCard): string {
  const name = card.display_name.trim()
  if (name.length < 1 || name.length > 80) {
    return '名称需 1~80 字'
  }
  const q = card.quantity.trim()
  if (!isValidDecimal(q, 3, 9) || compareDecimal(q, '0') <= 0) {
    return '数量必填且需大于 0（最多 3 位小数、9 位整数）'
  }
  const unit = card.unit.trim()
  if (unit.length < 1 || unit.length > 32) {
    return '单位必填且需 1~32 字'
  }
  if (card.storage_location.trim().length > 100) {
    return '存储位置不得超过 100 字'
  }
  if (card.purchase_date.trim() && !ISO_DATE_RE.test(card.purchase_date.trim())) {
    return '购买日期格式需为 YYYY-MM-DD'
  }
  if (card.expiry_date.trim() && !ISO_DATE_RE.test(card.expiry_date.trim())) {
    return '到期日期格式需为 YYYY-MM-DD'
  }
  return ''
}

async function onParse(event?: Event): Promise<void> {
  event?.preventDefault()
  if (anyBusy.value) {
    return
  }
  inputError.value = ''
  parseError.value = null
  batchSummary.value = null

  if (!aiSettings.aiEnabled) {
    parseError.value = { message: mapAiErrorMessage({ code: 'AI_DISABLED', message: '' }) }
    return
  }

  const trimmed = inputText.value.trim()
  if (trimmed.length < 1 || trimmed.length > 2000) {
    inputError.value = '请输入 1~2000 字的食材描述'
    return
  }

  if (hasUnsavedDrafts.value) {
    confirmingAction.value = true
    let ok = false
    try {
      ok = await useConfirm({
        title: '替换当前草稿？',
        message: `当前还有 ${pendingCards.value.length} 条未入库草稿，重新解析将替换列表。确认继续？`,
        type: 'warning',
      })
    } finally {
      confirmingAction.value = false
    }
    if (!ok || unmounted || !aiSettings.aiEnabled || anyBusy.value) {
      return
    }
  }

  const mySeq = ++parseSeq
  saveSeq += 1
  parsing.value = true
  try {
    const res = await aiApi.createIngredientDrafts(trimmed)
    if (unmounted || mySeq !== parseSeq) {
      return
    }
    const list = Array.isArray(res.drafts) ? res.drafts : []
    cards.value = list.map(toEditableCard)
    wasEmptyParse.value = list.length === 0
    parseMeta.value = {
      provider: res.provider,
      promptVersion: res.prompt_version,
      warnings: Array.isArray(res.warnings) ? res.warnings : [],
    }
    hasParsed.value = true
  } catch (e) {
    if (unmounted || mySeq !== parseSeq) {
      return
    }
    const err = e as NormalizedError
    if (err.code === 'UNAUTHENTICATED') {
      return
    }
    parseError.value = {
      message: mapAiErrorMessage(err),
      requestId: err.requestId || undefined,
    }
  } finally {
    if (!unmounted && mySeq === parseSeq) {
      parsing.value = false
    }
  }
}

function onUpdateCard(
  localId: string,
  patch: Partial<Pick<EditableDraftCard, 'display_name' | 'quantity' | 'unit' | 'purchase_date' | 'expiry_date' | 'storage_location'>>,
): void {
  if (anyBusy.value) {
    return
  }
  const card = cards.value.find((c) => c.localId === localId)
  if (!card || card.status === 'saved' || card.status === 'saving') {
    return
  }
  Object.assign(card, patch)
  card.validationError = ''
  card.saveError = null
  batchSummary.value = null
}

function onRemoveCard(localId: string): void {
  if (anyBusy.value) {
    return
  }
  const card = cards.value.find((c) => c.localId === localId)
  if (!card || card.status === 'saved' || card.status === 'saving') {
    return
  }
  cards.value = cards.value.filter((c) => c.localId !== localId)
  batchSummary.value = null
}

async function submitSingleCard(
  card: EditableDraftCard,
  opSeq: number,
): Promise<'saved' | 'failed' | 'unauthenticated'> {
  card.status = 'saving'
  card.validationError = ''
  card.saveError = null
  try {
    await inventoryApi.create({
      display_name: card.display_name.trim(),
      quantity: card.quantity.trim(),
      unit: card.unit.trim(),
      purchase_date: card.purchase_date.trim() || null,
      expiry_date: card.expiry_date.trim() || null,
      storage_location: card.storage_location.trim() || null,
    })
    if (unmounted || opSeq !== saveSeq) {
      return 'saved'
    }
    card.status = 'saved'
    return 'saved'
  } catch (e) {
    if (unmounted || opSeq !== saveSeq) {
      return 'failed'
    }
    const err = e as NormalizedError
    card.status = 'failed'
    if (err.code === 'UNAUTHENTICATED') {
      return 'unauthenticated'
    }
    card.saveError = {
      message: mapErrorMessage(err),
      requestId: err.requestId || undefined,
    }
    return 'failed'
  }
}

async function onSaveSingle(localId: string): Promise<void> {
  if (anyBusy.value) {
    return
  }
  const card = cards.value.find((c) => c.localId === localId)
  if (!card || card.status === 'saved' || card.status === 'saving') {
    return
  }
  batchSummary.value = null
  const vErr = validateCard(card)
  if (vErr) {
    card.validationError = vErr
    return
  }
  const pd = card.purchase_date.trim()
  const ed = card.expiry_date.trim()
  if (pd && ed && ed < pd) {
    confirmingAction.value = true
    let ok = false
    try {
      ok = await useConfirm({
        title: '日期确认',
        message: `「${card.display_name.trim()}」到期日早于购买日，确认入库？`,
        type: 'warning',
      })
    } finally {
      confirmingAction.value = false
    }
    if (!ok || unmounted || anyBusy.value) {
      return
    }
  }
  const freshCard = cards.value.find((c) => c.localId === localId)
  if (!freshCard || freshCard.status === 'saved' || freshCard.status === 'saving') {
    return
  }
  const postErr = validateCard(freshCard)
  if (postErr) {
    freshCard.validationError = postErr
    return
  }
  const opSeq = ++saveSeq
  const outcome = await submitSingleCard(freshCard, opSeq)
  if (!unmounted && opSeq === saveSeq && outcome === 'saved') {
    ElMessage.success(`「${freshCard.display_name.trim()}」已写入库存`)
  }
}

async function onSavePending(onlyFailed: boolean): Promise<void> {
  if (anyBusy.value) {
    return
  }
  const targetIds = (onlyFailed ? failedCards.value : pendingCards.value).map((c) => c.localId)
  if (targetIds.length === 0) {
    return
  }
  batchSummary.value = null

  const initialTargets = targetIds
    .map((id) => cards.value.find((c) => c.localId === id))
    .filter((c): c is EditableDraftCard => c !== undefined && (c.status === 'draft' || c.status === 'failed'))

  let hasInvalid = false
  for (const card of initialTargets) {
    const vErr = validateCard(card)
    card.validationError = vErr
    if (vErr) {
      hasInvalid = true
    }
  }
  if (hasInvalid) {
    batchSummary.value = {
      type: 'error',
      message: '存在未通过校验的草稿，请修正标红项后再入库（尚未提交任何请求）。',
    }
    return
  }

  const inverted = initialTargets.filter((c) => {
    const pd = c.purchase_date.trim()
    const ed = c.expiry_date.trim()
    return Boolean(pd && ed && ed < pd)
  })
  if (inverted.length > 0) {
    confirmingAction.value = true
    let ok = false
    try {
      ok = await useConfirm({
        title: '日期确认',
        message: `有 ${inverted.length} 项草稿的到期日早于购买日，确认全部入库？`,
        type: 'warning',
      })
    } finally {
      confirmingAction.value = false
    }
    if (!ok || unmounted || anyBusy.value) {
      return
    }
  }

  const finalTargets = targetIds
    .map((id) => cards.value.find((c) => c.localId === id))
    .filter((c): c is EditableDraftCard => c !== undefined && (c.status === 'draft' || c.status === 'failed'))
  if (finalTargets.length === 0) {
    return
  }

  const opSeq = ++saveSeq
  savingBatch.value = true
  let okCount = 0
  let failCount = 0
  try {
    for (const card of finalTargets) {
      if (unmounted || opSeq !== saveSeq) {
        return
      }
      const postErr = validateCard(card)
      if (postErr) {
        card.validationError = postErr
        failCount += 1
        continue
      }
      const outcome = await submitSingleCard(card, opSeq)
      if (outcome === 'unauthenticated') {
        return
      }
      if (outcome === 'saved') {
        okCount += 1
      } else {
        failCount += 1
      }
    }
    if (unmounted || opSeq !== saveSeq) {
      return
    }
    if (failCount === 0) {
      const remaining = pendingCards.value.length
      batchSummary.value = {
        type: 'success',
        message:
          remaining === 0
            ? `已全部写入库存（共 ${okCount} 项）。`
            : `已重试入库 ${okCount} 项，仍有 ${remaining} 项待入库。`,
      }
      ElMessage.success(`已入库 ${okCount} 项食材`)
    } else {
      batchSummary.value = {
        type: 'warning',
        message: `本次成功入库 ${okCount} 项，失败 ${failCount} 项（已入库项已锁定，重试仅提交失败项，不会重复入库）。`,
      }
    }
  } finally {
    if (!unmounted && opSeq === saveSeq) {
      savingBatch.value = false
    }
  }
}

function goManualCreate(): void {
  router?.push({ name: 'ingredient-form' })
}
function goInventory(): void {
  router?.push({ name: 'inventory' })
}
function goPreferences(): void {
  router?.push({ name: 'preferences' })
}
</script>

<template>
  <div>
    <AiPrivacyNotice />
    <PageHeader
      title="AI 自然语言录入"
      description="输入买菜记录解析为结构化草稿，核对并确认后才会逐条写入库存。"
      page-id="UI-05"
    >
      <template #actions>
        <el-button @click="goManualCreate">
          改用手动录入
        </el-button>
      </template>
    </PageHeader>

    <el-empty
      v-if="!aiSettings.aiEnabled"
      description="AI 功能已在本设备关闭。手动录入与临期管理不受影响，如需使用请前往个人偏好开启。"
    >
      <div class="empty-actions">
        <el-button type="primary" @click="goPreferences">
          前往个人偏好开启
        </el-button>
        <el-button @click="goManualCreate">
          改用手动录入
        </el-button>
      </div>
    </el-empty>

    <template v-else>
      <el-card shadow="never" class="input-card">
        <el-form label-position="top" novalidate @submit.prevent="onParse">
          <el-form-item label="描述你购买的食材（1~2000 字）">
            <el-input
              v-model="inputText"
              type="textarea"
              :rows="4"
              maxlength="2000"
              show-word-limit
              :disabled="anyBusy"
              placeholder="例如：今天买了 2 盒牛奶放冷藏，保质期到 2026-12-05，还有 500g 番茄"
            />
          </el-form-item>
          <div class="example-row">
            <span class="muted">示例：</span>
            <el-button
              v-for="(ex, idx) in EXAMPLES"
              :key="idx"
              size="small"
              link
              type="primary"
              :disabled="anyBusy"
              @click="fillExample(ex)"
            >
              填入示例 {{ idx + 1 }}
            </el-button>
          </div>
          <el-alert v-if="inputError" type="error" :title="inputError" :closable="false" class="section-alert" />
          <div class="input-actions">
            <el-button type="primary" :loading="parsing" :disabled="anyBusy" @click="onParse">
              解析草稿
            </el-button>
            <el-button :disabled="anyBusy" @click="goManualCreate">
              手动录入
            </el-button>
          </div>
        </el-form>

        <el-alert
          v-if="parseError"
          type="warning"
          :title="parseError.message"
          :closable="false"
          class="section-alert"
        >
          <p v-if="parseError.requestId" class="error-rid">
            请求 ID：{{ parseError.requestId }}
          </p>
          <div class="fallback-actions">
            <el-button size="small" :disabled="anyBusy" @click="onParse()">
              重试解析
            </el-button>
            <el-button size="small" type="primary" @click="goManualCreate">
              改用手动录入
            </el-button>
          </div>
        </el-alert>
      </el-card>

      <section v-if="hasParsed" class="drafts-section">
        <div class="drafts-bar">
          <h2 class="drafts-title">
            解析草稿（共 {{ cards.length }} 项，已入库 {{ savedCount }} 项）
          </h2>
          <span v-if="parseMeta.provider" class="muted">
            模型来源：{{ parseMeta.provider }}<template v-if="parseMeta.promptVersion">（{{ parseMeta.promptVersion }}）</template>
          </span>
        </div>

        <el-alert
          v-if="parseMeta.warnings.length > 0"
          type="warning"
          :closable="false"
          title="模型解析提醒"
          class="section-alert"
        >
          <ul class="warn-list">
            <li v-for="(w, i) in parseMeta.warnings" :key="i">
              {{ w }}
            </li>
          </ul>
        </el-alert>

        <el-empty
          v-if="cards.length === 0"
          :description="
            wasEmptyParse
              ? '未识别出可录入的食材，请补充描述重试或改用手动录入。'
              : '草稿已全部移除，可重新解析或改用手动录入。'
          "
        >
          <el-button type="primary" @click="goManualCreate">
            改用手动录入
          </el-button>
        </el-empty>

        <template v-else>
          <AiDraftCard
            v-for="(card, idx) in cards"
            :key="card.localId"
            :card="card"
            :index="idx"
            :busy="anyBusy"
            @update="onUpdateCard"
            @save="onSaveSingle"
            @remove="onRemoveCard"
          />

          <el-alert
            v-if="batchSummary"
            :type="batchSummary.type"
            :title="batchSummary.message"
            :closable="false"
            class="section-alert"
          />

          <div class="batch-actions">
            <el-button
              v-if="pendingCards.length > 0"
              type="primary"
              :loading="savingBatch"
              :disabled="anyBusy"
              @click="onSavePending(false)"
            >
              确认全部入库（{{ pendingCards.length }} 项）
            </el-button>
            <el-button
              v-if="failedCards.length > 0"
              type="warning"
              :loading="savingBatch"
              :disabled="anyBusy"
              @click="onSavePending(true)"
            >
              仅重试失败项（{{ failedCards.length }} 项）
            </el-button>
            <el-button v-if="savedCount > 0" @click="goInventory">
              前往食材库存
            </el-button>
          </div>
        </template>
      </section>
    </template>
  </div>
</template>

<style scoped>
.input-card {
  margin-bottom: 16px;
}
.example-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}
.input-actions,
.fallback-actions,
.batch-actions,
.empty-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
.section-alert {
  margin-top: 12px;
  margin-bottom: 12px;
}
.drafts-section {
  margin-top: 16px;
}
.drafts-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}
.drafts-title {
  margin: 0;
  font-size: 16px;
  color: var(--pp-ink);
}
.warn-list {
  margin: 4px 0 0;
  padding-left: 18px;
  font-size: 12px;
}
.error-rid {
  margin: 4px 0 0;
  font-size: 12px;
  color: #64748b;
}
.muted {
  color: #64748b;
  font-size: 12px;
}
</style>
