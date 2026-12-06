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
  ElPagination,
  ElRadio,
  ElSelect,
  ElSkeleton,
  ElSwitch,
  ElTabs,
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
  ElPagination,
  ElRadio,
  ElSelect,
  ElSkeleton,
  ElSwitch,
  ElTabs,
  ElTooltip,
]

/** 显式集中注册项目使用的 20 个 Element Plus 主组件插件（当前仍经由主入口导出；彻底减重需配合按子路径导入与按需样式插件）。 */
export const registerElementPlus: Plugin = {
  install(app) {
    for (const component of COMPONENTS) {
      app.use(component)
    }
  },
}
