# 04 · 数据库详细设计与 API 接口规范

| 属性 | 内容 |
|---|---|
| 文档编号 | `PP-DOC-04` |
| 文档版本 | `v2.0`（答辩定稿版） |
| 对标标准 | GB/T 8567-2006（数据库设计说明 / 接口控制文档）、OpenAPI 3.1 |
| 代码基准 | `main` @ `54f7e76`（Tag `v1.0.0` @ `bcdce12`） |
| 关联前序 | [00 总览与索引](00_工程文档总览与可追溯索引.md)、[02 需求规格](02_需求规格说明书与用户调研分析.md)、[03 概要设计](03_软件概要设计说明书.md) |

---

## 1. 数据库设计总则与命名规约

PantryPilot 后端采用 **PostgreSQL 16 + SQLAlchemy 2.0（Declarative ORM）+ Alembic** 管理持久化数据。截至基准 `54f7e76`，数据库共包含 **13 张业务表** 与 **1 张 Alembic 版本元数据表 `alembic_version`**（合计 14 张表）。

### 1.1 全局设计规约

| 规约维度 | 工程规则 | 代码依据 |
|---|---|---|
| 主键策略 | 所有业务实体统一使用 UUIDv4（`PG_UUID(as_uuid=True)`），无自增整数暴露，避免水平越权枚举 | `backend/app/models/*.py` |
| 约束命名规约 | `Base.metadata` 显式配置 `NAMING_CONVENTION`：`pk_%(table_name)s`、`fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s`、`uq_%(table_name)s_%(column_0_name)s`、`ck_%(table_name)s_%(constraint_name)s`、`ix_%(column_0_label)s` | [`db/base.py`](../backend/app/db/base.py#L4-L14) |
| 审计时间戳 | `TimestampMixin` 为全部 13 张表自动挂载 `created_at` 与 `updated_at`（`TIMESTAMPTZ`, `server_default=now()`） | [`models/common.py`](../backend/app/models/common.py#L7-L13) |
| 高精度数值 | 食材与采购数量统一使用 `NUMERIC(12, 3)`；用户默认预算使用 `NUMERIC(10, 2)`；API 层序列化为定点数字符串避免 `float` 精度漂移 | [`schemas/inventory.py`](../backend/app/schemas/inventory.py#L18-L85)、[`schemas/meal_plan.py`](../backend/app/schemas/meal_plan.py#L11-L16) |
| 时区与状态派生 | 数据库时间戳全为 UTC/带时区 `TIMESTAMPTZ`；库存临期状态 `normal / expiring / expired` **不落库**，读取时按 `APP_TIMEZONE`（默认 `Asia/Shanghai`）当日起算（ADR-0001） | [`domain/expiry.py`](../backend/app/domain/expiry.py#L18-L31) |
| 软删除与不可变流水 | `inventory_items` 通过 `archived_at` 软归档；`shopping_items` 默认置 `status='cancelled'`（仅 `cancelled` 状态允许 `?hard=true` 物理删除）；`inventory_transactions` 与 `ai_invocations` 为 **append-only** 只追加审计表 | [`services/inventory_service.py`](../backend/app/services/inventory_service.py#L169-L190)、[`scripts/provision-app-role.sql`](../scripts/provision-app-role.sql#L49-L56) |
| 租户隔离 | 除共享基础词表 `ingredient_catalog` 与可选 `user_id=NULL` 公共 `recipes` 外，所有业务表均以 `user_id` 强制隔离 | 各 `repositories/*.py` |

---

## 2. 实体关系图（ER Diagram）

下图展示全部 13 张业务表的核心主键、外键与基数关系：

```mermaid
erDiagram
    users ||--o| user_preferences : "1:0..1 饮食偏好"
    users ||--o{ inventory_items : "1:N 拥有库存"
    users ||--o{ inventory_transactions : "1:N 操作流水"
    users |o--o{ recipes : "0..1:N 公共或用户菜谱"
    users ||--o{ meal_plans : "1:N 膳食计划"
    users ||--o{ meal_plan_confirmations : "1:N 确认记录"
    users ||--o{ shopping_items : "1:N 采购清单"
    users ||--o{ ai_invocations : "1:N AI调用审计"

    ingredient_catalog |o--o{ inventory_items : "可选关联 SET NULL"
    ingredient_catalog |o--o{ recipe_ingredients : "可选关联 SET NULL"
    ingredient_catalog |o--o{ shopping_items : "可选关联 SET NULL"

    inventory_items ||--o{ inventory_transactions : "1:N 账本变动"
    inventory_items |o--o{ meal_plan_ingredients : "可选绑定 SET NULL"

    recipes ||--o{ recipe_ingredients : "1:N 配方配料"
    recipes |o--o{ meal_plan_items : "可选引用 SET NULL"

    meal_plans ||--o{ meal_plan_items : "1:N 计划菜品"
    meal_plans ||--o{ meal_plan_confirmations : "1:N 确认操作"
    meal_plans |o--o{ shopping_items : "可选来源计划"

    meal_plan_items ||--o{ meal_plan_ingredients : "1:N 计划用料"
    meal_plan_confirmations |o--o{ inventory_transactions : "operation_id 追溯"

    users {
        uuid id PK
        text username UK
        text email UK
        text password_hash
        boolean is_active
    }
    user_preferences {
        uuid user_id PK, FK
        jsonb dietary_preferences
        jsonb allergens
        jsonb disliked_ingredients
        int default_servings
        numeric default_budget
        int default_cooking_minutes
    }
    ingredient_catalog {
        uuid id PK
        text canonical_name UK
        text category
        text default_unit
    }
    inventory_items {
        uuid id PK
        uuid user_id FK
        uuid ingredient_id FK
        text display_name
        numeric quantity
        text unit
        date purchase_date
        date expiry_date
        text storage_location
        int version
        timestamptz archived_at
    }
    inventory_transactions {
        uuid id PK
        uuid user_id FK
        uuid inventory_item_id FK
        numeric delta_quantity
        text unit
        text reason
        text source_type
        uuid source_id
        uuid operation_id FK
    }
    recipes {
        uuid id PK
        uuid user_id FK
        text name
        text description
        int servings
        int estimated_minutes
        jsonb steps
        varchar source_type
    }
    recipe_ingredients {
        uuid id PK
        uuid recipe_id FK
        uuid ingredient_id FK
        text display_name
        numeric quantity
        text unit
        boolean is_optional
    }
    meal_plans {
        uuid id PK
        uuid user_id FK
        date plan_date
        text title
        jsonb request_constraints
        varchar status
        text ai_provider
        timestamptz confirmed_at
    }
    meal_plan_items {
        uuid id PK
        uuid meal_plan_id FK
        uuid recipe_id FK
        jsonb recipe_snapshot
        int sort_order
    }
    meal_plan_ingredients {
        uuid id PK
        uuid meal_plan_item_id FK
        uuid inventory_item_id FK
        text display_name
        numeric required_quantity
        numeric actual_quantity
        text unit
        boolean is_missing
    }
    meal_plan_confirmations {
        uuid id PK
        uuid user_id FK
        uuid meal_plan_id FK
        text idempotency_key
        text request_hash
        jsonb result_snapshot
    }
    shopping_items {
        uuid id PK
        uuid user_id FK
        text display_name
        uuid ingredient_id FK
        numeric quantity
        text unit
        varchar status
        uuid source_meal_plan_id FK
    }
    ai_invocations {
        uuid id PK
        uuid user_id FK
        text provider
        text model
        text prompt_name
        text prompt_version
        text prompt_checksum
        text structured_mode
        text request_hash
        jsonb result_snapshot
        int input_tokens
        int output_tokens
        boolean usage_present
        int latency_ms
        int attempts
    }
```

---

## 3. 13 张业务表与 `alembic_version` 详细数据字典

> 说明：以下所有表均自动包含 `TimestampMixin` 提供的 `created_at`（`TIMESTAMPTZ NOT NULL DEFAULT now()`）和 `updated_at`（`TIMESTAMPTZ NOT NULL DEFAULT now()`），下文列清单中不再逐行重复。外键 `ON DELETE` 规则均显式定义，杜绝隐式级联误删。

### 3.1 用户与偏好域（2 张表）

#### 1) `users`（用户账户表）
源文件：[`backend/app/models/user.py`](../backend/app/models/user.py)

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `UUID` | PK (`pk_users`), default `uuid4` | 用户唯一标识 |
| `username` | `TEXT` | `NOT NULL`, UNIQUE (`uq_users_username`) | 用户名（注册规范化 trim） |
| `email` | `TEXT` | `NOT NULL`, UNIQUE (`uq_users_email`) | 邮箱（注册/登录小写入库，作为登录主凭据） |
| `password_hash` | `TEXT` | `NOT NULL` | Argon2id（`argon2.low_level.Type.ID`）口令哈希 |
| `is_active` | `BOOLEAN` | `NOT NULL`, `server_default="true"` | 账户激活标志；`false` 时登录返回 `403 FORBIDDEN` |

#### 2) `user_preferences`（用户饮食偏好表）
源文件：[`backend/app/models/preference.py`](../backend/app/models/preference.py)

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `user_id` | `UUID` | PK (`pk_user_preferences`), FK -> `users.id` (`ON DELETE RESTRICT`) | 1:1 关联用户 |
| `dietary_preferences` | `JSONB` | `NOT NULL` | 饮食偏好标签数组 |
| `allergens` | `JSONB` | `NOT NULL` | 过敏原清单（用于服务端与前端双层拦截） |
| `disliked_ingredients` | `JSONB` | `NOT NULL` | 忌口食材清单 |
| `default_servings` | `INTEGER` | `NOT NULL` | 默认每餐份数（接口校验 `1..100`） |
| `default_budget` | `NUMERIC(10, 2)` | `NOT NULL` | 默认餐饮预算（`>= 0`） |
| `default_cooking_minutes` | `INTEGER` | `NOT NULL` | 默认最长烹饪时间（分钟，接口校验 `1..1440`） |

### 3.2 目录与库存账本域（3 张表）

#### 3) `ingredient_catalog`（全局标准食材目录表）
源文件：[`backend/app/models/ingredient.py`](../backend/app/models/ingredient.py)

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `UUID` | PK (`pk_ingredient_catalog`), default `uuid4` | 标准食材 ID |
| `canonical_name` | `TEXT` | `NOT NULL`, UNIQUE (`uq_ingredient_catalog_canonical_name`) | 标准名称 |
| `category` | `TEXT` | `NOT NULL` | 食材分类（用于库存分类筛选） |
| `default_unit` | `TEXT` | `NOT NULL` | 默认计量单位 |

- **函数唯一索引**：`uq_ingredient_catalog_canonical_name_normalized` ON `(lower(btrim(canonical_name)))`（`unique=True`），防止仅因首尾空格或大小写差异写入重复标准食材。

#### 4) `inventory_items`（用户库存批次表）
源文件：[`backend/app/models/inventory.py`](../backend/app/models/inventory.py)

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `UUID` | PK (`pk_inventory_items`), default `uuid4` | 库存批次 ID |
| `user_id` | `UUID` | `NOT NULL`, FK -> `users.id` (`ON DELETE RESTRICT`) | 所属用户 |
| `ingredient_id` | `UUID` | `NULL`, FK -> `ingredient_catalog.id` (`ON DELETE SET NULL`) | 匹配到的标准目录 ID（自由文本可空） |
| `display_name` | `TEXT` | `NOT NULL` | 展示名称 |
| `quantity` | `NUMERIC(12, 3)` | `NOT NULL`, CHECK `quantity >= 0` (`ck_inventory_items_quantity_nonnegative`) | 当前剩余数量 |
| `unit` | `TEXT` | `NOT NULL` | 计量单位（创建后不可直接改单位，需走盘点/新增） |
| `purchase_date` | `DATE` | `NULL` | 购买日期 |
| `expiry_date` | `DATE` | `NULL` | 到期日期 |
| `storage_location` | `TEXT` | `NULL` | 存放位置（如冷藏/冷冻/常温/自定义） |
| `version` | `INTEGER` | `NOT NULL` | 应用层维护的乐观锁版本号（创建置 `1`，每次更新 `+1`） |
| `archived_at` | `TIMESTAMPTZ` | `NULL` | 软归档时间戳；非空条目不参与常规检索、首页汇总与 AI 上下文 |

- **二级索引**：`ix_inventory_items_user_id_expiry_date` ON `(user_id, expiry_date)`；`ix_inventory_items_user_id_ingredient_id` ON `(user_id, ingredient_id)`。

#### 5) `inventory_transactions`（库存变动不可变账本表 · append-only）
源文件：[`backend/app/models/inventory.py`](../backend/app/models/inventory.py)

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `UUID` | PK (`pk_inventory_transactions`), default `uuid4` | 流水 ID |
| `user_id` | `UUID` | `NOT NULL`, FK -> `users.id` (`ON DELETE RESTRICT`) | 所属用户 |
| `inventory_item_id` | `UUID` | `NOT NULL`, FK -> `inventory_items.id` (`ON DELETE RESTRICT`) | 关联库存批次 |
| `delta_quantity` | `NUMERIC(12, 3)` | `NOT NULL` | 变动增量（入库为正、消耗/扣减为负、元数据留痕为 `0.000`） |
| `unit` | `TEXT` | `NOT NULL` | 与批次一致的单位快照 |
| `reason` | `VARCHAR` | `NOT NULL`, CHECK `reason IN ('add', 'adjust', 'consume', 'meal_plan_deduction')` | 变动原因 |
| `source_type` | `VARCHAR` | `NOT NULL`, CHECK `source_type IN ('manual', 'ai', 'import')` | 变更来源 |
| `source_id` | `UUID` | `NULL` | 可选来源对象 ID |
| `operation_id` | `UUID` | `NULL`, FK -> `meal_plan_confirmations.id` (`ON DELETE RESTRICT`) | 膳食计划确认幂等记录 ID |

- **检查约束**：`ck_inventory_transactions_reason_allowed_values`、`ck_inventory_transactions_source_type_allowed_values`。
- **二级索引**：`ix_inventory_transactions_operation_id` ON `(operation_id)`；`ix_inventory_transactions_user_id_inventory_item_id_created_at` ON `(user_id, inventory_item_id, created_at)`。

### 3.3 菜谱与膳食规划域（5 张表）

#### 6) `recipes`（菜谱表）
源文件：[`backend/app/models/recipe.py`](../backend/app/models/recipe.py)

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `UUID` | PK (`pk_recipes`), default `uuid4` | 菜谱 ID |
| `user_id` | `UUID` | `NULL`, FK -> `users.id` (`ON DELETE RESTRICT`) | 为 `NULL` 时代表系统共享菜谱，非空为用户私有 |
| `name` | `TEXT` | `NOT NULL` | 菜名 |
| `description` | `TEXT` | `NOT NULL` | 简介 |
| `servings` | `INTEGER` | `NOT NULL` | 份数 |
| `estimated_minutes` | `INTEGER` | `NOT NULL` | 预计烹饪耗时（分钟） |
| `steps` | `JSONB` | `NOT NULL` | 烹饪步骤 JSON 数组 |
| `source_type` | `VARCHAR` | `NOT NULL`, CHECK `source_type IN ('manual', 'ai', 'import')` (`ck_recipes_source_type_allowed_values`) | 来源类型 |

#### 7) `recipe_ingredients`（菜谱标准配料表）
源文件：[`backend/app/models/recipe.py`](../backend/app/models/recipe.py)

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `UUID` | PK (`pk_recipe_ingredients`), default `uuid4` | 配料 ID |
| `recipe_id` | `UUID` | `NOT NULL`, FK -> `recipes.id` (`ON DELETE RESTRICT`) | 所属菜谱 |
| `ingredient_id` | `UUID` | `NULL`, FK -> `ingredient_catalog.id` (`ON DELETE SET NULL`) | 标准食材引用 |
| `display_name` | `TEXT` | `NOT NULL` | 配料展示名称 |
| `quantity` | `NUMERIC(12, 3)` | `NOT NULL` | 需求数量 |
| `unit` | `TEXT` | `NOT NULL` | 单位 |
| `is_optional` | `BOOLEAN` | `NOT NULL` | 是否可选配料 |

#### 8) `meal_plans`（膳食计划主表）
源文件：[`backend/app/models/meal_plan.py`](../backend/app/models/meal_plan.py)

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `UUID` | PK (`pk_meal_plans`), default `uuid4` | 计划 ID |
| `user_id` | `UUID` | `NOT NULL`, FK -> `users.id` (`ON DELETE RESTRICT`) | 所属用户 |
| `plan_date` | `DATE` | `NOT NULL` | 计划目标日期 |
| `title` | `TEXT` | `NOT NULL` | 计划标题 |
| `request_constraints` | `JSONB` | `NOT NULL` | 生成约束原文（另存放内部保留键 `_idempotency_key`、`_ai_warnings`、`_ai_constraint_notes`，详情接口对外返回前剥离） |
| `status` | `VARCHAR` | `NOT NULL`, CHECK `status IN ('draft', 'confirmed')` (`ck_meal_plans_status_allowed_values`) | 状态机：`draft`（草稿）→ `confirmed`（已确认） |
| `ai_provider` | `TEXT` | `NOT NULL` | 来源标识（真实提供商名 / `manual` / `import`） |
| `confirmed_at` | `TIMESTAMPTZ` | `NULL` | 确认扣减完成时间戳 |

- **二级索引**：`ix_meal_plans_user_id_plan_date_status` ON `(user_id, plan_date, status)`。

#### 9) `meal_plan_items`（膳食计划菜品明细表）
源文件：[`backend/app/models/meal_plan.py`](../backend/app/models/meal_plan.py)

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `UUID` | PK (`pk_meal_plan_items`), default `uuid4` | 计划菜品行 ID |
| `meal_plan_id` | `UUID` | `NOT NULL`, FK -> `meal_plans.id` (`ON DELETE RESTRICT`) | 所属计划 |
| `recipe_id` | `UUID` | `NULL`, FK -> `recipes.id` (`ON DELETE SET NULL`) | 关联结构化菜谱（AI 现造菜谱时为 `NULL`） |
| `recipe_snapshot` | `JSONB` | `NOT NULL` | 生成时刻的菜谱快照（含名称、份数、耗时、步骤、原始配料） |
| `sort_order` | `INTEGER` | `NOT NULL` | 展示顺序 |

#### 10) `meal_plan_ingredients`（膳食计划用料分配与缺口表）
源文件：[`backend/app/models/meal_plan.py`](../backend/app/models/meal_plan.py)

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `UUID` | PK (`pk_meal_plan_ingredients`), default `uuid4` | 计划用料行 ID |
| `meal_plan_item_id` | `UUID` | `NOT NULL`, FK -> `meal_plan_items.id` (`ON DELETE RESTRICT`) | 所属计划菜品 |
| `inventory_item_id` | `UUID` | `NULL`, FK -> `inventory_items.id` (`ON DELETE SET NULL`) | 绑定到的库存批次 ID（`AIService._build_ingredient` 先按精确 `(name.casefold(), unit)` 匹配；仅当 AI 输出的 `unit` 为空时，再按 `name.casefold()` 检索并取排序后的首个候选批次） |
| `display_name` | `TEXT` | `NOT NULL` | 用料名称 |
| `required_quantity` | `NUMERIC(12, 3)` | `NOT NULL` | 需求数量（AI 返回 `None` 暂存为 `0` 并在 `is_missing` 标缺） |
| `actual_quantity` | `NUMERIC(12, 3)` | `NULL` | 用户确认时实际核销的用量（确认前为 `NULL`） |
| `unit` | `TEXT` | `NOT NULL` | 用料单位（可能为空字符串 `""` 以待前端或采购补充） |
| `is_missing` | `BOOLEAN` | `NOT NULL` | 是否存在库存缺口；确认后按 `actual_quantity < required_quantity` 或未包含于确认项重构 |

#### 11) `meal_plan_confirmations`（膳食计划确认幂等快照表）
源文件：[`backend/app/models/meal_plan_confirmation.py`](../backend/app/models/meal_plan_confirmation.py)

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `UUID` | PK (`pk_meal_plan_confirmations`), default `uuid4` | 确认操作 ID（被 `inventory_transactions.operation_id` 引用） |
| `user_id` | `UUID` | `NOT NULL`, FK -> `users.id` (`ON DELETE RESTRICT`) | 所属用户 |
| `meal_plan_id` | `UUID` | `NOT NULL`, FK -> `meal_plans.id` (`ON DELETE RESTRICT`) | 目标计划 ID |
| `idempotency_key` | `TEXT` | `NOT NULL` | 客户端传入并经 UUID 规范化的幂等键 |
| `request_hash` | `TEXT` | `NOT NULL` | 经排序归一后请求体的 SHA-256 十六进制摘要（用于防同 Key 不同载荷篡改重放） |
| `result_snapshot` | `JSONB` | `NOT NULL` | 完整确认响应 JSON 快照；重放时原样反序列化返回 |

- **唯一约束**：`UniqueConstraint("user_id", "idempotency_key", name="user_idempotency_key")`（按请求者隔离幂等命名空间）。

### 3.4 采购、AI 审计与迁移元数据域（2 张业务表 + `alembic_version`）

#### 12) `shopping_items`（采购清单表）
源文件：[`backend/app/models/shopping.py`](../backend/app/models/shopping.py)

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `UUID` | PK (`pk_shopping_items`), default `uuid4` | 采购项 ID |
| `user_id` | `UUID` | `NOT NULL`, FK -> `users.id` (`ON DELETE RESTRICT`) | 所属用户 |
| `display_name` | `TEXT` | `NOT NULL` | 采购食材名称 |
| `ingredient_id` | `UUID` | `NULL`, FK -> `ingredient_catalog.id` (`ON DELETE SET NULL`) | 标准食材 ID |
| `quantity` | `NUMERIC(12, 3)` | `NOT NULL`, CHECK `quantity > 0` | 待采买正数量 |
| `unit` | `TEXT` | `NOT NULL` | 采购单位 |
| `status` | `VARCHAR` | `NOT NULL`, CHECK `status IN ('pending', 'purchased', 'cancelled')` (`ck_shopping_items_status_allowed_values`) | 状态机（`cancelled` 为终态，只读幂等，详见 §5.3） |
| `source_meal_plan_id` | `UUID` | `NULL`, FK -> `meal_plans.id` (`ON DELETE RESTRICT`) | 由已确认膳食计划缺口导入时的来源计划 ID |

- **二级索引**：`ix_shopping_items_user_id_status_created_at` ON `(user_id, status, created_at)`。
- **工程事实说明（约束命名细节）**：ORM 模型声明 `CheckConstraint("quantity > 0", name="quantity_positive")`，而迁移脚本 `20261121_0002` 调用 `op.create_check_constraint("ck_shopping_items_quantity_positive", ...)` 时触发了 `Base.metadata` 的 `ck_%(table_name)s_%(constraint_name)s` 前缀模板，导致 PostgreSQL 中实际落地约束名为 `ck_shopping_items_ck_shopping_items_quantity_positive`（参见 [CLAUDE.md](../CLAUDE.md) §10 #26，已记录但因无运行副作用而保留迁移历史不变）。

#### 13) `ai_invocations`（AI 调用审计表 · append-only）
源文件：[`backend/app/models/ai_invocation.py`](../backend/app/models/ai_invocation.py)

| 字段 | 类型 | 约束 / 默认值 | 说明 |
|---|---|---|---|
| `id` | `UUID` | PK (`pk_ai_invocations`), default `uuid4` | 审计记录 ID |
| `user_id` | `UUID` | `NOT NULL`, FK -> `users.id` (`ON DELETE RESTRICT`) | 触发调用的用户 |
| `provider` | `TEXT` | `NOT NULL` | Provider 标识（如 `openai-compatible`，绝不含 API Key） |
| `model` | `TEXT` | `NOT NULL` | 实际请求的模型名 |
| `prompt_name` | `TEXT` | `NOT NULL` | 模板标识（`ingredient_draft` / `meal_plan`） |
| `prompt_version` | `TEXT` | `NOT NULL` | 由 `prompt_registry.LOCKED_VERSIONS` 锁定的落库版本号（当前写入 `"v1"`；注：`OpenAICompatibleProvider.prompt_version` 属性另向 API 响应返回 `"ingredient_draft.v1"` 等全称标识） |
| `prompt_checksum` | `TEXT` | `NOT NULL` | 由 `prompt_registry.render()` 对当前 **system 模板常量**计算的 SHA-256 前 16 位十六进制（不含 `prompts.py` user 消息构造函数），用于查出「就地改了指令却没升版本号」 |
| `structured_mode` | `TEXT` | `NOT NULL` | 最终生效的结构化输出档位（`json_object` / `prompt_embedded`） |
| `request_hash` | `TEXT` | `NOT NULL` | 规范化请求体 SHA-256 前 32 位（**用户输入原文不落库**） |
| `result_snapshot` | `JSONB` | `NOT NULL` | 模型结构化返回快照 |
| `input_tokens` | `INTEGER` | `NOT NULL`（DDL 无 `server_default`；ORM 默认 `0`） | 输入 Token 数 |
| `output_tokens` | `INTEGER` | `NOT NULL`（DDL 无 `server_default`；ORM 默认 `0`） | 输出 Token 数 |
| `usage_present` | `BOOLEAN` | `NOT NULL`（DDL 无 `server_default`；ORM 默认 `False`） | 上游/运行时是否传回可用量；区分「未采集到」与「零消耗」 |
| `latency_ms` | `INTEGER` | `NOT NULL`（DDL 无 `server_default`；ORM 默认 `0`） | 服务层统计的模型调用端到端耗时（毫秒） |
| `attempts` | `INTEGER` | `NOT NULL`（DDL 无 `server_default`；ORM 默认 `1`） | 包含 400 参数降档重试在内的总 HTTP 尝试次数 |

- **二级索引**：`ix_ai_invocations_user_id_created_at` ON `(user_id, created_at)`。

#### 14) `alembic_version`（Alembic 迁移状态表）
- 系统保留表（非业务建模表），仅含 `version_num VARCHAR(32) PK`，当前基准环境头部版本为 `20261212_0003`。

---

## 4. Alembic 迁移链与数据库最小权限模型

### 4.1 线性迁移历史（无分叉）

| 版本号 | 前驱版本 | 变更内容与脚本路径 |
|---|---|---|
| `20261120_0001` | `None` | 初始化前 12 张核心业务表、全部外键/检查/唯一约束与二级索引；含 `ingredient_catalog` 归一化函数索引 [`20261120_0001_initial_business_schema.py`](../backend/alembic/versions/20261120_0001_initial_business_schema.py) |
| `20261121_0002` | `20261120_0001` | 为 `shopping_items` 追加正数量检查约束 `quantity > 0` [`20261121_0002_add_shopping_quantity_check.py`](../backend/alembic/versions/20261121_0002_add_shopping_quantity_check.py) |
| `20261212_0003` (`HEAD`) | `20261121_0002` | 新建 `ai_invocations` 审计表及 `ix_ai_invocations_user_id_created_at` 索引 [`20261212_0003_add_ai_invocations.py`](../backend/alembic/versions/20261212_0003_add_ai_invocations.py) |

### 4.2 PostgreSQL 最小权限三角色隔离

为落实纵深防御（数据库账号被应用漏洞利用时也不得篡改历史账本或表结构），项目提供独立角色授权脚本：

| 数据库角色 | 权限脚本 | 权限边界 | 适用场景 |
|---|---|---|---|
| `pantrypilot_owner` | [`scripts/provision-app-role.sql`](../scripts/provision-app-role.sql) | 业务数据库与 DDL 所有者（无 `SUPERUSER`、`NOLOGIN` 或迁移专用） | 仅用于执行 `alembic upgrade head` |
| `pantrypilot_app` | [`scripts/provision-app-role.sql`](../scripts/provision-app-role.sql) | `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`；撤销 `public` schema `CREATE`；常规表仅 `SELECT, INSERT, UPDATE, DELETE`（无 `TRUNCATE`）；**对 `inventory_transactions` 与 `ai_invocations` 显式撤销所有后仅授予 `SELECT, INSERT`**（由 [`test_db_privileges.py`](../backend/tests/api/test_db_privileges.py) 回归验证） | 线上/生产级后端应用运行账号（迁移后须执行该脚本刷新新表授权） |
| `pantrypilot_test_maintenance` | [`scripts/provision-test-maintenance-role.sql`](../scripts/provision-test-maintenance-role.sql) | 仅向测试清理账户授予指定 6 张业务表的 `SELECT, DELETE` 与 `inventory_transactions` 的 `SELECT`（供 [`test_inventory.py`](../backend/tests/api/test_inventory.py#L640) 与 [`test_meal_plan_confirm.py`](../backend/tests/api/test_meal_plan_confirm.py#L484) 执行并发集成测试后置清理） | 自动化并发集成测试 |

---

## 5. 并发控制、幂等与事务设计

### 5.1 库存并发控制：版本乐观锁 + 账本双轨留痕

`InventoryService` 对单条库存批量的更新与归档采用 **应用层显式版本号 + SQL `WHERE` 条件原子比较更新**：
1. 读取前校验 `payload.expected_version == item.version`，不一致立即抛 `409 STATE_CONFLICT`。
2. `InventoryRepository.update_fields()` 执行 `UPDATE inventory_items SET ..., version = expected_version + 1 WHERE id = :item_id AND user_id = :user_id AND version = :expected_version`（`synchronize_session=False`）。若 `rowcount == 0` 则证明并发请求已抢先推进版本，同样抛 `409 STATE_CONFLICT`。
3. **账本流水审计细则**（[`inventory_service.py`](../backend/app/services/inventory_service.py#L118-L164)）：
   - 当数量发生变化（`quantity_delta != 0`）时，用 `reason_direction_error` 强校验方向（`add` 必须 `> 0`，`consume` 必须 `< 0`，`adjust` 双向允许），写入 1 条 `inventory_transactions`；
   - 当名称、购买/到期日期或存储位置变更（`metadata_changed=True`）时，请求也必须传非空 `reason`，并**额外写入 1 条 `delta_quantity=0.000, reason='adjust'` 流水记录**；因此若同一次 `PATCH` 同时改了数量和元数据，将记入 2 条同事务流水。
4. `DELETE /inventory/{id}` 在已归档（`archived_at IS NOT NULL`）或并发竞争刚完成归档时均按**幂等成功（204）**返回并保留首次 `archived_at`；仅当未归档且版本号碰撞时返回 `409 STATE_CONFLICT`。

### 5.2 膳食计划生成幂等与确认扣减悲观锁协议

1. **生成草稿阶段（`POST /api/v1/ai/meal-plans`）**：
   - 当携带可选请求头 `Idempotency-Key`（校验合法 UUID）时，先在 PostgreSQL 内执行事务级咨询锁 `SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))`（锁键为 `meal-plan:{user_id}:{idempotency_key}`）；
   - 若已存在对应草稿，则按 `request_constraints` 中存档的 `_ai_warnings` 与 `_ai_constraint_notes` 原样重放 `MealPlanDraftResponse` 并 `rollback()` 只读事务，**不重复调用外部大模型**；若对应计划已 `confirmed`，直接返回 `409 STATE_CONFLICT`。
   - 否则调用模型并校验证据，在**同一数据库事务**中写入 `meal_plans`、`meal_plan_items`、`meal_plan_ingredients` 与旁路审计 `ai_invocations`。
2. **计划确认与库存扣减（`POST /api/v1/meal-plans/{plan_id}/confirm`）**：严格按以下 6 步锁定顺序执行，从根本上杜绝死锁与双扣（详见 [ADR-0002](../docs/adr/0002-meal-plan-confirmation.md) 与 [`meal_plan_service.py`](../backend/app/services/meal_plan_service.py#L140-L276)）：
   1. **锁定计划行**：`meal_plans ... FOR UPDATE` 串行化同一计划的并发确认；不存在返回 `404`。
   2. **先判幂等表，再判计划状态**：查询 `(user_id, idempotency_key)` 是否已存在确认记录——若存在且 `request_hash` 相同，原样重放 `result_snapshot`（解决「已确认后客户端超时重试误报 409」问题）；若 `request_hash` 不同，返回 `409 STATE_CONFLICT`。
   3. **状态与所有权校验**：仅 `plan.status == "draft"` 允许继续（否则 `409`）；校验全部请求项均属于该计划、绑定的 `inventory_item_id` 与 `unit` 均严格一致（不做隐式单位换算，否则 `400 VALIDATION_ERROR`）。
   4. **按批聚合并按 UUID 升序加悲观锁**：一个库存批次可能供给同一计划多道菜品，先按 `inventory_item_id` 累加总量 `totals`，再对 `sorted(totals, key=str)` 执行 `SELECT ... FOR UPDATE`，确保多线程多批次交错扣减的**加锁全序一致（零死锁）**。
   5. **存在、未归档与余量检查**：`len(rows) != len(ordered_ids)` → `404`；`row.archived_at is not None` → `409 STATE_CONFLICT`；`row.quantity < total` → `409 INSUFFICIENT_STOCK`。
   6. **落盘确认记录、扣减库存与账本**：先写入 `meal_plan_confirmations` 并 `flush()`（捕获唯一键 `IntegrityError` 并发兜底重放），再更新 `meal_plan_ingredients.actual_quantity/is_missing`、递减 `inventory_items.quantity` 并递增 `version`、写入 `reason='meal_plan_deduction'` 流水（绑定 `operation_id`）、标记 `plan.status='confirmed'` 后一次性 `db.commit()`。

### 5.3 采购状态机与缺口导入幂等

- **状态流转守卫**（[`domain/shopping.py`](../backend/app/domain/shopping.py#L6-L17)）：
  - 允许迁移：`pending -> {purchased, cancelled}`、`purchased -> {cancelled}`；`cancelled` 为终态（不可恢复为 `pending`/`purchased`）；目标状态等于当前状态视为幂等成功（200）。非法状态转换抛 `409 STATE_CONFLICT`。
  - 删除策略：`DELETE /shopping-items/{item_id}` 默认软置为 `cancelled`（204）；仅当 `?hard=true` 且当前已是 `cancelled` 时物理删除，否则抛 `409 STATE_CONFLICT`。
- **缺口一键导入幂等**（[`shopping_service.py`](../backend/app/services/shopping_service.py#L124-L198)）：对源 `meal_plan` 加行锁并要求 `status == "confirmed"`；按 `(ingredient_id | display_name.casefold(), unit)` 合并本计划内缺口正差额 `required - actual`，并与该用户已存在的 `source_meal_plan_id == plan.id` 采购条目键集合比对去重，返回 `created_count` 与 `skipped_count`。

---

## 6. 全局 HTTP 协议与错误码全集

### 6.1 公共请求与响应约定

| 协议项 | 工程约定 | 代码依据 |
|---|---|---|
| 基础路径前缀 | 业务接口统一挂载于 `/api/v1`；根路径额外提供 `/health` 供容器探活；OpenAPI 文档 `/docs`、`/openapi.json` | [`main.py`](../backend/app/main.py#L27-L65) |
| 请求追踪头 | 全链路中间件读取客户端 `X-Request-ID`（缺省自动生成 UUID 十六进制），写入上下文日志并透传响应头 `X-Request-ID` 与错误体 `request_id` | [`main.py`](../backend/app/main.py#L45-L52)、[`core/errors.py`](../backend/app/core/errors.py#L140-L163) |
| 身份鉴权 | `Authorization: Bearer <JWT>`，算法 `HS256`，有效期 `JWT_ACCESS_TOKEN_EXPIRE_MINUTES`（默认 60 分钟），负载含 `sub`（UUID）与 `exp` | [`core/security.py`](../backend/app/core/security.py#L40-L55) |
| 统一错误响应体 | `{"code": "<ERROR_CODE>", "message": "<summary>", "request_id": "<rid>", "details": {...}}`（仅 `details` 非空时出现；Pydantic `RequestValidationError` 统一脱敏为 `"Request validation failed"`，防止密码或敏感字段回显） | [`core/errors.py`](../backend/app/core/errors.py#L150-L170) |

### 6.2 错误异常类与错误码全集（17 个异常子类 / 16 个唯一错误码）

源文件：[`backend/app/core/errors.py`](../backend/app/core/errors.py#L18-L138)

| # | HTTP Status | 错误码 `code` | 后端异常类 | 典型触发场景与前端处理契约 |
|---|---|---|---|---|
| 1 | `400` | `VALIDATION_ERROR` | `AppError` / `ValidationError` | Pydantic 参数格式校验失败（脱敏统一文案）、数量/原因方向矛盾、AI 膳食计划命中过敏原/忌口（附带 `details.conflicts`）、非法 UUID 格式 `Idempotency-Key` |
| 2 | `401` | `UNAUTHENTICATED` | `UnauthenticatedError` | JWT 缺失/签名无效/过期、用户被禁用前预检或登录凭据错误（注意：登录端点 401 不触发前端全局跳登录重定向） |
| 3 | `402` | `AI_QUOTA_EXHAUSTED` | `AIQuotaExceededError` | 外部模型厂商返回 402 或结构化 `insufficient_balance` / `insufficient_quota` 等额度耗尽标记；前端明确提示充值/换服务商，不建议盲目重试 |
| 4 | `403` | `FORBIDDEN` | `ForbiddenError` | 用户账户已被停用（`is_active=false`）或框架级 403 |
| 5 | `404` | `RESOURCE_NOT_FOUND` | `ResourceNotFoundError` | 用户未配置偏好（前端视作首设正常空态，非故障）、资源不存在或归属于其他用户（越权访问统一返回 404 防枚举） |
| 6 | `405` | `METHOD_NOT_ALLOWED` | `MethodNotAllowedError` | HTTP 方法不支持 |
| 7 | `409` | `INSUFFICIENT_STOCK` | `InsufficientStockError` | `confirm` 时某绑定批次 `quantity < aggregated_total`；前端刷新最新余量并保留用户输入重试 |
| 8 | `409` | `STATE_CONFLICT` | `StateConflictError` / `ConflictError` | **两类同义异常类映射同一错误码**：注册邮箱/用户名重复、`PATCH`/`DELETE` 乐观锁版本冲突、`confirm` 计划已确认或批次已归档、同一 `Idempotency-Key` 载荷 hash 不一致、采购单非法状态流转或对未取消条目执行 `hard=true` 删除 |
| 9 | `422` | `AI_OUTPUT_INVALID` | `AIOutputInvalidError` | 模型返回非 JSON、缺少顶层字段或违反 Pydantic/业务结构约束（携带 `details.fields` 失败字段路径但不回显模型原文） |
| 10 | `429` | `RATE_LIMITED` | `RateLimitedError` | 模型厂商限流（`429`），可选含 `details.retry_after_seconds` |
| 11 | `500` | `INTERNAL_SERVER_ERROR` | `InternalServerError` | 未捕获服务端异常（异常堆栈脱敏写入日志，对外不暴露内部错误细节） |
| 12 | `502` | `AI_PROVIDER_ERROR` | `AIProviderError` | 模型网关 5xx、网络请求失败、配置不完整直连异常等通用上游故障 |
| 13 | `502` | `AI_NOT_CONFIGURED` | `AINotConfiguredError` | 本实例未配置完整 `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL`；前端区分运营配置指引而非提示终端用户「稍后重试」 |
| 14 | `502` | `AI_AUTH_FAILED` | `AIAuthError` | 模型服务商返回 401 或鉴权失败错误码；**刻意不用 HTTP 401** 以免误触前端全局登录过期注销 |
| 15 | `504` | `AI_TIMEOUT` | `AITimeoutError` | 上游 HTTP 超时或厂商 `408`/`504` 响应 |
| 16 | `其他` | `HTTP_ERROR` | `HttpError` | 兜底承载未单独映射的 `StarletteHTTPException` 原始状态码 |

---

## 7. 全量 24 个 REST API 端点规格清单

Router 源码：[`backend/app/api/v1/router.py`](../backend/app/api/v1/router.py) + [`backend/app/main.py`](../backend/app/main.py)

### 7.1 健康检查与认证账户（4 公开 + 3 个人端点 = 7 个）

| # | Method & Path | 鉴权 | 状态码 | 请求参数 / Schema | 响应 Schema / 核心行为 | 常见错误码 |
|---|---|---|---|---|---|---|
| 1 | `GET /health` | 公开 | `200` | 无 | `{"status":"ok","version":"1.1.0"}`（容器与 Nginx 探活） | — |
| 2 | `GET /api/v1/health` | 公开 | `200` | 无 | `HealthResponse` (`status`, `version`, `environment`) | — |
| 3 | `POST /api/v1/auth/register` | 公开 | `201` | `RegisterRequest`: `username` (1..100, non-blank), `email`, `password` (8..128, 含大小写字母与数字) | `TokenResponse` (`access_token`, `token_type="bearer"`, `expires_in`, `user`) | `400`, `409 STATE_CONFLICT` |
| 4 | `POST /api/v1/auth/login` | 公开 | `200` | `LoginRequest`: `email`, `password` (8..128) | `TokenResponse`；未知邮箱执行 `_DUMMY_PASSWORD_HASH` Argon2id 校验防计时侧信道 | `400`, `401 UNAUTHENTICATED`, `403 FORBIDDEN` |
| 5 | `GET /api/v1/users/me` | Bearer | `200` | 无 | `UserResponse` (`id`, `username`, `email`, `is_active`，不含口令哈希) | `401` |
| 6 | `GET /api/v1/users/me/preferences` | Bearer | `200` | 无 | `PreferenceResponse`；未配置过的用户明确返回 `404` | `401`, `404 RESOURCE_NOT_FOUND` |
| 7 | `PUT /api/v1/users/me/preferences` | Bearer | `200` | `PreferencePayload`: `dietary_preferences`、`allergens`、`disliked_ingredients`（均允许空数组 `[]`，列表内元素不得为空白）+ `default_servings`(1..100) + `default_budget`(>=0, 10位含2位小数) + `default_cooking_minutes`(1..1440) | `PreferenceResponse`（upsert 语义） | `400`, `401` |

### 7.2 食材库存管理与首页看板（7 库存 + 1 看板 = 8 个）

| # | Method & Path | 鉴权 | 状态码 | 请求参数 / Schema | 响应 Schema / 核心行为 | 常见错误码 |
|---|---|---|---|---|---|---|
| 8 | `GET /api/v1/inventory` | Bearer | `200` | Query: `page`(>=1, def 1), `page_size`(1..100, def 20), `name`(<=200), `category`(<=100), `status`(`normal`/`expiring`/`expired`), `include_archived`(bool, def false) | `InventoryListResponse` (`items`, `page`, `page_size`, `total`)；按 `expiry_date ASC NULLS LAST, created_at DESC, id ASC` 排序 | `400`, `401` |
| 9 | `POST /api/v1/inventory` | Bearer | `201` | `InventoryCreatePayload`: `display_name`(1..200), `quantity`(>0, `Numeric(12,3)`), `unit`(1..32), `ingredient_id`?, `purchase_date`?, `expiry_date`?, `storage_location`(<=100)? | `InventoryResponse`（`version=1`；未传 `ingredient_id` 时自动按标准名称匹配目录；同步记入 `add` 流水） | `400`, `401`, `404`（显式目录 ID 不存在） |
| 10 | `GET /api/v1/inventory/expiring` | Bearer | `200` | 无 | **裸列表 `list[InventoryResponse]`**（注意路由注册在 `/{item_id}` 之前）：返回未归档且 `quantity > 0` 且 `expiry_date <= today + 3`（含已过期与临期） | `401` |
| 11 | `GET /api/v1/inventory/categories` | Bearer | `200` | 无 | 裸列表 `list[str]`（去重升序的标准食材分类列表） | `401` |
| 12 | `GET /api/v1/inventory/{item_id}` | Bearer | `200` | Path `item_id: UUID` | `InventoryResponse`（仅返回未归档的本人记录） | `400`, `401`, `404` |
| 13 | `PATCH /api/v1/inventory/{item_id}` | Bearer | `200` | `InventoryUpdatePayload`: `expected_version`(>=1, 必填), 可选 `display_name`/`quantity`(>=0)/`purchase_date`/`expiry_date`/`storage_location`/`reason`(`add`/`adjust`/`consume`) | `InventoryResponse`（乐观锁版本比对；任一业务改动均须提供合法 `reason` 并记入 `inventory_transactions`） | `400`, `401`, `404`, `409 STATE_CONFLICT` |
| 14 | `DELETE /api/v1/inventory/{item_id}` | Bearer | `204` | Path `item_id: UUID` | 空响应体；软归档写入 `archived_at`，重复归档幂等成功 | `400`, `401`, `404`, `409 STATE_CONFLICT` |
| 15 | `GET /api/v1/dashboard/summary` | Bearer | `200` | 无 | `DashboardSummaryResponse` (`statistics_date`, `inventory_count`, `expiring_count`, `expired_count`)，统计口径仅含未归档且 `quantity > 0` | `401` |

### 7.3 AI 辅助生成与膳食计划闭环（4 个）

| # | Method & Path | 鉴权 | 状态码 | 请求参数 / Schema | 响应 Schema / 核心行为 | 常见错误码 |
|---|---|---|---|---|---|---|
| 16 | `POST /api/v1/ai/ingredient-drafts` | Bearer | `200` | `AiIngredientDraftRequest`: `text` (1..2000, non-blank) | `AiIngredientDraftListResponse` (`drafts[]`, `requires_confirmation=true`, `provider`, `prompt_version`, `warnings=[]`)；不写库存表，旁路审计落库 `ai_invocations` | `400`, `401`, `402`, `422`, `429`, `502`, `504` |
| 17 | `POST /api/v1/ai/meal-plans` | Bearer | `201` | Header `Idempotency-Key`（可选 UUID）；Body `MealPlanDraftRequest`: `plan_date`, `meals`(1..7), `servings`(1..12), `max_cooking_minutes`(1..600)?, `use_expiring_first`(def true), `note`(<=500)? | `MealPlanDraftResponse` (`id`, `plan_date`, `title`, `status="draft"`, `ai_provider`, `warnings`, `constraint_notes`, `requires_confirmation=true`, `expires_at`)；执行服务端过敏原/忌口硬校验；重放同 Key 原样返回并跳过重复模型调用 | `400`（含过敏原 `details.conflicts`）, `401`, `402`, `409 STATE_CONFLICT`, `422`, `429`, `502`, `504` |
| 18 | `GET /api/v1/meal-plans/{plan_id}` | Bearer | `200` | Path `plan_id: UUID` | `MealPlanDetailResponse`（含按 `sort_order` 排序的菜品及用料绑定状态，自动剥离 `request_constraints` 中的 `_idempotency_key` 等私有键） | `400`, `401`, `404` |
| 19 | `POST /api/v1/meal-plans/{plan_id}/confirm` | Bearer | `200` | **必填 Header `Idempotency-Key` (UUID)**；Body `MealPlanConfirmPayload`: `items` (1..200 项，禁止重复 `meal_plan_ingredient_id`；每项必填 `meal_plan_ingredient_id`, `inventory_item_id`, `actual_quantity > 0`, `unit`) | `MealPlanConfirmResponse` (`meal_plan_id`, `status="confirmed"`, `confirmed_at`, `deducted[]`, `missing[]`)；单事务悲观锁扣减并支持幂等重放 | `400`, `401`, `404`, `409 INSUFFICIENT_STOCK`, `409 STATE_CONFLICT` |

### 7.4 采购清单闭环（5 个）

| # | Method & Path | 鉴权 | 状态码 | 请求参数 / Schema | 响应 Schema / 核心行为 | 常见错误码 |
|---|---|---|---|---|---|---|
| 20 | `GET /api/v1/shopping-items` | Bearer | `200` | Query: `page`(>=1, def 1), `page_size`(1..100, def 20), `status`(`pending`/`purchased`/`cancelled`)? | `ShoppingItemListResponse` (`items`, `page`, `page_size`, `total`)；按 `created_at DESC, id DESC` 排序 | `400`, `401` |
| 21 | `POST /api/v1/shopping-items` | Bearer | `201` | `ShoppingItemCreatePayload`: `display_name`(1..200), `quantity`(>0), `unit`(1..32), `ingredient_id`? | `ShoppingItemResponse`（初始 `status="pending"`） | `400`, `401`, `404`（目录 ID 不存在） |
| 22 | `POST /api/v1/shopping-items/import-from-meal-plan` | Bearer | `201` | `ShoppingImportFromMealPlanPayload`: `meal_plan_id: UUID` | `ShoppingImportFromMealPlanResponse` (`meal_plan_id`, `created_count`, `skipped_count`)；仅限 `confirmed` 计划 | `400`, `401`, `404`, `409 STATE_CONFLICT` |
| 23 | `PATCH /api/v1/shopping-items/{item_id}` | Bearer | `200` | `ShoppingItemStatusUpdatePayload`: `status` (`pending`/`purchased`/`cancelled`) | `ShoppingItemResponse`（校验状态机合法转换） | `400`, `401`, `404`, `409 STATE_CONFLICT` |
| 24 | `DELETE /api/v1/shopping-items/{item_id}` | Bearer | `204` | Path `item_id: UUID`; Query `hard: bool = false` | 空响应体；默认软取消为 `cancelled`；`hard=true` 仅允许清理 `cancelled` 项 | `400`, `401`, `404`, `409 STATE_CONFLICT` |
