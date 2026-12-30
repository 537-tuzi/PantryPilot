# PantryPilot（食刻管家）

> 面向独居青年与小家庭的 Web 食材管理与智能膳食规划应用。以家庭食材库存为**事实数据**，以 AI 的自然语言理解与膳食方案生成为**辅助能力**，帮助用户追踪库存在库数量、关注临期与过期风险、规划每日餐食并减少重复采购与浪费。

[![CI](https://github.com/537-tuzi/PantryPilot/actions/workflows/ci.yml/badge.svg)](https://github.com/537-tuzi/PantryPilot/actions/workflows/ci.yml)
![Frontend](https://img.shields.io/badge/Frontend-Vue%203.5%20%2B%20TS%205.6%20%2B%20Element%20Plus-42b883)
![Backend](https://img.shields.io/badge/Backend-FastAPI%20%2B%20SQLAlchemy%202%20%2B%20PostgreSQL%2016-009688)
![AI](https://img.shields.io/badge/AI-OpenAI--Compatible%20Adapter-6366f1)

基线版本：`1.1.0`（含 `CHANGELOG` `1.2.1` 及后续全闭环演进） ｜ 团队：6 人（A / B / C 三组；代码研发 4 人：庞斯豪、丁雨龙、邹双声、吕志远）

---

## 目录

- [项目定位与核心原则](#项目定位与核心原则)
- [功能范围与工程亮点](#功能范围与工程亮点)
- [系统架构与技术栈](#系统架构与技术栈)
- [前端页面清单](#前端页面清单)
- [后端 API 与数据模型](#后端-api-与数据模型)
- [AI 安全护栏与模型接入](#ai-安全护栏与模型接入)
- [快速开始与环境变量](#快速开始与环境变量)
- [日常运维命令](#日常运维命令)
- [测试体系与 CI 质量门禁](#测试体系与-ci-质量门禁)
- [目录结构与文档索引](#目录结构与文档索引)
- [分支协作规范](#分支协作规范)
- [开源许可与第三方依赖](#开源许可与第三方依赖)
- [已知限制](#已知限制)
- [当前交付状态](#当前交付状态)

---

## 项目定位与核心原则

一句话概括：**AI 只给建议，事实和库存变更由确定性程序与用户确认来完成。**

1. **数据库为唯一事实源**：库存数量、到期日期、临期状态、扣减流水均来自确定性的 PostgreSQL 事务，不由大模型直接生成或修改。
2. **先校验后确认，绝不自动写库**：AI 解析的录入草稿与生成的膳食方案必须依次经过 Pydantic Schema 校验、业务与过敏原/忌口校验，并经用户在页面显式确认后才提交写库。
3. **无模型时优雅降级**：未配置模型密钥或上游限流/超时/输出不合规时，系统稳定运行；登录、库存 CRUD、临期追踪、采购清单及手动计划确认全部不受影响。
4. **全链路可审计与可追溯**：每次库存变动写入追加式（append-only）`inventory_transactions` 流水表；每次 AI 调用写入 `ai_invocations` 审计表，并配合全链路 `X-Request-ID` 与脱敏日志。

---

## 功能范围与工程亮点

| 级别 | 功能内容 |
|---|---|
| **Must** | 邮箱注册/登录/退出（Argon2id + HS256 JWT）、跨实体严格用户数据隔离、个人饮食偏好与默认配置、库存批次 CRUD 与软归档、基于应用时区的读取期临期/过期计算、首页概览、AI 自然语言录入（草稿确认与失败降级）、AI 膳食规划（校验与草稿幂等）、计划确认事务扣减（`Idempotency-Key` + 行锁 + 乐观锁）、AI 故障降级与总开关控制 |
| **Should** | 采购清单：分页/状态筛选（待购 / 已购 / 已取消）、单向状态机流转、幂等软取消、`?hard=true` 永久删除已取消条目、从已确认膳食计划按缺口聚合幂等导入 |
| **Could** | 菜谱收藏（预留模型结构，视迭代节奏排期） |
| **本期不做** | 图片识别 / OCR / 小票 / 条码扫描、家庭多人共享与复杂 RBAC、小程序与原生 App、电商实时价格与下单支付、医疗营养诊断、微服务 / K8s / 多智能体 / 模型微调 |

### 核心工程亮点

- **事务安全与并发控制**：库存变更统一在 `app/services/` 单事务边界提交，强制要求 `expected_version` 乐观锁（`409 STATE_CONFLICT` 后前端展示字段级差异并支持一键采用服务端最新值）；计划确认扣减强制 `Idempotency-Key` + `meal_plan_confirmations` 快照重放 + 按 `inventory_item_id` 升序 `SELECT ... FOR UPDATE` 防死锁。
- **高精度与统一时区**：全链路数量采用 `NUMERIC(12,3)` / 预算 `NUMERIC(10,2)` 字符串传输，前端以千分位整数（`milliunits`）/ 整数分运算，杜绝 `parseFloat` 精度往返；遵循 [ADR-0001](docs/adr/0001-app-timezone.md)，以可配置的 `APP_TIMEZONE` / `VITE_APP_TIMEZONE`（默认 `Asia/Shanghai`）按纯日历日在读取期推导临期状态，不落库陈旧状态。
- **三道过敏原与忌口防线**：后端 `AIService` 在规划落库与录入建草稿两个路径上都执行 NFKC 精确匹配硬拦截（命中返回 `400 VALIDATION_ERROR` 与 `details.conflicts`）；前端详情页追加子串二次扫描兜底与「已逐项核对成分」强制勾选确认。
- **规划会话持久化与跨标签防护**：`usePlannerSessionStore` 按当前登录账号（基于 JWT `sub` / `user.id`）在 `sessionStorage` 中隔离持久化规划表单草稿与最近 10 条膳食计划，支持侧边栏切换与刷新恢复，在途请求通过 `sessionEpoch` 隔离防串号，登出 / 401 / 换号自动清理。

---

## 系统架构与技术栈

```mermaid
flowchart TB
    Browser["浏览器 / Vue 3 SPA (UI-01 ~ UI-10)"]
    Nginx["Nginx 1.27 反向代理 (:80)"]
    FastAPI["FastAPI 后端 (/api/v1 & /health)"]
    Services["Services 用例与单一事务边界"]
    Domain["Domain 纯业务规则 & User-Scoped Repositories"]
    PG["PostgreSQL 16 (13 张业务表 + 审计流水)"]
    AI["隔离 AI 层 app/ai (Prompts / Validator / Parser / Audit)"]
    LLM["OpenAI 兼容模型 API 或 e2e/fake-llm.mjs"]

    Browser -->|"静态资源 & /api/* Proxy"| Nginx
    Nginx -->|"HTTP + X-Request-ID"| FastAPI
    FastAPI -->|"Bearer JWT 鉴权"| Services
    Services --> Domain
    Domain -->|"SQLAlchemy 2 + 行锁/乐观锁"| PG
    Services -->|"不传 DB Session"| AI
    AI -->|"httpx / json_object"| LLM
    AI -.->|"失败开放写入 ai_invocations"| PG
```

| 层面 | 核心技术与版本 | 关键工程约束 |
|---|---|---|
| **前端框架** | Vue `^3.5.0`、TypeScript `~5.6.0`（`strict`）、Vite `^5.4.0`（Node `20`） | 仅 `<script setup lang="ts">`，请求集中封装在 `frontend/src/api/` |
| **前端状态与组件** | Pinia `^2.2.0`、Vue Router `^4.4.0`、Element Plus `^2.10.0`、Axios `^1.7.0` | 显式按需注册 25 个 Element Plus 插件（含 4 个服务类），全页面统一四态（加载/空/错/401） |
| **后端框架** | Python `>=3.11`（`python:3.11-slim`）、FastAPI `>=0.115,<1.0`、Uvicorn、Pydantic v2 | `AppError` 统一错误信封 `{code, message, request_id, details?}`，不向客户端回显敏感字段 |
| **数据存储与安全** | PostgreSQL `16-alpine`、SQLAlchemy `>=2.0`、Alembic `>=1.13`、`psycopg[binary]`、`pyjwt`、`argon2-cffi`、`slowapi` | 不使用 SQLite；登录/注册按 IP 限流（10/5 每分钟，429 `RATE_LIMITED`）；提供 `pantrypilot_app` 最小权限脚本，限制流水与 AI 审计表仅允许 `SELECT, INSERT` |
| **AI 接入与适配** | `httpx >=0.27` + 自研 `OpenAICompatibleProvider` | 通过工厂与契约完全隔离，支持真实厂商及零成本本地替身；内置熔断器与响应 token 用量采集（回填审计表） |
| **部署与代理** | Docker Compose v2、Nginx `1.27-alpine` | Nginx 使用 Docker DNS `127.0.0.11` 动态解析后端，`proxy_read_timeout 120s` |

---

## 前端页面清单

除 `/login` 外均包裹在 [AppLayout.vue](frontend/src/layouts/AppLayout.vue) 中，支持桌面侧栏与移动端（`<=760px` / `<=420px`）自适应导航（UI-01 ~ UI-10 与 404 兜底）：

| 页面 ID | 路由路径 | 视图模块 | 核心功能说明 |
|---|---|---|---|
| **UI-01** | `/login` | `LoginView.vue` | 登录（邮箱 + 密码）/ 注册（用户名 + 邮箱 + 密码）双标签页；统一防枚举提示；切页自动作废在途请求；`sanitizeRedirect` 净化回跳地址。 |
| **UI-02** | `/` | `HomeView.vue` | 展示在库数（「不含已用完的食材」）、临期数、过期数与服务端 `statistics_date`；最多渲染 6 条临期提醒卡片与快捷入口。 |
| **UI-03** | `/inventory` | `InventoryView.vue` | 四态管理、URL 同步筛选与分页（名称 300ms 防抖、食材库分类筛选、状态、显示已删除）、存储位置列、移动端双列卡片折叠、耗尽/软归档二次确认。 |
| **UI-04** | `/inventory/new`<br>`/inventory/:id/edit` | `IngredientFormView.vue` | 新增/编辑批次；编辑锁定不可改单位；到期早于购买日二次确认；按值 diff 发送 `PATCH`；409 乐观锁冲突字段对比与一键采用服务端值。 |
| **UI-05** | `/ai-entry` | `AiEntryView.vue` | 云端隐私提示与 AI 开关守卫；自然语言解析生成可编辑「待确认」草稿卡（`uncertainties` 与空到期日警示）；批量入库失败支持「仅重试失败项」。 |
| **UI-06** | `/expiry` | `ExpiryView.vue` | 消费 `/inventory/expiring` 裸数组（已过期置顶 + 临期）；跨零点切回自动刷新；`MAX_RENDER=100` 渲染上限保护；支持弹窗耗尽与空态引导。 |
| **UI-07** | `/planner` | `PlannerView.vue` | 加载个人偏好并按规划上限（12 人 / 600 分钟）自动钳位；按账号隔离保存未提交表单草稿与最近 10 条计划；带 `Idempotency-Key` 发起规划与冲突降级提示。 |
| **UI-08** | `/plans/:id` | `PlanResultView.vue` | 并发实时校验各食材关联库存批次；支持调整实际用量、前端过敏原二次勾选确认、富文本核对框与 `Idempotency-Key` 事务扣减；支持缺口一键导入采购清单及「新建膳食规划」。 |
| **UI-09** | `/shopping` | `ShoppingView.vue` | 采购清单新增、状态筛选与分页；单向流转（待购 → 已购、软取消）；已取消条目支持 `?hard=true` 永久清除。 |
| **UI-10** | `/preferences` | `PreferencesView.vue` | 设备级 AI 总开关；404 首设态兼容；饮食偏好/过敏原/忌口标签（支持多分隔符粘贴切分）；清空过敏原二次确认；整表 6 字段防丢置 `PUT` 提交。 |
| **404** | `/:pathMatch(.*)*` | `NotFoundView.vue` | 兜底页面与返回首页引导。 |

---

## 后端 API 与数据模型

### API 清单概览（共 24 个操作）

所有业务接口位于 `/api/v1` 前缀下（4 个公开端点 + 20 个 Bearer JWT 鉴权端点），每个响应均包含 `X-Request-ID` 响应头，异常统一返回 `AppError` 结构。

| 模块 | 方法与路径 | 鉴权 | 核心机制与说明 |
|---|---|---|---|
| **健康与认证** | `GET /health`、`GET /api/v1/health`<br>`POST /api/v1/auth/register`、`POST /api/v1/auth/login` | 公开 | 存活探针与版本信息；注册（`201`，强密码策略 + Argon2id）；登录含常量时间虚拟哈希防计时侧信道。 |
| **用户与偏好** | `GET /api/v1/users/me`<br>`GET / PUT /api/v1/users/me/preferences` | Bearer | 返回当前安全用户信息；偏好支持 `404` 首设态识别与整表替换保存（过敏原、忌口、偏好、默认人数/预算/时长）。 |
| **库存与临期** | `GET / POST /api/v1/inventory`<br>`GET /api/v1/inventory/expiring`、`GET /api/v1/inventory/categories`<br>`GET / PATCH / DELETE /api/v1/inventory/{item_id}` | Bearer | 新增自动关联标准食材库；`PATCH` 强制校验 `expected_version` 与 `reason` 增减方向并原子追加流水；`DELETE` 为幂等软归档；`expiring` 返回 3 日内临期及已过期在库批次。 |
| **AI 辅助草稿** | `POST /api/v1/ai/ingredient-drafts`<br>`POST /api/v1/ai/meal-plans` | Bearer | 自然语言提取食材草稿（不写库）；膳食规划草稿（`201`，支持可选 UUID `Idempotency-Key` + `pg_advisory_xact_lock` 防重复创建），同步写 `ai_invocations`。 |
| **膳食计划与确认** | `GET /api/v1/meal-plans/{plan_id}`<br>`POST /api/v1/meal-plans/{plan_id}/confirm` | Bearer | 获取计划、菜谱快照与用料分配；确认扣减强制 `Idempotency-Key`（SHA-256 载荷摘要精确重放 / 冲突报 `409`），单事务加锁扣减批次库存并写入 `meal_plan_deduction` 流水。 |
| **采购清单** | `GET / POST /api/v1/shopping-items`<br>`POST /api/v1/shopping-items/import-from-meal-plan`<br>`PATCH / DELETE /api/v1/shopping-items/{item_id}` | Bearer | 从已确认计划按缺口幂等聚合导入；状态机流转校验；`DELETE` 幂等软取消，`?hard=true` 允许永久删除已取消项。 |
| **首页概览** | `GET /api/v1/dashboard/summary` | Bearer | 按 `APP_TIMEZONE` 返回 `statistics_date` 与有效批次计数（在库含 `qty > 0` / 临期 / 过期）。 |

### 数据库表结构与迁移（PostgreSQL 16）

数据库由 **13 张业务表**（加上 `alembic_version` 共 14 张）组成，单一线性迁移链头版本为 `20261212_0003`：

- **用户与偏好**：`users`、`user_preferences`
- **食材与流水审计**：`ingredient_catalog`（含规范化名称唯一索引）、`inventory_items`（`version` 乐观锁 + `archived_at` 软删除）、`inventory_transactions`（追加式库存变动流水账）
- **菜谱与膳食规划**：`recipes`（支持公共与用户私有）、`recipe_ingredients`、`meal_plans`、`meal_plan_items`、`meal_plan_ingredients`、`meal_plan_confirmations`（`UNIQUE(user_id, idempotency_key)` 幂等结果快照）
- **采购与 AI 审计**：`shopping_items`、`ai_invocations`（追加式记录 provider、模型版本、Prompt 名称/版本/校验和、结构化输出模式、token 统计与耗时）
- **最小权限模板**：[scripts/provision-app-role.sql](scripts/provision-app-role.sql) 创建非特权运行账号 `pantrypilot_app`，强制撤销对 `inventory_transactions` 与 `ai_invocations` 的 `UPDATE` / `DELETE` / `TRUNCATE` 权限。

---

## AI 安全护栏与模型接入

### 六层安全与可控机制

1. **架构物理隔离**：`backend/app/ai/` 独立于数据库层与路由层，通过 AST 静态测试（`backend/tests/ai/test_layering.py`）禁止其直接导入 `models` / `repositories` / `services`。
2. **版本化 Prompt 与注入防御**：锁定 `ingredient_draft.v1` 与 `meal_plan.v1`（附 16 位 SHA-256 内容校验和），用户输入包裹在 `<<<USER_DATA>>>` 及每次请求随机生成的 `<data id="...">` 边界内，并对不可见字符、双向控制符执行 NFKC 清洗（`context.sanitize_text` 已接入录入文本与规划备注的出站路径）与上下文长度限制（最多 40 条库存、8000 字符、500 字备注）。
3. **结构化兼容与严格校验**：优先尝试 `response_format={"type": "json_object"}`，遇到不支持的厂商自动降级为 `prompt_embedded` 模式重解析（降档前校验参数仍在请求体内，杜绝冗余重试）；严格拒绝 `NaN`/`Infinity`、非法数值及 `expiry_date < purchase_date`（`422 AI_OUTPUT_INVALID`）。
4. **三道过敏原与忌口防线**：① 服务端**规划端**硬拦截拒绝生成含过敏原/忌口的菜品与用料（`400` + `details.conflicts`）；② 服务端**录入端**同步拦截（`validate_drafts`，命中不建草稿，附带单位归一与过期提醒）；③ 前端结果页子串二次扫描兜底与「已逐项核对成分」强制勾选确认。
5. **只出草稿与失败开放审计**：`ai_invocations` 仅存储请求 SHA-256 摘要（不存原始隐私文本与密钥），**真实记录 token 用量**（`input_tokens`/`output_tokens`/`usage_present`）且审计失败不影响主流程；三项模型变量任意缺失即自动退回 502 降级模式。
6. **上游故障熔断**：同一（端点, 模型）连续 5 次不可用类失败（网络/超时/5xx/429）后熔断打开，后续请求快速失败返回 502（不再白耗等待与 token），30 秒后半开放放行单个探测请求；鉴权/额度类 4xx 不计入熔断。

### 方式一：接入真实 OpenAI 兼容模型（可选）

> **谁需要做这一步？** 部署/运营这个实例的**运营者**。终端用户**不需要任何密钥** ——
> 模型服务商的 key 存在服务端，实例里所有用户共用同一个模型服务；用户只在自己的
> 「个人偏好」里设置**过敏原/忌口**（这决定 AI 会不会避开他不能吃的东西）。
>
> **三步走**（`bash scripts/bootstrap.sh` 会**直接问你**并就地写入 + 自检，也可以手动做）：
>
> ```bash
> # ① 填 .env 的三项（示例见 .env.example；密钥只在服务端，严禁提交、严禁写进前端 VITE_ 变量）
> #    LLM_BASE_URL=https://api.minimax.cn/v1
> #    LLM_API_KEY=你的服务端密钥
> #    LLM_MODEL=MiniMax-M3.1-Flash
> # ② 改完 .env 要让后端重新读环境变量（env_file 与变量替换都在**创建容器**时读取）：
> docker compose -f deploy/docker-compose.yml --env-file .env up -d --force-recreate backend
> # ③ 自检（配置完整度 + 可选的连通验证；**绝不打印完整密钥**）—— 放在重建之后，
> #    容器内探针读到的才是新配置
> bash scripts/dev.sh check-llm          # 只查配置完整性
> bash scripts/dev.sh check-llm --live   # 发一次最小真实请求（消耗极少 token）
> ```
>
> 三项缺任意一项 → AI 端点按设计返回 **502 `AI_NOT_CONFIGURED`**，网页会明确提示
> 「本实例尚未配置 AI 模型服务，请管理员在 `.env` 设置 …」，
> **库存 / 临期 / 采购 / 手动计划确认全部照常工作**。
>
> **可调项**（都有默认值，见 [.env.example](.env.example) 的注释）：
>
> | 变量 | 默认 | 说明 |
> |---|---|---|
> | `LLM_TIMEOUT_SECONDS` | 60 | 单次调用超时。思考型模型实测要 13.7~76.7 秒，**必须小于**前端客户端超时（75 秒） |
> | `LLM_MAX_COMPLETION_TOKENS` | 16384 | 显式下发的 token 上限。厂商默认值偏小时「思考 + JSON」会被截断 |
> | `LLM_REASONING_EFFORT` | 空（用厂商默认） | 思考强度。实测 MiniMax M3.1-Flash：默认自适应单次 46.4 秒，`low` 只要 5~6 秒 |
> | `LLM_THINKING_TYPE` | 空（不发该参数） | 思考模式。厂商不接受时会自动降级去掉该参数重试 |

### 方式二：零成本离线 AI E2E 验证（测试替身）

不配置外部模型即可使用仓内自带的 OpenAI 兼容测试替身验证全部 AI 正常与故障降级路径：

```bash
# 启动测试替身（默认 :8899，支持 --mode ok|rate_limited|timeout|invalid_json|invalid_schema|server_error）
node frontend/tests/e2e/fake-llm.mjs --port 8899 --mode ok
```

具体操作见 [手工联调与 AI 成功路径清单](docs/specs/sprint1-manual-integration-checklist.md)。

---

## 快速开始与环境变量

### 环境要求

- **Docker 与 Docker Compose v2**（后端唯一受支持的运行环境；镜像内置 Python 3.11+、PostgreSQL 16 与 Nginx 1.27，宿主机无需安装 Python 3.11）。
- **Node.js 20+**（可选，仅在本地运行前端 Vite 热更新开发服务器或直接运行前端单测时使用）。

### 一键启动

```bash
# 1. 如宿主机尚未安装 Docker（Ubuntu 环境）
sudo bash scripts/install_docker.sh && newgrp docker

# 2. 初始化：生成 .env（自动填充强随机 SECRET_KEY）、构建镜像、启动服务并初始化开发/测试双库
bash scripts/bootstrap.sh

# 3. 环境全项自检（期望 FAIL 为 0）
bash scripts/check_env.sh

# 4. 灌入开发演示数据（6 条分类与库存批次，含临期/过期样例）
bash scripts/dev.sh seed
```

启动后访问入口：

- **完整 Web 应用（Nginx 统一入口）**：<http://localhost/>
- **后端 Swagger 接口文档 / OpenAPI**：<http://localhost/docs> 、<http://localhost/openapi.json>（或直连后端 `http://localhost:8000`）
- **演示登录账号**（由 `scripts/seed.py` 写入）：`demo@example.com` / `demo12345`（仅用于 `/login` 演示登录；该演示密码未包含大写字母与高复杂度字符，设计上不允许直接用于 `/register` 注册新账号）

### 前端热更新开发（可选）

```bash
cd frontend
npm ci
npm run dev    # 访问 http://localhost:5200，/api 自动代理至 http://localhost:8000
```

### 关键环境变量（位于仓库根目录 `.env`）

| 变量名 | 默认值 / 示例 | 作用与注意事项 |
|---|---|---|
| `SECRET_KEY` | 强随机字符串（如 `openssl rand -hex 32`） | JWT 签名密钥；留空或保留 `.env.example` 占位符时后端拒绝启动。 |
| `APP_TIMEZONE` | `Asia/Shanghai` | 服务端计算「今天」与临期/过期状态的权威时区。 |
| `VITE_APP_TIMEZONE` | `Asia/Shanghai` | 前端计算「剩余天数」的时区（Docker 构建期通过 build arg 注入），必须与 `APP_TIMEZONE` 一致。 |
| `DATABASE_URL` | `postgresql+psycopg://pantry:pantry@localhost:5432/pantrypilot` | 宿主机连接地址；Compose 容器内自动覆写为 `@db:5432`。 |
| `TEST_DATABASE_URL` | `.../pantrypilot_test` | Pytest 专用库（测试夹具硬校验库名必须为 `pantrypilot_test`）。 |
| `TEST_MAINTENANCE_DATABASE_URL` | 留空 | 可选，配置 `pantrypilot_test_maintenance` 后开启 2 个多连接真实行锁/乐观锁并发测试（见 [测试库配置说明](docs/test-database-setup.md)）。 |
| `TEST_APP_DATABASE_URL` | 留空 | 可选，配置 `pantrypilot_app` 后运行表级最小权限回归测试。 |
| `CORS_ORIGINS` | `http://localhost:5200,http://localhost` | 允许跨域的浏览器源列表（逗号分隔）。 |
| `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` | 留空 | 仅服务端读取，绝不进前端产物；缺任意一项时 AI 端点按设计返回 `502 AI_NOT_CONFIGURED`，网页会明确提示管理员去 `.env` 配置（见「接入真实 OpenAI 兼容模型」）。 |
| `VITE_API_BASE` | `/api/v1` | 前端 API 基础路径（公开构建变量）。 |

> 注意：不要绕过 `scripts/dev.sh` 直接在项目根目录运行 `docker compose -f deploy/docker-compose.yml ...` 而不带 `--env-file .env`，否则 Compose 会因项目目录在 `deploy/` 而读不到根目录 `.env` 中的端口与数据库变量。

---

## 日常运维命令

统一容器运维入口位于 [scripts/dev.sh](scripts/dev.sh)：

| 命令 | 用途 |
|---|---|
| `bash scripts/dev.sh up` | 构建并后台启动 `db` / `backend` / `frontend`，等待数据库就绪并自动执行 `alembic upgrade head` |
| `bash scripts/dev.sh down [--volumes]` | 停止并移除容器（加 `--volumes` 会连同数据卷一并销毁） |
| `bash scripts/dev.sh restart` | 重启全部服务容器 |
| `bash scripts/dev.sh ps` | 查看当前服务容器运行与健康状态 |
| `bash scripts/dev.sh logs [service]` | 跟踪全部或指定服务（`db`/`backend`/`frontend`）日志 |
| `bash scripts/dev.sh migrate` | 对开发库 `pantrypilot` 执行 `alembic upgrade head` |
| `bash scripts/dev.sh test-db` | 创建/迁移测试库 `pantrypilot_test`（若已配置维护账号则一并授权） |
| `bash scripts/dev.sh test` | 准备测试库并在 `backend-test` 容器内执行全量 `pytest` |
| `bash scripts/dev.sh seed` | 向开发库幂等写入演示分类、账号与 6 条典型食材批次（禁止在生产环境运行） |
| `bash scripts/dev.sh backup` | 将开发库 `pg_dump` 原子导出至 `backups/pantrypilot-YYYYmmdd-HHMMSS.sql` |
| `bash scripts/dev.sh restore <file>` | 校验 SQL 备份并确认后清空重建 `public` 模式执行恢复 |
| `bash scripts/dev.sh check [--fast]` | 运行全栈环境自检脚本（`--fast` 跳过前端单测耗时段） |
| `bash scripts/dev.sh shell` | 进入运行中的 `backend` 容器交互终端 |
| `bash scripts/dev.sh openapi` | 打印 OpenAPI、Swagger 与健康检查访问地址 |

---

## 测试体系与 CI 质量门禁

### 后端校验与测试

- **代码规模**：`backend/tests/` 包含 **32 个测试文件 / 276 个收集项**（264 passed / 12 skipped）及 6 份 L2 AI 评测 JSON 用例。
- **常用命令**：

```bash
# 容器内全量后端测试（自动映射测试库与维护账号）
bash scripts/dev.sh test

# 仅跑单个测试文件或单条用例（容器挂载源码，改完即测无需重建镜像）
docker compose -f deploy/docker-compose.yml --profile test run --rm -T \
  backend-test python -m pytest tests/api/test_meal_plan_confirm.py -o addopts=

# 代码风格、静态类型与迁移校验（与 CI 一致）
cd backend
ruff check app tests
ruff format --check app tests
mypy app
```

> 说明：未配置 `TEST_MAINTENANCE_DATABASE_URL`、`TEST_APP_DATABASE_URL` 时，对应 2 条真实跨连接并发用例与 3 条应用最小权限参数化用例会自动跳过（`264 passed, 12 skipped` 为未配可选测试角色且部分 L2 护栏用例占位时的标准实测基线）。

### 前端校验与测试

```bash
cd frontend
npm run lint        # ESLint 9 (Vue + TS) 静态检查
npm run typecheck   # vue-tsc --noEmit 严格类型检查
npm run test        # Vitest 单元测试（49 个测试文件 / 504 条用例，全 mock service 层）
npm run build       # 类型校验 + Vite 生产打包
```

### 浏览器端到端（E2E）与响应式检查脚本

位于 `frontend/tests/`（零额外浏览器框架依赖，使用 Node 原生 `fetch` + W3C WebDriver 驱动 Firefox / `geckodriver`）：

- `frontend/tests/e2e/core-loop.mjs`：确定性核心业务 16 步全闭环走查（注册登录、库存、深链筛选、耗尽与归档差异、临期、AI 降级与关闭、采购清单、退出）。
- `frontend/tests/e2e/ai-core-loop.mjs` + `frontend/tests/e2e/fake-llm.mjs`：AI 录入与膳食规划端到端闭环（45 条断言）。
- `frontend/tests/e2e/first-run-empty-states.mjs`：新账号逐页空态与首次引导核验。
- `frontend/tests/e2e/capture-demo-scenes.mjs`：演示脚本 15 分镜校验与截图抓取。
- `frontend/tests/responsive/check-responsive.mjs`：`375` / `768` / `1280` 三档视口下全页面（10 页）横向溢出自动扫描。

### GitHub Actions CI

配置位于 [.github/workflows/ci.yml](.github/workflows/ci.yml)，在 `push`（`main` 与 `dev/**`）及 `pull_request`（目标 `main`）自动触发并按引用去重：
- **后端检查**：拉起 `postgres:16-alpine`，执行 `alembic upgrade head` → `ruff check` → `ruff format --check` → `pytest`。
- **前端检查**：执行 `npm ci` → `npm run lint` → `npm run typecheck` → `npm run test` → `npm run build`。

---

## 目录结构与文档索引

```text
PantryPilot/
├── backend/                   FastAPI 后端（api / ai / core / db / domain / models / repositories / schemas / services / alembic / tests）
├── frontend/                  Vue 3 前端（api / app / components / composables / layouts / plugins / router / stores / styles / types / utils / views / tests）
├── deploy/                    docker-compose.yml、nginx.conf
├── scripts/                   bootstrap、dev.sh、check_env、check_llm、seed、backup/restore、SQL 角色授权模板
├── docs/                      ADR（0001~0002）、规格/联调文档、AI 调研、审查与测试报告、测试库配置说明
├── 文档/                      01~09 工程基线文档（立项、需求、原型、设计、DB/API、AI、测试、部署、验收）
├── 产品原型/                  低保真可点击 HTML 原型（index.html）
├── 架构图/                    draw.io 多页架构与流程图
├── .github/workflows/         CI 流水线配置（ci.yml）
├── .env.example               环境变量模板（真实 .env 在根路径且被 .gitignore 忽略）
├── 10_工程管理台账.xlsx       执行期唯一台账（人员与 RACI / Backlog / Sprint / RTM / 风险 / 缺陷 / ADR / 测试用例）
├── CHANGELOG.md               版本演进记录
├── CLAUDE.md                  架构原则、契约细则与已知踩坑备忘
├── CONTRIBUTING.md            开发者参与快速入口
├── 开发规范.md                分支模型、目录归属、代码规范、提交流程与 DoD 清单
└── 团队上手步骤.txt           新成员环境拉起指北
```

### 工程文档索引

#### 规范、台账与变更
| 文档 | 用途 |
|---|---|
| [开发规范.md](开发规范.md) | 分支规范、目录归属表、代码约束、Conventional Commits 与 DoD 清单 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 开发者快速环境准备、运行测试、提交 PR 与避坑指南 |
| [团队上手步骤.txt](团队上手步骤.txt) | 团队新成员环境搭建顺序操作说明 |
| [CHANGELOG.md](CHANGELOG.md) | 各版本（`1.1.1`、`1.1.2`、`1.2.0`、`1.2.1` 及 `Unreleased`）变更明细 |
| [10_工程管理台账.xlsx](10_工程管理台账.xlsx) | 人员与 RACI、Backlog、Sprint、需求追踪（RTM）、风险、缺陷、ADR 与测试用例台账 |
| [CLAUDE.md](CLAUDE.md) | 系统分层架构真相、后端/前端契约细则与防错备忘录 |

#### 架构决策、规格调研与测试评审（`docs/`）
| 文档 | 用途 |
|---|---|
| [docs/adr/0001-app-timezone.md](docs/adr/0001-app-timezone.md) | ADR-0001：统一应用时区与临期状态读取期推导 |
| [docs/adr/0002-meal-plan-confirmation.md](docs/adr/0002-meal-plan-confirmation.md) | ADR-0002：膳食计划确认扣减幂等与行级锁事务方案 |
| [docs/test-database-setup.md](docs/test-database-setup.md) | 测试数据库 `pantrypilot_test` 与并发维护账号配置指南 |
| [docs/specs/2026-11-24-frontend-development-design.md](docs/specs/2026-11-24-frontend-development-design.md) | 前端详细开发设计与组件划分规格 |
| [docs/specs/sprint1-manual-integration-checklist.md](docs/specs/sprint1-manual-integration-checklist.md) | 手工联调验收清单、AI 成功路径（`fake-llm`）与降级验收步骤 |
| [docs/specs/2026-12-03-演示脚本.md](docs/specs/2026-12-03-演示脚本.md) | 15 分镜核心与 AI 闭环系统演示脚本 |
| [docs/plans/2026-11-24-sprint1-frontend.md](docs/plans/2026-11-24-sprint1-frontend.md) | Sprint 1 前端实现计划 |
| [docs/research/2026-11-21-AI层落地设计调研.md](docs/research/2026-11-21-AI层落地设计调研.md) | AI Provider 抽象、注入防护与评测方案调研 |
| [docs/research/2026-11-21-竞品与最佳实践调研.md](docs/research/2026-11-21-竞品与最佳实践调研.md) | 同类食材管理应用竞品与工程实践调研 |
| [docs/reviews/2026-12-11-C组测试报告与发布检查.md](docs/reviews/2026-12-11-C组测试报告与发布检查.md) | 全量测试回归统计与发布前检查结论 |
| [docs/reviews/2026-12-09-第三方依赖许可清单.md](docs/reviews/2026-12-09-第三方依赖许可清单.md) | 全栈依赖包开源许可证自动化实测清单 |
| [docs/reviews/2026-12-19-LICENSE选型备忘.md](docs/reviews/2026-12-19-LICENSE选型备忘.md) | LICENSE 选型对比与逐字核对过的协议全文（开源交付的最后一项待团队定） |
| [docs/reviews/2026-11-21-配置实测报告.md](docs/reviews/2026-11-21-配置实测报告.md) | 本地容器与测试环境首次部署实测报告 |
| [docs/reviews/2026-11-21-代码审查报告.md](docs/reviews/2026-11-21-代码审查报告.md) | 代码分层、事务与安全审查报告 |
| [docs/reviews/2026-11-21-文档与台账一致性审查.md](docs/reviews/2026-11-21-文档与台账一致性审查.md) | 工程文档、代码契约与台账对齐核查结论 |

#### 工程基线交付物（`文档/`、`产品原型/`、`架构图/`）
- [文档/01_项目立项书与项目管理计划.docx](文档/01_项目立项书与项目管理计划.docx)
- [文档/02_用户调研方案与软件需求规格说明书.docx](文档/02_用户调研方案与软件需求规格说明书.docx)
- [文档/03_产品原型说明与交互规格.docx](文档/03_产品原型说明与交互规格.docx)
- [文档/04_软件总体设计说明书.docx](文档/04_软件总体设计说明书.docx)
- [文档/05_数据库详细设计与API接口规范.docx](文档/05_数据库详细设计与API接口规范.docx)
- [文档/06_AI技术设计与评测方案.docx](文档/06_AI技术设计与评测方案.docx)
- [文档/07_软件测试计划与测试用例.docx](文档/07_软件测试计划与测试用例.docx)
- [文档/08_部署运维与开源交付手册.docx](文档/08_部署运维与开源交付手册.docx)
- [文档/09_项目验收方案与项目总结模板.docx](文档/09_项目验收方案与项目总结模板.docx)
- [产品原型/index.html](产品原型/index.html)（静态演示原型，不连接真实后端与数据库）
- [架构图/PantryPilot_架构与流程图.drawio](架构图/PantryPilot_架构与流程图.drawio)

---

## 分支协作规范

```text
main            受保护主干分支，始终保持可运行、可部署
dev/<成员名>    个人/组开发分支（如 dev/psh、dev/dyl 等，每日同步 origin/main）
```

- 禁止直接向 `main` 推送；所有变更通过 Pull Request 合并（推荐交叉 Review；GitHub 分支保护设为必须全量 CI 通过，当前审批人数配置为 `0`）。
- 严格遵循 [开发规范.md](开发规范.md) 第 3 节的目录归属边界，跨组文件改动需先同步协调，提交信息遵守 Conventional Commits（`<type>(<scope>): <说明>`）。

---

## 开源许可与第三方依赖

本项目采用 **MIT 许可**，完整条款见仓库根目录的 [LICENSE](LICENSE)。
选型依据、兼容性实测结论与另两个可选协议的对比见
[LICENSE 选型备忘](docs/reviews/2026-12-19-LICENSE选型备忘.md)；
兼容性已实测：依赖里唯一的 copyleft（`psycopg`，LGPL-3.0-only）以标准依赖方式引入、
**不约束本项目**，因此 MIT / Apache-2.0 / BSD-3-Clause 任选其一都能发，团队最终选定 MIT。

全栈第三方依赖已由 [第三方依赖许可清单](docs/reviews/2026-12-09-第三方依赖许可清单.md) 自动实测核对，核心依赖许可证如下：

| 依赖 | 许可证 | 说明 |
|---|---|---|
| `vue` / `vue-router` / `pinia` / `axios` / `element-plus` / `@element-plus/icons-vue` / `vite` / `vitest` / `eslint` / `prettier` / `@vue/test-utils` / `jsdom` | `MIT` | 宽松许可 |
| `fastapi` / `sqlalchemy` / `alembic` / `pydantic` / `pydantic-settings` / `pyjwt` / `argon2-cffi` | `MIT` | 宽松许可 |
| `uvicorn` / `httpx` | `BSD-3-Clause` | 宽松许可 |
| `typescript` / `python-multipart` / `opentelemetry-api` | `Apache-2.0` | 宽松许可 |
| `email-validator` | `Unlicense` | 公共领域 / 宽松许可 |
| **`psycopg` / `psycopg-binary`** | **`LGPL-3.0-only`** | 弱 copyleft（以标准依赖库方式引入，保留版权声明即可与 MIT / Apache-2.0 / BSD-3 兼容） |

---

## 已知限制

按 [文档/08](文档/08_部署运维与开源交付手册.docx) §7 发布检查的「**已知限制披露**」要求如实列出。
每一条都是**实测/读码确认**过的，不是泛泛而谈；完整记录见 `CLAUDE.md` §10 与台账「缺陷跟踪」。

### 台账缺陷闭环（BUG-001~021 全部 21/21 已关闭）

台账登记的 **21 个真实缺陷（6×S1 + 15×S2）已全部修复关闭，并通过专项回归用例锁定**（含最后关闭的两个服务端缺陷，均已合入 `main`）；2026-12-24 终审跨栈审计披露的 **5 项 S2 瑕疵（AUDIT-S2-01~05）也已全部修复**（PR #126）。

| 编号 | 现象 | 影响 | 修复 |
|---|---|---|---|
| **BUG-013** | 上游厂商的「余额不足（402）/ key 失效（401）」被折叠成笼统的 502 `AI_PROVIDER_ERROR` | 前端只能提示「请稍后重试」，而余额问题**重试没有用**；真实厂商错误码只出现在 `message` 文本里，而规范要求按 `code` 分支 | ✅ 已修：新增 `AI_QUOTA_EXHAUSTED`(402) 与 `AI_AUTH_FAILED`(502)，前端按 code 给「充值 / 换 key」的可执行提示 |
| **BUG-014** | 幂等重放同一草稿时丢掉模型的 `warnings` / `constraint_notes` | 重试拿到的是同一份草稿，但**没有风险提示**；与 ADR-0002「重放返回逐字节相同的响应体」不一致 | ✅ 已修：提示随草稿的 `constraints` JSON 持久化（`_ai_warnings` / `_ai_constraint_notes`），同键重放时原样恢复返回 |

> 终审审计 5 项 S2（502 可重试误判、Provider 降档冗余重试、自检探针超时、演示脚本文案、文档计数对齐）的修复记录见 `CHANGELOG.md` 与 `工程文档/07` §6.2。

### 已知的工程限制（不影响功能闭环，但应当知情）

- **应用连的是数据库超级用户**：`deploy/docker-compose.yml` 里应用与初始化用的是同一个账号
  （实测 `is_superuser = True`）。ADR-0002 期望的「应用账号对 `inventory_transactions` 只有
  SELECT/INSERT」**没有数据库层强制**，追加式审计目前**只靠应用代码自律**。需补最小权限应用账号。
- **JWT 无吊销机制**：没有刷新端点、没有服务端登出、没有 `token_version`/`jti`/改密路径 ——
  令牌泄露后 **60 分钟内不可作废**；「登出」仅客户端清 token。
- **登录/注册限流已接入**（P2 闭环）：`slowapi` 按 IP 限次（注册 10/分钟、登录 5/分钟），
  超限返回 429 `RATE_LIMITED`；未知邮箱已用假哈希对齐耗时（消除用户枚举时序侧信道）。
- **`X-Request-ID` 已加字符白名单校验**（1~64 位 `[A-Za-z0-9._-]`，非法即重新生成）；
  **4xx/5xx 已统一落结构化日志**（method/path/code + request_id，不落请求体）；
  日志脱敏已覆盖 `api_key=`/`secret_key=`/`Authorization: Basic`/`Cookie`。
- **`MealPlanRepository` 的锁查询已补 `populate_existing(True)`**（与库存仓储一致，
  identity map 不再返回陈旧实体）。
- **AI 成功路径未在默认配置里验收**：仓库**不带**任何 Key；`LLM_API_KEY` / `LLM_MODEL` 为空时（网页会提示
  「本实例尚未配置 AI 模型服务，请管理员在 `.env` 设置 …」，见 `502 AI_NOT_CONFIGURED`）
  端点返回 502、前端诚实降级。成功路径用仓内的 OpenAI 兼容测试替身
  `frontend/tests/e2e/fake-llm.mjs` 离线验证（不花钱、不外发数据）。
- **CI 校验 `docker compose config`**，`scripts/` 不在 ruff 覆盖范围内（CI 不构建 Docker 镜像）。
- **数据规模**：临期页前端渲染上限 100 条（超出部分引导到库存页分页查看）——
  首页统计与库存列表 total **口径不同是有意的**（首页卡已带脚注「不含已用完的食材」）。

---

## 当前交付状态

- **全栈核心闭环与前端页面已全部就绪**：Sprint 1~3 确定性业务（认证与用户隔离、个人偏好、库存 CRUD/乐观锁/审计流水、临期读取推导、首页概览、计划详情/幂等行锁确认扣减、采购清单状态机/导入与永久删除）及 **UI-01 ~ UI-10** 前端界面全部交付，近期已完成 AI 膳食规划表单草稿与最近计划按账号会话持久化及跨标签并发隔离加固。
- **AI 能力已全链路贯通并支持双重验证**：`backend/app/ai/`、`ai_invocations` 审计表（含 token 计量）与三道过敏原防线已合入主干；既可对接真实 OpenAI 兼容模型（已通过实测验证），也可在无密钥环境安全降级或使用 `fake-llm.mjs` 离线跑通全部闭环。
- **质量验证**：前端 **49 个测试文件 / 504 条 Vitest 用例**与类型/代码风格/构建门禁全绿；后端 **32 个测试文件 / 276 个收集项**（264 passed / 12 skipped）覆盖 API、AI 契约/护栏/分层守卫、幂等并发与表权限基线。详细进度与验收状态以 [10_工程管理台账.xlsx](10_工程管理台账.xlsx) 为准。
