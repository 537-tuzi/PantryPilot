/** 脏表单离开确认（preferences/ingredient-form 共用）。归属：A 组。 */
import type { Ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'

import { useConfirm } from './useConfirm'

export function useUnsavedGuard(dirty: Ref<boolean>): void {
  onBeforeRouteLeave(async (to) => {
    // 401 鉴权失效或主动退出跳转登录页时放行，避免弹窗阻断登录跳转。
    if (!dirty.value || to.name === 'login') {
      return true
    }
    return await useConfirm({
      title: '放弃修改？',
      message: '有未保存的修改，确定离开？',
      type: 'warning',
    })
  })
}