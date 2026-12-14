import { ElMessage, ElMessageBox } from 'element-plus'
import type { Router } from 'vue-router'

import { resetUnauthorizedFlag, setUnauthorizedHandler } from '@/api/client'
import { useConfirm } from '@/composables/useConfirm'
import { sanitizeRedirect } from '@/router/guards'
import { setExternalSessionChangeHandler, useAuthStore } from '@/stores/auth'
import { clearPlannerSession, syncPlannerSessionOwner } from '@/stores/plannerSession'
import { clearAppError } from '@/utils/appError'
import { clearAllPlanDraftNotices } from '@/utils/mealPlanSnapshot'

/** 注册全局 401 与跨标签页会话同步处理器，保证登出与换号不残留旧页面状态。 */
export function setupSessionHandlers(
  router: Router,
  reloadPage: () => void = () => window.location.reload(),
): void {
  let confirmingSwitch = false
  let switchEpoch = 0

  function invalidatePendingSwitchModal(): void {
    switchEpoch += 1
    if (confirmingSwitch) {
      confirmingSwitch = false
      ElMessageBox.close()
    }
  }

  setUnauthorizedHandler(() => {
    invalidatePendingSwitchModal()
    const auth = useAuthStore()
    const hadToken = auth.isAuthenticated
    auth.clear()
    clearAppError()
    clearAllPlanDraftNotices()
    clearPlannerSession()
    if (hadToken) {
      ElMessage.warning('登录已过期，请重新登录')
    }
    const cur = router.currentRoute.value
    if (cur.name === 'login') {
      queueMicrotask(resetUnauthorizedFlag)
      return
    }
    void router
      .replace({ name: 'login', query: { redirect: cur.fullPath } })
      .then((failure) => {
        if (failure) {
          resetUnauthorizedFlag()
        }
      })
      .catch(() => {
        resetUnauthorizedFlag()
      })
  })

  setExternalSessionChangeHandler((loggedOut, userChanged) => {
    clearAppError()
    clearAllPlanDraftNotices()
    if (loggedOut || userChanged) {
      clearPlannerSession()
      if (!loggedOut) {
        syncPlannerSessionOwner()
      }
    }
    const cur = router.currentRoute.value
    if (loggedOut) {
      invalidatePendingSwitchModal()
      if (cur.name !== 'login') {
        void router.replace({ name: 'login' }).catch(() => {})
      }
      return
    }
    if (cur.name === 'login') {
      invalidatePendingSwitchModal()
      void router.replace(sanitizeRedirect(cur.query.redirect)).catch(() => {})
      return
    }
    if (!userChanged) {
      // 同一个账号在别的标签页重新登录：数据没变，**不需要刷新**。
      // 原来这里无条件 reloadPage()，会把当前页面没保存的输入悄悄冲掉。
      return
    }
    // 换了账号：当前页显示的是上一个账号的数据，需要刷新。
    // 但刷新会连带丢掉未保存的表单内容 → 先问一句，不要静默吞掉用户输入。
    if (confirmingSwitch) {
      return
    }
    confirmingSwitch = true
    const epochAtOpen = switchEpoch
    void (async () => {
      try {
        const ok = await useConfirm({
          title: '其它标签页已切换登录账号',
          message: '当前页面显示的是上一个账号的数据，刷新后未保存的内容会丢失。确定刷新吗？',
          confirmText: '刷新页面',
          cancelText: '暂不刷新',
          type: 'warning',
        })
        if (
          epochAtOpen === switchEpoch &&
          ok &&
          router.currentRoute.value.name !== 'login' &&
          useAuthStore().isAuthenticated
        ) {
          reloadPage()
        }
      } finally {
        if (epochAtOpen === switchEpoch) {
          confirmingSwitch = false
        }
      }
    })()
  })
}
