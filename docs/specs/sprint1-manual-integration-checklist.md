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

## 验收场景实测结论（2026-12-03，对应 文档/09 §2）

| 场景 | 通过条件 | 实测结论 |
|---|---|---|
| **AT-01** 账户与隔离 | 不能跨用户读写 | **通过**。注册 A/B 两账户后：B 读 A 的列表不含 A 的条目（total=0）；B 按 id 取/改/归档 A 的条目一律 **404**（不泄露存在性）；A 自己仍可取到（200）；A 设置的过敏原偏好 B 读不到（未设置时返回 404 = 首次设置态，非错误） |
| **AT-02** 库存管理 | 数据准确且可追溯 | **通过**。新增 POST body 恰好 6 字段、Decimal 走字符串；编辑 PATCH 只含改动键（按值 diff）；每次数量变更写一条流水，`sum(delta_quantity) == quantity` 不变量成立（实测 0 条不匹配） |
| **AT-03** 临期规则 | 状态符合规则 | **通过**。阈值在 `inventory_service.py:23`（`EXPIRING_WINDOW_DAYS = 3`），状态读取时算、不落库；ADR-0001 的边界（过期 / 今天 / 今天+3 / 今天+4）由后端测试覆盖 |
| **AT-04** AI 录入 | 草稿可校验，确认后才入库 | **端点已上线**（`POST /ai/ingredient-drafts`，前端 `src/api/ai.ts` 已对接）。前端草稿卡片（可改可删、不确定项显式展示、入库后锁定）已有 11 条组件用例。**待补的是模型服务商配置**（当前无 `LLM_API_KEY` → 502，页面诚实降级，见「AI 失败降级」段）；配置模型后需重跑本场景 |
| **AT-05** AI 规划 | 结构完整，禁忌有效，库存未变 | 同上（`POST /ai/meal-plans`，**只持久化草稿、不扣库存**）。前端「设置约束与忌口 → 生成 → 确认」界面已就绪 |
| **AT-06** 确认扣减 | 只扣一次，流水正确，无负库存 | **后端已实现并有测试覆盖**（`tests/api/test_meal_plan_confirm.py` 34 条：幂等重放逐字节一致、同 Key 异内容 409、库存不足 409、行锁串行化）。缺的是**演示数据**（HTTP 目前无法创建膳食计划），端点上线后需补一条可复现的人工走查 |
| **AT-07** 采购清单 | 状态正确，不自动下单 | **通过**。新建 → 标记 `purchased` 状态正确；**勾选已购不会自动写入库存**（实测库存中同名条目 0 条）；DELETE 为硬删除（204） |
| **AT-08** 部署恢复 | 可访问、持久化、恢复成功 | **通过**。compose 起停正常、健康检查通过；备份为 `pg_dump` 全量 SQL，在**隔离库**上恢复验证成功（表/行数/`alembic_version` 全对），并把备份/恢复的失败模式做了防护（0 字节备份会被拒绝，不会拿它清库） |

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