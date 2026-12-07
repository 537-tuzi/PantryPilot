<script setup lang="ts">
/** 标签列表输入：trim/拒空白/去重/限长（服务端仅 trim+拒空白，客户端加去重限额）。 */
const props = withDefaults(
  defineProps<{
    modelValue: string[]
    placeholder?: string
    maxItems?: number
    itemMaxLength?: number
    disabled?: boolean
  }>(),
  { placeholder: '输入后回车添加', maxItems: 50, itemMaxLength: 50, disabled: false },
)
const emit = defineEmits<{ 'update:modelValue': [value: string[]] }>()

// 必须把 **RegExp 对象**传给 el-input-tag 的 delimiter：
// 模板里写 `:delimiter="/[,，、]/"` 传过去的是字面字符串 "/[,，、]/"，
// 而 Element Plus 内部用 `input.split(props.delimiter)`（字符串 split）→ 永远切不开。
const TAG_DELIMITER_RE = /[,，、]+/

function onChange(tags: string[]): void {
  if (!Array.isArray(tags)) {
    emit('update:modelValue', [])
    return
  }
  const cleaned: string[] = []
  for (const raw of tags) {
    if (typeof raw !== 'string') {
      continue
    }
    for (const part of raw.split(TAG_DELIMITER_RE)) {
      const s = [...part.trim()].slice(0, props.itemMaxLength).join('')
      if (s && !cleaned.includes(s)) {
        cleaned.push(s)
        if (cleaned.length >= props.maxItems) {
          emit('update:modelValue', cleaned)
          return
        }
      }
    }
  }
  emit('update:modelValue', cleaned)
}
</script>

<template>
  <el-input-tag
    :model-value="modelValue"
    :placeholder="placeholder"
    :disabled="disabled"
    :save-on-blur="true"
    :max="maxItems"
    :delimiter="TAG_DELIMITER_RE"
    @update:model-value="onChange"
  />
</template>