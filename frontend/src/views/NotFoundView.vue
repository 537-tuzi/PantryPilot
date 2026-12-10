<script setup lang="ts">
import { useRouter } from 'vue-router'

const router = useRouter()
</script>

<template>
  <section class="not-found">
    <h1 class="pp-page-title">
      页面不存在
    </h1>
    <el-empty description="你访问的页面可能已移动或不存在">
      <el-button type="primary" @click="void router.push({ name: 'home' }).catch(() => {})">
        返回首页
      </el-button>
    </el-empty>
  </section>
</template>

<style scoped>
.not-found {
  text-align: center;
  padding-top: 24px;
}
</style>