/** R-08 前端 AI 功能开关状态（持久化于当前浏览器 localStorage）。归属：A 组。 */
import { ref } from 'vue'
import { defineStore, getActivePinia } from 'pinia'

export const AI_ENABLED_STORAGE_KEY = 'pantrypilot_ai_enabled'

let storageWriteFailedValue: boolean | null = null

/** 从 localStorage 读取开关状态；缺失或读取异常时默认开启（true）。 */
export function readStoredAiEnabled(): boolean {
  try {
    return localStorage.getItem(AI_ENABLED_STORAGE_KEY) !== 'false'
  } catch {
    return true
  }
}

function writeStoredAiEnabled(enabled: boolean): boolean {
  try {
    localStorage.setItem(AI_ENABLED_STORAGE_KEY, enabled ? 'true' : 'false')
    return true
  } catch {
    if (enabled) {
      // 配额满时尝试清理旧 'false' 键（缺失即默认开启），避免无法重开
      try {
        localStorage.removeItem(AI_ENABLED_STORAGE_KEY)
        return true
      } catch {
        // 存储完全不可写时退回会话内存态
      }
    }
    return false
  }
}

let storageSyncBound = false

export const useAiSettingsStore = defineStore('aiSettings', () => {
  const aiEnabled = ref<boolean>(readStoredAiEnabled())

  function syncFromStorage(enabled: boolean): void {
    storageWriteFailedValue = null
    aiEnabled.value = enabled
  }

  function setAiEnabled(enabled: boolean): void {
    aiEnabled.value = enabled
    storageWriteFailedValue = writeStoredAiEnabled(enabled) ? null : enabled
  }

  if (typeof window !== 'undefined' && !storageSyncBound) {
    storageSyncBound = true
    window.addEventListener('storage', (event: StorageEvent) => {
      if (event.key !== null && event.key !== AI_ENABLED_STORAGE_KEY) {
        return
      }
      if (!getActivePinia()) {
        return
      }
      const next = event.key === null ? true : event.newValue !== 'false'
      useAiSettingsStore().syncFromStorage(next)
    })
  }

  return { aiEnabled, setAiEnabled, syncFromStorage }
})

/** 权威开关判定：兼顾隐私/只读降级写入与跨标签页关闭 AI。 */
export function isAiEnabled(): boolean {
  if (getActivePinia()) {
    const store = useAiSettingsStore()
    if (storageWriteFailedValue !== null) {
      return store.aiEnabled
    }
    const stored = readStoredAiEnabled()
    if (!stored && store.aiEnabled) {
      store.syncFromStorage(false)
    }
    return store.aiEnabled && stored
  }
  return readStoredAiEnabled()
}
