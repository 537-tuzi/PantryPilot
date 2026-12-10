<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'

import * as dashboardApi from '@/api/dashboard'
import * as inventoryApi from '@/api/inventory'
import PageHeader from '@/components/PageHeader.vue'
import QuantityText from '@/components/QuantityText.vue'
import StatusTag from '@/components/StatusTag.vue'
import { useAsyncState } from '@/composables/useAsyncState'
import { useAiSettingsStore } from '@/stores/aiSettings'
import type { DashboardSummary, InventoryItem } from '@/types/api'
import { expiryDayLabel } from '@/utils/appToday'
import { mapErrorMessage } from '@/utils/errorMap'

const router = useRouter()
const aiSettings = useAiSettingsStore()
const summaryState = useAsyncState<DashboardSummary>(() => dashboardApi.summary())
const expiringState = useAsyncState<InventoryItem[]>(() => inventoryApi.expiring())

const summary = computed(() => summaryState.data.value)
// "今天"取服务端 statistics_date（应用时区），不用客户端时钟；summary 失败时抑制天数文案。
const today = computed(() => summary.value?.statistics_date ?? '')
const expiringCards = computed(() =>
  (expiringState.data.value ?? []).filter((i) => i.status === 'expiring').slice(0, 6),
)

const expiredFallbackCount = computed(() =>
  summary.value?.expired_count ?? (expiringState.data.value ?? []).filter((i) => i.status === 'expired').length,
)

onMounted(() => {
  void summaryState.execute()
  void expiringState.execute()
})

function daysLabel(item: InventoryItem): string {
  return expiryDayLabel(item.expiry_date, today.value)
}

function goTo(name: string): void {
  void router.push({ name }).catch(() => {})
}
</script>

<template>
  <div>
    <PageHeader title="首页概览" description="掌握家庭食材库存与临期提醒" page-id="UI-02" />

    <el-alert
      v-if="summaryState.error.value"
      type="error"
      role="alert"
      :title="mapErrorMessage(summaryState.error.value)"
      :closable="false"
      class="summary-error"
    >
      <el-button size="small" @click="summaryState.execute()">
        重试
      </el-button>
    </el-alert>
    <div class="stat-cards">
      <button type="button" class="stat-card" @click="goTo('inventory')">
        <span class="stat-label">当前在库</span>
        <strong class="stat-value">{{ summary?.inventory_count ?? '—' }}</strong>
        <span class="stat-hint">不含已用完的食材</span>
      </button>
      <button type="button" class="stat-card" @click="goTo('expiry')">
        <span class="stat-label">临期</span>
        <strong class="stat-value">{{ summary?.expiring_count ?? '—' }}</strong>
      </button>
      <button type="button" class="stat-card" @click="goTo('expiry')">
        <span class="stat-label">过期</span>
        <strong class="stat-value">{{ summary?.expired_count ?? '—' }}</strong>
      </button>
    </div>
    <p v-if="summary" class="stat-date">
      统计日期 {{ summary.statistics_date }}
    </p>

    <div class="quick-actions">
      <el-button type="primary" @click="goTo('ingredient-form')">
        新增食材
      </el-button>
      <el-button @click="goTo('expiry')">
        查看临期
      </el-button>
      <el-button v-if="aiSettings.aiEnabled" @click="goTo('planner')">
        开始规划
      </el-button>
      <el-tooltip v-else content="已在个人偏好中关闭 AI 功能" placement="top">
        <span>
          <el-button disabled aria-describedby="home-ai-disabled-hint">
            开始规划
          </el-button>
        </span>
      </el-tooltip>
      <span v-if="!aiSettings.aiEnabled" id="home-ai-disabled-hint" class="ai-disabled-hint">
        （AI 已关闭，可在个人偏好中开启）
      </span>
    </div>

    <section class="expiring-section">
      <h2>待消耗食材</h2>
      <div v-if="expiringState.loading.value" class="muted">
        加载中…
      </div>
      <div v-else-if="expiringState.error.value" role="alert" class="muted expiring-error">
        <span>{{ mapErrorMessage(expiringState.error.value) }}</span>
        <el-button size="small" @click="expiringState.execute()">
          重试
        </el-button>
      </div>
      <div v-else-if="expiringCards.length === 0" class="muted expiring-empty">
        <span>暂无临期食材</span>
        <template v-if="expiredFallbackCount > 0">
          <span>（另有 {{ expiredFallbackCount }} 项已过期）</span>
          <el-button link type="primary" size="small" @click="goTo('expiry')">
            前往临期管理处理
          </el-button>
        </template>
      </div>
      <div v-else>
        <div class="expiring-cards">
          <div v-for="item in expiringCards" :key="item.id" class="expiring-card">
            <span class="expiring-name">{{ item.display_name }}</span>
            <QuantityText :quantity="item.quantity" :unit="item.unit" />
            <span>{{ daysLabel(item) }}</span>
            <StatusTag :status="item.status" />
          </div>
        </div>
        <el-button size="small" @click="goTo('expiry')">
          查看全部
        </el-button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.stat-cards {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
  margin-bottom: 8px;
}
@media (max-width: 600px) {
  .stat-cards {
    grid-template-columns: 1fr;
  }
}
.stat-card {
  background: #fff;
  border: 1px solid var(--pp-line);
  border-radius: 12px;
  padding: 16px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  text-align: left;
  font: inherit;
  color: inherit;
}
.stat-card:hover {
  border-color: var(--pp-navy);
}
.stat-label {
  color: var(--pp-muted);
  font-size: 13px;
}
.stat-value {
  font-size: 28px;
  color: var(--pp-navy);
}
.stat-hint {
  color: var(--pp-muted);
  font-size: 11px;
}
.stat-date {
  color: var(--pp-muted);
  font-size: 12px;
  margin: 0 0 16px;
}
.quick-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 24px;
}
.ai-disabled-hint {
  color: var(--pp-muted);
  font-size: 12px;
}
.expiring-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.quick-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}
.expiring-section h2 {
  font-size: 16px;
  color: var(--pp-ink);
}
.expiring-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(240px, 100%), 1fr));
  gap: 12px;
  margin-bottom: 12px;
}
.expiring-card {
  background: #fff;
  border: 1px solid var(--pp-line);
  border-radius: 8px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.expiring-name {
  font-weight: 600;
  overflow-wrap: anywhere;
  min-width: 0;
}
.muted {
  color: var(--pp-muted);
}
.expiring-empty {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
</style>