/** R-08 前端 AI 功能开关状态（持久化于当前浏览器 localStorage）。归属：A 组。 */
import { ref } from 'vue'
import { defineStore, getActivePinia } from 'pinia'

export const AI_ENABLED_STORAGE_KEY = 'pantrypilot_ai_enabled'

/** 从 localStorage 读取开关状态；缺失或读取异常时默认开启（true）。 */
export function readStoredAiEnabled(): boolean {
  try {
    return localStorage.getItem(AI_ENABLED_STORAGE_KEY) !== 'false'
  } catch {
    return true
  }
}

function writeStoredAiEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AI_ENABLED_STORAGE_KEY, enabled ? 'true' : 'false')
  } catch {
    // 隐私模式或存储受限时降级为仅本次会话有效
  }
}

export const useAiSettingsStore = defineStore('aiSettings', () => {
  const aiEnabled = ref<boolean>(readStoredAiEnabled())

  function setAiEnabled(enabled: boolean): void {
    aiEnabled.value = enabled
    writeStoredAiEnabled(enabled)
  }

  function toggleAi(): void {
    setAiEnabled(!aiEnabled.value)
  }

  return { aiEnabled, setAiEnabled, toggleAi }
})

/** 权威开关判定：优先读活动 Pinia 会话态（兼容隐私模式 localStorage 写入失败），无 Pinia 时回退 localStorage。 */
export function isAiEnabled(): boolean {
  if (getActivePinia()) {
    return useAiSettingsStore().aiEnabled
  }
  return readStoredAiEnabled()
}
