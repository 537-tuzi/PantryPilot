<script setup lang="ts">
/**
 * AI 隐私说明。归属：A 组。
 *
 * 对应台账风险 R-08「隐私信任差异」：竞品主打数据不出设备，本项目调用云端模型，
 * 用户信任成本更高 —— 应对里明确要求「前端提供隐私说明」且「文档不得宣称数据不出户」。
 *
 * 因此这里**说明由云端服务处理**（明确数据会离开本设备），并列出发送范围与不发送的内容，
 * 不使用任何"本地处理/数据不出户"的说法。
 */
import { inject } from 'vue'
import { routerKey } from 'vue-router'

import { useAiSettingsStore } from '@/stores/aiSettings'

defineProps<{ compact?: boolean }>()
const aiSettings = useAiSettingsStore()
const router = inject(routerKey, undefined)

function goPreferences(): void {
  void router?.push({ name: 'preferences' }).catch(() => {})
}
</script>

<template>
  <el-alert type="info" :closable="false" class="ai-privacy">
    <template #title>
      AI 隐私与使用说明
    </template>
    <div class="ai-privacy-body">
      <p>
        AI 功能由云端智能服务提供支持，仅会发送完成当前任务所必需的食材信息、到期日及已设置的饮食忌口，不会发送账号密码或其他无关隐私信息。
      </p>
      <p v-if="!compact" class="ai-privacy-note">
        AI 生成的内容仅供预览确认，不会自动修改您的库存。您可随时在
        <el-button link type="primary" size="small" class="ai-privacy-link" @click="goPreferences">
          个人偏好
        </el-button>
        中管理开关（当前：{{ aiSettings.aiEnabled ? '已开启' : '已关闭' }}）。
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
.ai-privacy-note {
  color: var(--pp-ink);
  opacity: 0.75;
}
.ai-privacy-link {
  padding: 0 2px;
  vertical-align: baseline;
}
</style>
