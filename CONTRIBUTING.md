# 参与 PantryPilot 的开发

> 本文件是**入口**：完整的团队规则在 [`开发规范.md`](开发规范.md)（分支模型、目录归属、提交规范、
> 测试要求、密钥纪律、提交前自检清单 DoD）。想快速上手请先读
> [`团队上手步骤.txt`](团队上手步骤.txt)，要了解为什么这么做看
> [`README.md`](README.md) 的「项目定位」与「当前状态」。

## 环境准备

需要 **Docker**（唯一受支持的后端运行环境）+ **Node 20+**（前端镜像用 `node:20-alpine`）+ **Python 3.11+**。

```bash
# 1) 首次初始化（生成 .env 与随机 SECRET_KEY；.env 已存在时会跳过生成）
bash scripts/bootstrap.sh

# 2) 起环境
bash scripts/dev.sh up

# 3) 灌演示数据（库存 6 条，含临期/过期样例）
bash scripts/dev.sh seed

# 4) 起前端（热更新，:5200）
cd frontend && npm install && npm run dev
```

> `.env` 缺失时 `dev.sh up` 会**直接报错退出**并提示
> `cp .env.example .env 并设置 SECRET_KEY` —— `SECRET_KEY` 仍是占位符时后端也会拒绝启动。

访问 <http://localhost:5200>。演示账号 `demo@example.com` / `demo12345`（**登录用**，
这个密码强度不足，**不能用于注册**）。

## 跑测试

```bash
# 后端（全量，容器内）
bash scripts/dev.sh test

# 后端（单个用例）
docker compose -f deploy/docker-compose.yml --profile test run --rm -T \
  backend-test python -m pytest tests/api/test_inventory.py -o addopts=

# 前端
cd frontend && npm run lint && npm run typecheck && npm run test && npm run build
```

前端 CI **没有后端也没有浏览器**，所以所有前端单测都必须 **mock 掉 service 层**；
需要真实后端/浏览器的验证走
[`docs/specs/sprint1-manual-integration-checklist.md`](docs/specs/sprint1-manual-integration-checklist.md)
与 `frontend/tests/e2e/` 下的走查脚本（需自备 geckodriver）。

## 提交一个改动

1. **从最新 `main` 切分支**：`git fetch origin && git merge origin/main`，
   再按 [`开发规范.md` §2](开发规范.md) 的分支模型建 `dev/<你的名字>` 或 `feature/<主题>`。
2. **只改属于你的目录**（见 [`开发规范.md` §3](开发规范.md) 的归属表）——
   每个目录只有一个组负责，跨组改动先沟通。
3. **提交信息用 Conventional Commits**：`<type>(<scope>): <说明>`，
   提交前跑一遍 [`开发规范.md` §9](开发规范.md) 的 **DoD 自检清单**。
4. **开 PR**（禁止直接推 `main`），CI 必须全绿；由目录归属方 Review 后合并（Merge commit）。

### 几条容易踩的

- **密钥**：`SECRET_KEY` / `LLM_API_KEY` / `DATABASE_URL` 只存在于服务端环境变量，
  **不进前端产物、日志、截图与文档**。前端只用 `VITE_` 开头的公开变量。
- **Decimal 走字符串**：数量在接口与表单里都是字符串（固定 3 位小数；预算 2 位），
  **不要 parseFloat 往返**。
- **日期按应用时区**（Asia/Shanghai，见 [`docs/adr/0001-app-timezone.md`](docs/adr/0001-app-timezone.md)），
  不要用浏览器本地时间。
- **AI 只给建议**：AI 草稿必须经 Schema 校验 → 业务规则校验 → **用户确认**才写库；
  模型阶段不得写库存。

## 文档与台账

- 需求/设计/接口以**后端代码为权威**；文档滞后于代码时，**改代码并同步登记**，
  不要单方面抹平文档。
- [`10_工程管理台账.xlsx`](10_工程管理台账.xlsx) 是**执行期唯一事实源**
  （人员 RACI、Backlog、Sprint、需求追踪、风险、缺陷、用例）。
  状态栏「待执行/待验收」**只有真实发生后才能改成完成**。

## 许可

本项目自身的许可待团队按课程/交付要求选定（见 `文档/08` §6）。
**依赖侧已实测核对**：除 `psycopg`（LGPL-3.0-only，弱 copyleft，以库的方式使用）外，
全部为宽松许可 —— 清单与复现命令见
[`docs/reviews/2026-12-09-第三方依赖许可清单.md`](docs/reviews/2026-12-09-第三方依赖许可清单.md)。
