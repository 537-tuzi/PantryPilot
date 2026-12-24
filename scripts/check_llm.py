"""LLM 配置自检：验证真实厂商模型是否可用（C 组 R-01 核验工具）。

为什么单独做一个脚本：
- `.env` 里 LLM_* 四项配错时，应用**不会拒绝启动**，而是按设计降级为 502，
  前端只显示「AI 服务暂时不可用」—— 根因（key 错/模型名错/网络不通）被埋在服务端日志里。
- 本脚本把「配好了没有、真的通不通」变成一条命令的明确输出，且**绝不打印密钥**。

用法：
    python3 scripts/check_llm.py            # 只检查配置完整性
    python3 scripts/check_llm.py --live     # 发一次最小真实请求（会消耗极少 token）
    bash scripts/dev.sh check-llm --live    # 同上，但在容器里跑（宿主机无 Python 3.11+ 时用这个）

退出码：0 = 配置完整且（--live 时）调用成功；1 = 配置缺失或调用失败。
"""

from __future__ import annotations

import argparse
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENV_FILE = ROOT / ".env"

REQUIRED = ("LLM_BASE_URL", "LLM_API_KEY", "LLM_MODEL")


def ok(msg: str) -> None:
    print(f"  \033[0;32m[OK]\033[0m   {msg}")


def warn(msg: str) -> None:
    print(f"  \033[0;33m[WARN]\033[0m {msg}")


def fail(msg: str) -> None:
    print(f"  \033[0;31m[FAIL]\033[0m {msg}")


def load_env(path: Path) -> dict[str, str]:
    """读 .env 的键值（不覆盖已存在的真实环境变量）。"""
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def key_on_next_line(path: Path) -> bool:
    """检测「LLM_API_KEY= 后面为空、key 被粘到了下一行」这种常见手误。

    编者在真实使用中踩过：编辑器里回车换行后再粘贴，导致 key 自成一行，
    配置读出来是空值，表现为 401/502，肉眼却看不出问题。
    """
    if not path.exists():
        return False
    lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
    for index, raw in enumerate(lines):
        empty_key = raw.strip().startswith("LLM_API_KEY=") and not raw.partition("=")[2].strip()
        if empty_key and index + 1 < len(lines):
            nxt = lines[index + 1].strip()
            if nxt and "=" not in nxt and " " not in nxt and len(nxt) > 20:
                return True
    return False


def masked(secret: str) -> str:
    """只暴露长度与首尾，用于确认'填的是哪一个 key'而不泄露它。"""
    if not secret:
        return "(空)"
    if len(secret) <= 8:
        return "*" * len(secret)
    return f"{secret[:4]}…{secret[-4:]}（长度 {len(secret)}）"


def main() -> int:
    parser = argparse.ArgumentParser(description="LLM 配置自检")
    parser.add_argument("--live", action="store_true", help="发一次最小真实请求验证连通")
    args = parser.parse_args()

    print(f"读取配置：{ENV_FILE}")
    env = load_env(ENV_FILE)
    # **真实环境变量优先**于 .env 文件 —— 这样在容器里跑（.env 没挂载进去，
    # 但 compose 用 env_file 注入了 LLM_*）也能读到正确的值。
    for key in (*REQUIRED, "LLM_TIMEOUT_SECONDS", "LLM_MAX_COMPLETION_TOKENS",
                "LLM_REASONING_EFFORT", "LLM_THINKING_TYPE"):
        value = os.environ.get(key, "").strip()
        if value:
            env[key] = value

    base_url = env.get("LLM_BASE_URL", "")
    api_key = env.get("LLM_API_KEY", "")
    model = env.get("LLM_MODEL", "")
    timeout = env.get("LLM_TIMEOUT_SECONDS", "60")

    print("模型 API 配置：")
    print(f"  LLM_BASE_URL        = {base_url or '(空)'}")
    print(f"  LLM_API_KEY         = {masked(api_key)}")
    print(f"  LLM_MODEL           = {model or '(空)'}")
    print(f"  LLM_TIMEOUT_SECONDS = {timeout}")

    missing = [name for name in REQUIRED if not env.get(name, "").strip()]
    if missing:
        fail(f"缺少配置：{', '.join(missing)}")
        if key_on_next_line(ENV_FILE):
            print(
                "  → 检测到 LLM_API_KEY= 后面为空、key 被粘贴到了**下一行**。"
                "请把 key 移到等号同一行（中间不留空格、不加引号），保存后重跑。"
            )
        print(
            "  → 按设计这是**正常降级**：应用不拒绝启动，AI 端点返回 502，"
            "前端显示「AI 服务暂时不可用」，库存/临期功能不受影响。\n"
            "  → 要接入真实模型：在 .env 补齐上面三项，重启后端容器。"
            "key 只写在 .env（已被 .gitignore 忽略），禁止提交、禁止发群。"
        )
        return 1
    ok("三项必填配置齐全")

    if not args.live:
        print("\n未加 --live，跳过真实调用。要验证连通：bash scripts/dev.sh check-llm --live")
        return 0

    # 延迟导入：只在需要真实调用时才加载后端依赖
    sys.path.insert(0, str(ROOT / "backend"))
    from app.ai.providers import OpenAICompatibleProvider

    print("\n发起一次最小真实请求（解析「买了两个鸡蛋」，约几十 token）…")
    provider = OpenAICompatibleProvider(
        base_url=base_url,
        api_key=api_key,
        model=model,
        timeout_seconds=float(timeout or 60),
        # 思考调优三项与主链同一套构造参数：探针行为必须代表应用真实行为
        max_completion_tokens=int(env.get("LLM_MAX_COMPLETION_TOKENS") or 16384),
        thinking_type=env.get("LLM_THINKING_TYPE") or "",
        reasoning_effort=env.get("LLM_REASONING_EFFORT") or "",
    )
    started = time.perf_counter()
    try:
        drafts = provider.parse_ingredient_drafts("买了两个鸡蛋")
    except Exception as exc:
        elapsed = time.perf_counter() - started
        fail(f"调用失败（{elapsed:.2f}s）：{type(exc).__name__}: {exc}")
        print(
            "  常见根因：401=key 无效/已被删除/额度耗尽；404=模型名或 base_url 不对；"
            "超时=网络或代理；422/解析错误=模型不支持结构化输出。\n"
            "  若你刚在控制台「删除并重建」了 key，请注意 .env 里可能还是**旧 key**："
            "把新 key 覆盖到 LLM_API_KEY= 同一行后重跑。"
        )
        return 1

    elapsed = time.perf_counter() - started
    print(f"  {elapsed:.2f}s 返回 {len(drafts)} 条草稿")
    for draft in drafts:
        print(f"    - {draft.name} {draft.quantity or ''} {draft.unit or ''}".rstrip())
    ok("真实模型连通且输出通过 Pydantic 契约校验")
    print("\n结论：真实模型可用，R-01「厂商可用性核验」可标记为通过。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
