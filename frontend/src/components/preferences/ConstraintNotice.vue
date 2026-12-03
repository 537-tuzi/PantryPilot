<script setup lang="ts">
/** 硬约束告知：不宣称"现已拦截"（confirm 尚无过敏原校验），也不降级为"仅提示"。 */
</script>

<template>
  <el-alert
    type="warning"
    :closable="false"
    title="系统将在生成膳食规划时严格避开您填写的过敏原与忌口食材，请如实填写。"
  />
</template>