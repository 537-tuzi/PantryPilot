/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE?: string
  /**
   * 应用时区。必须与后端的 APP_TIMEZONE **保持一致**（默认都是 Asia/Shanghai）。
   * 不一致时：服务端按自己的时区算 status，前端按自己的算「剩余天数」→ 两者差一天。
   * 改后端 APP_TIMEZONE 时要一并重建前端镜像并带上这个变量。
   */
  readonly VITE_APP_TIMEZONE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare module '*.vue' {
  import type { DefineComponent } from 'vue'

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, any>
  export default component
}
