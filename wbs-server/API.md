# 智数协同平台 API 文档

## 概述

- **基础URL**: `http://localhost:3000`
- **认证方式**: JWT Bearer Token
- **Content-Type**: `application/json` (除文件上传外)

## 认证

### 登录
```
POST /api/auth/login
```
**请求体**:
```json
{
  "username": "string",
  "password": "string"
}
```
**响应**:
```json
{
  "token": "jwt_token",
  "user": { "id": 1, "username": "admin", "role": "admin", "display_name": "管理员" }
}
```

### 新建用户（管理员）
```
POST /api/users
Authorization: Bearer <token>
```
**权限**: admin

---

## 数仓任务池兼容入口

旧任务 API 已退役。旧页面地址仅转到登录入口。已迁移到模型历史的旧附件仍可通过该模型的历史下载接口访问。

---

## 模型管理

### 工作台（已删除）

2026-12-04「我的工作台」页面与 `GET /api/my-workspace/models` 一并删除（登录落点改为系统迭代）。以下为删除前的说明，仅供查阅历史。

`GET /api/my-workspace/models` 返回 `{ models: [...] }`。需要登录，查看者返回 403。名单按当前会话的技术负责人或创建者范围取数，管理员也只看本人。排除已删除与伴生模型。规划中和开发中模型直接纳入。已上线模型仅在统一验收判定为 `stale` 时纳入。顺序为更新时间降序、同时间 ID 降序。

每项含 `id`、`table_name`、`table_comment`、`layer`、`status`、`updated_at`、`needs_recheck` 及服务端的 `abilities.edit` / `abilities.operate` 两个布尔值。接口只读，能力与模型页使用相同判定。

C6 退役任务概览 `GET /api/my-workspace` 与任务统计详情 `GET /api/my-workspace/stats-detail`。

### 获取模型列表
```
GET /api/models
Authorization: Bearer <token>
```

### 检查模型名称
```
GET /api/models/check?name=xxx
Authorization: Bearer <token>
```

### 创建模型
```
POST /api/models
Authorization: Bearer <token>
```

#121 C5a / #241 起，请求体里的自由文本字段不许含换行与控制字符（码点 0x00–0x1F，含换行、回车、制表，以及 0x7F、0x85、0x2028、0x2029）：

- `source_system`、`table_comment` 只收文本：值必须是字符串，或者没带 / `null`；数字、布尔、数组、对象一律返回 `400 { error: "源系统必须是文本" }` / `400 { error: "表描述必须是文本" }`（数据库驱动对数组与对象存的是字面的 `[object Object]`，所以不再按「转成文本后的样子」判定，直接按类型拒绝）。字符串含这些控制字符返回 `400 { error: "源系统不能包含换行或控制字符" }` / `400 { error: "表描述不能包含换行或控制字符" }`。判定顺序是先源系统（先类型、再控制字符）、后表描述（同样先类型、再控制字符），所以两个字段都有问题时先报源系统的问题。这个接口的 400 本来只有 `error` 字段，没有 `code`。
- 管理员专用的 `PUT /api/models/:id/comment-split`（表注释拆分迁移用）与注册、编辑信息、保存版本同一规则：表描述有变且新值含换行或控制字符，一律返回 `400 { error: "表描述不能包含换行或控制字符" }`（文案与上面逐字相同），零写入、不写日志；不查变更日志，这个模型以前有过这份文本也一样拒绝。2026-11-29 取消了原先「允许写回这个模型以前有过的值」的例外，所以 #77 拆分迁移的回滚不能再把含换行的拆分前原文写回（迁移工具把这类行记为 `skipped-rejected` 并带上这条原因，不停止、别的行照常回滚，整体状态 `partial`；需人工处理）。新值不含控制字符时行为不变；`expected` 与 `set` 全等的空操作仍先返回 `noChange`（含库里现值本身是多行的存量值）；表描述与库里现值相同、只改 `impl_note` 的请求不拦（与现值相同不拦）；库里现值含换行时，改成不含控制字符的值可以正常写入。请求形状先检查：`expected`、`set` 都必须是带 `table_comment` 与 `impl_note` 的对象，`set.table_comment` 必须是去空白后非空的字符串，其余为字符串或 `null`，不合格返回 `400`；这一步在入锁之前、先于归属、配置版本、旧值比对与上面的控制字符规则（只有模型 id 本身的合法性检查更早）。「无变化」的判断按实现说明归一化之后比较：`set.impl_note` 的空串当作 `null`（写入库的也是 `null`），`expected` 不做这种归一，所以 `expected.impl_note` 为 `null`、`set.impl_note` 为空串时，两列都没变就算无变化。库里已有的多行表注释（存量值），之后在编辑信息里原样带上或不动都不受影响，改成别的值时才按上面的规则检查。
- `source_table` 没带、`null`、空串都当作没有源表名（放行，落库为 `NULL`）；其它非文本的值（`false`、`0`、数字、数组、对象）返回 `400 { error: "源表名必须是文本" }`，零写入；非空字符串才走原有的源表名规则（不能含引号、分号、方括号、反引号、`--`，最多一层 `schema.`，每段 ≤128 字），规则里的控制字符集合同步补全到上面这一组（此前只拦 0x00–0x1F），不合法返回 `400 { error: "源表名不合法：仅允许字母/数字/下划线（可含单层 schema.）" }`。
- 校验在入锁之前，被拒绝时零写入。中文、空格、中文标点、括号、连字符都照常放行。

### 批量创建模型
```
POST /api/models/batch
Authorization: Bearer <token>
```
仅管理员 / 发布者。请求体是模型对象数组，逐行处理。#121 C5a / #241 起每行同样检查 `source_system`、`table_comment`（只收文本、不含换行或控制字符，规则同上）与 `source_table`（规则同上，控制字符集合补全；没带 / `null` / 空串当作没有源表名，`false`、`0` 这类假值也按非文本拒绝，文案 `源表名必须是文本`）：不合法的行不写入，计入 `failed`，原因写进 `errors`（形如 `第2行: 表描述不能包含换行或控制字符`、`第3行: 源系统必须是文本`、`第4行: 源表名必须是文本`、`第5行: 表名必须是文本`），其它行照常处理；`errors` 最多返回前 10 条。错误文案回显用户给的字符串原文时（如 `源表名 … 不合法`），先把其中的控制字符各换成一个空格；非字符串的值不回显。整段行校验放在逐行的错误处理里，某一行的值再怪（例如 `toString` 为 `null` 的对象）也只记入该行，不影响后面的行。

### 更新模型
```
PUT /api/models/:id
Authorization: Bearer <token>
```
`table_comment` 的新值（与库里现值不同时）不许含换行与控制字符，详见下文「编辑模型信息与读取版本包」。

### 删除模型
```
DELETE /api/models/:id
Authorization: Bearer <token>
```
**权限**: admin、publisher 可删任意模型；其他人须是该模型的创建者或技术负责人

### 恢复软删除模型（保留原 ID）
```
POST /api/models/:id/restore
Authorization: Bearer <token>
```
**权限**: admin

恢复操作会清空删除标记，在同一事务写入 `RESTORE` 变更日志；同名活跃模型存在时返回 `409 MODEL_NAME_CONFLICT`。重复调用已恢复模型会幂等返回成功，不重复写审计。

#121 C1b2 起，删除与恢复都在模型中心共用写锁内、单事务完成：

- 删除主表会在同一事务里软删它的活跃伴生表（变更追踪表）并清掉主表与伴生表的实现对象关系；目标是伴生表本身时返回 `409 COMPANION_MANAGED_BY_PARENT`（零写入，响应体带可读的 `message`），伴生表随主表删除与恢复，不能单独删除或恢复。
- 恢复主表会按主表当前配置推出预期的变更追踪表名并同事务处理：不需要伴生表则只恢复主表；被主表保留的已删伴生行同事务恢复；预期表名上没有任何行则同事务新建；预期表名上已有未删除的行返回 `409 MODEL_NAME_CONFLICT`，被另一条已删除记录占用返回 `409 MC_COMPANION_NAME_BLOCKED`，大小写重名返回 `409 MC_NAME_AMBIGUOUS`，均整体不恢复。响应在原形状上追加 `companion: { action: "restored" | "created" | "none", id }`。
- 预检之后、写入之前模型被别的写入改过，删除返回 `409 MC_DELETE_CONFLICT`、恢复返回 `409 MODEL_RESTORE_CONFLICT`（请刷新后重试）。

---

### 保存模型版本

```
POST /api/models/:id/save-version
Authorization: Bearer <token>
Content-Type: application/json

{"expected_config_rev":1,"config":{"config_mode":"custom"},"scripts":{"model.sql":"SELECT 1"}}
```

权限为 `canEditModel`：管理员、创建者或技术负责人。伴生表由主表管理，作为保存目标返回 409；ADS 的平台配置返回 409，补录使用独立入口。

- `config` 可带 `dim_config`、`ods_config`、`source_system`、`source_table`、`config_mode`、`update_cycle`。未提供的列级字段保留；提供的 JSON 配置整体替换，嵌套未知键保留。`table_name`、`layer`、`status` 同值忽略，异值 400；信息类及未定义列级字段返回 400。
- `config.source_system` / `config.source_table` 的新值要过校验（#121 C5a / #241），不合法返回 `400 MC_SAVE_CONFIG_INVALID`，零写入：`source_system` 含换行或控制字符（码点 0x00–0x1F，含换行、回车、制表，以及 0x7F、0x85、0x2028、0x2029）→「源系统不能包含换行或控制字符」；`source_table` 非空时必须通过源表名规则（不能含引号、分号、方括号、反引号、`--` 或控制字符，最多一层 `schema.`，每段 ≤128 字）→「源表名不合法：不能包含引号、分号、方括号、注释符或控制字符，最多一层 schema.」。只拦「与库里现值不同」的新值（比较口径：空串与 `null` 视为同一个「空」）：库里已有的旧值不合法时，原样带上或不带这两个键都照常保存；改成另一个不合法值被拒；改成干净值成功。清空（`null` / 空串）能通过这两个字段的校验，但标准 ODS 保存仍要求源系统与源表名齐全，缺了由后面的检查返回 `400 MC_SAVE_CONFIG_INVALID`（不是这一步拦的）。
- 标准配置由服务端生成脚本，省略 `scripts`。custom 的 `scripts` 是**完整文件集合**，至少含 1 个文件：省略 `scripts` 或传空对象都返回 `400 MC_CUSTOM_SCRIPTS_INVALID`（「custom新保存版本至少需要1个脚本文件」），零写入（见下文「编辑模型信息与读取版本包」一节开头同一条规则）。文件名规则与 UTF-8 上限：每文件 512 KB、合计 2 MB、最多 20 个，Windows 可落盘的 `.sql` 名称（不区分扩展名大小写），名称最多 200 字节，同包不区分大小写不得重名。
- 字段新增 / 修改日期由服务端处理，既有字段时间戳继承；DIM / DWD 的更新周期由配置策略推导，客户端值不会覆盖推导结果。已注册 ODS 周期同值忽略、异值 400。
- `ods_config.source_columns_snapshot` 可以省略、为 `null` 或数组（`null` 与省略都等于没有快照）；数组最多 **1021** 列（SQL Server 普通表最多 1024 列，另有 3 个审计列）。每列必须是对象：
  - `column_name`：去空白后非空的字符串，≤128 字（按 UTF-16 码元计），不含控制字符（`\x00-\x1f`、`\x7f`、U+0085、U+2028、U+2029）；**列名不区分大小写查重**（`ID` 与 `id` 算重名）；不得与平台追加的三个审计字段重名（`dw_load_ts`、`dw_src_sys`、`dw_batch_id`，不区分大小写）。
  - `is_primary_key`：`true / false / 0 / 1`，必填。
  - `is_nullable`：`'YES'` 或 `'NO'`，**必填**（生成器对缺失一律写 `NOT NULL`，快照没说不可空却写成不可空，同步遇到空值会失败）。
  - `data_type`：必填字符串，≤128 字，**只认下表列出的写法**，其余一律 400。形状是「类型名」或「类型名(数字)」（`DECIMAL` 可写 `(p,s)`；变长类型可写 `(MAX)`），**任何位置都不许有空白**，括号里的数**不许有前导零**（`VARCHAR(050)`、`DECIMAL(5,02)`、`DATETIME2(00)` 都拒绝；`(0)` 本身可以），不区分大小写。表里没有的类型（如 `json`、`vector`、用户定义类型）会被拒绝，这类表请用登记实现，不走本接口生成建表脚本。

    | 类型名 | 不带括号时 | 带括号时 |
    |---|---|---|
    | `BIGINT INT SMALLINT TINYINT BIT MONEY SMALLMONEY REAL DATE DATETIME SMALLDATETIME TEXT NTEXT IMAGE UNIQUEIDENTIFIER XML SQL_VARIANT HIERARCHYID GEOGRAPHY GEOMETRY TIMESTAMP ROWVERSION SYSNAME` | 可以 | 一律拒绝 |
    | `FLOAT` | 可以 | 一个数，1..53 |
    | `DATETIME2 TIME DATETIMEOFFSET` | 可以 | 一个数，0..7 |
    | `DECIMAL NUMERIC` | 可以；此时 `precision` 必须是 `null` 或不给，或 1..38；`scale` 必须是 `null` 或不给，或 0..精度（精度没给按 18） | `(p)` 或 `(p,s)`，p 1..38，s 0..p |
    | `VARCHAR` | `max_length` 必须是 `-1` 或 1..8000 | 一个数 1..8000，或 `MAX` |
    | `NVARCHAR` | `max_length` 必须是 `-1` 或 1..4000 | 一个数 1..4000，或 `MAX` |
    | `CHAR` | `max_length` 必须是 1..8000 | 一个数 1..8000 |
    | `NCHAR` | `max_length` 必须是 1..4000 | 一个数 1..4000 |
    | `BINARY` | `max_length` 必须是 1..8000 | 一个数 1..8000 |
    | `VARBINARY` | `max_length` 必须是 `-1` 或 1..8000 | 一个数 1..8000，或 `MAX` |

    第二个数只对 `DECIMAL / NUMERIC` 合法，`MAX` 只对表里写了 `MAX` 的类型合法；带括号的写法只是不再用 `max_length` 推长度，已经提供的 `max_length`、`precision`、`scale` 等键仍要过各自的取值规则（见下表）。
  - 主键列（`is_primary_key` 为 `true` 或 `1`）：`is_nullable` 必须是 `'NO'`，否则 400。**类型不限**：主键列是大对象或 MAX 形态（`TEXT NTEXT IMAGE XML GEOGRAPHY GEOMETRY`、`(MAX)`、`VARCHAR` / `NVARCHAR` 且 `max_length` 为 `-1`、`VARBINARY` 且 `max_length` 为 `-1`）时保存照常成功（MySQL 允许在大文本列上建前缀主键），但生成的建表脚本**不建主键**（全部列的主键标记都不用，不是只去掉那一列），并在脚本第一行注明「-- 注意: 源表主键含大对象或 MAX 类型的列（[列名…]），SQL Server 不能在这类列上建主键；本脚本未生成主键约束。」快照里存的仍是原来的主键标记。判断是不是 MAX 形态时显式写出的类型参数优先于 `max_length`：`VARCHAR(10)` 即使配了 `max_length: -1`，也按 `VARCHAR(10)` 建主键。
  - 其余可选键（不给即可；`null` 只对 `max_length`、`precision`、`scale` 合法，其他键不能为 `null`）：

    | 键 | 取值 |
    |---|---|
    | `max_length` | `null`，或整数 `-1` / `0..2147483647`（0 合法：SQL Server 对 `sql_variant` 这类不带长度的类型可能回 0；上表里要长度的类型仍不收 0） |
    | `precision`、`scale` | `null`，或整数 `0..255`（SQL Server 对 `float` 回 53、对整数类型也回值；只有不带括号的 `DECIMAL / NUMERIC` 才按上表收窄） |
    | `column_comment` | 字符串，≤2048 字（按 UTF-16 码元计；MySQL 注释上限 1024 个字符，全是补充平面字符时是 2048 个码元）；允许换行，生成脚本时换成空格 |
    | `is_identity` | `true / false / 0 / 1` |
    | `source_data_type` | 字符串，**不限长度**（MySQL 的原始类型串，长 enum / set 会带上全部成员；生成器不读它；请求体大小由服务端统一上限兜住） |

  未知键照旧保留、不校验。
- `ods_config.column_notes` 为对象或 `null`（`null` 等于没给），键必须是快照里出现过的 `column_name`（精确匹配；没有快照或快照为空时只能是空对象或不给），值是字符串、≤500 字（按 UTF-16 码元计）、**不能含换行或控制字符**；空串或只含空白的说明等于没写。
- 违反任一条返回 `400 MC_SAVE_CONFIG_INVALID`，原因文字按规则区分；列相关的规则带出问题的列名（最多 60 个字符，按码点截取；列名本身不合法到没法显示时的那一条除外）。请求**不带** `ods_config` 时，库里现有的 `ods_config` 也会按同一套规则校验——适用于所有保存模式（含登记实现与非 ODS 模型），库里存着不符合规则的值时这个模型的任何保存都会 400，清除办法是提交 `ods_config: null`。不符合时原因以「库里现有的 ods_config 不符合规则：」开头；库里现有的值本身不是合法 JSON 或不是对象时，原因是「当前 ods_config 不是合法 JSON」或「当前 ods_config 必须是 JSON 对象或 null」，没有那个前缀。
- 建表脚本：快照是非空数组时，标准配置的 ODS 保存生成带字段的建表脚本，字段说明取 `column_notes`（去首尾空白后非空）优先、否则取快照里的 `column_comment`；表描述取模型行的 `table_comment`。说明里的换行与控制字符在脚本里换成一个空格（防止单独成行的 `GO` 被客户端当批分隔符切断语句）；快照里存的仍是原文。不带括号的 `BINARY / VARBINARY` 按 `max_length` 补长度（`VARBINARY` 的 `-1` 写 `MAX`），`TIMESTAMP / ROWVERSION` 在脚本里写成 `BINARY(8)`（这种列在目标表里不能写入，贴源表用定长二进制存它的值）。表描述、源系统、源表名里的连续控制字符在脚本里同样换成一个空格（不去首尾空白，没有控制字符的值一字不变）。SQL Server 源的 `datetime2 / time / datetimeoffset` 不带精度进来，目标按默认精度 7 建（更宽，不丢值）。没有快照（或 `ods_config` 为空）时仍是无字段模板；表描述、源系统、源表名里没有控制字符时，输出与此前逐字相同（有控制字符时它们被换成空格，如源表名里的制表符）。ODS 配置纳入快照与哈希（改说明即增版，同步脚本不变）；请求里不带 `ods_config` 键则保留库里原值；接口不查询源库。
- 校验保证什么、不保证什么：**保证的范围是带字段的建表脚本里，来自字段快照与字段说明的内容**——列名、类型、长度与精度、源库注释、说明都经过上面的校验或在脚本里转义，不能借它们往脚本里夹带别的语句，每一列的类型定义是 SQL Server 接受的写法。**不在这个保证之内**：①表名直接进入脚本，靠注册时的命名规则（字母开头，字母、数字、下划线，至多 128 位）；②没有快照时用的无字段模板沿用旧的写法，表描述与源系统直接放进单引号字面量、**不转义单引号**（带字段的脚本在这两处会转义）；③直接调用生成函数不做任何校验，给人执行的脚本只应来自本接口保存出的版本包（页面上的预览用的是未保存的草稿，只供查看）。另外**不预判**整表级的限制（主键最多 32 列、键宽、行宽 8060 字节）、目标库排序规则下的列名重名（如不区分重音的排序规则下 `cafe` 与 `café`）、字符容量（MySQL 的字符列按字符数映射，补充平面字符可能装不下），这些由 SQL Server 在执行脚本或加载数据时报错。脚本是**先删后建**，执行前先确认目标表可以被删。
- 执行脚本请用 SSMS 的普通模式（不开 SQLCMD 模式）；用 sqlcmd 时关掉变量替换，否则说明里的 `$(名字)` 会被替换。

一次有效保存原子写入配置、`model_versions` 版本包、当前包指针与 `config_version` 变更历史，`config_rev` 恰 +1。CREATED 转 DEVELOPING，其余状态及已上线版本信息保留。没有有效变化返回 `200 {unchanged:true}`，不增版、不写库；成功返回 `id / config_rev / current_package_id / package_hash`，可通过现有模型详情核对。

DWD 伴生维护与保存同一事务：开启追踪时按名称新建、恢复合资格已删行或转换无有效实现关系的独立模型。活跃行属于另一主表返回 `409 COMPANION_OWNED_BY_OTHER`，已删行被另一主表保留返回 `409 NAME_HELD_BY_COMPANION`。新建 / 恢复 / 转换取保存后父状态，父为 ONLINE 时取 DEVELOPING，伴生上线信息为空。保持开启且同名只同步描述、技术负责人、域和伴生配置；已有状态和上线信息保留。改伴生名返回 `409 COMPANION_RENAME_REQUIRES_TOGGLE`，须先关闭追踪保存，再用新名开启保存；两次各增一版。关闭追踪会同事务软删活跃伴生并清其关系，保留伴生 `online_rev`。旧 PUT 不再维护伴生。

版本过期返回 `409 CONFIG_REV_STALE`；准备期间变化过于频繁返回 `409 MC_SAVE_PREPARE_CONFLICT`；事务首写快照冲突返回 `409 MC_SAVE_CONFLICT`。`503 MC_TX_LOST` 表示结果未知，先 GET 模型详情核对 `config_rev / current_package_id`，再决定是否重放请求。

### 编辑模型信息与读取版本包

新custom保存至少含1个脚本文件；空集合或缺scripts返回400 MC_CUSTOM_SCRIPTS_INVALID，零写入。历史迁移空包按原规则保留，不追改历史。

`PUT /api/models/:id` 只写 `table_comment / tech_owner / biz_owner / model_type / category / impl_note / design_notes / domain / grain_note / pk_note / scope_note`，权限为管理员、创建者或技术负责人（viewer不可写）。未提供的字段保留；同值返回 `noChange:true`，不写历史。产出类字段及 `table_name / layer / status` 与当前值相同则忽略、不同返回400，提示使用保存版本；伴生簿记只比较、不经PUT回写。可选 `expected_config_rev` 过期返回409。信息写不增版、不换版本包；同一事务同步活跃伴生的描述、技术负责人、业务域及伴生配置，保持状态、上线信息、名称和归属。伴生表的表描述从主表派生：主表表描述去掉控制字符（连续的一段各换成一个空格，不去首尾空白）再加后缀「 - 变更追踪」；主表里存量的多行表描述不会原样同步进伴生行，主表自己的值不动（保存版本与恢复主表时新建 / 恢复 / 转换 / 同步伴生行用同一条派生规则）。冲突返回409，后续行数或实际结果失配500并整体回滚。

`table_comment`（表注释）的新值含换行或控制字符（码点 0x00–0x1F，含换行、回车、制表，以及 0x7F、0x85、0x2028、0x2029）返回 `400 MC_INFO_FIELD_INVALID`，文案「表注释不能包含换行或控制字符」，零写入（#121 C5a / #241）。只拦「与库里现值不同」的新值：库里已有的值带换行时，只改别的字段、或把表注释原样带上都照常成功；改成另一个带换行的值被拒；改成干净的值成功。其它信息字段（实现说明、设计说明、粒度说明等）本来就允许多行，不受影响。判定在 `prepareInfo` 里，所以与上面的固定顺序一致：值不合法与 `expected_values` 过期同时成立时返回 `400`（先于预期旧值比对），与 `expected_config_rev` 过期同时成立时返回 `409 CONFIG_REV_STALE`（版本比对在前）。

可选 `expected_values`（并发保护，#232）：对象（不是数组、不是 `null`），键必须是上面列出的信息类字段、且必须同时出现在本次请求要修改的字段里，值是字符串或 `null`，允许空对象；形状不对、键不是信息类字段、键不在本次请求里、值类型不对均返回 `400 MC_INFO_REQUEST_INVALID`，零写入。含义是「我打开表单时看到的值」。判定在锁内预检里，顺序固定：`404 MC_MODEL_NOT_FOUND` → `403 MC_INFO_FORBIDDEN` → `409 CONFIG_REV_STALE` → `400`（`prepareInfo`，如 `MC_INFO_FIELD_INVALID`）→ 预期旧值比对 → 无变化 `200 noChange:true`。比对按字段、用与「同值忽略」相同的口径（空串与 `null` 视为相同；`category` 为空时按 `general`、`model_type` 为空时按 `TABLE`）：预期值不等于库里当前值、且本次要写的值也不等于库里当前值时算冲突；要写的值恰好等于库里当前值时，该字段不算冲突；本次请求的其余字段也都没有变化时返回 `noChange:true`，否则照常写入其余字段。有冲突返回 `409`，响应体 `{ error, code: 'MC_INFO_VALUE_STALE', fields: [冲突字段，按信息类字段的固定顺序], current_values: { 字段: 库里当前原值（不归一：库里为 NULL 时是 null，库里是空串时是空串） } }`，不进事务、零写入。省略 `expected_values` 时只是跳过预期旧值比对；其它校验照常，包括上面的表注释控制字符校验（对省略它的请求同样生效）。模型页的信息小表单与目录页的「编辑信息」弹窗都会带这个字段：弹窗只对这次改过的字段带，值取打开弹窗时模型行上的原值（不去首尾空白、不归一）；收到 `MC_INFO_VALUE_STALE` 时弹窗不关、输入保留，提示别人改成了什么，用户再点保存才带新的预期值提交。

以下接口的查看权限与模型详情相同，包含已删模型的历史；无登录头返回401，跨模型版本号返回404：

- `GET /api/models/:id/versions`：按包id倒序的摘要列表、当前 / 上线包指针；不含配置快照和脚本正文。
- `GET /api/models/:id/versions/:vid`：包元数据、配置快照和完整脚本；迁移原样包标注配置快照来源。
- `GET /api/models/:id/versions/:vid/scripts/:name`：鉴权附件下载，正文按原始UTF-8字节发送。
- `GET /api/models/:id/scripts`：当前包的名称、bytes、sha256和鉴权下载地址；无包为空，不回落旧文件目录。
- `GET /api/models/:id/script-content?fileName=...`：当前包的正文及 `exists / packageId`；无包或无此脚本时正文为null。

这些读取在共用锁中取模型与包的一致结果，不递增版本、不写库；响应不提供旧 `/uploads/` 静态下载路径。

### 读取模型页能力

`GET /api/models/:id/page-state`：只读，返回当前登录用户对该模型的两种能力，不写库、不改任何状态：

```json
{ "id": 12, "abilities": { "edit": true, "operate": false } }
```

- `abilities.edit` 就是 `canEditModel` 对该模型的结果（管理员、创建者或技术负责人）；`abilities.operate` 就是 `canOperateModel` 的结果（管理员、发布者或技术负责人；viewer 两项恒为 false）。
- #121 C4c 起回包里另有两个只读字段，供模型页页头的两条提醒用（不改任何写接口、不改上线判定）：`package.table_comment` 是当前版本包记录的表描述原值（没有当前版本包时 `package` 整体为 `null`；包里没有表描述时为 `null`）；顶层 `legacy_package_id` 是这个模型迁移时另存的「旧文件原样包」（`origin = 'migration_legacy_files'`）的编号，有多条取编号最大的，没有为 `null`，只看本模型自己的版本包。两个字段与 `package`、`online_gate` 在同一次持锁读取内读出。
- `abilities.edit` 与 `abilities.operate` 这两个值只供页面决定显示与禁用；真正的权限检查仍在每个写接口里。页面上每个动作该看哪一个值：

  | 动作（写接口） | 看哪个值 | 按模型类型的限制（伴生表、分层） | 备注 |
  |---|---|---|---|
  | 编辑信息 `PUT /api/models/:id` | `edit` | 无（伴生表、ADS 都能编辑） | |
  | 保存版本 `POST /api/models/:id/save-version` | `edit` | 伴生表 `409 COMPANION_MANAGED_BY_PARENT`，在预检里先于权限判断（管理员也一样）；分层只支持 ODS / DIM / DWD，其他 `409 MC_SAVE_LAYER_NOT_SUPPORTED`（在权限判断之后；本接口不走补录，没有例外） | |
  | 实现对象挂接 `PUT /api/models/:id/impl-links` | `edit` | 伴生表 `400 COMPANION_NOT_LINKABLE`（对象挂在主表下；在权限判断之后）；不按分层拒绝 | |
  | 验收 `POST /api/models/:id/validate`、语义确认 `semantic-review` | `operate` | 伴生表 `409 COMPANION_MANAGED_BY_PARENT`；分层只支持 ODS / DIM / DWD，其他 `409 LAYER_NOT_SUPPORTED`（都在权限判断之后） | |
  | 上线 `go-online`、下线 `go-offline` | `operate` | 伴生表 `409 COMPANION_MANAGED_BY_PARENT`；分层只支持 ODS / DWD / DIM，其他 `409 LAYER_NOT_SUPPORTED`（都在权限判断之后） | |
  | 删除模型 `DELETE /api/models/:id` | 不能只看 `edit` | 伴生表 `409 COMPANION_MANAGED_BY_PARENT`（在权限判断之后）；不按分层拒绝 | 管理员、发布者可删任意模型；其他人按 `edit` |

  两项能力为 `true` 只表示权限这一关能过。上表第三列只列模型类型限制。请求格式、版本、状态、版本包和验收门禁按各写接口自己的说明执行。

  「添加变更记录」按 `operate` 判权。目录页改版已删除 `POST /api/models/:id/save-scripts`、`PUT /api/models/:id/edit-script`、`PUT /api/models/:id/script-modified`。
- 「与写接口同源」在角色为 admin / publisher / user / viewer 时成立。角色是这四种以外的脏值时，编辑信息、验收等接口另有角色白名单会先拒绝，本接口不模拟那一层。
- 伴生表、ADS、ODS 不做特殊处理，照样返回两个函数的结果；页面上「能不能编辑」由页面按模型类型决定。
- 错误响应分三类：
  1. 没带 `Authorization` 头，或头的值为空：`401 MC_PAGE_STATE_AUTH_REQUIRED`（本接口自己返回）。
  2. 带了头但鉴权不通过：由共用鉴权中间件 `authenticateToken` 返回，没有本接口的错误码，响应体只有 `error` 文案：头里取不到令牌（如只写 `Bearer`）`401 未登录,请先登录`；令牌无效或过期 `403 登录已过期,请重新登录`；用户不存在 `403 账号不存在`；账号被禁用 `403 账号已被禁用`；查用户状态出错 `500`（`error` 为数据库错误信息）。
  3. 进入路由之后：`id` 按 `Number()` 转换后不是正的安全整数返回 `400 MC_PAGE_STATE_REQUEST_INVALID`（与版本包读取接口相同，`1e2` 这类写法也会被接受）；模型不存在或已删除返回 `404 MC_MODEL_NOT_FOUND`；模型中心共用锁繁忙返回 `503 MC_LOCK_BUSY`（与版本包读取接口相同）；其他异常返回 `500 MC_PAGE_STATE_FAILED`。

### 下载旧任务附件

`GET /api/models/:id/legacy-attachments/:attId`：登录用户（含viewer）可下载该模型已迁移任务历史内登记的附件。模型不存在或已删除为404；缺附件、任务或任务表为404；跨模型、未迁移归属或不安全路径为403；未登录401。现任务关联及迁移历史的任务号、附件id必须同时匹配。

已归档任务优先archive，其余优先uploads；主位置缺文件时回落另一根，两处都有时使用主位置并记WARN。相对路径按数据库原值解析、校验真实根内后发送原始字节，不开放静态访问、不写库或删除文件。

### 模型验收入口

`POST /api/models/:id/validate` 与 `POST /api/models/:id/semantic-review` 使用“验收上线”能力：管理员、发布者或技术负责人；创建者身份和任务领取人身份不单独授予该能力，viewer只能查看。编辑配置能力为管理员、技术负责人或创建者。服务端ID按字符串精确比较，负责人姓名trim后不区分大小写。

验收读源表时用的源表名规则与注册、保存版本是同一个（`validateSourceTable`，`server.js` 验收引擎里取 `params.sourceTable` 处）：库里存量的源表名若含 0x7F、0x85、0x2028、0x2029（新规则补全的四个码点），SQL Server 源的源表数据量对比会因源表名不合法而报错、不执行（MySQL 源走另一套拆分规则，不受影响）。

两个入口在共用锁内读取未删除、非伴生的ODS / DIM / DWD模型，核对当前版本包有效；当前版本包缺失、或与入口读到的配置不匹配时返回 `409 PACKAGE_MISSING_OR_STALE`，提示先保存（调用方带了 `expected_config_rev` 且与入口读到的版本不符时，先于这一条返回 `CONFIG_REV_STALE`，见下一段）。自动验收的数仓检查在锁外，写记录时再取锁；记录的 `config_rev` 始终取入口行，检查期间保存了新版本也不改记为新版本。语义确认的短操作在一段锁内完成。独立按表名验收的 `/api/warehouse/dim-acceptance` 已删除。

`POST /api/models/:id/validate` 的请求体可带 `expected_config_rev`（页面看到的配置版本，≥ 1 的安全整数）：与模型当前 `config_rev` 不一致返回409 `CONFIG_REV_STALE`（附 `current_config_rev`），不产生验收记录；取值不合法（`null`、字符串、小数、0、负数、对象、数组）返回400 `MC_ACCEPTANCE_REQUEST_INVALID`。取值合法性在读库之前检查；版本比对的顺序是：模型不存在、无权限、伴生表、分层，然后版本比对，最后版本包检查。该字段目前可选（目录页入口还没带它，`phase` / `businessKey` 等其余字段原样接收、不做白名单）；目录页入口移除后改为必填。语义确认入口不读这个字段。

验收判定按版本、失效标记与阶段执行。目录、详情和模型上线使用同一判定。时区一致性自检用于启动诊断。

### 上线与下线

`POST /api/models/:id/go-online`：JSON `{ expected_config_rev, ack_warn?, ack_record_ids? }`。管理员、发布者或技术负责人可操作未删除、非伴生的ODS / DWD / DIM模型；ADS返回409 `LAYER_NOT_SUPPORTED`，过期版本返回409 `CONFIG_REV_STALE`，无有效包返回409 `PACKAGE_MISSING_OR_STALE`。全部资格检查通过后，主表和全部活跃伴生均已在当前版本上线时返回 `{ already_online:true }`，不读门禁、不写历史。

门禁使用同一次读取的模型和全部验收记录，分别判全集与包的 `accept_floor_record_id` 之后的记录。只按下限结果放行：pass可上线，warn必须 `ack_warn:true`，否则409 `MC_ACK_WARN_REQUIRED`。需要确认提醒时还必须带 `ack_record_ids`：用户确认时所看到的验收记录编号（取自 `page-state` 的 `online_gate.package_acceptance`：决定性记录、结构、数据三个编号，去空值、去重）；服务端用同一份代码算出当前的记录集，与之按集合比较（不看顺序），不带、缺项、多项或对不上返回409 `MC_ACK_RECORDS_MISMATCH`（附同 `MC_ACK_WARN_REQUIRED` 的 extra），模型不上线、不写历史。只要带了 `ack_record_ids`（不论是否需要确认），就必须是长度1至3、每项≥1的安全整数、不重复的数组，否则400 `MC_PUBLISH_REQUEST_INVALID`；不需要确认时服务端不比对它。先后顺序：请求体形状不合法先返回400；需要确认时先看 `ack_warn`（缺省或为 false 返回 `MC_ACK_WARN_REQUIRED`），为 true 才比对 `ack_record_ids`。这条前置条件只在 go-online 接口上；下线不接受这个字段（带了返回400）。全集通过而下限不通过返回409 `ACCEPTANCE_BEFORE_PACKAGE`；其它拒绝返回 `MC_ACCEPTANCE_REQUIRED`，附全集真实state和两份判定，例如普通保存后的stale不会误报为迁移记录问题。首写冲突返回409 `ACCEPTANCE_CHANGED`，零状态与历史写入；后续失配返回500并整体回滚。

上线同事务写状态、`online_rev / online_package_id / online_at / online_by`、活跃伴生状态及随主表的online_rev。主历史为 `STATUS_CHANGE / go_online`，after_value含真实model整行、验收记录id、配置版本、包id和ack_warn；实际变化的伴生另记历史。不增config_rev、不改版本包。

`POST /api/models/:id/go-offline`：JSON `{ expected_config_rev, reason }`，reason去首尾空白后必填且最多200个Unicode字符。同一能力下仅ONLINE可下线，主表和活跃伴生同事务转OFFLINE，保留上线四列、配置版本与版本包；历史为 `STATUS_CHANGE / go_offline`并记录原因。首写冲突返回409 `MC_OFFLINE_CHANGED`。重新上线仍经go-online门禁，已删伴生不随主表上线或下线。

---

## 主题域管理

### 获取主题域列表
```
GET /api/domains
Authorization: Bearer <token>
```

### 创建主题域
```
POST /api/domains
Authorization: Bearer <token>
```
**权限**: admin

### 更新主题域
```
PUT /api/domains/:id
Authorization: Bearer <token>
```
**权限**: admin

### 删除主题域
```
DELETE /api/domains/:id
Authorization: Bearer <token>
```
**权限**: admin

---

## 源系统管理

### 获取源系统列表
```
GET /api/source-systems
Authorization: Bearer <token>
```

### 创建源系统
```
POST /api/source-systems
Authorization: Bearer <token>
```
**权限**: admin

### 删除源系统
```
DELETE /api/source-systems/:id
Authorization: Bearer <token>
```
**权限**: admin

---

## 用户管理

### 获取用户列表（管理员）
```
GET /api/users
Authorization: Bearer <token>
```
**权限**: admin

### 获取活跃用户（普通用户可用，用于下拉/指派）
```
GET /api/users/active
Authorization: Bearer <token>
```

---

## 状态码

| 状态码 | 说明 |
|--------|------|
| 200 | 成功 |
| 400 | 请求参数错误 |
| 401 | 未认证或token无效 |
| 403 | 权限不足 |
| 404 | 资源不存在 |
| 413 | 文件过大 |
| 500 | 服务器错误 |

---

## 历史任务类型

| 代码 | 说明 |
|------|------|
| ODS_SYNC | ODS同步 |
| DIM_DEV | DIM开发 |
| DWD_DEV | DWD开发 |
| ADS_RPT | ADS报表 |
| DATA_FIX | 数据修复 |

## 历史任务状态

| 状态 | 说明 |
|------|------|
| OPEN | 待领取 |
| CLAIMED | 进行中 |
| HOLD | 暂挂 |
| DONE | 待验收 |
| ARCHIVED | 已归档 |

## 用户角色

| 角色 | 权限 |
|------|------|
| admin | 全部权限 |
| publisher | 任务发布、管理 |
| developer | 领取、开发任务 |
| viewer | 只读查看 |
