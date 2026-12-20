<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import type { FormInstance, FormRules } from 'element-plus'

import type { NormalizedError } from '@/api/client'
import { useAuthStore } from '@/stores/auth'
import { isValidTrimmedEmail, validateTrimmedEmail } from '@/utils/authValidation'
import { hasDigitChar, hasLowercaseChar, hasUppercaseChar } from '@/utils/passwordStrength'

const emit = defineEmits<{ success: []; error: [err: NormalizedError] }>()
const auth = useAuthStore()
const formRef = ref<FormInstance>()
const submitting = ref(false)
const validationError = ref('')
const form = reactive({ username: '', email: '', password: '', confirmPassword: '' })
let unmounted = false

onBeforeUnmount(() => {
  unmounted = true
})

// 镜像后端 Unicode-aware 强度（按码点 len 与 str.islower/isupper/isdigit）；confirmPassword 仅前端。
const passwordCodePointLength = computed(() => [...form.password].length)
const lengthOk = computed(() => passwordCodePointLength.value >= 8 && passwordCodePointLength.value <= 128)
// 判定语义与后端的 Python `islower()/isupper()/isdigit()` **逐字符一致**
// （类别正则 `\p{Ll}` 等比 Python 严，会误拒合法密码 —— 详见 utils/passwordStrength.ts）
const hasLower = computed(() => hasLowercaseChar(form.password))
const hasUpper = computed(() => hasUppercaseChar(form.password))
const hasDigit = computed(() => hasDigitChar(form.password))
const emailOk = computed(() => isValidTrimmedEmail(form.email))
const usernameOk = computed(() => {
  const t = form.username.trim()
  return t.length >= 1 && t.length <= 100
})
const passwordOk = computed(() => lengthOk.value && hasLower.value && hasUpper.value && hasDigit.value)

watch(
  form,
  () => {
    if (validationError.value) {
      validationError.value = ''
    }
  },
  { flush: 'sync' },
)

// el-form 规则用于生产字段级 UX；提交门禁由 onSubmit 确定性守卫保证。
const rules: FormRules = {
  username: [{ required: true, whitespace: true, message: '请输入用户名', trigger: 'blur' }],
  email: [
    { required: true, whitespace: true, message: '请输入邮箱', trigger: 'blur' },
    { validator: validateTrimmedEmail, trigger: 'blur' },
  ],
  password: [
    { required: true, message: '请输入密码', trigger: 'blur' },
    {
      validator: (_rule, value: unknown, callback) => {
        if (typeof value !== 'string' || !value) {
          callback()
          return
        }
        callback(passwordOk.value ? undefined : new Error('密码需 8~128 位且含大小写字母与数字'))
      },
      trigger: 'blur',
    },
  ],
  confirmPassword: [
    { required: true, message: '请确认密码', trigger: 'blur' },
    {
      validator: (_rule, value: unknown, callback) => {
        if (typeof value !== 'string' || !value) {
          callback()
          return
        }
        callback(value === form.password ? undefined : new Error('两次密码不一致'))
      },
      trigger: 'blur',
    },
  ],
}

async function onSubmit(event?: Event): Promise<void> {
  event?.preventDefault()
  if (submitting.value) {
    return
  }
  formRef.value?.validate().catch(() => {})
  // 确定性守卫：后端 400 无字段细节，前端必须完整镜像规则；失败给内联反馈。
  validationError.value = ''
  if (!usernameOk.value) {
    validationError.value = '用户名需 1~100 字'
    return
  }
  if (!emailOk.value) {
    validationError.value = '邮箱格式不正确'
    return
  }
  if (!passwordOk.value) {
    validationError.value = '密码需 8~128 位且含大小写字母与数字'
    return
  }
  if (form.confirmPassword !== form.password) {
    validationError.value = '两次密码不一致'
    return
  }
  submitting.value = true
  const genAtStart = auth.getAuthGeneration()
  try {
    await auth.register(form.username.trim(), form.email.trim(), form.password)
    if (!unmounted && auth.getAuthGeneration() === genAtStart) {
      emit('success')
    }
  } catch (e) {
    if (!unmounted && auth.getAuthGeneration() === genAtStart) {
      emit('error', e as NormalizedError)
    }
  } finally {
    if (!unmounted) {
      submitting.value = false
    }
  }
}

defineExpose({ form, onSubmit, validationError })
</script>

<template>
  <el-form ref="formRef" :model="form" :rules="rules" label-position="top" novalidate @submit.prevent="onSubmit">
    <el-form-item label="用户名" prop="username">
      <el-input v-model="form.username" maxlength="100" autocomplete="nickname" />
    </el-form-item>
    <el-form-item label="邮箱" prop="email">
      <el-input v-model="form.email" autocomplete="username" />
    </el-form-item>
    <el-form-item label="密码" prop="password">
      <el-input v-model="form.password" type="password" show-password autocomplete="new-password" />
    </el-form-item>
    <ul class="pwd-checklist">
      <li :class="{ ok: lengthOk }">
        <span aria-hidden="true">{{ lengthOk ? '✓' : '○' }}</span> 8~128 位<span class="sr-only">{{ lengthOk ? '（已满足）' : '（未满足）' }}</span>
      </li>
      <li :class="{ ok: hasLower }">
        <span aria-hidden="true">{{ hasLower ? '✓' : '○' }}</span> 含小写字母<span class="sr-only">{{ hasLower ? '（已满足）' : '（未满足）' }}</span>
      </li>
      <li :class="{ ok: hasUpper }">
        <span aria-hidden="true">{{ hasUpper ? '✓' : '○' }}</span> 含大写字母<span class="sr-only">{{ hasUpper ? '（已满足）' : '（未满足）' }}</span>
      </li>
      <li :class="{ ok: hasDigit }">
        <span aria-hidden="true">{{ hasDigit ? '✓' : '○' }}</span> 含数字<span class="sr-only">{{ hasDigit ? '（已满足）' : '（未满足）' }}</span>
      </li>
    </ul>
    <el-form-item label="确认密码" prop="confirmPassword">
      <el-input v-model="form.confirmPassword" type="password" show-password autocomplete="new-password" />
    </el-form-item>
    <el-alert
      v-if="validationError"
      type="error"
      :title="validationError"
      :closable="false"
      class="register-error"
    />
    <el-button type="primary" native-type="submit" :loading="submitting" :disabled="submitting" class="submit-btn">
      注册
    </el-button>
  </el-form>
</template>

<style scoped>
.register-error {
  margin-bottom: 12px;
}
.submit-btn {
  width: 100%;
}
.pwd-checklist {
  list-style: none;
  padding: 0;
  margin: 0 0 12px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
  color: var(--pp-muted);
}
.pwd-checklist li.ok {
  color: #1e6f30;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
</style>