import type { Plugin } from 'vue'
import {
  ElAlert,
  ElButton,
  ElCard,
  ElCheckbox,
  ElConfigProvider,
  ElDialog,
  ElDropdown,
  ElEmpty,
  ElForm,
  ElIcon,
  ElInput,
  ElInputNumber,
  ElInputTag,
  ElLoading,
  ElMessage,
  ElMessageBox,
  ElNotification,
  ElPagination,
  ElRadio,
  ElSelect,
  ElSkeleton,
  ElSwitch,
  ElTabs,
  ElTag,
  ElTooltip,
} from 'element-plus'

// 仅列入主模块 plugin（withInstall）；子组件如 ElFormItem/ElOption/ElTabPane/ElRadioButton/ElRadioGroup
// 由对应主 plugin 自动安装（其自身 install 为 NOOP，重复 app.use 会触发重复安装告警）。
const COMPONENTS: Plugin[] = [
  ElAlert,
  ElButton,
  ElCard,
  ElCheckbox,
  ElConfigProvider,
  ElDialog,
  ElDropdown,
  ElEmpty,
  ElForm,
  ElIcon,
  ElInput,
  ElInputNumber,
  ElInputTag,
  ElLoading,
  ElMessage,
  ElMessageBox,
  ElNotification,
  ElPagination,
  ElRadio,
  ElSelect,
  ElSkeleton,
  ElSwitch,
  ElTabs,
  ElTag,
  ElTooltip,
]

/**
 * 显式集中注册项目使用的 Element Plus 主组件插件。
 *
 * 连同 4 个**服务类**（ElMessage / ElMessageBox / ElNotification / ElLoading）一起装：
 * 它们的 install 会把 app 上下文挂上去（`MessageBox._context`），
 * 不装的话确认弹窗跑在 `emptyAppContext` 里 —— 拿不到 app 级 errorHandler / provides / locale。
 *
 * （当前仍经由主入口导出；彻底减重需配合按子路径导入与按需样式插件。）
 */
export const registerElementPlus: Plugin = {
  install(app) {
    for (const component of COMPONENTS) {
      if (
        typeof component === 'function' ||
        (typeof component === 'object' && component !== null && typeof component.install === 'function')
      ) {
        app.use(component)
      }
    }
  },
}
