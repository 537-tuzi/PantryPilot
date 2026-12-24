#!/usr/bin/env bash
# 在**不碰 .env** 的前提下，把后端指向仓里的假模型端点，跑完再恢复。
#
# 为什么要有这个脚本：
# `POST /ai/*` 要测**成功路径**就需要一个模型服务，但真实厂商要钱、要有余额。
# 仓里的 `fake-llm.mjs` 是个 OpenAI 兼容的测试替身，不花钱、不联网。
#
# ⚠️ 以前的做法是**改 .env**（把 LLM_API_KEY / LLM_MODEL 清空或改写），有两个问题：
#   1. 会**覆盖掉使用者自己配好的 key** —— 验收时清空过一次，害得「明明配好了还是用不了」；
#   2. 跑完忘了恢复，.env 就一直是被改坏的状态。
#
# 现在改成用 **compose 的 override 文件**覆盖容器环境：
#   - `environment:` 段的优先级高于 `env_file:`，所以只影响这次启动的容器；
#   - **完全不动 .env**，使用者的 key 一个字节都不会变；
#   - 跑完用不带 override 的命令重建一次容器，就回到 .env 描述的状态。
#
# 用法：
#   bash frontend/tests/e2e/with-fake-llm.sh node frontend/tests/e2e/ai-core-loop.mjs
#   bash frontend/tests/e2e/with-fake-llm.sh bash -c 'curl -s -XPOST .../ai/ingredient-drafts ...'
#
# 前置：假模型端点已在跑（默认 :8899）
#   nohup node frontend/tests/e2e/fake-llm.mjs --port 8899 &
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT_DIR"

FAKE_PORT="${FAKE_LLM_PORT:-8899}"
OVERRIDE="/tmp/pp-fake-llm.override.yml"

COMPOSE=(docker compose -f deploy/docker-compose.yml)

restore() {
  echo "[with-fake-llm] 恢复：按 .env 重建后端容器"
  "${COMPOSE[@]}" up -d --force-recreate backend >/dev/null 2>&1 || true
  rm -f "$OVERRIDE"
}
trap restore EXIT INT TERM

cat > "$OVERRIDE" <<YAML
services:
  backend:
    environment:
      LLM_BASE_URL: http://172.18.0.1:${FAKE_PORT}/v1
      LLM_API_KEY: fake-local-key
      LLM_MODEL: fake-model
YAML

echo "[with-fake-llm] 用假模型端点重建后端（.env 不受影响）"
"${COMPOSE[@]}" -f "$OVERRIDE" up -d --force-recreate backend >/dev/null

# 等后端健康
for _ in $(seq 1 30); do
  if curl -fsS -o /dev/null http://127.0.0.1:8000/health 2>/dev/null; then
    break
  fi
  sleep 1
done

echo "[with-fake-llm] 执行：$*"
"$@"
status=$?

exit $status
