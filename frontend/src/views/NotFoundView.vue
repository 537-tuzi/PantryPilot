<script setup lang="ts">
import { useRouter } from 'vue-router'

const router = useRouter()
</script>

<template>
  <el-empty description="页面不存在">
    <el-button type="primary" @click="void router.push({ name: 'home' }).catch(() => {})">
      返回首页
    </el-button>
  </el-empty>
</template>