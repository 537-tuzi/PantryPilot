/**
 * 字段长度上限 —— **全部来自后端 schema**，改后端要一并改这里。
 *
 * 归属：A 组。
 *
 * 为什么集中到一处：这些数字原本散落在各表单的 `maxlength` 属性与校验函数里，
 * 而且**漂过一次** —— 食材「新增」表单把名称限成 80 字，而后端
 * `InventoryCreatePayload.display_name` 允许 **200** 字（DB 列是 `Text`，无上限）。
 * 后果是前端**误拒合法输入**：用户填一个 91 字的名称，前端弹「名称需 1~80 字」，
 * 而服务端实测**接受**（HTTP 201）；偏偏同一个名称在「编辑」表单里能填（限 200），
 * 应用自己前后不一致。
 *
 * 规范 CLAUDE.md §4：「**前端客户端校验必须完整镜像后端规则**」。
 * 前端比后端**严**就是违约（误拒）；前端比后端**松**则是把 400 留给后端去回（可接受）。
 *
 * 数字的来源（改后端 schema 时一并核对）：
 *   - `backend/app/schemas/inventory.py:17` `display_name` max_length=200
 *   - `backend/app/schemas/inventory.py:19` `unit` max_length=32
 *   - `backend/app/schemas/inventory.py:23` `storage_location` max_length=100
 *   - `backend/app/schemas/shopping.py:14` `display_name` max_length=200
 *   - `backend/app/schemas/shopping.py:16` `unit` max_length=32
 *
 * `tests/fieldLimitsContract.spec.ts` **直接读后端 schema 源码**比对 ——
 * 后端一改长度上限，前端立刻红。
 */

/** 食材 / 采购条目的名称长度上限。 */
export const MAX_ITEM_NAME = 200

/** 单位长度上限（食材、采购、计划用料共用同一个 `unit` 约束）。 */
export const MAX_UNIT = 32

/** 存储位置长度上限。 */
export const MAX_STORAGE_LOCATION = 100
