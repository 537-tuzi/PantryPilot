import { ElMessage } from 'element-plus'
import type { Router } from 'vue-router'

import { resetUnauthorizedFlag, setUnauthorizedHandler } from '@/api/client'
import { sanitizeRedirect } from '@/router/guards'
import { setExternalSessionChangeHandler, useAuthStore } from '@/stores/auth'
import { clearAppError } from '@/utils/appError'
import { clearAllPlanDraftNotices } from '@/utils/mealPlanSnapshot'

/** 注册全局 401 与跨标签页会话同步处理器，保证登出与换号不残留旧页面状态。 */
export function setupSessionHandlers(
  router: Router,
  reloadPage: () => void = () => window.location.reload(),
): void {
  setUnauthorizedHandler(() => {
    const auth = useAuthStore()
    const hadToken = auth.isAuthenticated
    auth.clear()
    clearAppError()
    clearAllPlanDraftNotices()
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

  setExternalSessionChangeHandler((loggedOut) => {
    clearAppError()
    clearAllPlanDraftNotices()
    const cur = router.currentRoute.value
    if (loggedOut) {
      if (cur.name !== 'login') {
        void router.replace({ name: 'login' }).catch(() => {})
      }
      return
    }
    if (cur.name === 'login') {
      void router.replace(sanitizeRedirect(cur.query.redirect)).catch(() => {})
      return
    }
    reloadPage()
  })
}
