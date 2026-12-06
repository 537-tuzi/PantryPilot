import 'element-plus/dist/index.css'
import { createPinia } from 'pinia'
import { createApp } from 'vue'

import App from './App.vue'
import { setupSessionHandlers } from './app/sessionWiring'
import { registerElementPlus } from './plugins/elementPlus'
import router from './router'
import { setupGuards } from './router/guards'
import { setAppError } from './utils/appError'
import './styles/main.css'

const app = createApp(App)

app.use(createPinia())
app.use(router)
app.use(registerElementPlus)

setupGuards(router)
setupSessionHandlers(router)

app.config.errorHandler = (err) => {
  console.error('[app error]', err)
  setAppError(err)
}
window.addEventListener('unhandledrejection', (event) => {
  console.error('[unhandled rejection]', event.reason)
  setAppError(event.reason)
})

app.mount('#app')