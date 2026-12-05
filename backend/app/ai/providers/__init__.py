"""模型供应商适配器包（C 组）。

每个适配器实现 app.ai.provider.AIProvider 协议，只负责调用模型并把输出解析成
contracts 中的 Pydantic 模型；不接触数据库、不写库存。
"""

from app.ai.providers.openai_compatible import OpenAICompatibleProvider

__all__ = ["OpenAICompatibleProvider"]
