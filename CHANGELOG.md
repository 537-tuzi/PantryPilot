# Changelog

本文件记录 PantryPilot 各版本的变更。格式参考 Keep a Changelog。

## [Unreleased]

### 新增（dev/zss 后端业务线）
- 认证与偏好：邮箱注册/登录、JWT 鉴权、用户数据隔离、饮食偏好读写。
- 库存：批次 CRUD、乐观锁、归档、临期/过期查询、追加式审计流水。
- 膳食计划：计划详情、确认扣减（操作级幂等、行锁、按批次汇总、缺失项记录）。
- 采购清单：查询/新增、状态机与软删除、从已确认计划导入缺口食材。
- 首页汇总；`app/domain` 纯规则层（临期、扣减方向、采购状态机）。
- 应用账号最小权限模板与测试库维护账号说明。

### 新增（AI 层 · Sprint 2）
- **Provider 工厂**（`backend/app/ai/factory.py`）：按 `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`
  构造 Provider；三项任一为空即返回 None → 端点 502 `AI_PROVIDER_ERROR`（软校验，不拒绝启动）。
- **OpenAI 兼容适配器**（`backend/app/ai/providers/openai_compatible.py`）：调用 `/chat/completions`，
  厂商错误码映射到本仓 `AppError`（429→`RATE_LIMITED`、408/504→`AI_TIMEOUT`、其余→`AI_PROVIDER_ERROR`），
  输出不合契约→`AI_OUTPUT_INVALID`(422)；支持 Markdown 代码围栏。
- **版本化 Prompt + 注入分隔区**（`backend/app/ai/prompts.py`）：用户输入一律作数据放进
  `<<<USER_DATA>>>` 区，不拼进指令；改动语义须新增版本号而非就地修改。
- **两个 AI 端点**：`POST /api/v1/ai/ingredient-drafts`、`POST /api/v1/ai/meal-plans`
  —— 只建草稿，**模型阶段不写库存**。
- **AI 评测集与分层约束**（`backend/tests/ai/`）：契约、Provider、Prompt 注入、评测用例与
  「AI 层不得依赖数据库」的分层守卫。
- **AI 调用审计表**（`backend/app/models/ai_invocation.py` + 迁移 `20261212_0003`）：append-only，
  记录 provider/模型精确版本、prompt 名称·版本·校验和、结构化输出档位、token、延迟与结果快照；
  表结构先就位，避免后续迁移阻塞。
- **AI 调用审计写入已接入**（`backend/app/ai/audit.py`）：真实调用时落库一条审计记录
  （provider/模型精确版本、prompt 名称·版本·校验和、结构化输出档位、token、延迟、结果快照）；
  写审计失败**不影响主流程**（只记日志）。配套 `scripts/provision-app-role.sql` 补 append-only 授权。
- **服务端补上「禁忌冲突 → 拒绝」的业务校验**（`backend/app/ai/validator.py`）：
  建草稿前按规范化名称精确匹配过敏原/忌口，命中即 **400 `VALIDATION_ERROR` + `details.conflicts`**、
  **不建草稿**。前端的子串兜底扫描降级为**第二道防线**（衍生词如「花生酱」仍靠前端摆到用户眼前）。
- **`POST /api/v1/ai/meal-plans` 兑现 `Idempotency-Key`**：`Idempotency-Key` 头按 UUID 校验，
  命中 `UNIQUE(user_id, idempotency_key)` 则**重放同一份草稿**（不重复生成、不写库存），
  并用事务级互斥锁防并发同键。

### 新增（AI 配置体验 · PR #123）
- **「配 AI」不再靠摸索**：`bash scripts/bootstrap.sh` 交互式引导填写 LLM 三项、就地写入
  `.env` 并自检；`README.md` 同步给出「填配置 → 重建后端 → 自检」的三步接入。
- **新增 `scripts/check_llm.py` 配置/连通自检**：只查配置完整性，或加 `--live` 发一次最小
  真实请求（解析「买了两个鸡蛋」），**绝不打印完整密钥**；也可经
  `bash scripts/dev.sh check-llm` 在容器内运行。内置「key 被粘到下一行」等常见手误的显式提示。
- **区分「没配」「key 失效」「余额不足」与「上游失败」**：`AI_NOT_CONFIGURED` /
  `AI_AUTH_FAILED` / `AI_QUOTA_EXHAUSTED` 各自有专属中文文案（这三类靠「稍后重试」都解决不了），
  不再一律折叠成「AI 服务暂时不可用」。

### 新增（前端 · A 组）
- **核心闭环端到端走查脚本**（`frontend/tests/e2e/core-loop.mjs`）：登录→首页→新增→筛选深链→
  耗尽→临期→AI 降级→隐私说明→AI 关闭→采购→退出，16 步。
- **AI 闭环验收脚本 + OpenAI 兼容测试替身**（`frontend/tests/e2e/ai-core-loop.mjs`、
  `frontend/tests/e2e/fake-llm.mjs`）：**不接真模型、不花钱**即可端到端验证 AI 成功路径
  （45 条断言）；替身按提示词里的库存行生成逐字匹配（名称, 单位）的用料让服务端能绑到真实批次，
  并支持故障注入（限流/超时/5xx/输出非 JSON/输出不合契约）。
- **演示分镜抓帧脚本**（`frontend/tests/e2e/capture-demo-scenes.mjs`）：15 个分镜逐屏实跑校验并出参考帧；
  演示脚本与应用漂移时它会直接失败。
- **首次使用走查脚本**（`frontend/tests/e2e/first-run-empty-states.mjs`）：一次性新账号逐页验空态，
  并以新用户身份走完核心闭环。
- **计划详情页的过敏原 / 忌口冲突兜底**：命中过敏原须勾选「我已核对成分」才允许确认扣减
  （文案不断言成分）。
- **AI 膳食规划草稿持久化 + 激活计划状态**（`frontend/src/stores/plannerSession.ts`）：
  草稿 id/标题/日期/状态写进 sessionStorage，刷新或切走再回来仍能回到当前计划；
  配套 `utils/jwt.ts` 解出 `sub` 做**跨标签会话隔离**（换账号即失效旧会话）。
- **schema 契约守卫加上「必填字段」维度**（`frontend/tests/schemaContract.spec.ts`）：
  直接读后端 `app/schemas/*.py` 源码，比对**字段名集合 + 必填性**，27 组接口↔schema、60 条断言；
  守卫已抓出前端类型里缺的 `ingredient_id`（台账 BUG-010）。
- **`with-fake-llm.sh`**（`frontend/tests/e2e/with-fake-llm.sh`）：用 compose override 把后端
  指向假模型端点以验证 AI 成功路径，**不改 `.env`**，退出时按 `.env` 逐项还原。
- 演示分镜抓帧脚本把演示脚本场景 6 **逐字引用**的两处文案钉住
  （耗尽弹窗的「目标数量（盒）」、删除确认的「将从列表隐藏 / 历史流水保留」），
  演示脚本与应用漂移时直接失败。
- **服务端补上「禁忌冲突 → 拒绝」的业务校验**（`backend/app/ai/validator.py`）：见上节「AI 层」。


- **库存列表补「存储位置」列**（前端详设 UI-03 要求的一列，此前从未实现），并把列表各列改为固定宽度
  以消除同一列跨行错位。
- **临期页空态补出口**：「查看全部库存」「去膳食规划」—— 原来只有一句「暂无临期或过期食材」。
- `CONTRIBUTING.md`（开源交付缺的「贡献规范」入口，规则本身仍在 `开发规范.md`）。
- 第三方依赖许可实测清单（`docs/reviews/2026-12-09-第三方依赖许可清单.md`）。

### 修复
- 405/500 统一错误结构，保留 `Allow` 头，日志异常堆栈脱敏。
- 演示种子脚本补 UUID 主键、`version=1` 与初始流水，并拒绝在非开发/测试环境执行。
- **跨标签页换号不再静默丢掉未保存的输入**：原先只要别的标签页改了 token 就无条件
  `location.reload()`（同一个账号重新登录也会触发），且全仓无 `beforeunload` 守卫 →
  现在先判断是否换人，换人也要先确认。
- **服务端数量格式异常时不再猜方向错误的 reason**：`compareDecimal` 对非法十进制返回 NaN，
  而 `NaN !== 0` 为真、`NaN > 0` 为假 → 原先会提交 `reason='consume'` 却实际是加量；
  现在比较不出方向就不猜，并在提交前校验服务端那份数量、明确提示。
- **标签粘贴能按分隔符切开了**：原先给 `el-input-tag` 的 `delimiter` 传的是字面字符串
  `"/[,，、]/"`，而内部用字符串 split → 永远切不开。
- **Element Plus 服务类补注册**（ElMessage / ElMessageBox / ElNotification / ElLoading）：
  不装的话确认弹窗跑在 `emptyAppContext` 里，拿不到 app 级 errorHandler / provides / locale。
- **首帧不再闪一下空态**：三个列表页与计划详情页首帧会闪「还没有添加任何食材」「未找到该膳食计划」，
  现在首帧就是骨架屏。
- **预算 Decimal 不再 parseFloat 往返**：改用整数分做中间量，全程字符串，非法输入不再被静默当成 0。
- **应用时区不再写死**：改由 `VITE_APP_TIMEZONE` 覆盖（并校验值的合法性），
  避免与后端 `APP_TIMEZONE` 不一致时「剩余天数」与服务端 status 差一天。
- `utils/format.ts` 的日期差值改用纯日历日部件，不再取浏览器本地部件（ADR-0001）。
- **删除确认文案与「显示已删除」自洽**：后端是软归档，原文案却说「从列表移除」→
  改为「删除后将从列表隐藏，历史流水保留，可在『显示已删除』中查看」。
- **耗尽弹窗的目标数量带单位**（破坏性操作确认界面不能只给一个裸数字）。
- **分类筛选给出诚实说明**：服务端分类过滤是 INNER JOIN，而前端建档不带 `ingredient_id` →
  用户自建条目选任何分类都是空；前端在选中分类时明确说明「仅匹配已关联食材库的条目」。
- **膳食规划失败不再暗示幂等**：`POST /ai/meal-plans` 曾不兑现 `Idempotency-Key`，
  超时重试会再建一份草稿 → 失败文案如实说明「重试会再生成一份」。
  （此后服务端已兑现该键，见「AI 端点兑现幂等键」一条；失败文案随之改为如实说明重试会沿用同一键。）
- **过敏原门禁改成 fail-closed**（`frontend/src/views/PlanResultView.vue`）：
  原先偏好**还没加载完**或**读取失败**时门禁会**放行**（用户没核对过过敏原也能确认扣减）；
  现在「核对中」「读不到」都拦住扣减，读不到时给出「重试核对」按钮。
- **冲突扫描加数组守卫**（`frontend/src/utils/constraintScan.ts`）：
  `plan.items` / `item.ingredients` 不是数组时不再 `for...of undefined` 抛错 ——
  该函数在 `computed` 里被反复求值，一次抛错就崩掉整个计划详情页。
- **AI 关闭时侧栏不再跳到 AI 生成的计划**（`frontend/src/layouts/AppLayout.vue`）：
  AI 关着时点「膳食规划」，不再被上一个 AI 草稿劫持跳走。
- **畸形响应不再让计划详情页「半渲染」**（台账 BUG-015）：上一轮的数组守卫只加在冲突扫描层，
  真正渲染用量的地方没加 —— `hydrateDraftRows` 的调用链**没有 try/catch**，
  `items[].ingredients` 不是数组时页面标题出来了但**用量行一片空白**，用户一行都勾不上。
  现在新增 `safePlanItems()` / `safeIngredients()`，并在**唯一入口**把 `plan` 归一成
  「`items` / `ingredients` 一定是数组」，下游（含 `PlanDishCard` 模板）都拿到安全形状；
  偏好数组也从 `?? []` 换成 `Array.isArray` 守卫（`??` 挡不住「类型漂移成字符串」，
  抛错会让**过敏原 fail-closed 门禁一并失效**）。
- **偏好加载加乱序守卫**（台账 BUG-016）：`loadPreferences` 声明了 `prefsLoadSeq` 却在成功/失败
  两条路径上没用它（只有 `finally` 用了）→ 旧请求后到的失败会把新请求已读到的偏好清空 →
  **用户明明读到了偏好却仍被挡住、无法确认扣减**。
- **真实厂商成功路径打通（2026-12-19）**：用 **MiniMax 订阅 Key**（`sk-cp-…`）实测
  `POST /ai/ingredient-drafts` **5/5 成功、1.8~2.2 秒**。
  顺带查清两件会浪费大量时间的事，已写进
  `docs/specs/sprint1-manual-integration-checklist.md`：
  - **MiniMax 有两种互不通用的 Key** ——「账户管理 > 接口密钥」是**按量计费** Key（扣账户余额），
    「订阅管理 > M Plan」是**订阅 Key**（扣套餐额度+积分包）。用错 Key 就会 402
    `insufficient_balance_error`(1008)，**哪怕账号额度是满的**（额度查询可用
    `GET https://api.minimax.cn/backend/account/token_plan/remains_percent` 自查）；
  - **`/v1/models` 列出的模型不代表可用** —— `MiniMax-M4-Highspeed`、`MiniMax-M2.5`
    在订阅 Key 下实测 400 unknown model，选模型要实测。
- **Provider 无法正确支撑「思考型模型」**（台账 BUG-019，S1，服务端待修）：
  膳食规划生成约 **1/3 概率失败**（超时 / JSON 被截断）。四个缺口全在 Provider 层：
  不发 `max_completion_tokens`（输出被截断）、不发 thinking 控制、`_extract_json` 不剥离内联的
  `<think>…`（M2.7 系把思考文本塞进 `content`）、`llm_timeout_seconds` 默认 20 秒远小于实测的
  13.7~76.7 秒。**实测结论**：`MiniMax-M2.7-highspeed` 只要修好第 3 点就是**3.8 秒、零思考、最稳**的组合。
- **高级模型不用降级用**（实测 MiniMax M3.1-Flash）：新增 `reasoning_effort` 参数
  （`LLM_REASONING_EFFORT`）—— 同一个模型，默认自适应思考单次 **46.4 秒**（思考 19256 字），
  `low` 只要 **5~6 秒**（思考约 900 字）。⚠️ `none` 会被上游 400 拒绝（`requires adaptive thinking`），
  **`low` 才是可用档位**。
- **数量归一，不再因为「适量」丢掉整份计划**：模型给「要采购的食材」写数量时会写
  「适量」「2-3 个」这类 → `Decimal` 解析不了 → 整份计划被判不合规（422）丢掉（实测约 1/10 概率）。
  契约自己写着「字段不确定时必须留空」，数量本就是可空字段 → 现在**归一为留空**并记进 `warnings`
  告诉用户（`NaN` / `Infinity` 同样归一）。
- **契约校验失败可诊断**：把**失败的字段路径**记进日志与 `details.fields`（不含模型输出值）。
  以前线上只有一句「did not match the schema」，无从判断是份数越界、分钟数为 0 还是数量写成了
  「适量」—— 这次的间歇失败就是因此才定位到的。
- **AI Provider 支持思考型模型，厂商错误码可区分，幂等重放带回告警**（台账 BUG-019 / BUG-013 / BUG-014，均为服务端）：
  - **Provider**（`backend/app/ai/providers/`）：显式下发 `max_completion_tokens`（避免「思考 + JSON」被截断）、
    新增可配的 thinking 控制并按阶梯降级重试、把内联 `<think>…</think>` 的剥离放到唯一该放的地方
    （`app/ai/parser.py`，并删掉 Provider 自己那份重复实现）、单次超时默认 20 → **60 秒**
    （实测思考型模型单次要 13.7~76.7 秒）。
    **实测**：`MiniMax-M2.7-highspeed` 的膳食规划从 0/6（必解析失败）→ **3/3 成功、8.4~9.4 秒**；
    `MiniMax-M3.1-Flash` 的 AI 录入 5/5、1.8~2.2 秒。
  - **厂商错误码**（`backend/app/ai/errors_map.py` —— 该模块本就是「厂商错误 → 本仓错误的唯一映射点」，
    此前是**死代码**、Provider 另有一份内联实现，现在只有一份）：新增 `AIQuotaExceededError`
    （HTTP **402** / `AI_QUOTA_EXHAUSTED`）与 `AIAuthError`（HTTP **502** / `AI_AUTH_FAILED`，
    **刻意不用 401** —— 那会让前端跳登录页，而「模型服务商的 key 失效」与用户登录无关）；
    前端据此提示「充值 / 换 key」而不是「稍后重试」（后者对这两种情况**没有用**）。
  - **幂等重放**（`backend/app/services/ai_service.py`）：模型的 `warnings` / `constraint_notes`
    随草稿持久化（私有键，**不需要迁移**），重放时原样回放 → **实测响应体逐字节一致**。
- **ruff 精确锁版本**（`==0.17.8`）：0.17.6 → 0.17.8 的格式化输出就变了（含非 ASCII 字符串的引号归一化），
  而 CI 装的是「最新 ruff」→ 同一个文件本地过、CI 挂。锁定后本地与 CI 一定一致
  （与本仓钳 `opentelemetry-api` 是同一类问题的同一类修法）。
- **409 冲突后再点保存不再把别人的修改静默改回去**（台账 BUG-020，P1）：
  `buildDiff()` 原先把「**按值 diff 的基准**」与「**乐观锁版本号**」共用同一个 `snapshot`，
  而 409 的冲突处理会覆盖 `snapshot` → 用户**没碰过**的字段被当成改动一起发回去，
  **别人刚做的修改被无声改回去**，还写一条方向错误的 `consume` 流水（用户没有扣减意图）。
  现在把三件事拆开：基准不动、版本号单独记、`reason` 的方向相对**服务端当前值**算
  （与后端算实际增量的口径一致）。
- **注册密码强度改成逐字符镜像后端**（台账 BUG-021，P2）：前端原先用 JS 的 Unicode
  **类别**正则 `\p{Ll}`，后端用 Python 的**字符属性** `str.islower()` —— 两套集合不等价且
  **前端更严** → **误拒合法密码**（`Password²`、`PASSWORDª`、`PASSWORDⅠ` 都会被拒，
  用户看着「含数字」永远打不上勾）。实测（全 Unicode 111 万码位，后端容器 Python 3.11
  vs 浏览器 V8）：误拒 **245/120/128 → 0/0/0**。新增**穷尽比对**测试：fixture 由后端容器里的
  Python 逐码位实测生成。
- **前端 AI 超时与后端对齐，并加跨仓守卫**：前端原先写死 65s，只比后端的
  `LLM_TIMEOUT_SECONDS`（部署值，当前 60）多 5 秒余量 —— 后端一旦调大，**客户端会先于服务端放弃**：
  服务端其实还在算（甚至已建好草稿），用户却只看到笼统的「请求超时」。
  现改为 75s，并新增 `tests/aiTimeoutContract.spec.ts` —— 读后端 `config.py` 的
  `llm_timeout_seconds` **默认值**做守卫，后端改了默认值而前端没跟上 → 前端 CI 立刻红。
- **AI 生成中给出等待提示**：真实厂商单次实测要 **13.7~76.7 秒**（思考型模型），
  生成按钮只有一个转圈 → 用户容易以为卡死而刷新，**刷新会丢掉刚填的条件**。
  现在生成期间显示「正在生成草稿，模型通常需要 20~60 秒，请不要刷新页面。」（不承诺结果）。
- **临期页不再把「临期」说成「全部」**（台账 BUG-017）：`/inventory/expiring` 返回过期 + 临期合计，
  但「到库存页查看全部」跳的是 `status=expiring`（**不含已过期项**）→ 横幅写「共 140 项」，
  用户点进去却找不到那 20 项已过期。按钮改为「到库存页查看临期项」，
  横幅合计拆开说成「共 N 项（已过期 X · 临期 Y）」。
- **名称长度上限改成镜像后端**（台账 BUG-018）：前端把食材「新增」表单的名称限成 **80** 字，
  而后端 `InventoryCreatePayload.display_name` 允许 **200** 字（DB 列是 `Text`，无上限）→
  用户填 91 字被前端误拒「名称需 1~80 字」，而服务端**实测接受**（HTTP 201）；
  偏偏同一个名称在「编辑」表单里能填（限 200）→ 应用自己前后不一致。
  违反 CLAUDE.md §4「前端客户端校验必须完整镜像后端规则」。
  现在长度上限集中到 `src/constants/limits.ts`（一处定义，注释写明对应后端 schema 哪一行），
  并新增 `tests/fieldLimitsContract.spec.ts` —— **直接读后端 schema 源码**提取 `max_length`
  与前端常量逐项比对，后端一改上限前端立刻红（守卫带方向性断言：前端不得严于后端）。
- `opentelemetry-api` 钳定 `<1.46`：1.46.0 把 `get_logger()` 的第 2/3 参数改成 keyword-only，
  而 fastapi 0.165.x 仍按位置参数调用 → **所有 PR 的 CI 后端 job 全挂**。
- 前端 Dockerfile 改用 `npm ci` + 必需的 lockfile，镜像构建可重现（与 CI 一致）。
- e2e 走查脚本遇异常不再丢掉已收集的失败项（原来只打印一句「走查异常」）。

- **终审审计 5 项 S2 瑕疵修复**（`54f7e76` 跨栈审计披露，详见 `工程文档/07` §6.2 与 `09` §5）：
  - `PlannerView.vue` 不再把 502 `AI_NOT_CONFIGURED` / `AI_AUTH_FAILED` 误标为「可重试」——
    配置缺失与鉴权失败重试无意义，不再追加「点击重试生成将沿用幂等键…」的误导提示。
  - `openai_compatible.py` 降档循环补上 `rejected in payload` 存在性守卫：厂商错误体泛泛提及
    参数名而当前 payload 并未携带该参数时直接中止降档，最多 4 次原样复现 400 的冗余重试不再发生；
    并清理 PR #119 后已无调用方的死代码（`_vendor_error_type` / `_format_unsupported` /
    `_QUOTA_ERROR_TYPES` / `_AUTH_ERROR_TYPES`）。
  - `scripts/check_llm.py` 探针与运行主链对齐：默认超时 20s → 60s，并透传
    `LLM_MAX_COMPLETION_TOKENS` / `LLM_REASONING_EFFORT` / `LLM_THINKING_TYPE` 思考调优参数。
  - 演示抓帧脚本与演示脚本场景 8 对齐 PR #123 的新文案：未配置环境命中的是
    `AI_NOT_CONFIGURED` 专属提示，`capture-demo-scenes.mjs` 不再断言已不适用的「AI 服务暂时不可用」。
  - `README.md` 测试基线计数对齐 `54f7e76` 实测（前端 49 文件 / 504 条，后端 32 文件 /
    276 收集项、264 passed / 12 skipped）；快速排查段落修正「先重建容器、后自检」的顺序并给
    compose 命令补 `--env-file .env`；本文件补记 PR #123 条目。

- **P2 技术债批次修复**（2026-12-24，逐项核实后落地）：
  - **AI 运行化**：`usage.py` 接入（Provider 解析响应 `usage` → 审计表 `input_tokens/output_tokens/usage_present` 不再恒 0）；`validator.validate_drafts` 接入录入端（过敏原/忌口 400 硬拦截 + uncertainties 补齐 + 单位归一）；`context.sanitize_text` 接入录入文本与规划 note（NFKC + 不可见字符清洗）；`resilience` 熔断器按（端点, 模型）维度接入 Provider（网络/5xx/429 计入熔断，4xx/422 业务失败不计入；状态变更加 RLock）。`context.build_context`（需 prompt v2 + 全链路 e2e）、`schema`（strict 模式需厂商能力探测）、`coverage`（菜谱检索属产品级功能）保持单测完备、待专项接线。
  - **安全基建**：登录/注册限流（slowapi，注册 10/分钟、登录 5/分钟，429 统一 `RATE_LIMITED` 信封，测试夹具整体关闭）；`X-Request-ID` 白名单校验（`request_id.py` 既有）；4xx/5xx 统一结构化日志（method/path/code + request_id，不落请求体）；日志脱敏补 `api_key=`/`secret_key=`/Basic/Cookie；`MealPlanRepository` 两处锁查询补 `populate_existing=True`。
  - **次要债务**：删除 `models/enums.py`（零引用）、`ConflictError`（与 `StateConflictError` 重复）、conftest 死函数 `_unsafe_legacy_db_session`；`dev.sh test` 前置 `build --quiet`（依赖漂移假绿）；CI 加 `docker compose config -q`；`test_errors.py` 测试路由用例后清理。
  - 验证：`ruff check/format` 122 文件全绿；`py_compile` 全通过；真实依赖 import 冒烟 + TestClient 实测限流（第 6 次请求 429 `RATE_LIMITED`）与熔断行为（5 连败 → OPEN → 拒绝）。

### 文档与台账
- **开源交付补齐最后两项**（文档/08 §6 / §7 发布检查）：
  - **新增 `LICENSE`（MIT）** —— 团队选定 MIT；全文与 SPDX 标准文本**逐字节一致**（正文 1006 字符）。
    兼容性已实测：依赖里唯一的 copyleft（`psycopg`，LGPL-3.0-only）是弱 copyleft、
    以标准依赖方式引入且未修改源码，**不约束**本项目按 MIT 发布。
    选型对比与另两个可选协议的逐字核对过的全文见 `docs/reviews/2026-12-19-LICENSE选型备忘.md`；
  - **README 新增「已知限制」一节** —— §7 要求「已知限制披露」，原先只在 `CLAUDE.md` §10。
    如实列出 2 个服务端待修缺陷（BUG-013 / BUG-014）+ 8 条工程限制
    （应用连数据库超级用户、JWT 无吊销、登录无限流、`X-Request-ID` 无校验、库存列表 ORDER BY 非全序、
    `SELECT FOR UPDATE` 不刷新 identity map、AI 成功路径未在默认配置验收、CI 不构建镜像）。
- 台账按实测逐项校准：AI 三行状态、测试用例表 21 条补上实测结论与证据、
  风险 R-01 / R-03 降级为已缓解、R-08 闭环；新增缺陷 **BUG-004 ~ BUG-018**
  （过敏原无业务校验、`/ai/meal-plans` 不兑现幂等键、confirm 响应小数位不固定、
  采购条目取消后不可再删、分类筛选恒空、改名不写流水、名称过滤未转义通配符、
  上游「余额不足 / key 失效」被折叠成笼统的 502、幂等重放丢掉 `warnings` / `constraint_notes`、
  前端名称长度上限比后端严导致误拒合法输入）。
  其中 BUG-004（过敏原业务校验）与 BUG-005（`/ai/meal-plans` 幂等键）**已闭环**。
- `CLAUDE.md`（§4 / §6 / §8 / §10）与 `README.md` 按实测校准**多处**过时描述：AI 层「完全未实现」、
  路由与测试函数数、vitest include、Dockerfile 不可重现、用户枚举时序侧信道**已修**、
  首页统计口径差异**有意保留**、`EXPIRING_WINDOW_DAYS` 已无双源 等。
- 新增「AI 成功路径（假模型端到端）」「降级 / 错误态」「业务数据持久化」三节实测记录。
- 演示脚本按实跑校准 20 处（含**场景 8 的入口路径写错了** —— AI 录入在食材库存页的工具栏，不在侧栏）。
- **演示脚本逐字引用的文案加了守卫**：脚本里引用的 AI 错误文案在服务端兑现 `Idempotency-Key`
  之后就已经过时了（脚本说「当前服务端不支持幂等去重」，实际早就支持）——
  操作视频按这个脚本录，录出来就在**说反**。现在新增
  `frontend/tests/demoScriptQuotes.spec.ts`，把脚本引用的文案与代码里真正拼出来的文案绑在一起，
  改代码就红。
- **《项目验收报告》**（`docs/reviews/2026-12-15-项目验收报告.md`）：AT-01~AT-08 逐条结论、
  7 件交付物对照、证据表与复现命令；并写明 `capture-demo-scenes.mjs`（不需模型）与
  `ai-core-loop.mjs`（需模型）**前置条件互斥**。
- **《项目总结》**（`docs/项目总结.md`）：按 `文档/09` §4 的 7 个问题 + §5 数据表据实写，
  含如实记录的不足（无真实用户数据、「多一步确认」的取舍未经证明、12 条缺陷里有 2 条是自伤）。
- **交付物文档的数字按实测校准**（2026-12-19）：前端用例数 463 → **481**（46 个文件）、
  后端测试函数 223 → **236**（31 个文件，248 passed / 10 skipped）——
  `README.md`（原写 434）、`docs/PPT.md`、`docs/项目总结.md`、`CLAUDE.md` §6 同步更正；
  《项目验收报告》是 **2026-12-15 的时点快照**，数字保持当日实测值，另加一行指向当前值。
- **缺陷统计据实更新**：台账现为 **17 个**（4×S1 + 13×S2）、**15 个已关闭**，
  剩下 2 个 S2 都在**服务端**（BUG-013 厂商错误码未区分、BUG-014 幂等重放丢 AI 提示），
  待 B/C 组修 —— PPT 与《项目总结》不再写「0 个未关闭」。
- **《项目总结》§6 的关键经验据实改写**：原先写「几乎所有有价值的缺陷都是**跑出来的**」，
  收尾阶段的实测是 **7 个跑出来 / 10 个审出来** —— 五套走查脚本全绿之后，
  剩下的缺陷都在「跑不到」的路径上（畸形响应、旧请求乱序、文案漂移），只能靠对抗式审查。
- **答辩 PPT 草稿**（`docs/PPT.md`）：12 页 + 演讲备注。
- **README 重写**：基于全仓实测审查，368 行新增 / 110 行删除。
- 前端详设决策表收尾：D4（PO 已确认）、D17（分页页码已镜像）。

- **README「已知限制」按缺陷闭环实况更新**（2026-12-24）：「尚未修复的缺陷（2 个待修）」章节改为
  「台账缺陷闭环（21/21 已关闭）」——BUG-014 已修（提示随草稿持久化、同键重放原样恢复）；
  删除已修复的「库存列表 ORDER BY 非全序」条目；`populate_existing()` 缺失条目收窄为
  `MealPlanRepository`（库存仓储已补）。

- **文档口径全仓对齐**（2026-12-24）：`CLAUDE.md` §6 测试计数（后端 276 收集项 / 32 文件、前端 49 文件 504 用例）
  与 §10 #14/#15 改标已修（库存仓储全序排序与 `populate_existing` 均已上线，剩 `MealPlanRepository` 一处仍开放）；
  `docs/PPT.md` 与 `docs/项目总结.md` 缺陷口径改为 21/21 全关闭、交付物状态更新（LICENSE 定稿 MIT、Tag `v1.0.0`）；
  验收报告「当前值」指针更新至 2026-12-24；修复 LICENSE 备忘的失效相对链接。

- **CLAUDE.md 深度一致性审查修复 10 处滞后**（2026-12-24，逐条对照代码）：
  - §4 契约总则的 `details` / 422 口径更新（AI 禁忌冲突 `conflicts` 与 `AI_OUTPUT_INVALID` 已落地）；
  - §8 领域规则位置表更新 —— `current_date()` / `inventory_status()` 已随 domain 层填实迁至
    `app/domain/expiry.py:18/23`（原文档仍指 `inventory_service.py` 旧行号）；
  - `EXPIRING_WINDOW_DAYS` 引用行号 213,219 → 232,238；`seed.py` 采购清理已加（"需手工清"过时）；
  - §9 Vitest `include` 已含 `src/**`（PR #16，原文与 §10 #16 自相矛盾）、迁移链更新至
    `20261212_0003`；"仓库无应用账号授权脚本"过时（`scripts/provision-app-role.sql` 已存在）；
    AI 错误类"尚未被使用"过时（已由 `errors_map.py` 全部启用）。
  - README / PPT / 项目总结 / 验收报告的 AI 五层护栏、超时契约、钳位上限等断言经逐条读码核验**全部一致**。

- **文档精进批次**（2026-12-24）：README「AI 安全护栏」更新为**六层**（补熔断器、token 计量、录入端过敏原校验与 `sanitize_text` 出站清洗现状）；「核心工程亮点」与「当前交付状态」同步三道过敏原防线口径；技术栈表补 slowapi 限流与熔断；`CLAUDE.md` 契约总则新增三条（录入端 `warnings` 非空语义、登录/注册限流契约与测试关闭方式、`CircuitOpenError`）；`工程文档/06` §2 模块接线全景表按 P2 后实况更新 6 行、§3.3 两项遗留标注已闭环；`工程文档/07` §6.2 补 AUDIT-S2-01~05 闭环注记。

### 工程
- CI 后端 job 因依赖漂移全面失败 → 已钳定并定位（`scripts/` 仍不在 ruff 覆盖范围内，待 C 组）。

## [1.2.1] - 2026-11-21

### 配置与文档按实际运行状态校准

- `.env.example`：补齐 compose 实际读取的 `POSTGRES_*` / 端口变量，填好 `TEST_DATABASE_URL`（pantrypilot_test），
  并说明 `TEST_MAINTENANCE_DATABASE_URL` 留空时相关并发测试自动跳过。
- `文档/08` 环境变量表：与 `app/core/config.py` 的 Settings 字段及 compose 变量逐项对齐（8 项 → 17 项）。
- `文档/05` API 清单：与运行中的 OpenAPI 逐条对齐，16 个端点标注「已实现 / 待实现（Sprint 2）」。
- `文档/04` 模块划分：补「实现位置」列，指向实际 endpoint / service / repository / model 文件。
- `文档/07`：补充可执行用例位置（`backend/tests/`）与当前 100 用例全通过的事实。
- 台账：Backlog 状态按实现情况更新、Sprint 进度更新、新登记两个实跑发现的 S1 缺陷、
  R-04/R-06/R-09 状态更新为已缓解。

## [1.2.0] - 2026-11-21

### 统一：容器成为后端唯一受支持的运行环境

通读当前后端实现后确认：团队已把基线定为 **Python 3.11+**（`datetime.UTC`）、`python:3.11-slim` 镜像、
CI 同版本，且测试夹具强制 `TEST_DATABASE_URL` 指向 `pantrypilot_test`、迁移必须先行。
而 Ubuntu 22.04 自带 3.10、jammy 仅有 3.11.0**rc1**（实测装过并卸载，不适合做开发基线），
因此**宿主机 Python 版本不该再是任何人的阻塞项**。据此统一：

- 新增 `scripts/dev.sh`：所有后端操作的唯一入口（up / down / ps / logs / migrate / test-db / test / seed / backup / restore / check / shell / openapi），全部在容器内完成。
- `deploy/docker-compose.yml` 新增 `backend-test` 服务（带开发依赖的镜像 + 源码挂载），容器内跑 pytest 不用重装依赖。
- `backend/Dockerfile` 增加 `INSTALL_DEV` 构建参数，一份 Dockerfile 同时服务运行与测试。
- `scripts/bootstrap.sh` 改为容器优先：Docker 可用即走容器路径；仅当无 Docker 且宿主机 Python ≥ 3.11 时退回 venv 方式。
- `scripts/check_env.sh` 改为容器优先：宿主机 Python < 3.11 记 WARN 而非 FAIL；新增 compose 配置校验、后端容器与健康检查项。
- `开发规范.md` 第 10 节、`团队上手步骤.txt`、`README.md` 全部改写为容器优先流程。

### 修复

- `scripts/seed.py`：三处 INSERT 缺主键 `id`。模型的 UUID 主键是 Python 侧 `default=uuid4`、数据库无默认值，
  裸 SQL 插入必然报 `null value in column "id" ... violates not-null constraint`。已由 Python 生成 id 传入，
  实测演示账号可登录、错密码 401、库存状态正确。
- `docs/test-database-setup.md`：修正步骤顺序（授权脚本按表级权限授权，**必须先迁移出业务表**，
  原顺序会报 `relation "users" does not exist`），并接入 `scripts/dev.sh test-db`。

## [1.1.2] - 2026-11-21

### 修复
- **合并团队 main 后实测发现并修复**：前端 `stores/auth.ts` 登录提交 `username`，而后端 `LoginRequest` 要求 `email`，登录与注册必然失败。已改为登录传 `email`、注册传 `username + email + password`，并与 `文档/05` §10 契约同步（实测：注册返回 token、错误凭据 401、无 token 401、携带 token 可访问受保护接口）。
- `文档/05` §10 认证契约按**已实现代码**重新校准：登录改用 email、有效期改为 `JWT_ACCESS_TOKEN_EXPIRE_MINUTES`（默认 60 分钟）、密码 Argon2id、令牌载荷 `{sub, exp}`。
- 新增 `backend/requirements-dev.txt`（pytest/pytest-cov/ruff/mypy）：此前文档只让成员装 `requirements.txt`，导致新克隆环境里 `pytest` 缺失、自检脚本与测试无法运行；bootstrap、CI、三份说明文档已统一改为同时安装。
- `backend/Dockerfile` 复制 `requirements-dev.txt`，使容器内可临时执行测试（此前镜像内无该文件）。
- `scripts/bootstrap.sh` 补 `ok()` 函数定义（此前报 `ok: 未找到命令`），并在无 docker 组权限时给出可读提示而非直接中断。
- `scripts/check_env.sh` 增加 Python 版本门禁（< 3.11 判 FAIL，因后端使用 `datetime.UTC`）、pytest 缺失检测、`--fast` 模式。

### 变更
- 开发规范 / 团队上手步骤 / README 的 Python 基线由 3.10+ 更正为 **3.11+**，与 `pyproject.toml`、Dockerfile、CI 实际版本一致。
- `.env.example` 合并双方内容：保留团队的 `APP_TIMEZONE`、`JWT_*`、`TEST_*` 配置，并把 `DATABASE_URL` 改为 `localhost`（compose 容器内仍覆盖为 `db:5432`），使宿主机直跑与容器两种方式都可用。

## [1.1.1] - 2026-11-21

### 修复
- **新增 `.dockerignore` 与 `backend/.dockerignore`**：前端镜像构建上下文原本是仓库根目录，会把 226MB 的 `node_modules`、`.git` 以及 **`.env`（含密钥）** 一并发送给 Docker daemon；现已排除，镜像内确认无 `.env`。
- `.env.example` 的 `DATABASE_URL` 由容器名 `db` 改为 `localhost`（compose 容器内仍由 `docker-compose.yml` 覆盖为 `db:5432`），修复宿主机直跑后端连不上数据库。
- `nginx.conf` 补充 `/openapi.json` 代理，此前经 nginx 打开 `/docs` 无法加载接口列表。
- `backend/app/ai/contracts.py`：`storage_location` 由 `str` 改为 `StorageLocation` 枚举（冷藏/冷冻/常温/自定义），与 `文档/06` §4 契约一致。
- `scripts/check_env.sh` 新增 `--fast` 模式（跳过前端 lint/类型/测试，约 15 秒），并修正容器段在无 docker 组权限时静默无输出的问题。

### 变更
- CI 改用 `npm ci`（可重现安装），并新增 `ruff format --check` 检查，与规范中“格式化”要求对齐。
- `文档/05` 新增“10 认证与令牌契约（2026-11-20 冻结）”，冻结注册/登录请求响应结构、`access_token` 命名、JWT 载荷、有效期与鉴权方式，解除前端 `stores/auth.ts` 的字段猜测。
- `文档/08` 附录 A 追加 3 条部署验证结果（镜像内容检查、OpenAPI 代理、宿主机直连数据库）。
- `开发规范.md`、`团队上手步骤.txt`、`README.md` 按实际配置校正：分支保护审批人数为 0（作者可自批自合）、`python3 -m venv` 缺 ensurepip 的提示、`.env` 位于仓库根目录、目标目录布局与归属表。
- `README.md` 当前状态改为“准备阶段已完成，Sprint 1 尚未开工”，不再夸大为“处于 Sprint 1”。

### 新增
- `backend/tests/api/test_errors.py`：统一错误响应结构测试（400/409/404 + request_id），此前该全局异常处理路径无任何测试覆盖。

## [1.1.0] - 2026-11-20

### 变更
- 团队基线由 3 名开发人员调整为 **6 人**（A 前端/产品协调、B 后端/数据、C AI/质量工程，各 2 人），新增 PO 角色（psh，兼 A 组开发），不设专职 SM 与专职测试。
- 新增根目录 `开发规范.md`：分支模型、目录与小组归属、代码规范、接口与迁移规则、测试与 AI 规范、DoD 自检清单、新成员上手步骤。
- 新增 `.gitignore`：忽略依赖与构建产物、密钥、本地数据库、备份、测试产物、个人临时与分析记录文件、Office 临时文件。
- 仓库补齐工程骨架：`backend/`、`frontend/`、`deploy/`、`scripts/`、`.github/workflows/`、`.env.example`。
- `文档/02` 增加"桌面研究（二手资料）"小节，并更新待调研问题的确认状态。
- `文档/01` 人员分工与团队基线改为 6 人；`文档/04` ADR-001 理由同步更新；`文档/07` 测试职责；`文档/09` 交付物责任人。
- `10_工程管理台账.xlsx` 负责人列改为角色标签（A1/A2/B1/B2/C1/C2），风险登记册补充分值与应对，测试用例与 RTM 关联保持一致。

### 移除
- 从版本控制移除 Office 临时锁文件 `文档/~$项目立项书与项目管理计划.docx`。

## [1.0.0] - 2026-11-14

### 新增
- 项目立项书、用户调研方案与 SRS、产品原型说明与交互规格、总体设计、数据库与 API 规范、AI 技术设计与评测方案、测试计划与用例、部署运维与开源交付手册、验收方案与总结模板。
- 可点击低保真原型 `产品原型/index.html`。
- 架构与流程图 `架构图/PantryPilot_架构与流程图.drawio`。
- 工程管理台账 `10_工程管理台账.xlsx`。
- **PPT 分工页按提交记录实名化**（2026-12-24）：B/C 组「待定」替换为实人实证——经 GitHub PR 作者（Zss661=dev/zss、SMoonink-zy=dev/lzy、ConleyDing=dev/dyl、537-tuzi=dev/psh）与按目录 commit 分布（frontend=psh+Conley、backend/{services,api,models}=邹双声、backend/app/ai=lzy、alembic=邹双声）双重核验，与 `工程文档/01` §3.1 实名表一致。
- **台账 RACI 实名回填**（2026-12-24）：`10_工程管理台账.xlsx`「人员与RACI」B1/B2/C1/C2 的「待定」按提交记录证据回填——B1=邹双声（zss）、C1=吕志远（lzy）；B2/C2 如实标注「4 人研发编制下无第二人，职责由 B1/C1 覆盖」（不编造人名）；全簿排查确认无其他人员占位。配套更新：`团队上手步骤.txt` 归属承诺兑现、README 团队行补实名。
- **《01 项目立项书》docx 版人员实名化**（2026-12-24）：与 md 版（PR #134）口径对齐——分工表与人员确认表 B1=邹双声/C1=吕志远，B2/C2 如实标注 4 人编制下无第二人；团队基线三段由「6 人、B/C 各 2 人」更新为「4 人研发编制 + 2 名答辩汇报」（依据 GitHub 作者映射），标题改「人员分工」。
- **旧答辩 PPT 草稿归档**（2026-12-24）：`docs/PPT.md`（12 页 6 人口径早期稿）移至 `docs/archive/PPT-旧版草稿-勿用.md` 并加废弃横幅指向 v3 大纲；`工程文档/10` 答辩材料引用同步指向新大纲与已交付 pptx；答辩大纲 P18 短板句更新为「AI 预研 7 模块中 3 个待专项接线」（P2 已接 usage/validate_drafts/sanitize/熔断）。
- **答辩模拟实录新增**（PR 本批）：docs/答辩模拟实录-20261226.md——按 PPT+讲稿在智能评审系统与 AI 教授完整演练一次的全程实录（46 条请求/23 段教授发言/2 问 2 答全程记录，额度零消耗）。
