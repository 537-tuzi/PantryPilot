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
- [ ] 偏好/采购/AI 页：Sprint 1 偏好/采购属后续 Sprint，AI 三桩显示"Sprint 2 开放"，无 /ai/* 调用。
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

## 门禁
- [ ] `npm run lint && npm run typecheck && npx vitest run && npm run build` 全绿。
- [ ] 无密钥进前端产物；不日志 token/密码。

## 已知限制（披露）
- FR-005 分类筛选 demo 数据必空（seed 不写 ingredient_id，无 catalog 端点）——部分交付待 PO 签字。
- 名称长度创建 80（文档03）/编辑容忍 200（后端）。
- 无服务端登出/刷新；token localStorage 存储。
- Element Plus 全量注册 bundle 偏大（Sprint 1 后可选 tree-shaking）。