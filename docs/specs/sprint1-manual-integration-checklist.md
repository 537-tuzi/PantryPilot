# Sprint 1 前端人工集成清单（真实后端，非 CI）

> CI frontend job 无后端无浏览器，所有 CI 测试 mock-based。本清单在容器优先环境对真实后端验证。
> 前置：`bash scripts/dev.sh up && bash scripts/dev.sh migrate && bash scripts/dev.sh seed`；前端 `cd frontend && npm install && npm run dev`（:5200，/api 代理 :8000）。

## 演示账户
- **登录** `demo@example.com / demo12345`（seed.py:46-48）。注意：demo12345 无大写，**只能登录不能注册**（注册强度需大小写+数字）。

## 核心走查
- [ ] 注册新账户（用户名/邮箱/密码含大小写数字）→ 自动登录跳首页；重复注册显示统一"用户名或邮箱已被注册"（不指明哪个）。
- [ ] 登录错误密码 → "邮箱或密码错误"（不泄露账号是否存在）。
- [ ] 首页统计卡（库存/临期/过期）与统计日期；临期卡排除过期项；开始规划禁用 + Sprint 2 提示。
- [ ] 库存新增（名称≤80、数量>0≤3 位小数、单位）→ 列表出现；到期<购买弹确认。
- [ ] 库存编辑：仅改数量提交带 expected_version + reason；单位禁用；未改字段不发送。
- [ ] 耗尽（一键耗尽→0）条目保留；删除（归档）条目隐藏，二次确认文案区分。
- [ ] **409 双标签竞态**：两个标签页同时编辑/耗尽同一食材 → 后提交者 refetch 提示"已被修改"，不自动重发、不重复扣减。
- [ ] 临期页：服务端顺序（过期在前）、状态取服务端、剩余天数按应用时区；午夜边界（seed 用容器时区 vs API Asia/Shanghai，信任 API）。
- [ ] 偏好/采购页：偏好（UI-10）与采购（UI-09）**已真实接通后端**，逐项验证读写。
- [ ] **AI 三页（UI-05 录入 / UI-07 规划 / UI-08 计划详情）不再是"桩"**：页面有完整 UI（输入框、示例、隐私说明、
  「改用手动录入」），**会真的调用 `/ai/*`**。当前未配置模型服务商 → 调用返回 502 → 页面应诚实降级（见下条）。
- [ ] **401 过期**：等待 60 分钟或构造过期 token → 业务调用触发全局清 token + "登录已过期" + 跳登录保留 redirect；登录页 401 不触发全局跳转。
- [ ] 退出登录 → 清 token 跳登录；受保护路由重定向登录带 redirect。
- [ ] 深链刷新（/inventory 直接刷新）nginx try_files → index.html 正常。

## 核心走查的自动化实测结论（2026-12-03）

下列各项已用真实后端 + headless Firefox 实测通过（不是"看代码觉得对"）：

| 项 | 实测结论 |
|---|---|
| 注册新账户 | 201 + token + `expires_in=3600` |
| 重复注册 | 409，提示统一为 "Username or email is already registered"（**不指明是哪个字段**） |
| 登录错误密码 | "Invalid email or password" —— 与**账号不存在时完全相同**（不泄露账号存在性） |
| 无效 / 缺失 token | 401 `UNAUTHENTICATED` |
| 库存新增 | POST body 恰好 6 个字段，Decimal 以**字符串**传输（"3.000"），日期为 null 而非空串 |
| 库存编辑 | PATCH body **只含改动的键**：`{"expected_version":1,"quantity":"1.500","reason":"consume"}` —— 名称/单位/日期/存储位置**一律不发**（按值 diff） |
| 编辑时单位 | 输入框 `disabled`，值为建档时的单位 |
| 到期日早于购买日 | 保存前弹「日期确认：到期日早于购买日，确认保存？」，确认后才提交 |
| 耗尽 vs 删除 | 两次确认框**文案互不相同**：耗尽是「耗尽食材/当前数量/目标数量/一键耗尽」，删除是「删除食材/确认删除「酸奶（2杯）」/删除后将从当前库存列表移除」 |
| 退出登录 | 跳 `/login`，localStorage 的 token 被清空 |
| 首页统计 | 「当前在库」取 dashboard 口径并显式标注「不含已用完的食材」；列表 total 口径不同（见 spec D2，属**有意保留**） |

> 走查时容易误判的两点：
> 1. AI 关闭开关生效后，首页「开始规划」按钮**仍然存在但 disabled** —— 按"页面上有没有这个按钮"判断会误报。
> 2. 编辑页若该食材的到期日早于购买日，保存会**先弹日期确认框**并等确认 —— 脚本没处理对话框就会误以为"提交没反应"。

## 库存筛选与深链（UI-03）
- [ ] 改筛选 → **地址栏同步出现** `name` / `category` / `status` / `include_archived`；清空全部筛选 → 地址栏回到干净（无 `?`）。
- [ ] 刷新页面 → 筛选仍在（地址栏与界面一致）。
- [ ] 深链 `/inventory?status=expiring` 直接打开 → 列表只显示临期，且工具栏状态框显示"临期"。
- [ ] 深链 `/inventory?include_archived=true` → 能看到已归档条目。
- [ ] **非法 status 深链**（如 `?status=not-a-status`）→ 该条件被丢弃、**地址栏自动清理成规范形式**、不发非法参数给后端、不报错。
- [ ] 深链带**超长 name**（>200 字）→ 同上，丢弃并清理地址栏。
- [ ] 带筛选点"新增"→ 表单页地址栏保留筛选 → 保存后回到列表，筛选仍在；**取消**同样保留。
- [ ] 回列表时**只带已知筛选键**（`/inventory/new?任意参数` 里的无关参数不会被带回）。
- [ ] **分页不进深链**：翻到第 2 页后刷新 → 回到第 1 页（当前实现只镜像筛选，未镜像 page）。

**已于 2026-12-02 实测（headless Firefox）**：上述深链、非法值清理、超长值丢弃、
新增/编辑/取消三种回列表路径均符合预期；非法 status / 超长 name / include_archived=false
三种深链进入后地址栏都会被自动改写成规范形式。

## AI 失败降级（FR-018，Must）

**已于 2026-12-04 实测（headless Firefox，真实后端）**：AI 端点（`/ai/ingredient-drafts`、`/ai/meal-plans`）
**已经上线**，但本环境**没有配置模型服务商**（`LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` 为空），
调用返回 **502 `AI_PROVIDER_ERROR`**「AI provider is not configured」。此时：

- [x] AI 录入页点「智能识别」→ **不弹原始英文错误**，显示「AI 服务暂时不可用，请稍后重试或改用手动操作」，
  并同时给出「改用手动录入」与「重试识别」两个出口。
- [x] AI 规划页同样降级为「AI 服务暂时不可用，请稍后重试或改用手动操作」+「重试生成」。
- [x] 页面顶部展示 AI 隐私说明（明确数据会离开本设备）与偏好页的 AI 开关（当前：已开启）。
- [x] **AI 关闭入口生效**（R-08 的另一半）：在个人偏好里关掉 AI 开关 → localStorage `pantrypilot_ai_enabled=false`
  → AI 录入页与 AI 规划页显示「AI 智能助手已关闭…可前往个人偏好开启」+「前往个人偏好开启」按钮；
  首页「开始规划」按钮**变为禁用**（不是隐藏）并带「已在个人偏好中关闭 AI 功能」的 tooltip，点击无效；
  重新开启后按钮恢复可点击并正常跳转 `/planner`。
- [x] **非 AI 功能不受影响**：库存、临期、首页、采购、偏好各页正常可用。
- [x] 计划详情页对不存在的计划给出「资源不存在或已被删除」（这是计划确实不存在，与 AI 未开放是两回事）。

等 C 组的 AI 端点上线后，本节需重跑：届时 `/ai/*` 应返回结构化草稿而不是 404，
且超时（504）/ 服务不可用（502）/ 输出不合规（422）/ 限流（429）各对应一条提示。

### ⚠️ 配了模型却报 402：MiniMax 的**两种 Key**（2026-12-19 实测）

**这是最容易浪费半小时的一个坑。** MiniMax 开放平台有**两类互不通用**的 Key
（官方 FAQ 原文：「订阅 Key 与普通按量计费 API Key 相互独立，不能混用」）：

| | 普通开放平台 API Key | M Plan 订阅 Key |
|---|---|---|
| 获取位置 | 账户管理 > 接口密钥 | 订阅管理 > M Plan |
| 扣什么 | **账户余额**（按量计费） | **M Plan 套餐额度 + 积分包** |
| 额度用尽时 | 402 `insufficient_balance_error`（1008） | 套餐额度耗尽 / 速率限制 |

**症状**：明明订阅了 M Plan（额度查询显示 5 小时窗口只用了 64%、周窗口 16%，`status=1` 正常），
但一调 `/ai/*` 就 402，响应体是
`{"error":{"type":"insufficient_balance_error","message":"insufficient balance (1008)"}}`。

**原因**：`.env` 里放的是**按量计费 Key**，它只认账户余额（0），够不着 M Plan 额度。

**解决**：把 `.env` 的 `LLM_API_KEY` 换成「订阅管理 > M Plan」里的**订阅 Key**。
**本仓的 Provider 是 OpenAI 兼容的**，而 M Plan 明确「支持 OpenAI 兼容或 Anthropic 兼容协议的 AI 工具」，
所以 `LLM_BASE_URL` / `LLM_MODEL` **都不用改**，只换 key 即可。

**自查**（用任一 Key 都能查，是账号级接口）：

```bash
curl -s "https://api.minimax.cn/backend/account/token_plan/remains_percent" \
  -H "Authorization: Bearer $LLM_API_KEY"   # ← 额度窗口与已用百分比
```

### MiniMax 官方错误码表（做「厂商错误码可区分」时的依据）

来源：<https://platform.minimax.cn/docs/api-reference/errorcode.md>（2026-12-19 核对）

| 码 | 含义 | 官方解决方案 | 对本仓的含义 |
|---|---|---|---|
| **1008** | **余额不足** | 检查账户余额 | 充值，或改用 M Plan 订阅 Key |
| 2053 | 积分不足 | 购买积分或升级套餐 | 同上 |
| 2067 | 套餐额度已用完，且未开启积分自动消耗 | 升级套餐，或购买积分**并开启积分自动消耗** | 可提示「开启积分自动消耗」 |
| 2062 | 超出 M Plan 速率限制；查询用量时也可能表示未订阅 M Plan | 降低频率并发，或**改用按量付费 API** | 与 1002 合并处理 |
| 2056 | 超出 M Plan 资源限制 | 等待资源释放 | 归入「稍后重试」 |
| 1001 | 请求超时 | — | 已有 `AITimeoutError` |
| 1002 | 请求频率超限 | — | 已有 `RateLimitedError` |
| 1004 | 未授权 / Token 不匹配 | — | **新增**：key 无效，不是「登录过期」 |
| 2013 | 参数错误 | — | 归入 `AIOutputInvalidError` |

> 厂商错误体形如 `{"type":"error","error":{"type":"insufficient_balance_error","message":"... (1008)"}}` ——
> **结构化字段** `error.type` 可以用来分支（不违反「不按 message 文本分支」的规范）。
> 详见台账 **BUG-013** 的「修复」栏，那里给了到行级的改法。

## AI 成功路径（假模型端到端，2026-12-06 新增）

C 组的 Provider 工厂在 PR #45 接上之后，`/ai/*` 有了**成功分支**，但仓库里没有配置
`LLM_API_KEY` → 端点只会 502，前端成功路径**从未被真实执行过**，AT-04/05/06 因此长期挂起。

为此在 `frontend/tests/e2e/` 加了两个测试替身（**只属于测试，不进产品产物**）：

| 文件 | 作用 |
|---|---|
| `fake-llm.mjs` | 扮演一个 **OpenAI 兼容的 `/chat/completions`**：按提示词里的库存行生成**逐字匹配**的用料（服务端靠 `(名称, 单位)` 绑定库存批次），并支持故障注入 |
| `ai-core-loop.mjs` | AI 闭环验收脚本，**45 条断言**（2026-12-16 实跑数出来的） |

### 跑法

```bash
# 1) 起假模型（宿主机）
node frontend/tests/e2e/fake-llm.mjs --port 8899

# 2) 起前端与浏览器驱动
cd frontend && npm run dev         # :5200
geckodriver --port 4444 --host 127.0.0.1 &

# 3) 跑验收 —— 用 with-fake-llm.sh 包起来：
#    它用 **compose 的 override 文件** 覆盖容器环境（environment: 段优先级高于 env_file:），
#    **完全不碰 .env**，跑完自动按 .env 重建容器恢复。
bash frontend/tests/e2e/with-fake-llm.sh \
  node frontend/tests/e2e/ai-core-loop.mjs
```

> ⚠️ **不要手改 `.env` 去指向假模型**：那会**覆盖掉你自己配好的 key**，
> 而且 `docker compose restart` **不会重读 `env_file`**（只有 `up -d --force-recreate` 才会）。
> `with-fake-llm.sh` 把这两件事都做对了（2026-12-16 新增）。
>
> 需要**长期**用真模型时，直接把 `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` 写进 `.env`
> 然后 `docker compose -f deploy/docker-compose.yml up -d --force-recreate backend`（**要 force-recreate**）。
> 上游若回 402 `insufficient_balance_error`，那是**账户余额不足**，不是配置问题。

### 实测结论（45 条断言全绿）

- **AT-04 AI 录入**：草稿非空；`requires_confirmation=true`；`quantity` 是 **3 位小数的 JSON 字符串**
  （`"2.000"`），不是 number；每条草稿都带 `uncertainties`；浏览器实测渲染出草稿卡片并标注「待确认」。
- **AT-05 AI 规划**：返回 201 + `status=draft`；**生成前后库存逐条比对完全没变**（AI 不写库存）；
  计划详情的用料绑到真实库存批次（2/2 条 `inventory_item_id` 非空）。
- **AT-06 确认扣减**：库存按确认量**精确**减少、无负库存；同 Key 重放 → **200 且响应体逐字节一致**、
  **无二次扣减**；不同 Key 确认已确认计划 → **409 `STATE_CONFLICT`**。
  流水实测 `reason=meal_plan_deduction` / `source_type=ai` / 带 `operation_id`，
  且 `sum(delta_quantity) == quantity` 逐条成立。
- **FR-018 失败降级**：五种故障（限流 / 上游超时 / 上游 5xx / 输出非 JSON / 输出不合契约）
  分别落到 `RATE_LIMITED` / `AI_TIMEOUT` / `AI_PROVIDER_ERROR` / `AI_OUTPUT_INVALID`；
  页面给**中文**提示而不是后端英文原文，且保留「改用手动操作」的出路；**连续失败对库存零副作用**。

### 数据卫生

走查用**自己的账号** `e2e@example.com`，不碰 demo 账号（演示视频与人工走查要用）。
膳食计划没有删除端点，计划草稿会留在走查账号下 —— 这是已知痕迹，只影响该测试账号。

## 过敏原 / 忌口冲突：服务端缺「禁忌校验」（BUG-004，2026-12-06 实测）

### 现象（实测复现，非推测）

用假模型让它返回一道含「花生」的菜，用户自己把「花生」设为过敏原：

1. `POST /api/v1/users/me/preferences` → `allergens: ["花生"]` ✅
2. `POST /api/v1/ai/meal-plans`（模型返回「花生拌黄瓜」）→ **HTTP 201，照常建草稿**，
   `warnings: []`、`constraint_notes: []`（服务端把过敏原只当**提示词文本**传给模型，
   对模型输出**不做任何校验**）
3. `POST /api/v1/ai/meal-plans/{id}/confirm` → **HTTP 200，照常确认扣减**；
   含过敏原的那条用料只出现在响应的 `missing` 里（当成「缺料要买」，不是安全冲突）

代码位置：`ai_service._validate_meal_plan` 只校验标题长度/菜数/用料数量，
`meal_plan_service.confirm` 只校验归属/单位/库存 —— **两处都没有过敏原 / 忌口校验**。

这与项目铁律「AI 膳食方案必须经 Schema 校验 → **业务规则校验** → 用户确认才生效」不符，
也正是台账 TC-MEAL-02「禁忌冲突 → 服务端拒绝确认」**尚未实现**的那一条。
已登记为台账缺陷 **BUG-004**（服务端侧，责任 B 组）。

### 前端兜底（本轮已交付）

服务端校验补齐之前，前端把冲突摆到**确认按钮之前**，让「用户确认」变成*知情的*确认：

- 计划详情页读用户偏好，扫描菜名与用料名里出现的**过敏原 / 忌口关键词**
  （`src/utils/constraintScan.ts`；匹配偏保守：否定说法「无花果」「不含花生」不算命中，
  但宁可误报不可漏报）；
- 命中**过敏原** → 红色告警 + 必须勾选「我已核对成分」才能确认扣减；
- 只命中**忌口** → 黄色告警，只提醒不阻断；
- 文案**不断言成分**（「系统只比对名称关键词，不能替你判断真实成分」），
  因为名称匹配本来就不等于成分；
- 偏好读不到（非首设态）时如实显示「本次没有做过敏原核对」，**不静默当作无冲突**。

实测（`ai-core-loop.mjs` 第 8 段，真实后端 + 真实浏览器）：
未勾选时「确认用量并扣减库存」按钮 `disabled=true`，勾选后 `disabled=false` —— 45 条断言全绿。

> ⚠️ 这是**兜底**，不是修复。真正的修复是服务端在生成与确认两个环节都做禁忌校验。

## 验收场景实测结论（2026-12-03，对应 文档/09 §2）

> **AT-04 / AT-05 / AT-06 已于 2026-12-06 补测通过** —— 见下面「AI 成功路径（假模型端到端）」一节。
> 此前这三项停在「待补模型服务商配置」，因为没有模型就只能走 502 降级，成功分支从未被执行过。

| 场景 | 通过条件 | 实测结论 |
|---|---|---|
| **AT-01** 账户与隔离 | 不能跨用户读写 | **通过**。注册 A/B 两账户后：B 读 A 的列表不含 A 的条目（total=0）；B 按 id 取/改/归档 A 的条目一律 **404**（不泄露存在性）；A 自己仍可取到（200）；A 设置的过敏原偏好 B 读不到（未设置时返回 404 = 首次设置态，非错误） |
| **AT-02** 库存管理 | 数据准确且可追溯 | **通过**。新增 POST body 恰好 6 字段、Decimal 走字符串；编辑 PATCH 只含改动键（按值 diff）；每次数量变更写一条流水，`sum(delta_quantity) == quantity` 不变量成立（实测 0 条不匹配） |
| **AT-03** 临期规则 | 状态符合规则 | **通过**。阈值在 `inventory_service.py:23`（`EXPIRING_WINDOW_DAYS = 3`），状态读取时算、不落库；ADR-0001 的边界（过期 / 今天 / 今天+3 / 今天+4）由后端测试覆盖 |
| **AT-04** AI 录入 | 草稿可校验，确认后才入库 | **通过（2026-12-06 补测）**。`POST /ai/ingredient-drafts` 返回结构化草稿：`requires_confirmation=true`、`quantity` 是固定 3 位小数的 **JSON 字符串**（`"2.000"`，不是 number）、每条都带 `uncertainties` 列表（缺信息显式留空而非猜测）；浏览器实测草稿卡片渲染为「待确认」而非「已入库」，并保留隐私说明 |
| **AT-05** AI 规划 | 结构完整，禁忌有效，库存未变 | **通过（2026-12-06 补测）**。`POST /ai/meal-plans` 返回 201 + `status=draft` + `requires_confirmation=true`；`ai_provider` 由服务端写入；**生成计划前后库存数量逐条比对完全没变**（AI 不写库存）。计划详情的用料按 `(名称, 单位)` 绑到了真实库存批次（实测 2/2 条 `inventory_item_id` 非空） |
| **AT-06** 确认扣减 | 只扣一次，流水正确，无负库存 | **通过（2026-12-06 补测）**。确认后库存按确认量**精确**减少、无负库存；同 `Idempotency-Key` 重放 → **HTTP 200 且响应体逐字节一致**、库存**没有二次扣减**；不同 Key 确认已确认计划 → **409 `STATE_CONFLICT`**。流水实测：`reason=meal_plan_deduction`、`source_type=ai`、带 `operation_id` 关联确认记录，且 `sum(delta_quantity) == quantity` 不变量成立（逐条核对 0 条不匹配） |
| **AT-07** 采购清单 | 状态正确，不自动下单 | **通过**。新建 → 标记 `purchased` 状态正确；**勾选已购不会自动写入库存**（实测库存中同名条目 0 条）；DELETE 是**软删除**（置 `status='cancelled'`，204）**且幂等**（已取消再删是 no-op）—— 与「硬删除」的说法不符，2026-12-06 已更正 `CLAUDE.md` |
| **AT-08** 部署恢复 | 可访问、持久化、恢复成功 | **通过**。compose 起停正常、健康检查通过；备份为 `pg_dump` 全量 SQL，在**隔离库**上恢复验证成功（表/行数/`alembic_version` 全对），并把备份/恢复的失败模式做了防护（0 字节备份会被拒绝，不会拿它清库）。**2026-12-07 补测「构建产物」**：PR #52 把前端 Dockerfile 从 `npm install` 改成 `npm ci` + 必需的 lockfile，但**镜像从未用新 Dockerfile 构建过** —— 已重建并实测：镜像构建成功、容器起得来、首页 200、`/api/v1` 反代 200；且**核心闭环走查与 15 个演示分镜都跑在「容器里的构建产物」（nginx :80）上**通过（不只是 Vite 开发服务器）。**2026-12-09 补测「业务数据持久化」**（文档/09 §3 交付物里一直挂着「业务数据持久化待补测」）：`docker compose down` **连数据库容器一起停掉**再 `up -d` → 库存/流水/采购/用户的行数**完全一致**（35/64/9/2），且应用层 API 读到的条目与首页汇总也一致（6 条 / 在库 6 / 临期 3 / 过期 1）—— 数据在**具名卷**里，不随容器重建丢失 |

## 降级 / 错误态（开发规范 §5.3「每个页面必须实现四态」）

**已于 2026-12-09 实测（停掉后端容器，让所有请求真实失败）**：

| 页面 | 错误提示 | 重试入口 | 空白页 | 原始英文 |
|---|---|---|---|---|
| 库存列表 | ✅ | ✅ | ❌ | ❌ |
| 临期管理 | ✅ | ✅ | ❌ | ❌ |
| 采购清单 | ✅ | ✅ | ❌ | ❌ |
| 个人偏好 | ✅ | ✅ | ❌ | ❌ |
| AI 录入 | ✅（提交路径） | ✅ | ❌ | ❌ |
| AI 膳食规划 | ✅ | ✅ | ❌ | ❌ |

- 六个页面**都不空白、都不把后端英文原样透给用户**，都有可点的「重试」。
- **AI 录入页没有加载态错误是有道理的**：它挂载时不取数（没有数据要加载），
  错误出现在**点「智能识别」之后** —— 实测提示「系统繁忙，请稍后重试」，
  同时保留「重试识别」与「改用手动录入」两个出口。

## 响应式（NFR-009，浏览器验证）

- [x] 375px（手机）：侧栏横向导航、库存/临期卡片态、表单单列、无横向滚动。
- [x] 768px（平板）/ 1280px（桌面）：侧栏导航、表格态布局正常。

**已于 2026-12-02 自动验证（headless Firefox + W3C WebDriver）**：375 / 768 / 1280 三档
× 9 个页面（login / home / inventory / ingredient-form / expiry / shopping / preferences /
ai-entry / planner）全部**无横向溢出、无元素越出视口右边界**，且逐档截图留证。
复现命令：

```bash
bash scripts/dev.sh up && cd frontend && npm run dev     # 前后端
geckodriver --port 4444 --host 127.0.0.1 &               # 浏览器驱动
TOKEN=$(curl -s -X POST http://localhost:5200/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"demo@example.com","password":"demo12345"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["access_token"])')
node tests/responsive/check-responsive.mjs http://localhost:5200 "$TOKEN" /tmp/responsive
```

探测脚本固化在 `frontend/tests/responsive/check-responsive.mjs`（原生 fetch 走 W3C WebDriver，
不引入新依赖；不进 vitest —— 它需要浏览器与运行中的服务）。

**自动化覆盖不到、仍需人工在真实浏览器补验的**：
- Chrome / Safari 上的真实鼠标与键盘操作（本次只测了 Firefox）
- 中文输入法（IME）composition 期间 `el-input` 的 `@input` + 300ms 防抖是否误触发中间态查询
- 地址栏手动编辑后回车（本次走的是 SPA pushState/popstate 与整页导航两条路径）
- `el-input` 的 clearable "×" 清除按钮
- 移动端真机的触摸与滚动手感

## 端到端走查脚本（可重复）

上面的清单原本只能人工按着点。`frontend/tests/e2e/core-loop.mjs` 把**核心闭环**变成一条命令，
跑真实后端 + 真实浏览器，有步骤失败就以非零码退出：

```bash
bash scripts/dev.sh up && bash scripts/dev.sh seed
cd frontend && npm run dev
geckodriver --port 4444 --host 127.0.0.1 &
node tests/e2e/core-loop.mjs http://localhost:5200
```

覆盖 16 步：登录 → 首页统计口径 → 新增食材 → 筛选写回地址栏 → 深链刷新保持 →
耗尽后数量归 0 → 临期页 → AI 不可用时诚实降级 → 隐私说明（走云端且不宣称"数据不出户"）→
AI 关闭入口 → 采购项新增 → **勾选已购不自动入库** → 退出登录跳回并清 token。

两点说明：

- 走查用**自己的账号**（`e2e@example.com`，首次自动注册），不去动 demo 账号 ——
  demo 是演示视频与人工走查要用的。每跑一次会在走查账号上留下一条归档的食材与一条已取消的采购项
  （软删除，界面上不可见），demo 账号的数据保持干净。
- 脚本**只依赖 node 内置 fetch 与 WebDriver 原生 HTTP**，不引入新依赖；
  与 `frontend/tests/responsive/check-responsive.mjs` 是同一套思路。

## 门禁
- [ ] `npm run lint && npm run typecheck && npx vitest run && npm run build` 全绿。
- [ ] 无密钥进前端产物；不日志 token/密码。

## 已知限制（披露）
- FR-005 分类筛选 demo 数据必空（seed 不写 ingredient_id，无 catalog 端点）——部分交付待 PO 签字。
- 名称长度创建 80（文档03）/编辑容忍 200（后端）。
- 无服务端登出/刷新；token localStorage 存储。
- Element Plus 全量注册 bundle 偏大（Sprint 1 后可选 tree-shaking）。
- 库存筛选已镜像到 URL（刷新/分享不丢），但**分页页码未镜像**（刷新回到第 1 页）——spec D17 登记的延后项。
- 库存筛选用 `replace` 写回 URL，**浏览器后退不会撤销筛选**（只回到上一个页面）——为避免搜索框 300ms 防抖把历史记录塞满。