<script setup lang="ts">
import { onMounted, watch } from 'vue'
import { RouterLink, RouterView, useRoute, useRouter, type RouteLocationRaw } from 'vue-router'
import { ArrowDown } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'

import { useAuthStore } from '@/stores/auth'
import { useAiSettingsStore } from '@/stores/aiSettings'
import { clearPlannerSession, usePlannerSessionStore } from '@/stores/plannerSession'
import { clearAppError } from '@/utils/appError'
import { clearAllPlanDraftNotices } from '@/utils/mealPlanSnapshot'

const auth = useAuthStore()
const plannerSession = usePlannerSessionStore()
const router = useRouter()
const route = useRoute()

const navItems = [
  { name: 'home', label: '首页概览' },
  { name: 'inventory', label: '食材库存' },
  { name: 'expiry', label: '临期管理' },
  { name: 'planner', label: 'AI 膳食规划' },
  { name: 'shopping', label: '采购清单' },
  { name: 'preferences', label: '个人偏好' },
]

// 精确按路由名判定高亮：RouterLink 默认前缀匹配会让 "/" 在所有页面常亮。
const NAV_GROUPS: Record<string, string[]> = {
  inventory: ['inventory', 'ingredient-form', 'ingredient-edit', 'ai-entry'],
  planner: ['planner', 'plan-result'],
}
function isNavActive(itemName: string): boolean {
  const names = NAV_GROUPS[itemName] ?? [itemName]
  return typeof route.name === 'string' && names.includes(route.name)
}

function navTarget(itemName: string): RouteLocationRaw {
  const aiSettings = useAiSettingsStore()
  if (
    itemName === 'planner' &&
    // AI 关着时**不要**跳到上一个 AI 生成的计划详情 —— 侧栏这一项叫「AI 膳食规划」，
    // 跳过去应该落到 planner 页，那里有「AI 智能助手已关闭 + 前往个人偏好开启」的引导（R-08）。
    aiSettings.aiEnabled &&
    route.name !== 'plan-result' &&
    route.name !== 'planner' &&
    plannerSession.activePlanId
  ) {
    return { name: 'plan-result', params: { id: plannerSession.activePlanId } }
  }
  return { name: itemName }
}

watch(
  [() => auth.token, () => auth.user?.id],
  () => {
    plannerSession.syncOwner()
  },
  { immediate: true },
)

onMounted(() => {
  if (auth.token && !auth.user) {
    auth.fetchMe().catch(() => {})
  }
})

function onDropdownVisibleChange(visible: boolean): void {
  if (visible && auth.token && !auth.user) {
    void auth.fetchMe().catch(() => {})
  }
}

function onCommand(command: string): void {
  if (command === 'preferences') {
    void router.push({ name: 'preferences' }).catch(() => {})
  } else if (command === 'logout') {
    auth.logout()
    clearAppError()
    clearAllPlanDraftNotices()
    clearPlannerSession()
    void router.replace({ name: 'login' }).catch(() => {})
    ElMessage.success('已退出登录')
  }
}
</script>

<template>
  <div class="layout">
    <header class="header">
      <span class="brand">食刻管家 PantryPilot</span>
      <el-dropdown @command="onCommand" @visible-change="onDropdownVisibleChange">
        <button
          type="button"
          class="user-trigger"
          :aria-label="`${auth.user?.username ?? '我的账号'}（账号菜单）`"
          :title="auth.user?.username ?? '我的账号'"
        >
          <span class="user-name">{{ auth.user?.username ?? '我的账号' }}</span>
          <el-icon class="user-arrow">
            <ArrowDown />
          </el-icon>
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="preferences">
              个人偏好
            </el-dropdown-item>
            <el-dropdown-item command="logout">
              退出登录
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </header>
    <div class="body">
      <nav class="sidebar" aria-label="主导航">
        <RouterLink
          v-for="item in navItems"
          :key="item.name"
          :to="navTarget(item.name)"
          class="nav"
          :class="{ 'nav-active': isNavActive(item.name) }"
          :aria-current="isNavActive(item.name) ? 'page' : undefined"
        >
          {{ item.label }}
        </RouterLink>
      </nav>
      <main class="main">
        <RouterView />
      </main>
    </div>
  </div>
</template>

<style scoped>
.header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  background: #fff;
  border-bottom: 1px solid var(--pp-line);
  padding: 14px 24px;
}
.brand {
  font-size: 18px;
  font-weight: bold;
  color: var(--pp-navy);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.user-trigger {
  flex-shrink: 0;
  min-width: 0;
  max-width: 100%;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  color: var(--pp-ink);
  font-size: 14px;
  background: transparent;
  border: none;
  padding: 4px 6px;
  border-radius: 6px;
  font-family: inherit;
}
.user-name {
  min-width: 0;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.user-arrow {
  flex-shrink: 0;
}
.body {
  display: grid;
  grid-template-columns: 200px 1fr;
  min-height: calc(100vh - 53px);
}
.sidebar {
  background: #fff;
  border-right: 1px solid var(--pp-line);
  padding: 16px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.nav {
  display: block;
  padding: 9px 12px;
  border-radius: 8px;
  color: var(--pp-ink);
  text-decoration: none;
  font-size: 14px;
  white-space: nowrap;
  flex-shrink: 0;
}
.nav:hover {
  background: #eaf1f8;
}
.nav-active {
  background: #eaf1f8;
  color: var(--pp-navy);
  font-weight: 600;
}
.main {
  padding: 24px;
  overflow: auto;
}
@media (max-width: 760px) {
  .body {
    grid-template-columns: 1fr;
    grid-template-rows: auto 1fr;
  }
  .sidebar {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
    border-right: none;
    border-bottom: 1px solid var(--pp-line);
    padding: 8px 12px;
  }
  .nav {
    text-align: center;
    padding: 7px 6px;
    font-size: 13px;
  }
  .header {
    padding: 12px 16px;
  }
  .brand {
    font-size: 15px;
  }
  .user-name {
    max-width: 120px;
  }
  .main {
    padding: 16px;
  }
}
@media (max-width: 420px) {
  .sidebar {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>