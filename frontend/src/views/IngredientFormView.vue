<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'

import type { NormalizedError } from '@/api/client'
import * as inventoryApi from '@/api/inventory'
import { MAX_ITEM_NAME } from '@/constants/limits'
import { UNIT_PRESETS } from '@/constants/units'
import DecimalInput from '@/components/DecimalInput.vue'
import FourState from '@/components/FourState.vue'
import PageHeader from '@/components/PageHeader.vue'
import { useConfirm } from '@/composables/useConfirm'
import { useUnsavedGuard } from '@/composables/useUnsavedGuard'
import type { InventoryItem, InventoryUpdateRequest } from '@/types/api'
import { compareDecimal, isValidDecimal } from '@/utils/decimal'
import { mapErrorMessage, showErrorToast } from '@/utils/errorMap'
import { formatQuantityDisplay } from '@/utils/formatDisplay'
import { parseInventoryPage, parseInventoryQuery, serializeInventoryQuery } from '@/utils/inventoryQuery'
import { isValidUuid } from '@/utils/uuid'

interface ConflictDiffRow {
  label: string
  serverValue: string
  localValue: string
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

const route = useRoute()
const router = useRouter()
const id = computed(() => route.params.id as string | undefined)
const isEdit = computed(() => Boolean(id.value))
const hasValidEditId = computed(() => !isEdit.value || isValidUuid(id.value))
const inventoryQuery = computed(() =>
  serializeInventoryQuery(parseInventoryQuery(route.query), parseInventoryPage(route.query)),
)

function goInventory(): void {
  const q = inventoryQuery.value
  if (Object.keys(q).length > 0) {
    void router.push({ name: 'inventory', query: q }).catch(() => {})
  } else {
    void router.push({ name: 'inventory' }).catch(() => {})
  }
}

const form = reactive({
  display_name: '',
  quantity: '',
  unit: '',
  purchase_date: '',
  expiry_date: '',
  storage_location: '',
})
const snapshot = ref<InventoryItem | null>(null)
/**
 * 要提交的乐观锁版本号。
 *
 * 与 `snapshot` **分开**：snapshot 是「用户打开页面时看到的状态」（按值 diff 的基准），
 * 而版本号是「服务端当前认的版本」。409 之后服务端已经变了 —— 如果把 snapshot 一起换成
 * 服务端最新值，用户**没碰过的字段**就会变成「用户改过的」，于是第二次保存会把别人的修改
 * 静默改回去，还写一条方向错误的流水（用户根本没有扣减意图）。
 */
const expectedVersion = ref(0)
/**
 * 409 之后拿到的服务端最新状态（未发生冲突时为 null）。
 *
 * 只用于**算 reason 的方向**：方向必须相对「服务端当前值」，
 * 因为后端是拿当前值算出实际增量来校验 reason 的。
 */
const serverLatest = ref<InventoryItem | null>(null)
const loading = ref(false)
const submitting = ref(false)
const confirmingDate = ref(false)
const loadError = ref<NormalizedError | null>(null)
const conflict = ref('')
const conflictServerItem = ref<InventoryItem | null>(null)
const validationError = ref('')
const dirty = ref(false)

let loadSeq = 0
let submitSeq = 0
let confirmSeq = 0
let unmounted = false
let syncingForm = false

onBeforeUnmount(() => {
  unmounted = true
  loadSeq += 1
  submitSeq += 1
  confirmSeq += 1
})

useUnsavedGuard(dirty)
onBeforeRouteUpdate(async (to, from) => {
  if ((to.name !== from.name || to.params.id !== from.params.id) && dirty.value && to.name !== 'login') {
    return await useConfirm({
      title: '放弃修改？',
      message: '有未保存的修改，确定离开？',
      type: 'warning',
    })
  }
  return true
})

watch(form, () => {
  if (!loading.value && !syncingForm) {
    dirty.value = true
  }
})

async function syncFormFromItem(it: InventoryItem | null, expectedLoadSeq?: number): Promise<void> {
  syncingForm = true
  try {
    if (it) {
      form.display_name = it.display_name
      form.quantity = it.quantity
      form.unit = it.unit
      form.purchase_date = it.purchase_date ?? ''
      form.expiry_date = it.expiry_date ?? ''
      form.storage_location = it.storage_location ?? ''
    } else {
      form.display_name = ''
      form.quantity = ''
      form.unit = ''
      form.purchase_date = ''
      form.expiry_date = ''
      form.storage_location = ''
    }
    await nextTick()
    if (!unmounted && (expectedLoadSeq === undefined || expectedLoadSeq === loadSeq)) {
      dirty.value = false
    }
  } finally {
    syncingForm = false
  }
}

async function loadItem(): Promise<void> {
  const mySeq = ++loadSeq
  submitSeq += 1
  confirmSeq += 1
  submitting.value = false
  confirmingDate.value = false
  loadError.value = null
  conflict.value = ''
  conflictServerItem.value = null
  validationError.value = ''
  snapshot.value = null
  expectedVersion.value = 0
  serverLatest.value = null

  if (!isEdit.value || !id.value) {
    loading.value = false
    await syncFormFromItem(null, mySeq)
    return
  }

  if (!hasValidEditId.value) {
    loading.value = false
    await syncFormFromItem(null, mySeq)
    return
  }

  const targetId = id.value
  loading.value = true
  try {
    const it = await inventoryApi.get(targetId)
    if (unmounted || mySeq !== loadSeq) {
      return
    }
    snapshot.value = it
    expectedVersion.value = it.version
    serverLatest.value = null
    await syncFormFromItem(it, mySeq)
  } catch (e) {
    if (unmounted || mySeq !== loadSeq) {
      return
    }
    loadError.value = e as NormalizedError
  } finally {
    if (!unmounted && mySeq === loadSeq) {
      loading.value = false
    }
  }
}

onMounted(loadItem)
watch(
  () => [route.name, id.value] as const,
  ([routeName]) => {
    if (routeName !== 'ingredient-form' && routeName !== 'ingredient-edit') {
      return
    }
    void loadItem()
  },
)

const conflictDiffs = computed<ConflictDiffRow[]>(() => {
  const server = conflictServerItem.value
  if (!server) {
    return []
  }
  const rows: ConflictDiffRow[] = []
  const localName = form.display_name.trim()
  if (localName !== server.display_name) {
    rows.push({
      label: '名称',
      serverValue: server.display_name,
      localValue: localName || '未填写',
    })
  }
  const qtyTrimmed = form.quantity.trim()
  const qtyValid = isValidDecimal(qtyTrimmed, 3, 9)
  if (!qtyValid || compareDecimal(qtyTrimmed, server.quantity) !== 0) {
    const localQtyDisplay = !qtyTrimmed
      ? '未填写'
      : qtyValid
        ? formatQuantityDisplay(qtyTrimmed, server.unit)
        : qtyTrimmed
    rows.push({
      label: '数量',
      serverValue: formatQuantityDisplay(server.quantity, server.unit),
      localValue: localQtyDisplay,
    })
  }
  const localPurchase = form.purchase_date.trim() || null
  if (localPurchase !== server.purchase_date) {
    rows.push({
      label: '购买日期',
      serverValue: server.purchase_date ?? '未填写',
      localValue: localPurchase ?? '未填写',
    })
  }
  const localExpiry = form.expiry_date.trim() || null
  if (localExpiry !== server.expiry_date) {
    rows.push({
      label: '到期日期',
      serverValue: server.expiry_date ?? '未填写',
      localValue: localExpiry ?? '未填写',
    })
  }
  const localLocation = form.storage_location.trim() || null
  if (localLocation !== server.storage_location) {
    rows.push({
      label: '存储位置',
      serverValue: server.storage_location ?? '未填写',
      localValue: localLocation ?? '未填写',
    })
  }
  return rows
})

async function applyServerLatest(): Promise<void> {
  const latest = conflictServerItem.value
  if (!latest) {
    return
  }
  // 采纳服务端最新值 = 用它**同时**替换表单与 diff 基准（此时表单与基准重新一致），
  // 版本号也用服务端的；服务端最新值不再是「外部基准」，方向相对 snapshot 算即可。
  snapshot.value = latest
  expectedVersion.value = latest.version
  serverLatest.value = null
  conflict.value = ''
  conflictServerItem.value = null
  validationError.value = ''
  await syncFormFromItem(latest)
}

/** 编辑按值 diff：仅发送变更字段，省略未改键（避免 phantom version+流水）。 */
function buildDiff(): InventoryUpdateRequest {
  const s = snapshot.value as InventoryItem
  // 版本号用**最新**的（409 后服务端已经变了），diff 基准用**用户打开页面时**的 snapshot。
  const body: InventoryUpdateRequest = { expected_version: expectedVersion.value }
  const name = form.display_name.trim()
  if (name !== s.display_name) {
    body.display_name = name
  }
  const qty = form.quantity.trim()
  // 「用户改没改」相对**他看到的原值**（s）；「方向」相对**服务端当前值** ——
  // 后端是拿当前值算出实际增量来校验 reason 的，方向必须跟它一致。
  const qtyChanged = qty !== s.quantity
  if (qtyChanged) {
    const directionBase = serverLatest.value?.quantity ?? s.quantity
    const cmp = compareDecimal(qty, directionBase)
    if (Number.isNaN(cmp)) {
      // 服务端给的数量不是合法 Decimal → 比较不出增减方向。
      // **绝不猜一个 reason**：猜错方向会写一条方向相反的流水（规范：reason 方向必须正确）。
      // onSubmit 会先挡住并给出提示，这里只是兜底。
    } else {
      body.quantity = qty
      body.reason = cmp > 0 ? 'add' : 'consume'
    }
  }
  const purchaseDate = form.purchase_date.trim() || null
  if (purchaseDate !== s.purchase_date) {
    body.purchase_date = purchaseDate
  }
  const expiryDate = form.expiry_date.trim() || null
  if (expiryDate !== s.expiry_date) {
    body.expiry_date = expiryDate
  }
  const location = form.storage_location.trim() || null
  if (location !== s.storage_location) {
    body.storage_location = location
  }
  const metadataChanged =
    body.display_name !== undefined ||
    body.purchase_date !== undefined ||
    body.expiry_date !== undefined ||
    body.storage_location !== undefined
  // 只改了元数据（没动数量）→ reason=adjust。
  // 注意这里判的是「**有没有发数量**」，而不是「数量差值是否为 0」——
  // 409 之后服务端自己也可能改过数量，那种情况下方向由上面的 directionBase 决定。
  if (body.quantity === undefined && metadataChanged) {
    body.reason = 'adjust'
  }
  return body
}

async function onSubmit(event?: Event): Promise<void> {
  event?.preventDefault()
  if (submitting.value || confirmingDate.value || loading.value) {
    return
  }
  if (isEdit.value && (!hasValidEditId.value || !snapshot.value || !id.value)) {
    return
  }
  validationError.value = ''
  const name = form.display_name.trim()
  // 后端 display_name 允许 200（创建与更新都是），前端不再自己加严
  const nameMax = MAX_ITEM_NAME
  if (name.length < 1 || name.length > nameMax) {
    validationError.value = `名称需 1~${nameMax} 字`
    return
  }
  const unit = form.unit.trim()
  if (!isEdit.value && !unit) {
    validationError.value = '请填写单位'
    return
  }
  if (!isEdit.value && unit.length > 32) {
    validationError.value = '单位最多 32 字'
    return
  }
  const qty = form.quantity.trim()
  if (!isValidDecimal(qty, 3, 9)) {
    validationError.value = '请输入有效的数量（最多 3 位小数）'
    return
  }
  // 方向比较的基准（没冲突时是 snapshot，409 之后是服务端最新值）——
  // 它不是合法 Decimal 就没法比较增减方向，也就没法给出方向正确的 reason。
  const directionBase = serverLatest.value?.quantity ?? snapshot.value?.quantity ?? ''
  if (isEdit.value && !isValidDecimal(directionBase.trim(), 3, 9)) {
    // 明确告知并让用户刷新，不要拿一个猜出来的方向去提交。
    validationError.value = '服务端返回的数量格式异常，请刷新页面后重试'
    return
  }
  if (!isEdit.value && compareDecimal(qty, '0') <= 0) {
    validationError.value = '数量需大于 0'
    return
  }
  const purchaseDate = form.purchase_date.trim()
  const expiryDate = form.expiry_date.trim()
  if ((purchaseDate && !ISO_DATE_RE.test(purchaseDate)) || (expiryDate && !ISO_DATE_RE.test(expiryDate))) {
    validationError.value = '日期格式需为 YYYY-MM-DD'
    return
  }
  const locationTrimmed = form.storage_location.trim()
  if (locationTrimmed.length > 100) {
    validationError.value = '存储位置最多 100 字'
    return
  }

  const loadSeqAtStart = loadSeq
  if (purchaseDate && expiryDate && expiryDate < purchaseDate) {
    const myConfirmSeq = ++confirmSeq
    confirmingDate.value = true
    let ok = false
    try {
      ok = await useConfirm({ title: '日期确认', message: '到期日早于购买日，确认保存？', type: 'warning' })
    } finally {
      if (!unmounted && myConfirmSeq === confirmSeq) {
        confirmingDate.value = false
      }
    }
    if (!ok || unmounted || loadSeqAtStart !== loadSeq || myConfirmSeq !== confirmSeq) {
      return
    }
  }

  conflict.value = ''
  conflictServerItem.value = null
  const editMode = isEdit.value
  const targetId = id.value
  const mySubmitSeq = ++submitSeq
  submitting.value = true
  try {
    if (editMode && snapshot.value && targetId) {
      const body = buildDiff()
      if (Object.keys(body).length === 1) {
        dirty.value = false
        goInventory()
        return
      }
      await inventoryApi.update(targetId, body)
      if (unmounted || loadSeqAtStart !== loadSeq || mySubmitSeq !== submitSeq) {
        return
      }
      ElMessage.success('已保存')
      dirty.value = false
      goInventory()
    } else if (!editMode) {
      await inventoryApi.create({
        display_name: name,
        quantity: qty,
        unit,
        purchase_date: purchaseDate || null,
        expiry_date: expiryDate || null,
        storage_location: locationTrimmed || null,
      })
      if (unmounted || loadSeqAtStart !== loadSeq || mySubmitSeq !== submitSeq) {
        return
      }
      ElMessage.success('已新增')
      dirty.value = false
      goInventory()
    }
  } catch (e) {
    if (unmounted || loadSeqAtStart !== loadSeq || mySubmitSeq !== submitSeq) {
      return
    }
    const err = e as NormalizedError
    if (err.code === 'UNAUTHENTICATED') {
      return
    }
    if (err.code === 'STATE_CONFLICT' && editMode && targetId) {
      try {
        const fresh = await inventoryApi.get(targetId)
        if (unmounted || loadSeqAtStart !== loadSeq || mySubmitSeq !== submitSeq) {
          return
        }
        // ⚠️ 这里**不能**覆盖 snapshot：它是「按值 diff 的基准」（用户打开页面时的状态）。
        // 覆盖成 fresh 之后，用户**没碰过**的字段会被当成「用户改过的」一起发回去 ——
        // 于是第二次保存把别人的修改静默改回去，还写一条方向错误的流水。
        // 只更新版本号（乐观锁要用服务端当前版本）与服务端最新值（算 reason 方向用）。
        expectedVersion.value = fresh.version
        serverLatest.value = fresh
        conflictServerItem.value = fresh
        conflict.value = '该食材已被其他操作修改，请核对最新值后重试'
      } catch (e2) {
        if (unmounted || loadSeqAtStart !== loadSeq || mySubmitSeq !== submitSeq) {
          return
        }
        const err2 = e2 as NormalizedError
        if (err2.code === 'UNAUTHENTICATED') {
          return
        }
        if (err2.code === 'RESOURCE_NOT_FOUND') {
          dirty.value = false
          ElMessage.info('该食材已被删除')
          goInventory()
        } else {
          conflict.value = mapErrorMessage(err2)
        }
      }
    } else if (err.code === 'RESOURCE_NOT_FOUND') {
      dirty.value = false
      ElMessage.info('该食材已被删除')
      goInventory()
    } else {
      showErrorToast(err)
    }
  } finally {
    if (!unmounted && mySubmitSeq === submitSeq) {
      submitting.value = false
    }
  }
}

function onCancel(): void {
  goInventory()
}

defineExpose({ form, onSubmit, dirty, validationError, loadItem, conflict, applyServerLatest })
</script>

<template>
  <div>
    <PageHeader :title="isEdit ? '编辑食材' : '新增食材'" page-id="UI-04" />
    <el-empty v-if="!hasValidEditId" description="未找到该食材记录，请从食材库存列表进入。">
      <el-button type="primary" @click="goInventory">
        返回库存
      </el-button>
    </el-empty>
    <FourState v-else :loading="loading" :error="loadError" @retry="loadItem">
      <template #error-actions>
        <el-button @click="goInventory">
          返回库存
        </el-button>
      </template>
      <el-form label-position="top" novalidate class="ingredient-form" @submit.prevent="onSubmit">
        <el-form-item label="名称" required>
          <el-input v-model="form.display_name" :maxlength="MAX_ITEM_NAME" show-word-limit />
        </el-form-item>
        <el-form-item label="数量" required>
          <DecimalInput v-model="form.quantity" />
        </el-form-item>
        <el-form-item label="单位" required>
          <el-input v-model="form.unit" :disabled="isEdit" maxlength="32" />
          <span v-if="isEdit" class="hint">单位创建后不可修改</span>
          <!-- 常用单位预设：只做提示，不强制、不改写用户输入（见 constants/units.ts） -->
          <div v-if="!isEdit" class="unit-presets">
            <button
              v-for="preset in UNIT_PRESETS"
              :key="preset"
              type="button"
              class="unit-preset"
              @click="form.unit = preset"
            >
              {{ preset }}
            </button>
          </div>
        </el-form-item>
        <el-form-item label="购买日期">
          <el-input v-model="form.purchase_date" type="date" max="9999-12-31" />
        </el-form-item>
        <el-form-item label="到期日期">
          <el-input v-model="form.expiry_date" type="date" max="9999-12-31" />
        </el-form-item>
        <el-form-item label="存储位置">
          <el-input v-model="form.storage_location" maxlength="100" placeholder="冷藏/冷冻/常温/自定义" />
        </el-form-item>
        <el-alert v-if="validationError" type="error" :title="validationError" :closable="false" class="form-alert" />
        <el-alert v-if="conflict" type="warning" :title="conflict" :closable="false" class="form-alert">
          <div v-if="conflictServerItem" class="conflict-panel">
            <ul v-if="conflictDiffs.length > 0" class="conflict-diff">
              <li v-for="d in conflictDiffs" :key="d.label">
                {{ d.label }}：服务端最新「{{ d.serverValue }}」 / 当前填写「{{ d.localValue }}」
              </li>
            </ul>
            <p v-else class="conflict-same">
              当前填写值与服务端最新版本一致，可点击下方按钮同步最新状态。
            </p>
            <el-button size="small" type="primary" @click="applyServerLatest">
              采用服务端最新值
            </el-button>
          </div>
        </el-alert>
        <div class="form-actions">
          <el-button @click="onCancel">
            取消
          </el-button>
          <el-button
            type="primary"
            native-type="submit"
            :loading="submitting"
            :disabled="submitting || confirmingDate || loading"
          >
            保存
          </el-button>
        </div>
      </el-form>
    </FourState>
  </div>
</template>

<style scoped>
.ingredient-form {
  max-width: 560px;
}
.unit-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
.unit-preset {
  border: 1px solid var(--pp-line);
  background: #fff;
  border-radius: 4px;
  padding: 2px 8px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--pp-ink);
  cursor: pointer;
}
.unit-preset:hover {
  border-color: var(--pp-navy);
  color: var(--pp-navy);
}
.hint {
  color: var(--pp-muted);
  font-size: 12px;
  margin-left: 8px;
}
.form-alert {
  margin-bottom: 12px;
}
.conflict-panel {
  margin-top: 6px;
}
.conflict-diff {
  margin: 0 0 8px;
  padding-left: 18px;
  font-size: 12px;
  line-height: 1.6;
}
.conflict-same {
  margin: 0 0 8px;
  font-size: 12px;
}
.form-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.form-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
</style>