<script setup lang="ts">
/**
 * AI 隐私说明。归属：A 组。
 *
 * 对应台账风险 R-08「隐私信任差异」：竞品主打数据不出设备，本项目调用云端模型，
 * 用户信任成本更高 —— 应对里明确要求「前端提供隐私说明」且「文档不得宣称数据不出户」。
 *
 * 因此这里**明确说明数据会离开本设备**，并列出发送范围与不发送的内容，
 * 不使用任何"本地处理/数据不出户"的说法。
 */
import { inject } from 'vue'
import { routerKey } from 'vue-router'

import { useAiSettingsStore } from '@/stores/aiSettings'

defineProps<{ compact?: boolean }>()
const aiSettings = useAiSettingsStore()
const router = inject(routerKey, undefined)

function goPreferences(): void {
  router?.push({ name: 'preferences' })
}
</script>

<template>
  <el-alert type="info" :closable="false" class="ai-privacy">
    <template #title>
      AI 会调用云端模型，食材数据会离开本设备
    </template>
    <div class="ai-privacy-body">
      <p>
        本项目的 AI 功能使用<strong>云端</strong>大模型服务（模型服务商可配置），
        为完成当前任务所必需的食材信息会发送到该服务商。<strong>AI 处理在云端完成，本应用不是纯本地工具。</strong>
        以下为使用 AI 功能时的数据处理约定。
      </p>
      <ul>
        <li>
          <strong>会发送：</strong>当前任务你输入的自然语言描述，或必需的食材名称、数量、单位、到期日与临期状态；
          过敏原与忌口只发送<strong>枚举值</strong>，不发送自由文本备注。
        </li>
        <li>
          <strong>不会发送：</strong>账号、密码、令牌、数据库连接串，以及与本次任务无关的其他条目。
        </li>
        <li>
          <strong>AI 只产出建议草稿</strong>，必须经你确认后才会写入库存或生成计划；
          AI 不会自行改动你的库存数据。
        </li>
      </ul>
      <p v-if="!compact" class="ai-privacy-note">
        详细的数据处理约定见项目文档《AI 技术设计与评测方案》。若你不希望使用 AI 功能，
        可在
        <el-button link type="primary" size="small" class="ai-privacy-link" @click="goPreferences">
          个人偏好
        </el-button>
        中随时关闭（当前状态：{{ aiSettings.aiEnabled ? '已开启' : '已关闭' }}），手动录入与临期管理不受影响。
      </p>
    </div>
  </el-alert>
</template>

<style scoped>
.ai-privacy {
  margin-bottom: 16px;
}
.ai-privacy-body {
  font-size: 13px;
  line-height: 1.7;
}
.ai-privacy-body p {
  margin: 4px 0;
}
.ai-privacy-body ul {
  margin: 6px 0;
  padding-left: 20px;
}
.ai-privacy-note {
  color: var(--pp-ink);
  opacity: 0.75;
}
.ai-privacy-link {
  padding: 0 2px;
  vertical-align: baseline;
}
</style>
