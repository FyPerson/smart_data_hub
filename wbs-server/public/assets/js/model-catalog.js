/**
 * 模型中心目录列表代码（#77 C4a 抽出、C4b 改为调用 ModelCatalogCore、C4c-2 行结构改为 DOM 构建 + 事件委托）。
 *
 * 来源（C4a）：2026-10-07 自 Model_Center.html 逐字抽出（HEAD 4c15838b 行号区间 3351–3496、4637–5040、5228–5237、6201–6220，共 4 段，
 *   对应派单 5 个块：B1+B2 连续合并为 3351–3496）。C4c-2 起 renderModelsPage 及其行内 HTML 模板、旧下拉菜单函数已整体改写，不再是逐字搬迁件。
 *
 * 经典脚本：顶层 let / const / function 与页面内联、app.js 共享同一个全局环境。
 *   - 页面内联与 app.js 不得再声明本文件的任何顶层名（verify-model-page-shared-functions.js ⑦ 守：本文件顶层名与「目录页内联顶层名（同一取名口径，含解构名与 class 名）∪ app.js 顶层名」不得有交集；重复 let / const 会让后执行的脚本整段 SyntaxError）；
 *   - 禁止包 IIFE、禁止 'use strict'、禁止在顶层调用外部全局（求值时只做声明与 document 级监听：一条 click、一条 capture 阶段 keydown、一条 focusin（C4d-b））；
 *   - 只能由 Model_Center.html 引用（配置台页上 typeof currentPage 必须为 undefined，见 C3a-0 AC-13），Model_Workbench.html 不得引用。
 *
 * C4b：分组 / 命中 / 排序 / 分页 / 事件顺序全部由 ModelCatalogCore（assets/js/model-catalog-core.js）计算，本文件只做取数、渲染与接线：
 *   · 每页 20 组（pageSize 仍是 const pageSize = 20，含义 = 每页组数）；伴生紧跟主模型；排序作用于主模型；搜索词的唯一来源 = #searchKeyword 当前值；
 *   · allModelsData 仍是全量（后端返回的全部行，不是过滤结果）；currentPage 是「组页」；currentSortBy / currentSortDir 与 currentPage 是页码与排序的唯一状态源；
 *   · 总页数的唯一来源 = computeView().totalPages（goToPage / renderPagination / 数据重载夹紧都用它，禁止 .length / pageSize 的按行算页）；
 *   · 新增全局名：getCatalogView（只读稳定接口，纯 JSON）、applyCatalogSearch、catalogTrackWrite、catalogIsStale、reloadCatalogIfStale、catalogCheckCoreVersion、initCatalogSearch、
 *     focusCatalogModel，以及内部的 catalogEventState / catalogWritesInFlight / catalogWritesDone / catalogListSeen / catalogListReqSeen / catalogListReqSeq / catalogCoreVersionWarned / catalogViewRaw / catalogSyncState / getCatalogQuery。
 *
 * C4c-2：
 *   · 行 DOM 契约（data-id / data-group / data-act / data-entry / data-menu、菜单与置灰规则、动作表（catalogActPlan，C5b-1 R1 起代替原来的分发 switch）、同步要求等）冻结在 scripts/test-model-catalog-baseline-playwright.js 头部「C4c DOM 契约」，改它须同步改那里与 W 套件；
 *   · 行用 catalogEl 白名单构建函数建 DOM：文本类数据只经 textContent / el.title 写入；data-* 属性只放行白名单键（id / group / entry / model-id / act / menu / sort-by / catalog-state / focus-highlight / domain-code，C4c-3 起另有 expand-toggle / pane-act / catalog-act / open-model），
 *     其值是模型 id、组 id、动作词或业务域代码，经 setAttribute 写入（不经 HTML 解析）；domain-code 是比派单白名单多出的一项：映射到达后就地改文字时要找回该条目的原始业务域代码；
 *     本文件列表区不使用 innerHTML 拼数据（renderPagination 只插数字与固定文案，showDesignNotesPopover 只接收已转义的文本）；
 *   · 列表容器上一个 click 委托（catalogBindList，由 initListSorting 绑定）按 data-act / data-entry 分发：data-act 经 catalogDispatchAct 现算规格、在规格里找被点的项、再查动作表（catalogActPlan）执行，处理函数调用时经全局名取，不缓存引用；open-drawer 只由 Model_Center.html 的 C7 委托处理；
 *   · 菜单管理器（catalogToggleMenu / catalogCloseMenus 与 document 级 click、capture 阶段 keydown 监听）全部同步执行；任何一次 renderModelsPage 都关闭全部菜单；
 *   · 权限：每行只在 renderModelsPage 内经页内同源函数算一次，结果作为参数传给构建函数（verify-model-permission-id-types.js 守）；
 *   · 新增全局名一律 catalog 前缀（同源守卫 ⑦）。
 *
 * C4c-3（子批 3a，展开区）：
 *   · 每个条目首行最前面一个 button[data-expand-toggle][aria-expanded][aria-controls="pane-<id>"]（伴生与 viewer 也有，不带 data-act / data-entry）；点击在列表委托里同步处理：
 *     ModelCatalogCore.toggleExpand → 按 effect 发 GET /api/models/<id>/relations → 响应经 ModelCatalogCore.relationsArrived 核令牌（迟到丢弃）；展开状态与关系数据的所有权在核心，
 *     本文件只读 catalogEventState.expanded / expandStatus / relations（按不可变对待，不直接写）；
 *   · 展开区 div.pane#pane-<id> 建在条目内第二行之后，三态 loading / error（带 button[data-pane-act="retry"]，不弹 toast）/ loaded；数据只经 textContent / el.title 写入；
 *     面板里指向其他模型的链接是 button[data-open-model="<id>"]（不用 .model-open-btn，不带 data-entry），点击打开该模型的抽屉；
 *   · renderModelsPage 只给「展开集合 ∩ 当前页 pageIds」建面板（驱动与用例会直接写 currentPage，状态里的展开集合不一定都在当前页）；单个面板的更新走 catalogApplyPane（只换面板与展开按钮，不重渲染列表，免得关掉用户打开的菜单）；
 *   · 「全部收起」button[data-catalog-act="collapse-all"] 在筛选带第二行最右（#250 R2c 起；此前在工具条 / 排序条），逐个走核心 toggleExpand 收起；
 *   · 数据重载（loadModels）成功后，listArrived 带来的 fetch-relations effect 逐个发出（旧展开内容已被核心置为加载态）。
 *
 * C4c-3（子批 3b，列表失败与 ready）：
 *   · loadModels 返回 'arrived' | 'discarded' | 'failed'；失败（非 2xx / 响应不是数组 / 网络错误 / 非 JSON，以及核心事件抛出的程序错误——后三类走 catch，一律按失败处理并在控制台记一条 warn）时经 catalogFailList 调核心 listFailed（令牌核对；在途展开里令牌已作废的 loading 变 error 可重试，旧数据保留），
 *     不弹 toast、不自动重试（P28）；失败后在列表区上方显示 #catalogListNotice：已成功过 →「列表刷新失败，显示的是上次数据」，从未成功 →「列表加载失败」，都带 button[data-catalog-act="retry-list"]，点击直接发一次列表请求；
 *   · #modelListBody[data-catalog-state]：只在「列表数据至少成功套用过一次」之后的渲染里是 "ready"；列表请求失败（直到下一次成功套用）是 "error"（旧数据仍显示）；数据到达前不设（catalogSyncListState 由 renderModelsPage 与失败路径调用）；列表区的空态（R4 起三分：暂无模型 / 没有符合筛选的模型 / 没有符合搜索的模型）同样只在数据至少成功套用过一次之后显示（从未成功 / 数据还没到时留空，失败由提示说明）；
 *   · 上游名 → 列表里的模型：与后端下游候选匹配同口径（仅 ASCII 字母不区分大小写，routes/model-center/model-relations.js 的 asciiLower），归一化后命中恰一行才做链接，命中多行或命中自身一律纯文本。
 *
 * C4c-4（子批 4a，页头 + 工具条 + 筛选单一来源）：
 *   · 页头 h1「模型中心」下的在册数 #catalogTotalCount = ModelCatalogCore.railCounts(allModelsData).total（含伴生），只在列表数据成功到达时更新（catalogUpdateTotal，loadModels 套用数据后调用）；
 *     数据到达前显示「—」，失败 / 被取代都不改；注册新模型 #registerNewModelBtn 与批量导入在页头右上，#250 R2c 起工具条删除：#searchKeyword 与「全部收起」静态放在筛选带第二行（#catalogFilterRow2），搜索按钮删除（输入即过滤），排序键只剩列头 6 个；
 *   · 筛选的单一来源是模块级 catalogFilters：catalogSyncState / catalogViewRaw / getSortedModels 的 filters 一律取它，只有 catalogAdoptFilters 写它（核心返回新状态、且该事件可能改筛选时——focus、setFilter——由调用方交给它写回）；
 *   · 版本握手 mcc3（改核心 P36：搜索词 trim 后不变 / 翻到当前页 = 条件没变，不收起展开）。
 *
 * C4c-4（子批 4b，左栏）：
 *   · 左栏 aside#catalogRail（Model_Center.html 里是空壳，本文件渲染）：视图（全部模型 / 需复验 / 未接入登记 / 自定义脚本，四项恒显示）、分层（大写归一）、状态（文案同列表状态徽章）、业务域（经 /api/domains 转名称，查不到显示代码，DOMAIN_NONE 显示「未设置」）、
 *     未归属对象（4b 时为占位，4c 起见下段）；每项 button[data-rail="<组>:<值>"][aria-pressed]，各组「全部」项的值为空（data-rail="layer:"）；
 *   · 计数 = ModelCatalogCore.railCounts(allModelsData)，只在列表数据成功到达时重算（catalogRefreshRail，紧跟 catalogUpdateTotal），失败 / 被取代保留上次计数；数据从未到达过时计数显示「—」（不显示 0），分层 / 状态 / 业务域三组只有「全部」项；
 *   · 点击：同组单选，再点已选中项回到该组「全部」；经 ModelCatalogCore.setFilter → catalogAdoptFilters 写回 catalogFilters → renderModelsPage（回第 1 页、收起展开由核心负责）；该组本来就是「全部」时再点「全部」不算改筛选（不调核心）；
 *     「清除 N 项」= 对取值非「全部」的组逐个 setFilter(组, '')，最后一次写回、一次渲染（只清筛选，不清搜索词，不改排序）；
 *   · catalogAdoptFilters 每次写回后重画左栏（?focus= 深链、点击、清除都走它），所以左栏选中态与 catalogFilters 恒一致；当前选中的值不在计数里（数据重载后该值已无）时仍列出，计数 0，保证能取消。
 *
 * C4c-4（子批 4c，未归属对象）：
 *   · 左栏底部的 button#catalogRailUnowned[data-catalog-act="unowned"][aria-pressed]（内含 span#catalogRailUnownedCount）；不带 data-rail / data-act / data-entry；点击在 catalogBindRail 的委托里处理；
 *   · 数据：GET /api/model-impl-objects?unowned=1（routes/model-center/impl-objects.js 的列表路由，返回对象行 + badges，badges 形状见 routes/model-center/impl-verify.js 的 computeBadges）；
 *     只在初始化（initListSorting 末尾）与用户点「重试」「刷新」时请求，模型列表重载不重取；请求序号 catalogUnownedSeq 丢弃迟到的旧响应；成功：计数 = 数组长度；失败（非 2xx / 网络错误 / 非 JSON / 不是数组 / 元素形状不对）：计数「—」；
 *   · 未归属模式（catalogUnownedMode）：#modelListSection 加 is-unowned 类（CSS 把 .catalog-wrap 与分页隐藏，列表 DOM 与全部页面状态原样保留），#catalogUnownedPanel 显示只读对象区（标题 + 说明 + 返回按钮 + 表格 / 加载中 / 失败 + 重试 / 空态）；
 *     返回、再点入口、左栏任一筛选项或「清除 N 项」都先退出该模式（catalogSetUnownedMode(false)）；模型列表重载不退出该模式，返回时看到的是新数据；
 *   · 表格五列 类型 / 名称（schema.obj）/ 摘要 / 徽章 / 核验时间，全部经 catalogEl 的 textContent 写入；徽章格与展开区实现对象表同一个构建函数 catalogObjBadgeKids（文案 IMPL_BADGE_LABELS、色调 IMPL_BADGE_TONE、未知 code 规则都在 catalogBuildImplBadge）。
 *
 * C4c-4（子批 4d，预筛修复）：
 *   · 组字标记 catalogComposing：compositionstart 置位、compositionend 清位（清位监听先于 applyCatalogSearch 注册，所以应用搜索时标记已清）；组字期间 renderModelsPage 不更新 catalogRenderedQuery
 *     （列表照常按输入框当前值渲染，只是「当前画面所用的词」仍是组字前的词），否则组字中到达的重载会把组字文本记成旧词，提交同样文字时被判成「没改」而不收起展开；
 *   · focusCatalogModel 开头先退出未归属模式（?focus= 是明确的定位意图；不退出则清搜索 / 跳页 / 高亮都落在被隐藏的列表上）；?id= 打开编辑弹窗不依赖列表，不改；
 *   · 未归属面板在 ok 态右上有「刷新」按钮 button[data-catalog-act="refresh-unowned"]，与「重试」走同一条路径 catalogRetryUnowned（在途置灰、不可重复、迟到丢弃）；刷新失败转「加载失败」+ 重试，计数随之变「—」；
 *   · 左栏重画改为按键就地更新（catalogRailReconcile / catalogRailPatch）：键 = data-rail / id / data-catalog-act，其余按「标签 + 首个 class」配对；已存在的节点复用并对齐属性与文字，只增删变化的项。
 *     原因：旧写法每次 replaceChildren，mousedown 与 mouseup 之间发生重画（列表到达、业务域映射到达、未归属完成）时，原按钮脱离文档，浏览器不再派发 click，点击丢失。
 *
 * C4c-4（codex 41 收口，缓存串 mcat12 → mcat13；C4c-4 已提交为 12f093e1，提交后再改 CAT 必须 bump）：
 *   · 未归属面板（catalogRenderUnowned）改为就地更新：用 catalogRailReconcile 把「标题 + 说明 + 操作区（刷新 / 返回）+ 状态块或表格」对齐到现有面板，而不是每次 panel.replaceChildren——
 *     请求开始 / 完成都会调用它，整面板重建会让 mousedown 与 mouseup 之间的「返回模型列表」脱离文档、click 丢失，键盘焦点也随之丢；现在返回按钮是同一个节点，刷新 / 重试按钮只就地更新 disabled；
 *   · catalogRailPatch 补一条：旧节点是纯文字叶子、新节点有子元素时先清掉旧文字（「加载中…」→「加载失败」+ 重试按钮），否则旧文字会残留在新子元素前面；
 *   · catalogRenderRail 对齐前记下 document.activeElement，对齐后若该元素仍在左栏内却不再是焦点（选中值消失又恢复到排序位置时，reconcile 会把它 insertBefore 搬动，搬动即失焦），focus({ preventScroll: true }) 还给它；
 *   · 未归属表类型列走 catalogOrDash（空串 / 纯空白 / null / 缺失显示「—」）；展开区实现对象表的类型列不改：服务端 obj_type 恒非空（server.js model_impl_objects.obj_type TEXT NOT NULL；impl-objects.js validateObjectFields 要求 OBJ_TYPES 之一）。
 *
 * C4d-a（窄屏两档断点，缓存串 mcat13 → mcat14；整个 C4d 只 bump 这一次）：
 *   · 左栏新增折叠按钮 button.catalog-rail-toggle[data-catalog-act="rail-toggle"][aria-expanded][aria-controls]（左栏第一个子元素；文字「筛选 ▾ / ▴」+ 右侧「N 项」或「全部」，类名用 catalog-rail-toggle-lbl / -n，
 *     不用 catalog-rail-lbl / -n，免得被「左栏计数」读法算进去）；只在 ≤640px 显示（CSS 控制，>640 是 display:none，不进 Tab 序列），默认收起，状态只存在页面变量 catalogRailOpen，不持久化；
 *     catalogRenderRail 每次重画都按变量对齐按钮与 rail 的 is-open 类；aria-controls 指向左栏各分区的 id（catalogRailHead / catalogRailSecView / -Layer / -Status / -Domain / catalogRailOrphan）；
 *   · 首行状态格加类 catalog-status（与既有 catalog-acc / catalog-owner 一起供窄屏 CSS 隐藏）；第二行最前新增 div.catalog-mobile-meta（宽屏 display:none，≤640 显示）：状态徽章与最近验收格走和首行同一份构建函数
 *     （catalogBuildStatusBadge、catalogBuildAcceptance 的 rootClass 参数），负责人是 span.catalog-owner-m；不另写一套渲染逻辑。
 *
 * C4d 预筛修复批（缓存串仍 mcat14，不再 bump）：
 *   · 状态格（首行 .catalog-status 与状态徽章本身，同一个 title）与负责人格（首行 .catalog-owner 与第二行 .catalog-owner-m）补 title = 完整文字（状态显示文字、映射外原值原样；负责人全名），截断后悬停可看全文；
 *   · 最近验收摘要每个条目只算一次：catalogAcceptanceViewOf(m)（算结果，识别不了时记一条 warn）与 catalogBuildAcceptance(v, rootClass)（按结果建节点）分开，catalogBuildEntry 算一次、首行与 catalog-mobile-meta 共用；
 *   · catalogLeaveUnowned：左栏入口 #catalogRailUnowned 不可见（≤640 左栏收起时它在 display:none 的祖先下）时，焦点改放折叠按钮 .catalog-rail-toggle，两者都不可见才放弃（否则 focus() 静默失败、焦点落回 body）。
 *
 * C4d-b（可访问性七条 D-26 + LOW-9 + 带入项 ③⑤；缓存串仍 mcat14，不再 bump）：
 *   · 列表容器 #modelListBody[role="list"] 的每个直接子元素都是 role="listitem"：每个组包装 [data-group]，以及空态（div.catalog-empty，文案见 catalogBuildEmpty）；列头 div.catalog-head 去掉 role="row"、各格去掉 role="columnheader"（它们不是表格结构，这两个角色在此无效）；aria-sort 留在排序按钮上（P39）；
 *   · 焦点移出菜单关闭（LOW-9）：document 级 focusin 监听 catalogOnFocusIn——有菜单打开、新获得焦点的元素既不在该菜单内也不在它的触发按钮内（Tab / Shift+Tab 走出去）→ 关闭全部菜单，不抢焦点；菜单项之间、触发按钮 ↔ 菜单项移动不关。至此 document 级监听共三条（click、capture 阶段 keydown、focusin），回调都同步；
 *   · P40：点「清除 N 项」（catalogRailClear）之后焦点移到左栏「全部模型」（[data-rail="view:"]）——清除按钮随筛选清空被「全部」字样替换，焦点否则落回 body；
 *   · 带入项 ⑤：highlightModel 开头先退出未归属模式（MC 初始化里只带 ?id=X（无 edit / validate / dev）的路径直接调它；C5b-1 R2 起 validate=1 / dev=1 置灰时的定位改走 focusCatalogModel，未归属模式下列表被隐藏，高亮会落在看不见的列表上）。
 *
 * C4d fix42b（复看收口，缓存串 mcat14 → mcat15；mcat14 已随 9a34ad40 提交，提交后再改 CAT 必须 bump）：
 *   · catalog-mobile-meta 里的状态徽章包进 span.catalog-status-m（徽章仍只由 catalogBuildStatusBadge 构建一处）：窄屏长状态值的收缩约束写在页面自己的包装层上，不再用结构选择器去改共享层徽章的盒模型；
 *   · 业务域 span.catalog-domain 补 title = 完整显示文字（代码或映射名称；空值「未设置」不加 title）：首次渲染（catalogBuildEntry）与映射到达后就地改写（catalogApplyDomainNames）两处同口径，都取 catalogDomainTitle。
 *
 * C4e-a（配色 E，缓存串 mcat15 → mcat16；mcat15 已随 465f7d18 提交，提交后再改 CAT 必须 bump，整个 C4e 只 bump 这一次）：
 *   · renderPagination 的当前页底色 / 边框读作用域 token（R3b 起为浅底选中态，首屏只留「新建模型」实心主按钮）；
 *     R3b 同批收口分页中性色、showDesignNotesPopover 标题色，气泡根 #designNotesPopover 仍在 Model_Center.html 的作用域列表内。
 *
 * C5 修复批 2（缓存串 mcat16 → mcat17；mcat16 已随 2330460d 提交，提交后再改 CAT 必须 bump）：
 *   · 对外事件：catalogTrackWrite 的 finally 里，在 catalogWritesDone++ 与 reloadCatalogIfStale() 之后向 document 派发 'modelcatalog:write-settled'——每个写请求结束（成败都算）派发一次；
 *     当时 Model_Center.html 的抽屉监听它，在写结束时判断是否重载。#121 C5d-1 删除监听，C5c 随旧弹窗一起退役该事件。
 *
 * C5b-1 R2（codex 135 号，2026-11-29）：
 *   · catalogIsViewer：renderModelsPage 与 catalogRowAbilities 共用的只读账号判法；只读账号在 catalogRowAbilities 里一律按「不能编辑、不能验收」算（不调两个能力函数），地址参数入口因此不会给它任何能力；
 *   · catalogResolveAct(m, specs, act, area)：点击分发与地址参数入口共用的规格查找（各入口只算一次规格 catalogRowSpecs）；项可点而动作表没有分支时，点击侧按规格过期处理，地址参数侧给 blocked「暂不支持」；
 *   · catalogDispatchAct：这一行已不在数据里、规格里没有或置灰、动作表没有分支，一律零调用 + 重渲染，再由 catalogFocusAfterStale 把焦点放回同一行的触发按钮（置灰则表名按钮，行不在则列表里第一个可聚焦元素）。
 *
 * #250 R2a（目录页外观改版，顶部融合筛选替代左栏）：上文各段里的「左栏」「折叠按钮」「≤640 回退」是历史口径，现行是这样——
 *   · 左栏 aside#catalogRail 与 ≤640 折叠按钮（catalogToggleRail / catalogRailOpen）已删；筛选带 div#catalogFilterbar.catalog-filterbar（Model_Center.html，在 #modelListSection 外、紧挨其上方）：
 *     第一行视图胶囊 + 分层胶囊（取值按现有数据，没有「全部」胶囊）+ 最右端「未归属运维对象」开关（id catalogRailUnowned / catalogRailUnownedCount 保留）；第二行状态 / 业务域下拉（select#catalogFilterStatus / #catalogFilterDomain，[data-rail-group]，首项「全部」= 空串）+ 有筛选时「清除 N 项」；
 *   · 每个入口仍调现有处理函数（胶囊 / 下拉 → catalogRailPick('<组>:<值>')，清除 → catalogRailClear，开关 → catalogToggleUnowned），函数名与状态逻辑不变；下拉 change 事件委托在筛选带上，更新完显式设 select.value；
 *   · catalogLeaveUnowned 回焦到未归属开关（不再有折叠按钮回退）；catalogRailClear 的回焦目标是 #catalogFilterbar [data-rail="view:"]；
 *   · 页头「其中 M 个需复验」（#catalogRecheckInfo，catalogRenderRecheckInfo）：M = catalogRailCounts.view.stale，M > 0 时是按钮（catalogRailPick('view:stale')）、M = 0 是纯文字，数据未到不显示；
 *   · catalogEl 白名单新增属性 value、data-rail-group（option / select 用）。
 *
 * #250 R2b（列表单行版式；上文「第二行 .catalog-row2」「.catalog-mobile-meta」「≤640」是历史口径，现行是这样）——
 *   · 每个条目只有一行 div.catalog-row1：展开 / 编号 .catalog-id（#id，R2c 起单独成格）/ 分层 / 模型（表名按钮 + 中文短名 + 标签 + 设计说明按钮，同在 .catalog-main）/ 业务域 .catalog-domain /
 *     上游、下游两格 .catalog-rel（各带 catalog-rel-up / -down，数字右对齐，rel 为 null 时两格都是「—」；R2c 删实现说明与对象两格）/ 状态 / 最近验收 / 负责人 · 最后更新（div.catalog-ownerbox 里叠放 .catalog-owner 与 .catalog-updated）/ 操作；
 *     .catalog-row2、.catalog-mobile-meta、.catalog-owner-m、.catalog-status-m、.catalog-acc-m 已删，状态徽章与最近验收格只构建一次（catalogBuildAcceptance 不再有 rootClass 参数）；
 *   · 断点（Model_Center.html）：≥1200 全部列；768–1199 隐藏上游 / 下游；<768 再隐藏业务域与负责人 · 最后更新（tech_owner 排序键随之不可操作，DOM 里仍在）。
 *
 * 依赖（调用时才读）：
 *   app.js：currentUser、authFetch、escapeHtml、formatDateTimeUnified、showToast；
 *   model-catalog-core.js：ModelCatalogCore（须在本文件之前加载）；
 *   assets/js/model-status.js：MODEL_STATUS_MAP、mdcStatusClass（须在本文件之前加载）；
 *   页面内联：userCanEditModel、userCanValidateModel，以及分发时按全局名取的目标函数
 *     （#121 C5b-1 起：openValidationModal / openWorkbench / openEditModal / deleteModel；行菜单改为 打开 / 开发 / 语义确认 / 编辑信息 / 下线 / 重新上线 / 删除，
 *      DDL / ETL / 配置 / 变更历史的菜单入口与对应处理函数调用已删）。
 *
 * 页面引用的缓存串（?v=auto）由服务端按文件内容自动注入，改本文件无需手改页面（页面缓存串由 scripts/verify-shared-css-cache-bust.js 的 S1–S6 静态守卫把关）。
 */

        // ==================== 分页相关变量 ====================
        let allModelsData = []; // 存储所有模型数据

        let currentPage = 1;

        const pageSize = 20; // 每页显示条数

        // ==================== v1.105.x 列表客户端排序（移植自 Data_Collab.html v1.72.1 范式）====================
        // currentSortBy = null 表示未排序，保持 allModelsData 原始顺序（不改变现有默认行为）；第三次点同列清排序回默认
        let currentSortBy = null;

        let currentSortDir = 'desc';

        let catalogReturnPending = false;
        let catalogReturnModelId = null;

        // 字段类型表、状态优先级、parseSqliteTs、sortByField 已搬进 ModelCatalogCore（C4b）；目录排序一律经 ModelCatalogCore.computeView / toggleSort。

        // 事件态（C4b 只用到列表令牌与序号；展开集合与令牌留给 C4c）；页面全局（currentPage / currentSortBy / currentSortDir / 输入框）是页码、排序、搜索的唯一状态源
        let catalogEventState = null;

        // C4c-4（4a）：筛选的单一来源。catalogSyncState / catalogViewRaw / getSortedModels 的 filters 一律取它；它只在 catalogAdoptFilters 一处被写
        // （核心返回新状态、且该事件可能改筛选时——focus、setFilter——由调用方把 state.filters 交给同一个函数写回；其余事件不改 filters）。按不可变对待（核心复制后再改）。
        let catalogFilters = {};

        // C4c-4（4a，P36）：当前画面所用的搜索词（renderModelsPage 每次渲染时记下输入框当时的值）；applyCatalogSearch 用它当「旧词」与新词比较，相同则条件没变。
        let catalogRenderedQuery = '';

        // C4c-4（4d）：输入法组字中（compositionstart 置位、compositionend 清位）。组字期间 renderModelsPage 不更新 catalogRenderedQuery（见 renderModelsPage / initCatalogSearch）。
        let catalogComposing = false;

        // D-7 / D-14：列表「过期」由计数推导，没有可变的陈旧标记（避免乐观清除 / 失败恢复被多条异步路径改写）。
        //   catalogWritesInFlight：在途写请求数；catalogWritesDone：已结束（成功或失败）的写请求累计数；
        //   catalogListSeen：所有成功到达（令牌通过、listArrived 已应用）的列表请求里，「请求发出时的 catalogWritesDone」的最大值；
        //   catalogListReqSeen：最新一次在途列表请求发出时的 catalogWritesDone（没有在途请求为 -1）；catalogListReqSeq：列表请求序号，只用来判断「这次请求是否仍是最新的」。
        //   过期 ⇔ catalogListSeen < catalogWritesDone（catalogIsStale()）。重载只在「无在途写请求、没有带钩子的弹窗开着、列表过期、且没有已覆盖全部写入的列表请求在途」时发出；
        //   验收弹窗关闭与每个写请求结束时都调用 reloadCatalogIfStale()。loadModels() 成功套用列表才推进 catalogListSeen。
        //   失败或被取代什么都不改变（仍过期，下一次关闭钩子 / 写请求结束再试），所以旧请求的失败不会污染新请求的结果。
        //   例外的入口：列表失败提示里的「重试」按钮（catalogRetryList）直接调 loadModels()，不经 reloadCatalogIfStale，因此不受上面的去重条件限制——钩子重载在途时点重试会多发一次请求，
        //   由列表序号取代（先发的那次返回 'discarded'），最终结果仍由最后一次请求决定，正确；这次多出来的请求是已知且接受的（失败后不自动重试，重试只由用户点击触发）。
        let catalogWritesInFlight = 0;
        let catalogWritesDone = 0;
        let catalogListSeen = 0;
        let catalogListReqSeen = -1;
        let catalogListReqSeq = 0;

        let catalogCoreVersionWarned = false;

        // C4c-3（3b）：列表加载结果（P28 / ready 口径）。catalogListApplied：列表数据至少成功套用过一次；catalogListError：最近一次未被取代的列表请求失败（下一次成功套用清除）。
        let catalogListApplied = false;
        let catalogListError = false;

        /** 筛选的唯一写入点：核心事件（focus / 4b 起的 setFilter）返回的新状态里的 filters 写回 catalogFilters（复制一份，不与核心状态共享引用） */
        function catalogAdoptFilters(state) {
            catalogFilters = Object.assign({}, state.filters);
            catalogRenderRail();   // 4b：左栏选中态永远跟着 catalogFilters 走
        }

        /** 页头在册数：列表数据成功到达时更新为 railCounts(allModelsData).total（含伴生）；元素不存在（别的页面 / 驱动改过 DOM）时静默跳过 */
        function catalogUpdateTotal() {
            const el = document.getElementById('catalogTotalCount');
            if (el) el.textContent = String(ModelCatalogCore.railCounts(allModelsData).total);
        }

        /** 搜索词的唯一来源：输入框当前值 */
        function getCatalogQuery() {
            const el = document.getElementById('searchKeyword');
            return el ? el.value : '';
        }

        function catalogRememberModel(id) {
            const number = Number(id);
            if (Number.isSafeInteger(number) && number > 0) catalogReturnModelId = number;
        }

        function catalogRestoreReturn() {
            if (!catalogReturnPending) return;
            catalogReturnPending = false;
            const url = new URL(window.location.href);
            if (url.searchParams.get('return') !== '1') return;
            const saved = catalogReadReturn();
            for (const key of ['return', 'id', 'validate', 'dev', 'edit']) url.searchParams.delete(key);
            if (saved) url.searchParams.delete('search');
            window.history.replaceState({}, '', url.pathname + url.search + url.hash);
            if (!saved) return;
            document.getElementById('searchKeyword').value = saved.query;
            currentSortBy = saved.sortBy;
            currentSortDir = saved.sortDir;
            catalogAdoptFilters(saved);
            const view = catalogFullView();
            currentPage = Math.min(saved.page, Math.max(1, view.totalPages));
            catalogReturnModelId = saved.id;
            renderModelsPage();
            catalogSetUnownedMode(saved.unowned);
            if (saved.id !== null && !ModelCatalogCore.locate(view, saved.id)) {
                showToast('该模型不在当前筛选结果中', 'info');
            } else if (saved.id !== null && !saved.unowned) {
                highlightModel(saved.id);
            }
        }

        /** 由页面全局构造事件态（令牌与序号沿用 catalogEventState） */
        function catalogSyncState() {
            if (!catalogEventState) catalogEventState = ModelCatalogCore.createState();
            return Object.assign({}, catalogEventState, {
                page: currentPage, sortBy: currentSortBy, sortDir: currentSortDir, query: getCatalogQuery(), filters: catalogFilters,
            });
        }

        /** 当前条件下的核心视图（原始返回值，含 groups[].members；locate 须用它） */
        function catalogViewRaw(page) {
            return ModelCatalogCore.computeView(allModelsData, {
                query: getCatalogQuery(), filters: catalogFilters, sortBy: currentSortBy, sortDir: currentSortDir,
                page: page === undefined ? currentPage : page, pageSize: pageSize,
            });
        }

        /** 全量视图（page 固定 1，只用 groups / orderedIds 的「全部页」部分）：locate 与「目标在哪一页」一类问题统一从它推导，不依赖当前页码 */
        function catalogFullView() {
            return catalogViewRaw(1);
        }

        /**
         * 只读稳定接口（纯 JSON，供驱动与测试读取，不含 DOM 形状）。字段语义（冻结）：
         *   page / pageGroups —— 「当前页」：currentPage 与该页的分组（[[主 id, 伴生 id…]…]，伴生紧跟主模型，只含当前页的组）；
         *   orderedIds / totalGroups / totalModels / totalPages —— 「全量」：当前搜索 / 排序条件下所有页的可见 id（按组展平）与总数，与当前页无关；
         *   query / sortBy / sortDir —— 视图依据的条件（query 读输入框当前值）；pageSize 固定 20。
         * 要「目标 id 在哪一页」用 catalogFullView() + ModelCatalogCore.locate，不要从 pageGroups 推。
         * { page, pageSize, totalPages, totalGroups, totalModels, pageGroups, orderedIds, query, sortBy, sortDir }
         */
        function getCatalogView() {
            const v = catalogViewRaw();
            return {
                page: v.page, pageSize: v.pageSize, totalPages: v.totalPages, totalGroups: v.totalGroups, totalModels: v.totalModels,
                pageGroups: v.pageGroups.map(g => g.members.map(m => m.id)), orderedIds: v.orderedIds,
                query: getCatalogQuery(), sortBy: currentSortBy, sortDir: currentSortDir,
            };
        }

        /**
         * 当前条件下可见的行，按组展平的全部页（伴生紧跟主模型）
         */
        function getSortedModels() {
            return ModelCatalogCore.computeView(allModelsData, {
                query: getCatalogQuery(), filters: catalogFilters, sortBy: currentSortBy, sortDir: currentSortDir, page: 1, pageSize: pageSize,
            }).groups.reduce((rows, g) => rows.concat(g.members), []);
        }

        /**
         * 改搜索：回第 1 页并渲染（输入即过滤，不发请求；回车与按钮幂等调用同一函数）。
         * P36（核心 mcc3）：搜索词 trim 后与「上一次渲染所用的搜索词」相同 = 条件没变，核心原样返回（不回第 1 页、不收起展开、不作废令牌）。
         * 注意 catalogSyncState().query 取的是输入框当前值（已经是新词），不能当「旧词」传给核心——这里显式换成 catalogRenderedQuery（renderModelsPage 记录的、当前画面所用的词）。
         */
        function applyCatalogSearch() {
            const r = ModelCatalogCore.setQuery(Object.assign({}, catalogSyncState(), { query: catalogRenderedQuery }), getCatalogQuery());
            catalogEventState = r.state;
            currentPage = r.state.page;
            renderModelsPage();
        }

        /**
         * 输入法组字结束时再应用一次（组字期间 oninput 的 isComposing 为真，被跳过）；compositionend 没有对应的 on* 内联属性，必须用 addEventListener。
         * 4d：另绑 compositionstart / compositionend 维护 catalogComposing；清位监听必须先于 applyCatalogSearch 注册（同一事件的监听按注册顺序执行），否则应用搜索时标记还是真，渲染不会记下提交后的词。
         */
        function initCatalogSearch() {
            const el = document.getElementById('searchKeyword');
            if (!el) return;
            el.addEventListener('compositionstart', () => { catalogComposing = true; });
            el.addEventListener('compositionend', () => { catalogComposing = false; });
            el.addEventListener('compositionend', applyCatalogSearch);
        }

        /** 有写入且关闭后需要重载目录的验收弹窗是否打开。 */
        function catalogHookModalOpen() {
            const v = document.getElementById('validationModal');
            return !!v && v.style.display !== 'none' && v.style.display !== '';
        }

        /** 列表是否过期：已结束的写请求里，还有没被任何成功到达的列表请求覆盖的 */
        function catalogIsStale() {
            return catalogListSeen < catalogWritesDone;
        }

        /**
         * 写入点包装：catalogTrackWrite(authFetch(...)) / catalogTrackWrite(fetch(...))。请求在参数表达式里发出，本函数同步在途计数 +1，
         * 请求结束（成功或失败）时 −1、已结束数 +1、再调用 reloadCatalogIfStale()；返回值与原 promise 等价（失败照常抛给调用方）。
         */
        function catalogTrackWrite(promise) {
            catalogWritesInFlight++;
            return Promise.resolve(promise).finally(() => {
                catalogWritesInFlight--;
                catalogWritesDone++;
                reloadCatalogIfStale();
            });
        }

        /** 弹窗关闭时与每个写请求结束时都调用：无在途写、没有带钩子的弹窗开着、列表未反映全部已结束的写入，且没有「已覆盖全部写入」的列表请求在途，才发一次列表请求 */
        function reloadCatalogIfStale() {
            if (catalogWritesInFlight > 0 || catalogHookModalOpen()) return;
            if (catalogListSeen >= catalogWritesDone) return;
            if (catalogListReqSeen === catalogWritesDone) return;   // 已有覆盖全部写入的请求在途；它若失败，下一次关闭钩子 / 写请求结束时再试（提示里的「重试」按钮不经本函数，直接 loadModels()，不受这条去重限制：钩子重载在途时点重试会多发一次请求，由序号取代，结果正确）
            loadModels().catch(e => console.warn('[模型目录] 数据重载失败：', e && e.message));
        }

        /** 核心与本文件分开缓存：版本不一致（多半是缓存了旧版 JS）时报一次错，口径同 mdcCheckKitVersion */
        function catalogCheckCoreVersion() {
            if (catalogCoreVersionWarned) return;
            const core = typeof ModelCatalogCore !== 'undefined' ? ModelCatalogCore : null;
            if (!core) { catalogCoreVersionWarned = true; console.error('[模型目录] model-catalog-core.js 未加载'); return; }
            if (core.CORE_VERSION !== 'mcc3') {
                catalogCoreVersionWarned = true;
                console.error('[模型目录] model-catalog-core.js 版本不匹配：期望 mcc3，实际 ' + core.CORE_VERSION +
                    '。多半是浏览器缓存了旧版 JS —— 请硬刷新（Ctrl+F5）；若是开发期，请确认 Model_Center.html 是经服务端打开的（缓存串由服务端按文件内容自动注入），而非本地文件或旧缓存副本。');
            }
        }

        /**
         * ?focus：清空搜索与筛选、跳到目标所在组页、高亮 3 秒（不自动展开）；目标不存在 → 提示
         */
        function focusCatalogModel(modelId) {
            catalogSetUnownedMode(false);   // 4d：?focus= 是明确的定位意图——此刻若在未归属模式（列表被隐藏）先退出，否则下面的清搜索 / 跳页 / 高亮都落在看不见的列表上
            // 显式经核心 focus 事件：事件结果里 query = ''、filters = {}、展开集合 / 令牌 / 关系数据清空（筛选的单一来源是 catalogFilters，focus 结果经 catalogAdoptFilters 写回）；输入框的值取自事件结果
            const r = ModelCatalogCore.focus(catalogSyncState(), { id: modelId, rows: allModelsData });
            const el = document.getElementById('searchKeyword');
            if (el) el.value = r.state.query;
            catalogEventState = r.state;
            catalogAdoptFilters(r.state);   // focus 清空筛选：回写单一来源，不让页面层残留旧筛选
            currentPage = r.state.page;
            renderModelsPage();
            r.effects.forEach(e => {
                if (e.type === 'highlight') highlightModel(e.id);
                else if (e.type === 'toast') showToast(e.text, e.level);
            });
        }

        /**
         * 排序按钮点击处理（button[data-sort-by]，R2c 起共 6 个键，全在列头：id / layer / table_name / status / acceptance_at / tech_owner；updated_at / domain 不再有界面入口）：
         * 第 1 次点 desc → 第 2 次 asc → 第 3 次清排序（回默认原始顺序）；三态由 ModelCatalogCore.toggleSort 给出
         * 排序切换后重置到第 1 页，避免停在超出新排序范围的旧页码。同时绑定列表的 click 委托（见 catalogBindList）。
         */
        function initListSorting() {
            const btns = document.querySelectorAll('button[data-sort-by]');
            btns.forEach(btn => {
                btn.addEventListener('click', () => {
                    const field = btn.dataset.sortBy;
                    const r = ModelCatalogCore.toggleSort(catalogSyncState(), field);
                    catalogEventState = r.state;
                    currentSortBy = r.state.sortBy;
                    currentSortDir = r.state.sortDir;
                    currentPage = r.state.page;
                    renderModelsPage();
                });
            });
            document.querySelectorAll('[data-catalog-act="collapse-all"]').forEach(btn => btn.addEventListener('click', catalogCollapseAll));   // C4c-3：全部收起（D-22）
            const noticeBox = document.getElementById('catalogListNotice');   // C4c-3（3b）：列表失败提示里的重试按钮（提示在列表容器外，点击直接发一次列表请求）
            if (noticeBox) noticeBox.addEventListener('click', e => { if (e.target && e.target.closest && e.target.closest('[data-catalog-act="retry-list"]')) catalogRetryList(); });
            catalogBindList();
            catalogBindRail();   // C4c-4（4b）：左栏点击委托 + 首次渲染（数据到达前计数显示「—」）
            catalogRenderRail();
            catalogBindUnowned();   // C4c-4（4c）：未归属面板的返回 / 重试委托，并与列表请求并行发一次未归属清单请求（计数与清单数据）
            catalogLoadUnowned().catch((e) => console.warn('[模型目录] 未归属对象加载异常：', e && e.message));
        }

        /**
         * 同步排序按钮的图标 + active class + aria-sort（只在激活键上有 aria-sort）
         */
        function updateSortIcons() {
            const btns = document.querySelectorAll('button[data-sort-by]');
            btns.forEach(btn => {
                const field = btn.dataset.sortBy;
                const icon = btn.querySelector('.sort-icon');
                if (currentSortBy === field) {
                    btn.classList.add('active');
                    btn.setAttribute('aria-sort', currentSortDir === 'asc' ? 'ascending' : 'descending');
                    if (icon) icon.textContent = currentSortDir === 'asc' ? '↑' : '↓';
                } else {
                    btn.classList.remove('active');
                    btn.removeAttribute('aria-sort');
                    if (icon) icon.textContent = '⇅';
                }
            });
        }

        /**
         * 数据重载（D-7 / D-13）：reloadStart 发列表令牌 → 取全量（不带 keyword，搜索在前端）→ 每个 await 之后核令牌（过期静默返回）
         * → listArrived（保留当前页并夹到最后一个非空页）→ 写回 allModelsData / currentPage → 渲染。
         * 失败（!res || !res.ok、响应不是数组、网络错误 / 非 JSON）保留旧数据与旧页码，不调 listArrived，经 catalogFailList 调核心 listFailed（C4c-3 3b）并返回 'failed'；
         * 成功渲染返回 'arrived'；被更新的请求取代返回 'discarded'（由取代它的那次请求负责结果）。网络错误 / 非 JSON / 核心事件（如 listArrived）抛出的程序错误都走 catch：只在本请求仍是最新请求（listToken 仍是自己的）时按失败处理（转失败前在控制台记一条 warn，异常不被静默吞掉），否则照旧抛出。
         * 成功应用才推进 catalogListSeen（见 catalogIsStale）。
         */
        async function loadModels() {
            const seen = catalogWritesDone;   // 本次请求发出时已结束的写请求数：成功应用后据此推进 catalogListSeen
            const reqId = ++catalogListReqSeq;
            catalogListReqSeen = seen;
            let myToken = 0;   // C4c-3（3b）：本次请求的列表令牌（网络错误 / 非 JSON 抛出时据此判断本请求是否仍是最新）
            try {
                const started = ModelCatalogCore.reloadStart(catalogSyncState());
                catalogEventState = started.state;
                const token = started.effects[0].token;
                myToken = token;
                const res = await authFetch('/api/models');
                if (catalogEventState.listToken !== token) return 'discarded';   // 被更新的请求取代：由取代它的那次请求负责结果
                if (!res || !res.ok) return catalogFailList(token);
                const rows = await res.json(); // 全量数据
                if (catalogEventState.listToken !== token) return 'discarded';
                if (!Array.isArray(rows)) return catalogFailList(token);
                const arrived = ModelCatalogCore.listArrived(catalogSyncState(), { token, rows });
                catalogEventState = arrived.state;
                allModelsData = rows; // 仍是全量，不是过滤结果
                currentPage = arrived.state.page; // 保留当前页，越界夹到最后一个非空页（D-13）
                catalogListApplied = true; catalogListError = false;   // C4c-3（3b）：数据已套用，渲染前置位（ready 口径 / 清掉失败提示）
                catalogUpdateTotal();   // C4c-4（4a）：页头在册数随数据到达更新
                catalogRefreshRail();   // C4c-4（4b）：左栏计数与它同一时机重算（失败 / 被取代的路径不走到这里，保留上次计数）
                renderModelsPage(); // 渲染当前页
                catalogRunEffects(arrived.effects);   // C4c-3：保留下来的展开项重新请求关系（旧内容已被核心置为加载态，renderModelsPage 刚按它渲染）
                catalogListSeen = Math.max(catalogListSeen, seen);   // 只有成功应用才推进；失败 / 被取代不改变
                catalogRestoreReturn();
                return 'arrived';
            } catch (e) {
                if (myToken !== 0 && catalogEventState.listToken === myToken) { console.warn('[模型目录] 列表加载失败：', e && e.message); return catalogFailList(myToken); }   // C4c-3（3b）：网络错误 / 非 JSON / 核心事件抛出的程序错误，且本请求仍是最新请求：记 warn 后按失败处理
                throw e;
            } finally {
                if (catalogListReqSeq === reqId) catalogListReqSeen = -1;   // 只有仍是最新请求时才清在途记录
            }
        }

        /**
         * 列表请求失败（P28，C4c-3 3b）：核心 listFailed（令牌不符 → 'discarded'；否则在途展开里令牌已作废的 loading 变 error、已 loaded 的保留、旧数据与页码不动）→ 标记失败 → 同步 ready / error 属性与提示
         * → 状态变了的展开面板就地更新（不重渲染列表）。不弹 toast，不自动重试。
         */
        function catalogFailList(token) {
            const before = catalogEventState.expandStatus;
            const r = ModelCatalogCore.listFailed(catalogSyncState(), { token: token });
            if (r.effects.some(e => e.type === 'discard-list')) return 'discarded';
            catalogEventState = r.state;
            catalogListError = true;
            catalogSyncListState();
            catalogEventState.expanded.forEach(id => { if (before[String(id)] !== catalogEventState.expandStatus[String(id)]) catalogApplyPane(id); });
            return 'failed';
        }

        /** #modelListBody[data-catalog-state] 与列表失败提示 #catalogListNotice 的同步（renderModelsPage 与失败路径调用）：失败 → error；否则成功套用过 → ready；否则（数据未到达）不设 */
        function catalogSyncListState() {
            const list = document.getElementById('modelListBody');
            const state = catalogListError ? 'error' : (catalogListApplied ? 'ready' : '');
            if (list) {
                if (state === '') list.removeAttribute('data-catalog-state');
                else list.setAttribute('data-catalog-state', state);   // 契约 11
            }
            const box = document.getElementById('catalogListNotice');
            if (!box) return;
            if (!catalogListError) { box.replaceChildren(); box.hidden = true; return; }
            const msg = catalogListApplied ? '列表刷新失败，显示的是上次数据' : '列表加载失败';
            if (!box.firstChild || box.firstChild.textContent !== msg) {
                box.replaceChildren(
                    catalogEl('span', { className: 'catalog-list-notice-msg', text: msg }),
                    catalogEl('button', { className: 'catalog-list-notice-retry', type: 'button', 'data-catalog-act': 'retry-list', text: '重试' })
                );
            }
            box.hidden = false;
        }

        /** 点提示里的「重试」：直接发一次列表请求（不经 reloadCatalogIfStale 的去重条件） */
        function catalogRetryList() {
            loadModels().catch(e => console.warn('[模型目录] 列表重试失败：', e && e.message));
        }

        /** #250 R4 修复批 FB-g：JS 触发的滚动（高亮定位、翻页回顶）的 behavior。系统设置「减弱动态效果」时用 'auto'（直接跳到位，不做平滑滚动动画），否则 'smooth'；没有 matchMedia 时按 'smooth'（原行为） */
        function catalogScrollBehavior() {
            return (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) ? 'auto' : 'smooth';
        }

        // 高亮并滚动到指定模型
        function highlightModel(modelId) {
            catalogSetUnownedMode(false);   // C4d-b ⑤：?id=X / dev=1 的高亮定位也是明确的定位意图——未归属模式下列表被隐藏，先退出，否则高亮落在看不见的列表上（已处于列表模式时什么都不做）
            // 用当前条件下的核心视图算目标所在组页（与 renderModelsPage 的渲染顺序一致；id 按 String 比较）
            const loc = ModelCatalogCore.locate(catalogFullView(), modelId);   // 全量视图（与当前页无关）：跨页、过滤后、落单伴生都由核心按组定位
            if (!loc) return;
            catalogRememberModel(modelId);

            // 目标所在的页码
            const targetPage = loc.page;
            if (targetPage !== currentPage) {
                currentPage = targetPage;
                renderModelsPage();
            }

            // 延迟执行高亮，确保 DOM 已更新（高亮 = 条目上的 data-focus-highlight 属性，底色写在页面 CSS；目标按 id 字符串比较，不拼选择器）
            setTimeout(() => {
                const key = String(modelId);
                const row = Array.from(document.querySelectorAll('#modelListBody [data-id]')).find(e => e.getAttribute('data-id') === key);
                if (row) {
                    row.scrollIntoView({ behavior: catalogScrollBehavior(), block: 'center' });
                    row.setAttribute('data-focus-highlight', '');
                    setTimeout(() => {
                        row.removeAttribute('data-focus-highlight');
                    }, 3000);
                }
            }, 100);
        }

        // ==================== C4c-2：行 DOM 构建（数据只经 textContent / el.title 写入；DOM 契约见 scripts/test-model-catalog-baseline-playwright.js 头部）====================
        // 属性白名单：构建函数不提供 on* / href / src / style 的数据通道；data-* 键名只放行下面列出的几个（值经 setAttribute 写入：模型 id / 组 id / 动作词 / 业务域代码，不经 HTML 解析）
        const catalogAttrKeys = ['type', 'role', 'id', 'disabled', 'hidden', 'value', 'for'];   // #250 R2a：option 的 value（状态 / 业务域下拉）；label 的 for（FB-c 141-A L2：可见标签是原生 label，点它聚焦下拉）
        const catalogDataKeys = ['id', 'group', 'entry', 'model-id', 'act', 'menu', 'sort-by', 'catalog-state', 'focus-highlight', 'domain-code', 'expand-toggle', 'pane-act', 'catalog-act', 'open-model', 'rail', 'rail-group'];

        /** 白名单元素构建：opts 的键只能是 className / text / title / type / role / id / disabled / hidden / aria-* / data-<白名单>；值为 undefined / null / false 的键跳过 */
        function catalogEl(tag, opts, children) {
            const el = document.createElement(tag);
            const o = opts || {};
            Object.keys(o).forEach(k => {
                const v = o[k];
                if (v === undefined || v === null || v === false) return;
                if (k === 'className') el.className = String(v);
                else if (k === 'text') el.textContent = String(v);
                else if (k === 'title') { if (v !== '') el.title = String(v); }
                else if (catalogAttrKeys.indexOf(k) >= 0) el.setAttribute(k, v === true ? '' : String(v));
                else if (k.indexOf('aria-') === 0) el.setAttribute(k, String(v));
                else if (k.indexOf('data-') === 0 && catalogDataKeys.indexOf(k.slice(5)) >= 0) el.setAttribute(k, v === true ? '' : String(v));
                else throw new Error('catalogEl：不允许的属性 ' + k);
            });
            (children || []).forEach(c => { if (c) el.appendChild(c); });
            return el;
        }

        // 分层徽章 class（静态白名单；颜色沿用改前的五色，C4e 再改配色）
        const catalogLayerClass = { ODS: 'catalog-layer-ods', DIM: 'catalog-layer-dim', DWD: 'catalog-layer-dwd', DWS: 'catalog-layer-dws', ADS: 'catalog-layer-ads' };

        // 菜单项文案（动作词 → 可见标签）。按「所在菜单」分两张表，不让同一个键在一张表里对应两个文案：
        //   · catalogActLabel：行内「⋯」菜单（#121 C5b-1：打开 / 开发 / 语义确认 / 编辑信息 / 下线 / 重新上线 / 删除；「验收」是行内直接按钮，不在菜单里）
        //   · catalogValidateMenuLabel：登记实现的 DWD / DIM 上保留的「验收 ▾」阶段下拉（结构 / 数据 / 语义，文案仍是「语义验收」）
        const catalogActLabel = {
            'open': '打开', 'dev': '开发', 'validate-semantic': '语义确认', 'edit-info': '编辑信息', 'offline': '下线', 'online': '重新上线', 'delete': '删除',
        };
        const catalogValidateMenuLabel = {
            'validate-structure': '结构验收', 'validate-data': '数据验收', 'validate-semantic': '语义验收',
        };

        // 业务域：code → name 映射（GET /api/domains；到达前或失败时 null，显示代码）
        let catalogDomainNames = null;
        let catalogDomainsRequested = false;

        function catalogDomainText(code) {
            if (code === null || code === undefined || String(code).trim() === '') return '未设置';
            const key = String(code);
            if (catalogDomainNames && catalogDomainNames.has(key) && catalogDomainNames.get(key)) return catalogDomainNames.get(key);
            return key;
        }

        /** 业务域格的 title：与显示文字同口径（代码或映射名称）；空值「未设置」不加 title（返回 null） */
        function catalogDomainTitle(code) {
            if (code === null || code === undefined || String(code).trim() === '') return null;
            return catalogDomainText(code);
        }

        /** 映射到达后只就地更新各条目的业务域文字与 title，不重渲染（任何一次渲染都会关闭已打开的菜单） */
        function catalogApplyDomainNames() {
            document.querySelectorAll('#modelListBody .catalog-domain').forEach(el => {
                const code = el.getAttribute('data-domain-code');
                el.textContent = catalogDomainText(code);
                const t = catalogDomainTitle(code);
                if (t === null) el.removeAttribute('title'); else el.title = t;
            });
            catalogRenderRail();   // 4b：左栏业务域项的名称随映射到达更新
        }

        /** 首次渲染时发一次业务域映射请求。/api/domains 只返回启用域（server.js 的 status = 'active' 过滤）：停用域在映射里查不到，显示代码（已知行为，P31）；失败只 console.warn，保持显示代码 */
        function catalogLoadDomains() {
            if (catalogDomainsRequested) return;
            catalogDomainsRequested = true;
            authFetch('/api/domains').then(res => {
                if (!res || !res.ok) return null;
                return res.json();
            }).then(rows => {
                if (!Array.isArray(rows)) return;
                const map = new Map();
                rows.forEach(d => { if (d && d.code !== null && d.code !== undefined) map.set(String(d.code), d.name === null || d.name === undefined ? '' : String(d.name)); });
                catalogDomainNames = map;
                catalogApplyDomainNames();
            }).catch(e => console.warn('[模型目录] 业务域映射加载失败，显示业务域代码：', e && e.message));
        }

        // ==================== C4c-4（4b）→ #250 R2a：筛选带（替代左栏；数据只经 textContent / data-rail / option value 属性写入，不经 HTML 解析）====================
        // 函数名沿用 catalogRender/Bind/RefreshRail、catalogRailPick / Clear / Item / List / Key / Patch / Reconcile（只改实现，R0 复核记录第 4 节第 2 条）；DOM 在 #catalogFilterbar（D1 = F，Model_Center.html）：
        //   第一行：视图胶囊 button[data-rail="view:<值>"] + 分层胶囊 button[data-rail="layer:<值>"]（取值按现有数据，没有「全部」胶囊）+ 最右端「未归属运维对象」开关 button#catalogRailUnowned；
        //   第二行：select#catalogFilterStatus / select#catalogFilterDomain（[data-rail-group="status|domain"]，首项「全部」= 空串，各选项 `名称 (计数)`）+ 有筛选时「清除 N 项」。
        const catalogRailKeys = ['view', 'layer', 'status', 'domain'];   // 筛选四组，键与核心 FILTER_PREDICATES 一致
        let catalogRailCounts = null;   // 最近一次成功到达的列表数据算出的 railCounts(allModelsData)；null = 数据还没到达过
        let catalogRailBound = false;
        // C4c-4（4c）：未归属对象。catalogUnownedStatus：loading（首次请求在途 / 尚未发出）| ok | error；catalogUnownedBusy：有请求在途；catalogUnownedSeq：请求序号（只认最新一次）
        let catalogUnownedMode = false;
        let catalogUnownedStatus = 'loading';
        let catalogUnownedRows = null;
        let catalogUnownedBusy = false;
        let catalogUnownedSeq = 0;
        let catalogUnownedBound = false;

        /** 一组筛选的当前取值：'' = 该组「全部」（视图的 'all' 也算「全部」） */
        function catalogRailValue(key) {
            const v = catalogFilters[key];
            if (v === null || v === undefined || v === '') return '';
            if (key === 'view' && v === 'all') return '';
            return String(v);
        }

        /** 取值相同（分层不分大小写，与核心 FILTER_PREDICATES.layer 同口径） */
        function catalogRailSame(key, a, b) {
            return key === 'layer' ? String(a).toUpperCase() === String(b).toUpperCase() : String(a) === String(b);
        }

        function catalogRailActiveCount() {
            return catalogRailKeys.filter(k => catalogRailValue(k) !== '').length;
        }

        /** 状态项文案：与列表状态徽章同一映射（MODEL_STATUS_MAP），映射里没有的状态显示原值 */
        function catalogStatusText(status) {
            return Object.prototype.hasOwnProperty.call(MODEL_STATUS_MAP, status) ? MODEL_STATUS_MAP[status] : String(status);
        }

        /** 一个筛选胶囊：value 为空 = 该组「全部」（只有视图组有「全部模型」胶囊）；count 为 null 显示「—」；warn = 需复验的警示计数色 */
        function catalogRailItem(key, value, label, count, warn) {
            const on = catalogRailSame(key, catalogRailValue(key), value);
            const cls = ['catalog-pill'];
            if (warn) cls.push('is-warn');
            const kids = [
                catalogEl('span', { className: 'catalog-pill-lbl', text: label }),
                catalogEl('span', { className: 'catalog-pill-n', text: count === null ? '—' : String(count) }),
            ];
            return catalogEl('button', { className: cls.join(' '), type: 'button', 'data-rail': key + ':' + value, 'aria-pressed': on ? 'true' : 'false' }, kids);
        }

        /** 一个下拉（状态 / 业务域）：首项「全部」= 空串，其余 `名称 (计数)`，option 的 value = data-rail 的值部分；rows 已含「当前值已消失」补回的 0 计数项（catalogRailList） */
        function catalogRailSelect(key, id, name, rows) {
            const opts = [catalogEl('option', { value: '', text: '全部' })].concat(rows.map(r => catalogEl('option', { value: r.value, text: r.label + ' (' + r.count + ')' })));
            return catalogEl('select', { className: 'catalog-filter-select', id: id, 'data-rail-group': key, 'aria-label': name }, opts);
        }

        /** 一组的取值列表：计数里出现过的值；当前选中的值不在其中（数据重载后已无）时补一项计数 0，保证选中态可见、能取消；
         *  FB-c 141-A M1：筛选带里此刻持有焦点的胶囊（同组、非空值）若不在其中也补一项计数 0——「已消失的选中胶囊」被键盘取消选中后选中值回到「全部」，补回它才不会在重画时被删掉、焦点才留在原胶囊上（方案 §4.2）；焦点离开后的下一次重画自然移除 */
        function catalogRailList(key, list) {
            const rows = list.slice();
            const sel = catalogRailValue(key);
            if (sel !== '' && !rows.some(r => catalogRailSame(key, r.value, sel))) rows.push({ value: sel, count: 0 });
            const bar = document.getElementById('catalogFilterbar');
            const ae = document.activeElement;
            if (bar && ae && ae !== bar && bar.contains(ae) && ae.tagName === 'BUTTON') {
                const spec = ae.getAttribute('data-rail');
                if (spec !== null && spec.indexOf(key + ':') === 0) {
                    const held = spec.slice(key.length + 1);
                    if (held !== '' && !rows.some(r => catalogRailSame(key, r.value, held))) rows.push({ value: held, count: 0 });
                }
            }
            return rows;
        }

        /** 就地更新用的键（筛选带；codex 41 起未归属面板同用）：胶囊取 data-rail，option 取 value，有 id 的取 id，清除按钮取 data-catalog-act；都没有的按「标签 + 首个 class」配对（同键多个时按出现顺序一一配对） */
        function catalogRailKey(el) {
            const r = el.getAttribute('data-rail');
            if (r !== null) return 'r:' + r;
            if (el.tagName === 'OPTION') return 'o:' + el.getAttribute('value');
            if (el.id) return 'i:' + el.id;
            const a = el.getAttribute('data-catalog-act');
            if (a !== null) return 'a:' + a;
            return 't:' + el.tagName + '.' + String(el.className).split(' ')[0];
        }

        /** 把 oldEl 就地改成 freshEl 的样子：属性逐个对齐；叶子元素（没有子元素）对齐文字；有子元素的递归对齐子节点 */
        function catalogRailPatch(oldEl, freshEl) {
            Array.from(oldEl.attributes).forEach(a => { if (!freshEl.hasAttribute(a.name)) oldEl.removeAttribute(a.name); });
            Array.from(freshEl.attributes).forEach(a => { if (oldEl.getAttribute(a.name) !== a.value) oldEl.setAttribute(a.name, a.value); });
            if (freshEl.children.length === 0) {
                if (oldEl.children.length > 0 || oldEl.textContent !== freshEl.textContent) oldEl.textContent = freshEl.textContent;
                return;
            }
            if (oldEl.children.length === 0 && oldEl.textContent !== '') oldEl.textContent = '';   // codex 41：旧节点是纯文字叶子、新节点有子元素（「加载中…」→「加载失败」+ 重试）：先清掉旧文字，否则它残留在新子元素之前
            catalogRailReconcile(oldEl, Array.from(freshEl.children));
        }

        /** 让 parent 的子元素序列等于 fresh：键相同的旧节点复用（就地对齐），旧节点里没配上的删除，新键的插入；顺序已对的节点不移动 */
        function catalogRailReconcile(parent, fresh) {
            const pool = new Map();
            Array.from(parent.children).forEach(el => { const k = catalogRailKey(el); if (!pool.has(k)) pool.set(k, []); pool.get(k).push(el); });
            const keep = fresh.map(f => {
                const q = pool.get(catalogRailKey(f));
                if (q && q.length > 0) { const o = q.shift(); catalogRailPatch(o, f); return o; }
                return f;
            });
            pool.forEach(q => q.forEach(el => el.remove()));
            keep.forEach((el, i) => { if (parent.children[i] !== el) parent.insertBefore(el, parent.children[i] || null); });
        }

        /** 重画筛选带（同步）：计数取 catalogRailCounts，选中态取 catalogFilters；按键就地更新（已存在的胶囊 / 下拉 / option 复用，焦点与进行中的点击都不受影响）；更新完显式把两个下拉的 value 设成当前筛选值（界面显示与实际过滤始终一致） */
        function catalogRenderRail() {
            const bar = document.getElementById('catalogFilterbar');
            if (!bar) return;
            const focused = document.activeElement;   // codex 41-L1：reconcile 可能把有焦点的按钮 insertBefore 搬动（搬动即失焦），对齐后归还
            const c = catalogRailCounts;
            const n = catalogRailActiveCount();
            const layerRows = catalogRailList('layer', c ? c.layer : []);
            // R2c（用户 12-07）：两行容器是静态 HTML，这里只对账各行里的筛选控件；第二行只对账 #catalogFilterRow2Dyn（状态 / 业务域 / 清除），同一行里静态的搜索框与「全部收起」不在对账范围内，打字时不会被移动
            const row1El = document.getElementById('catalogFilterRow1');
            const row2Dyn = document.getElementById('catalogFilterRow2Dyn');
            if (!row1El || !row2Dyn) return;
            const row1 = [
                catalogEl('div', { className: 'catalog-pill-group', id: 'catalogFilterView' }, [
                    catalogRailItem('view', '', '全部模型', c ? c.view.all : null, false),
                    catalogRailItem('view', 'stale', '需复验', c ? c.view.stale : null, true),
                    catalogRailItem('view', 'pending', '未接入登记', c ? c.view.pending : null, false),
                    catalogRailItem('view', 'custom', '自定义脚本', c ? c.view.custom : null, false),
                ]),
                layerRows.length > 0 ? catalogEl('span', { className: 'catalog-filter-divider', id: 'catalogFilterDivider', 'aria-hidden': 'true' }) : null,
                layerRows.length > 0 ? catalogEl('div', { className: 'catalog-pill-group', id: 'catalogFilterLayer' }, layerRows.map(r => catalogRailItem('layer', r.value, r.value, r.count, false))) : null,
                catalogEl('button', { className: 'catalog-pill catalog-pill-unowned', type: 'button', id: 'catalogRailUnowned', 'data-catalog-act': 'unowned', 'aria-pressed': catalogUnownedMode ? 'true' : 'false' }, [
                    catalogEl('span', { className: 'catalog-pill-lbl', text: '未归属运维对象' }),
                    catalogEl('span', { className: 'catalog-pill-n', id: 'catalogRailUnownedCount', text: catalogUnownedCountText() }),
                ]),
            ].filter(Boolean);
            const statusRows = catalogRailList('status', c ? c.status : []).map(r => ({ value: r.value, label: catalogStatusText(r.value), count: r.count }));
            const domainRows = catalogRailList('domain', c ? c.domain : []).map(r => ({ value: r.value, label: r.value === ModelCatalogCore.DOMAIN_NONE ? '未设置' : catalogDomainText(r.value), count: r.count }));
            const row2 = [
                catalogEl('span', { className: 'catalog-filter-field', id: 'catalogFilterStatusField' }, [   // FB-c 141-A L2：标签与下拉成组（组内不换行）；标签是原生 label for=下拉 id，点标签聚焦下拉；下拉保留 aria-label 作可访问名称
                    catalogEl('label', { className: 'catalog-filter-lbl', id: 'catalogFilterStatusLbl', for: 'catalogFilterStatus', text: '状态' }),
                    catalogRailSelect('status', 'catalogFilterStatus', '按状态筛选', statusRows),
                ]),
                catalogEl('span', { className: 'catalog-filter-field', id: 'catalogFilterDomainField' }, [
                    catalogEl('label', { className: 'catalog-filter-lbl', id: 'catalogFilterDomainLbl', for: 'catalogFilterDomain', text: '业务域' }),
                    catalogRailSelect('domain', 'catalogFilterDomain', '按业务域筛选', domainRows),
                ]),
                n > 0 ? catalogEl('button', { className: 'catalog-filter-clear', type: 'button', 'data-catalog-act': 'rail-clear', text: '清除 ' + n + ' 项' }) : null,
            ].filter(Boolean);
            catalogRailReconcile(row1El, row1);
            catalogRailReconcile(row2Dyn, row2);
            ['status', 'domain'].forEach(k => {
                const sel = document.getElementById(k === 'status' ? 'catalogFilterStatus' : 'catalogFilterDomain');
                if (sel && sel.value !== catalogRailValue(k)) sel.value = catalogRailValue(k);
            });
            if (focused && focused !== document.activeElement && bar.contains(focused)) focused.focus({ preventScroll: true });   // codex 41-L1
        }

        /** 页头「其中 M 个需复验」（#250 R2a，方案 §4.2）：M = catalogRailCounts.view.stale；数据还没到达过时不显示数字（不显示 0）；M > 0 是可点的按钮（点它走 catalogRailPick('view:stale')），M = 0 是纯文字；就地更新，M 变化但仍 > 0 时按钮节点不换 */
        function catalogRenderRecheckInfo() {
            const box = document.getElementById('catalogRecheckInfo');
            if (!box) return;
            const c = catalogRailCounts;
            if (!c) { catalogRailReconcile(box, []); return; }
            const m = c.view.stale;
            const linkHadFocus = !!document.activeElement && document.activeElement.id === 'catalogRecheckLink';   // FB-c 141-A M2：页头链接持有焦点而 M 变 0 时按钮会换成纯文字，焦点要有落点
            catalogRailReconcile(box, [
                catalogEl('span', { id: 'catalogRecheckPre', text: '，其中 ' }),
                m > 0 ? catalogEl('button', { className: 'catalog-recheck-link', type: 'button', id: 'catalogRecheckLink', 'data-catalog-act': 'pick-recheck', text: m + ' 个需复验' }) : catalogEl('span', { id: 'catalogRecheckText', text: '0 个需复验' }),
            ]);
            if (linkHadFocus && !document.getElementById('catalogRecheckLink')) {
                const pill = document.querySelector('#catalogFilterbar [data-rail="view:stale"]');   // 视图胶囊固定存在
                if (pill) pill.focus({ preventScroll: true });
            }
        }

        /** 列表数据成功到达时调用（紧跟 catalogUpdateTotal）：重算计数并重画筛选带与页头需复验数；失败 / 被取代的路径不调用，保留上次计数 */
        function catalogRefreshRail() {
            catalogRailCounts = ModelCatalogCore.railCounts(allModelsData);
            catalogRenderRail();
            catalogRenderRecheckInfo();
        }

        /** 点筛选带某项（spec = "<组>:<值>"）：同组单选；再点已选中项回到该组「全部」；该组本来就是「全部」时再点「全部」什么都不做 */
        function catalogRailPick(spec) {
            const text = String(spec);
            const at = text.indexOf(':');
            if (at < 0) return;
            const key = text.slice(0, at);
            const value = text.slice(at + 1);
            if (catalogRailKeys.indexOf(key) < 0) return;
            catalogSetUnownedMode(false);   // 4c：未归属模式下点任一筛选项——先退出（同「返回」），再按 4b 现行为执行
            const cur = catalogRailValue(key);
            const next = catalogRailSame(key, cur, value) ? '' : value;
            if (next === cur) return;
            const r = ModelCatalogCore.setFilter(catalogSyncState(), key, next);
            catalogEventState = r.state;
            catalogAdoptFilters(r.state);
            currentPage = r.state.page;
            renderModelsPage();
        }

        /** 「清除 N 项」：对取值非「全部」的组逐个交给核心 setFilter(组, '')（核心没有批量接口），最后一次写回、一次渲染；只清筛选，搜索词与排序不动 */
        function catalogRailClear() {
            catalogSetUnownedMode(false);   // 4c：未归属模式下点「清除 N 项」——先退出，再清筛选
            const keys = catalogRailKeys.filter(k => catalogRailValue(k) !== '');
            if (keys.length === 0) return;
            let acc = catalogSyncState();
            keys.forEach(k => { acc = ModelCatalogCore.setFilter(acc, k, '').state; });
            catalogEventState = acc;
            catalogAdoptFilters(acc);
            currentPage = acc.page;
            renderModelsPage();
            const allView = document.querySelector('#catalogFilterbar [data-rail="view:"]');   // C4d-b P40：清除按钮随筛选清空消失，焦点移到筛选带的「全部模型」胶囊（否则落回 body）
            if (allView) allView.focus({ preventScroll: true });
        }

        /** 筛选带的委托（绑在 #catalogFilterbar 上：click = 胶囊 / 未归属开关 / 清除；change = 两个下拉；重画只就地更新子节点，监听不丢）+ 页头需复验链接的 click 委托（绑在 #catalogRecheckInfo 上） */
        function catalogBindRail() {
            const bar = document.getElementById('catalogFilterbar');
            if (!bar || catalogRailBound) return;
            catalogRailBound = true;
            bar.addEventListener('click', e => {
                const t = e.target;
                if (!t || !t.closest) return;
                const un = t.closest('[data-catalog-act="unowned"]');
                if (un && bar.contains(un)) { catalogToggleUnowned(); return; }
                const clr = t.closest('[data-catalog-act="rail-clear"]');
                if (clr && bar.contains(clr)) { catalogRailClear(); return; }
                const item = t.closest('button[data-rail]');
                if (item && bar.contains(item)) catalogRailPick(item.getAttribute('data-rail'));
            });
            bar.addEventListener('change', e => {
                const t = e.target;
                if (!t || !t.closest) return;
                const sel = t.closest('select[data-rail-group]');
                if (sel && bar.contains(sel)) catalogRailPick(sel.getAttribute('data-rail-group') + ':' + sel.value);
            });
            const stale = document.getElementById('catalogRecheckInfo');
            if (stale) stale.addEventListener('click', e => {
                const t = e.target;
                if (!t || !t.closest) return;
                const link = t.closest('[data-catalog-act="pick-recheck"]');
                if (link && stale.contains(link)) catalogRailPick('view:stale');
            });
        }

        // ==================== C4c-4（4c）：未归属对象（只读清单，在列表区就地替换；数据只经 textContent 写入）====================
        /** 左栏入口上的计数：请求成功 = 数组长度；加载中 / 失败 =「—」 */
        function catalogUnownedCountText() {
            return catalogUnownedStatus === 'ok' && Array.isArray(catalogUnownedRows) ? String(catalogUnownedRows.length) : '—';
        }

        /**
         * 未归属响应的形状校验：必须是数组，每个元素是对象，obj_name 非空字符串，obj_type / schema_name / summary / verified_at 为字符串或空，badges 为对象或空（doc / reg 字符串或空；failure 为对象，at / error 字符串或空）。
         * 不符合一律按加载失败处理（不渲染半截数据，也不静默丢掉坏元素）。字段取自 routes/model-center/impl-objects.js 的列表路由（OBJECT_COLS + badges）。
         */
        function catalogValidUnowned(rows) {
            if (!Array.isArray(rows)) return false;
            const strOrNull = (v) => v === undefined || v === null || typeof v === 'string';
            const failOk = (f) => f === undefined || f === null || (catalogIsObj(f) && strOrNull(f.at) && strOrNull(f.error));
            const badgesOk = (b) => b === undefined || b === null || (catalogIsObj(b) && strOrNull(b.doc) && strOrNull(b.reg) && failOk(b.failure));
            return rows.every((o) => catalogIsObj(o) && typeof o.obj_name === 'string' && o.obj_name !== '' && strOrNull(o.obj_type) && strOrNull(o.schema_name) && strOrNull(o.summary) && strOrNull(o.verified_at) && badgesOk(o.badges));
        }

        /** 空字符串 / 纯空白 → 「—」，其余原样（textContent 写入） */
        function catalogOrDash(v) {
            const s = catalogText(v);
            return s.trim() === '' ? '—' : s;
        }

        /** 表格：类型 / 名称（schema 为空只显示 obj_name）/ 摘要 / 徽章（与展开区同一个 catalogObjBadgeKids）/ 核验时间 */
        function catalogBuildUnownedTable(rows) {
            const head = catalogEl('tr', {}, ['类型', '名称', '摘要', '徽章', '核验时间'].map((t) => catalogEl('th', { text: t })));
            const trs = rows.map((o) => catalogEl('tr', {}, [
                catalogEl('td', { className: 'catalog-obj-type', text: catalogOrDash(o.obj_type) }),
                catalogEl('td', { className: 'catalog-obj-name', text: (o.schema_name ? String(o.schema_name) + '.' : '') + catalogText(o.obj_name) }),
                catalogEl('td', { className: 'catalog-obj-summary', text: catalogOrDash(o.summary) }),
                catalogEl('td', { className: 'catalog-obj-badges' }, catalogObjBadgeKids(o)),
                catalogEl('td', { className: 'catalog-obj-time', text: catalogOrDash(o.verified_at) }),
            ]));
            return catalogEl('table', { className: 'catalog-objtable catalog-unowned-table' }, [catalogEl('thead', {}, [head]), catalogEl('tbody', {}, trs)]);
        }

        /** 重画未归属区（同步）：切换 #modelListSection 的 is-unowned 类与面板的 hidden；模式开着时按状态就地更新面板内容（加载中 / 失败 + 重试 / 空态 / 表格；codex 41：不整面板重建，返回按钮等节点保持同一个，焦点与进行中的点击不受请求开始 / 完成时的重画影响） */
        function catalogRenderUnowned() {
            const section = document.getElementById('modelListSection');
            if (section) section.classList.toggle('is-unowned', catalogUnownedMode);
            const filterbar = document.getElementById('catalogFilterbar');
            if (filterbar) filterbar.classList.toggle('is-unowned', catalogUnownedMode);   // R2c：搜索框与「全部收起」挪进筛选带后，未归属模式下照旧随列表隐藏（CSS .catalog-filterbar.is-unowned）
            const panel = document.getElementById('catalogUnownedPanel');
            if (!panel) return;
            panel.hidden = !catalogUnownedMode;
            if (!catalogUnownedMode) return;
            let body;
            if (catalogUnownedStatus === 'ok') {
                body = catalogUnownedRows.length === 0
                    ? catalogEl('div', { className: 'catalog-unowned-state', text: '没有未归属对象' })
                    : catalogBuildUnownedTable(catalogUnownedRows);
            } else if (catalogUnownedStatus === 'error') {
                body = catalogEl('div', { className: 'catalog-unowned-state is-error' }, [
                    catalogEl('span', { className: 'catalog-unowned-msg', text: '加载失败' }),
                    catalogEl('button', { className: 'catalog-unowned-retry', type: 'button', 'data-catalog-act': 'retry-unowned', disabled: catalogUnownedBusy, text: '重试' }),
                ]);
            } else {
                body = catalogEl('div', { className: 'catalog-unowned-state', text: '加载中…' });
            }
            const actions = [
                catalogUnownedStatus === 'ok' ? catalogEl('button', { className: 'catalog-unowned-refresh', type: 'button', 'data-catalog-act': 'refresh-unowned', disabled: catalogUnownedBusy, text: '刷新' }) : null,
                catalogEl('button', { className: 'catalog-unowned-back', type: 'button', 'data-catalog-act': 'unowned-back', text: '返回模型列表' }),
            ];
            catalogRailReconcile(panel, [
                catalogEl('div', { className: 'catalog-unowned-head' }, [
                    catalogEl('div', {}, [
                        catalogEl('h3', { className: 'catalog-unowned-title', text: '未归属对象' }),
                        catalogEl('p', { className: 'catalog-unowned-desc', text: '登记了但没挂到任何模型的运维对象（零条有效关系的未删除对象），只读清单。' }),
                    ]),
                    catalogEl('div', { className: 'catalog-unowned-actions' }, actions),
                ]),
                body
            ]);
        }

        /** 进入 / 退出未归属模式（已处于目标模式什么都不做）。进入时关掉列表里打开的菜单；列表 DOM 与页码 / 排序 / 搜索 / 筛选 / 展开状态都不动，所以返回即恢复原样 */
        function catalogSetUnownedMode(on) {
            if (catalogUnownedMode === on) return;
            catalogUnownedMode = on;
            if (on) catalogCloseMenus();
            catalogRenderUnowned();
            catalogRenderRail();
        }

        function catalogToggleUnowned() {
            catalogSetUnownedMode(!catalogUnownedMode);
        }

        /** 点「返回模型列表」：退出模式，焦点放回筛选带第一行最右端的「未归属运维对象」开关（原按钮随面板隐藏；开关在筛选带里，任何宽度下都可见） */
        function catalogLeaveUnowned() {
            catalogSetUnownedMode(false);
            const un = document.getElementById('catalogRailUnowned');
            if (un && un.getClientRects().length > 0) un.focus({ preventScroll: true });   // display:none 的元素（含 display:none 祖先下的）没有盒子，focus() 会静默失败
        }

        /** 点「重试」或 ok 态的「刷新」（同一条路径）：有请求在途时什么都不做（按钮此时也是置灰的） */
        function catalogRetryUnowned() {
            if (catalogUnownedBusy) return;
            catalogLoadUnowned().catch((e) => console.warn('[模型目录] 未归属对象重试失败：', e && e.message));
        }

        /** 未归属面板上的 click 委托（返回 / 重试 / 刷新；面板就地更新，监听与按钮节点都不丢） */
        function catalogBindUnowned() {
            const panel = document.getElementById('catalogUnownedPanel');
            if (!panel || catalogUnownedBound) return;
            catalogUnownedBound = true;
            panel.addEventListener('click', (e) => {
                const t = e.target;
                if (!t || !t.closest) return;
                const back = t.closest('[data-catalog-act="unowned-back"]');
                if (back && panel.contains(back)) { catalogLeaveUnowned(); return; }
                const retry = t.closest('[data-catalog-act="retry-unowned"]');
                if (retry && panel.contains(retry)) { if (!retry.disabled) catalogRetryUnowned(); return; }
                const refresh = t.closest('[data-catalog-act="refresh-unowned"]');
                if (refresh && panel.contains(refresh)) { if (!refresh.disabled) catalogRetryUnowned(); }
            });
        }

        /**
         * 取一次未归属清单：只在初始化与用户点重试 / 刷新时调用（模型列表重载不重取）。每次调用取新序号，迟到的旧响应（序号不是最新）整个丢弃，不动状态、不重画。
         * 成功 → ok + 行；失败（非 2xx / 网络错误 / 非 JSON / 形状不对）→ error，不弹 toast。返回 'ok' | 'failed' | 'discarded'。
         */
        async function catalogLoadUnowned() {
            const seq = ++catalogUnownedSeq;
            catalogUnownedBusy = true;
            catalogRenderUnowned();
            let rows = null;
            try {
                const res = await authFetch('/api/model-impl-objects?unowned=1');
                if (seq !== catalogUnownedSeq) return 'discarded';
                if (res && res.ok) {
                    const data = await res.json();
                    if (seq !== catalogUnownedSeq) return 'discarded';
                    if (catalogValidUnowned(data)) rows = data;
                }
            } catch (e) {
                if (seq !== catalogUnownedSeq) return 'discarded';
                console.warn('[模型目录] 未归属对象加载失败：', e && e.message);
            }
            catalogUnownedBusy = false;
            catalogUnownedRows = rows;
            catalogUnownedStatus = rows === null ? 'error' : 'ok';
            catalogRenderRail();
            catalogRenderUnowned();
            return rows === null ? 'failed' : 'ok';
        }

        /**
         * 一行的操作规格（#121 C5b-1，冻结做法 F2；期望表手写在 test-model-catalog-playwright.js W116）：{ validate: { kind: direct|menu|disabled, item | items }, more: [项…] }；项 = { act, enabled, reason }
         * 种类：伴生表 = companion_of 有值；登记实现 = config_mode 严格等于 'custom'；其余为标准。分层认不得（不是 ODS / DIM / DWD）一律走最保守的一档：行内验收 / 开发置灰「暂不支持」，
         * 语义确认 / 下线 / 重新上线不显示（它们只属于「分层认得的标准模型」）。「验收」只有行内这一个入口，⋯ 菜单里不放重复项。
         */
        function catalogActionSpecs(m, layer, canEdit, canValidate) {
            const isCompanion = !!m.companion_of;
            const isCustom = m.config_mode === 'custom';
            const isODS = layer === 'ODS';
            const isDIM = layer === 'DIM';
            const isDWD = layer === 'DWD';
            const known = isODS || isDIM || isDWD;
            const isStd = !isCompanion && !isCustom && known;   // 标准模型（分层认得、非伴生、非登记实现）
            const it = (act, enabled, reason) => ({ act: act, enabled: enabled, reason: reason || '' });
            let validate;
            if (isCompanion) validate = { kind: 'disabled', item: it('validate', false, '伴生表随主表管理') };
            else if (!known) validate = { kind: 'disabled', item: it('validate', false, '暂不支持') };
            else if (!canValidate) validate = { kind: 'disabled', item: it('validate', false, '无验收权限') };
            else if (isCustom && isDIM) validate = { kind: 'menu', items: [it('validate-structure', true), it('validate-data', true), it('validate-semantic', true)] };   // 登记实现 DIM：保留分阶段下拉
            else if (isCustom && isDWD) validate = { kind: 'menu', items: [it('validate-structure', true), it('validate-data', true)] };                              // 登记实现 DWD
            else validate = { kind: 'direct', item: it('validate', true) };   // 标准 ODS / DWD / DIM（分发为跳转验收地址）与登记实现 ODS（分发为目录页验收弹窗）
            const more = [];
            more.push(it('open', true));
            if (isCompanion) more.push(it('dev', false, '伴生表随主表管理'));
            else if (!known) more.push(it('dev', false, '暂不支持'));
            else if (isCustom && isODS) more.push(it('dev', false, '登记实现的 ODS 暂不支持在页面上修改'));
            else if (canEdit || canValidate) more.push(it('dev', true));
            else more.push(it('dev', false, '无编辑或验收权限'));
            if (isStd && isDIM) more.push(canValidate ? it('validate-semantic', true) : it('validate-semantic', false, '无验收权限'));
            more.push(canEdit ? it('edit-info', true) : it('edit-info', false, '无编辑权限'));   // 伴生表也按能力
            if (isStd && m.status === 'ONLINE') more.push(canValidate ? it('offline', true) : it('offline', false, '无验收权限'));
            else if (isStd && m.status === 'OFFLINE') more.push(canValidate ? it('online', true) : it('online', false, '无验收权限'));
            if (isCompanion) more.push(it('delete', false, '伴生表随主表管理'));   // 伴生行删除一律置灰，原因优先于权限文案
            else more.push(canEdit ? it('delete', true) : it('delete', false, '无删除权限'));
            return { validate: validate, more: more };
        }

        /** 菜单项：button[role=menuitem][data-act]；置灰项 = disabled + aria-disabled，原因同时写在 title 与可见的 .model-menu-reason 里（文本逐字相同）；文案按所在菜单的标签表取（labels） */
        function catalogMenuItem(spec, labels) {
            const kids = [catalogEl('span', { className: 'catalog-menu-label', text: labels[spec.act] })];
            if (!spec.enabled && spec.reason) kids.push(catalogEl('span', { className: 'model-menu-reason', text: spec.reason }));
            return catalogEl('button', {
                className: 'catalog-menu-item', type: 'button', role: 'menuitem', 'data-act': spec.act,
                title: spec.reason, disabled: !spec.enabled, 'aria-disabled': spec.enabled ? null : 'true',
            }, kids);
        }

        /** 触发按钮 + 同条目内部渲染时建好的菜单（关闭带 hidden）；菜单 id 用模型 id 拼出，全页唯一；kind 'validate' 用阶段下拉标签表，'more' 用行菜单标签表 */
        function catalogBuildMenu(kind, modelId, triggerText, ariaLabel, items) {
            const menuId = 'catalog-menu-' + kind + '-' + modelId;
            const labels = kind === 'validate' ? catalogValidateMenuLabel : catalogActLabel;
            const trigger = catalogEl('button', {
                className: 'catalog-menu-trigger', type: 'button', 'data-menu': kind, 'aria-haspopup': 'menu',
                'aria-expanded': 'false', 'aria-controls': menuId, 'aria-label': ariaLabel, text: triggerText,
            });
            const menu = catalogEl('div', { className: 'catalog-menu', id: menuId, role: 'menu', hidden: true }, items.map(spec => catalogMenuItem(spec, labels)));
            return catalogEl('span', { className: 'catalog-menu-wrap' }, [trigger, menu]);
        }

        /** 操作区（viewer 不建）：验收（直接按钮 | 阶段菜单 | 置灰按钮）+ ⋯ 菜单 */
        function catalogBuildActions(m, specs) {
            const modelId = String(m.id);
            const v = specs.validate;
            const first = v.kind === 'menu'
                ? catalogBuildMenu('validate', modelId, '验收 ▾', '验收', v.items)
                : catalogEl('button', {
                    className: 'catalog-act-btn', type: 'button', 'data-act': v.item.act, title: v.item.reason,
                    disabled: !v.item.enabled, 'aria-disabled': v.item.enabled ? null : 'true', text: '验收',
                });
            return catalogEl('div', { className: 'model-row-actions' }, [first, catalogBuildMenu('more', modelId, '⋯', '更多操作', specs.more)]);
        }

        /** 最近验收格：文本来自 ModelCatalogCore.acceptanceView（text 已含符号，页面不再拼）；有日期追加 MM-DD，陈旧追加「需复验」；unknown 带 title */
        function catalogAcceptanceViewOf(m) {
            let v;
            try {
                v = ModelCatalogCore.acceptanceView(m.acceptance);
            } catch (e) {
                console.warn('[模型目录] 验收摘要无法识别（模型 ' + m.id + '）：', e && e.message);
                v = { kind: 'unknown', text: '—', date: '', staleBadge: false, title: '验收摘要无法识别' };
            }
            return v;
        }

        /** 按 catalogAcceptanceViewOf 的结果建最近验收格（一个条目只算一次，只在单行里建一份） */
        function catalogBuildAcceptance(v) {
            const kids = [catalogEl('span', { className: 'catalog-acc-text catalog-acc-' + v.kind, text: v.text })];
            if (v.date) kids.push(catalogEl('span', { className: 'catalog-acc-date', text: v.date }));
            if (v.staleBadge) kids.push(catalogEl('span', { className: 'catalog-acc-recheck', text: '需复验' }));
            return catalogEl('div', { className: 'catalog-cell catalog-acc', title: v.title }, kids);
        }

        function catalogCount(n) {
            const x = Number(n);
            return Number.isFinite(x) ? x : 0;
        }

        // ==================== C4c-3（3a）：展开区（数据只经 textContent / el.title 写入；关系数据只读 catalogEventState.relations，按不可变对待）====================
        const catalogBadgeHint = { doc: '文档 ↔ 生产：不一致 = 有人绕过审查改了生产（事故级）', reg: '模型中心登记 ↔ 生产：不一致 = 登记过期（卫生级）' };
        const catalogBadgePrefix = { doc: '文档 ', reg: '登记 ' };
        const catalogObjStates = ['listed', 'companion', 'standard', 'pending'];

        function catalogIsObj(x) {
            return !!x && typeof x === 'object' && !Array.isArray(x);
        }

        function catalogText(v) {
            return v === null || v === undefined ? '' : String(v);
        }

        /**
         * /relations 响应的形状校验：不符合一律按加载失败处理（展开区显示重试），不渲染半截数据，也不用 filter 静默丢掉坏元素（codex 40 M1）。
         * 形状取自服务端真实返回（routes/model-center/model-relations.js、impl-objects.js 的 listModelObjects）：只校验展示用到的字段，类型为 string | null（缺省视同 null）；数字 id 必须是正整数。
         *   · upstream 每项：对象；name（DIM / DWD，model-detail-normalize.js 的 extractSources 元素）、source_system / source_table（ODS）为字符串或空；
         *   · downstream 每项（DOWNSTREAM_FIELDS）：对象；id 正整数、table_name 非空字符串、table_comment 字符串或空；
         *   · objects 每项：对象；obj_name 非空字符串（必填）、obj_type / schema_name / summary / role / verified_at 字符串或空、badges 为对象（doc / reg 字符串或空；failure 为对象，at / error 字符串或空）。
         */
        function catalogValidRelations(d) {
            if (!(catalogIsObj(d) && Array.isArray(d.upstream) && Array.isArray(d.downstream) && Array.isArray(d.objects) && catalogObjStates.indexOf(d.objectState) >= 0)) return false;
            const strOrNull = (v) => v === undefined || v === null || typeof v === 'string';
            const upOk = (u) => catalogIsObj(u) && strOrNull(u.name) && strOrNull(u.source_system) && strOrNull(u.source_table);
            const downOk = (x) => catalogIsObj(x) && typeof x.id === 'number' && Number.isInteger(x.id) && x.id > 0 && typeof x.table_name === 'string' && x.table_name !== '' && strOrNull(x.table_comment);
            const failOk = (f) => f === undefined || f === null || (catalogIsObj(f) && strOrNull(f.at) && strOrNull(f.error));
            const badgesOk = (b) => b === undefined || b === null || (catalogIsObj(b) && strOrNull(b.doc) && strOrNull(b.reg) && failOk(b.failure));
            const objOk = (o) => catalogIsObj(o) && typeof o.obj_name === 'string' && o.obj_name !== '' && strOrNull(o.obj_type) && strOrNull(o.schema_name) && strOrNull(o.summary) && strOrNull(o.role) && strOrNull(o.verified_at) && badgesOk(o.badges);
            return d.upstream.every(upOk) && d.downstream.every(downOk) && d.objects.every(objOk);
        }

        /** 展开集合 ∩ 当前页：只返回当前页上的展开 id（String，顺序随展开集合）；驱动与用例会直接写 currentPage，状态里的展开集合不一定都在当前页 */
        function catalogExpandedOnPage(view) {
            const onPage = new Set(view.pageIds.map(String));
            const expanded = catalogEventState ? catalogEventState.expanded : [];
            return expanded.map(String).filter(id => onPage.has(id));
        }

        function catalogBuildExpandToggle(m, expanded) {
            return catalogEl('button', {
                className: 'catalog-expand-btn', type: 'button', 'data-expand-toggle': true,
                'aria-expanded': expanded ? 'true' : 'false', 'aria-controls': 'pane-' + String(m.id),
                'aria-label': '展开 ' + String(m.table_name) + ' 的关系', text: '▶',
            });
        }

        /** 指向其他模型的链接：button[data-open-model="<id>"]（不用 .model-open-btn，不带 data-entry / data-act；DOM 契约 2） */
        function catalogModelLink(modelId, text) {
            return catalogEl('button', { className: 'catalog-model-link', type: 'button', 'data-open-model': String(modelId), text: text });
        }

        /** 仅 ASCII 字母转小写——与后端下游候选匹配的名字归一化逐字同口径（routes/model-center/model-relations.js:29-30 的 asciiLower；model-catalog-core.js:173 另有同源副本但未导出）；不用 toLowerCase，它会改动非 ASCII 字符 */
        function catalogAsciiLower(s) {
            return String(s).replace(/[A-Z]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) + 32); });
        }

        /** 上游名 → 列表里的模型行：按 catalogAsciiLower 归一化后相等，且恰命中一行才返回该行；0 行或多于 1 行（归一化后同名）返回 null */
        function catalogRowByTableName(name) {
            const key = catalogAsciiLower(name);
            const hits = allModelsData.filter(r => catalogAsciiLower(r.table_name === null || r.table_name === undefined ? '' : r.table_name) === key);
            return hits.length === 1 ? hits[0] : null;
        }

        function catalogFlowCol(title, count, bodyKids) {
            const head = catalogEl('h4', { className: 'catalog-flow-title' }, [catalogEl('span', { text: title }), count === null ? null : catalogEl('span', { className: 'catalog-flow-count', text: String(count) })]);
            return catalogEl('div', { className: 'catalog-flow-col' }, [head].concat(bodyKids));
        }

        /** 上游：伴生 → 「随主模型 #<companion_of> 生成」（D-34）；ODS → 「源系统 · 源表」；其余 → 名称（等于列表里某个表名的做成链接，其余纯文本） */
        function catalogBuildUpstream(m, rel) {
            const layer = String(m.layer === null || m.layer === undefined ? '' : m.layer).toUpperCase();
            if (m.companion_of) {
                return catalogFlowCol('上游', null, [catalogEl('div', { className: 'catalog-flow-item catalog-flow-companion' }, [
                    catalogEl('span', { text: '随主模型 ' }), catalogModelLink(m.companion_of, '#' + m.companion_of), catalogEl('span', { text: ' 生成' }),
                ])]);
            }
            const up = rel.upstream;   // 逐项形状已在 catalogValidRelations 校验（坏元素整体判失败，不静默丢弃）
            const kids = up.map(u => {
                if (layer === 'ODS') {
                    const parts = [u.source_system, u.source_table].filter(x => x !== null && x !== undefined && String(x) !== '').map(String);
                    return catalogEl('div', { className: 'catalog-flow-item' }, [catalogEl('span', { className: 'catalog-plain', text: parts.join(' · ') })]);
                }
                const name = catalogText(u.name);
                const hit = name === '' ? null : catalogRowByTableName(name);
                return catalogEl('div', { className: 'catalog-flow-item' }, [hit && String(hit.id) !== String(m.id) ? catalogModelLink(hit.id, name) : catalogEl('span', { className: 'catalog-plain', text: name })]);
            });
            if (kids.length === 0) kids.push(catalogEl('div', { className: 'catalog-flow-empty', text: '无' }));
            return catalogFlowCol('上游', up.length, kids);
        }

        /** 下游：链接 + 中文短名，附提示「按平台配置候选匹配」；为空显示「未发现下游引用」 */
        function catalogBuildDownstream(rel) {
            const down = rel.downstream;
            const kids = [];
            if (down.length === 0) {
                kids.push(catalogEl('div', { className: 'catalog-flow-empty', text: '未发现下游引用' }));
            } else {
                down.forEach(d => kids.push(catalogEl('div', { className: 'catalog-flow-item' }, [
                    catalogModelLink(d.id, catalogText(d.table_name)),
                    d.table_comment ? catalogEl('span', { className: 'catalog-flow-desc', text: String(d.table_comment) }) : null,
                ])));
                kids.push(catalogEl('div', { className: 'catalog-flow-hint', text: '按平台配置候选匹配' }));
            }
            return catalogFlowCol('下游引用', down.length, kids);
        }

        /** 一枚一致性徽章：文案取 ModelCatalogCore.IMPL_BADGE_LABELS，色调取 IMPL_BADGE_TONE（D-35）；null 显示「—」；verify_failed 的悬停写失败时间与错误 */
        function catalogBuildImplBadge(kind, code, failure) {
            if (code === null || code === undefined) return catalogEl('span', { className: 'catalog-cons-none', text: '—' });
            const labels = ModelCatalogCore.IMPL_BADGE_LABELS;
            const known = Object.prototype.hasOwnProperty.call(labels, code);
            const tone = known ? ModelCatalogCore.IMPL_BADGE_TONE[code] : 'muted';
            let hint = catalogBadgeHint[kind];
            if (code === 'verify_failed' && catalogIsObj(failure)) hint = '核验失败于 ' + (failure.at ? String(failure.at) : '（时间未知）') + '：' + (failure.error ? String(failure.error) : '（无错误信息）');
            return catalogEl('span', { className: 'catalog-cons-badge catalog-cons-' + tone, title: hint, text: catalogBadgePrefix[kind] + (known ? labels[code] : String(code)) });
        }

        /** 一个实现对象的徽章格内容（展开区实现对象表与 4c 未归属表共用）：doc / reg 都为空（FDL_TASK / TABLE 两类）→ 单个「—」；否则「文档 …」「登记 …」两枚 */
        function catalogObjBadgeKids(o) {
            const b = catalogIsObj(o.badges) ? o.badges : {};
            const doc = b.doc === undefined ? null : b.doc;
            const reg = b.reg === undefined ? null : b.reg;
            return (doc === null && reg === null)
                ? [catalogBuildImplBadge('doc', null)]
                : [catalogBuildImplBadge('doc', doc, b.failure), catalogBuildImplBadge('reg', reg, b.failure)];
        }

        function catalogBuildObjectTable(objs) {
            const head = catalogEl('tr', {}, ['类型', '对象', '职责', '三端一致性', '核验'].map(t => catalogEl('th', { text: t })));
            const rows = objs.map(o => {
                const badgeKids = catalogObjBadgeKids(o);
                return catalogEl('tr', {}, [
                    catalogEl('td', { className: 'catalog-obj-type', text: catalogText(o.obj_type) }),
                    catalogEl('td', { className: 'catalog-obj-name', title: catalogText(o.summary), text: (o.schema_name ? String(o.schema_name) + '.' : '') + catalogText(o.obj_name) }),
                    catalogEl('td', { className: 'catalog-obj-role', text: o.role ? String(o.role) : '—' }),
                    catalogEl('td', { className: 'catalog-obj-badges' }, badgeKids),
                    catalogEl('td', { className: 'catalog-obj-time', text: o.verified_at ? String(o.verified_at) : '—' }),
                ]);
            });
            return catalogEl('table', { className: 'catalog-objtable' }, [catalogEl('thead', {}, [head]), catalogEl('tbody', {}, rows)]);
        }

        /** 实现对象：listed → 表格 + 提示；companion / standard / pending → 三种空态（文案照 demo v0.4） */
        function catalogBuildObjectBox(m, rel) {
            const st = rel.objectState;
            const objs = rel.objects;
            let body;
            if (st === 'listed') {
                body = [catalogBuildObjectTable(objs), catalogEl('div', { className: 'catalog-flow-hint', text: '核验超过 7 天自动降为「待重核」' })];
            } else if (st === 'companion') {
                body = [catalogEl('div', { className: 'catalog-objstate catalog-objstate-companion' }, [
                    catalogEl('span', { text: '↳ 伴生表：随主模型 ' }), m.companion_of ? catalogModelLink(m.companion_of, '#' + m.companion_of) : catalogEl('span', { text: '—' }), catalogEl('span', { text: ' 生成，实现对象登记在主模型下' }),
                ])];
            } else if (st === 'standard') {
                body = [catalogEl('div', { className: 'catalog-objstate catalog-objstate-standard' }, [
                    catalogEl('span', { text: '▢ 标准配置模型：由平台生成，实现对象只有目标表本身 ' }), catalogEl('span', { className: 'catalog-mono', text: String(m.table_name) }),
                ])];
            } else {
                body = [catalogEl('div', { className: 'catalog-objstate catalog-objstate-pending', text: '◌ 未接入登记：这是自定义脚本模型，过程 / 视图 / 任务还没登记进来（数仓 #18）' })];
            }
            const head = catalogEl('h4', { className: 'catalog-flow-title' }, [catalogEl('span', { text: '实现对象' }), st === 'listed' ? catalogEl('span', { className: 'catalog-flow-count', text: objs.length + ' 个' }) : null]);
            return catalogEl('div', { className: 'catalog-objbox' }, [head].concat(body));
        }

        /** 展开区 div.pane#pane-<id>：loading「加载中…」/ error「关系加载失败」+ 重试 / loaded 上游 → 本模型 → 下游 + 实现对象；不带 data-id / data-entry / data-act */
        function catalogBuildPane(m, status, rel) {
            const key = String(m.id);
            const paneOpts = (state) => ({ className: 'pane catalog-pane catalog-pane-' + state, id: 'pane-' + key });
            if (status === 'error' || (status === 'loaded' && !catalogIsObj(rel))) {
                return catalogEl('div', paneOpts('error'), [
                    catalogEl('span', { className: 'catalog-pane-msg', text: '关系加载失败' }),
                    catalogEl('button', { className: 'catalog-pane-retry', type: 'button', 'data-pane-act': 'retry', text: '重试' }),
                ]);
            }
            if (status === 'loaded') {
                const arrow = () => catalogEl('div', { className: 'catalog-flow-arrow', 'aria-hidden': 'true', text: '→' });
                const flow = catalogEl('div', { className: 'catalog-flow' }, [
                    catalogBuildUpstream(m, rel), arrow(),
                    catalogEl('div', { className: 'catalog-flow-me' }, [catalogEl('span', { className: 'catalog-flow-melabel', text: '本模型' }), catalogEl('span', { className: 'catalog-flow-metable', text: String(m.table_name) })]),
                    arrow(), catalogBuildDownstream(rel),
                ]);
                return catalogEl('div', paneOpts('loaded'), [flow, catalogBuildObjectBox(m, rel)]);
            }
            return catalogEl('div', paneOpts('loading'), [catalogEl('span', { className: 'catalog-pane-msg', text: '加载中…' })]);
        }

        /** 按事件态建某个条目的面板（关系数据只读 catalogEventState.relations[<id>]） */
        function catalogMakePane(key) {
            const st = catalogEventState;
            const m = catalogRowOf(key);
            if (!st || !m) return null;
            return catalogBuildPane(m, st.expandStatus[key], st.relations[key]);
        }

        function catalogEntryEl(key) {
            return Array.from(document.querySelectorAll('#modelListBody [data-id]')).find(e => e.getAttribute('data-id') === key) || null;
        }

        /** 按事件态更新单个条目的展开区：同步展开按钮的 aria-expanded、替换 / 新建 / 撤掉面板；条目不在当前页什么都不做。不重渲染列表（重渲染会关掉用户打开的菜单） */
        function catalogApplyPane(id) {
            const key = String(id);
            const entry = catalogEntryEl(key);
            if (!entry) return;
            const open = !!catalogEventState && catalogEventState.expanded.some(x => String(x) === key);
            const toggle = entry.querySelector('[data-expand-toggle]');
            if (toggle) toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
            const old = Array.from(entry.children).find(c => c.classList.contains('pane')) || null;
            const pane = open ? catalogMakePane(key) : null;
            if (old && pane) old.replaceWith(pane);
            else if (old) old.remove();
            else if (pane) entry.appendChild(pane);
        }

        /** 核心事件给出的 fetch-relations effect 逐个发出（请求本身是异步的，失败都落成 error 态，不抛） */
        function catalogRunEffects(effects) {
            (effects || []).forEach(e => { if (e && e.type === 'fetch-relations') catalogFetchRelations(e.id, e.token).catch(err => console.warn('[模型目录] 关系响应处理失败（模型 ' + e.id + '）：', err && err.message)); });   // 处理阶段（核心事件 / 面板替换）的异常也不留未处理的拒绝
        }

        /** 点展开按钮：核心 toggleExpand（展开 → loading + fetch-relations；收起 → 清令牌与关系数据） */
        function catalogToggleExpand(id) {
            const r = ModelCatalogCore.toggleExpand(catalogSyncState(), { id: id });
            catalogEventState = r.state;
            catalogApplyPane(id);
            catalogRunEffects(r.effects);
        }

        /** 点面板里的「重试」：核心 retryExpand（仅 error 态会重发） */
        function catalogRetryExpand(id) {
            const r = ModelCatalogCore.retryExpand(catalogSyncState(), { id: id });
            catalogEventState = r.state;
            catalogApplyPane(id);
            catalogRunEffects(r.effects);
        }

        /** 全部收起：对展开集合里的每个 id 走核心 toggleExpand（已展开 → 收起），再把当前页的面板撤掉 */
        function catalogCollapseAll() {
            let s = catalogSyncState();
            const ids = s.expanded.slice();
            ids.forEach(id => { s = ModelCatalogCore.toggleExpand(s, { id: id }).state; });
            catalogEventState = s;
            ids.forEach(id => catalogApplyPane(id));
        }

        /** 面板里的模型链接：打开该模型的抽屉（openModelDrawer 调用时经全局名取；链接节点作 opener） */
        function catalogOpenModel(btn) {
            const id = Number(btn.getAttribute('data-open-model'));
            if (!Number.isInteger(id) || id <= 0) return;
            if (typeof openModelDrawer !== 'function') { console.error('[catalog] 处理函数不存在：openModelDrawer'); return; }
            openModelDrawer(id, btn);
        }

        async function catalogRequestRelations(id) {
            try {
                const res = await authFetch('/api/models/' + encodeURIComponent(String(id)) + '/relations');
                if (!res || !res.ok) return { ok: false };
                const data = await res.json();
                return catalogValidRelations(data) ? { ok: true, data: data } : { ok: false };
            } catch (e) {
                console.warn('[模型目录] 关系加载失败（模型 ' + id + '）：', e && e.message);
                return { ok: false };
            }
        }

        /** 一次关系请求：唯一的 await 之后立刻经核心 relationsArrived 核令牌（已收起 / 已翻页 / 已重载 / 被新请求取代 → discard-relations，不动状态与 DOM） */
        async function catalogFetchRelations(id, token) {
            const got = await catalogRequestRelations(id);
            const r = ModelCatalogCore.relationsArrived(catalogSyncState(), { id: id, token: token, ok: got.ok, data: got.data });
            if (r.effects.some(e => e.type === 'discard-relations')) return;
            catalogEventState = r.state;
            catalogApplyPane(id);
        }

        /** 状态徽章（D-33，唯一的徽章 class 写法，verify-badge-alias.js 的 gate 形态）：只在单行的状态格里建一份 */
        function catalogBuildStatusBadge(m) {
            const statusText = Object.prototype.hasOwnProperty.call(MODEL_STATUS_MAP, m.status) ? MODEL_STATUS_MAP[m.status] : m.status;
            return catalogEl('span', { className: 'u-status-badge ' + mdcStatusClass(m.status), title: statusText, text: statusText });
        }

        /** 一个模型条目（主模型与伴生都是 [data-id]）：单行 = 展开按钮 / 编号 #id / 分层 / 模型（表名 + 中文短名 + 标签）/ 业务域 / 上游 / 下游 / 状态 / 最近验收 / 负责人 · 最后更新 / 操作；展开区（pane）由 renderModelsPage / catalogApplyPane 追加 */
        function catalogBuildEntry(m, canEdit, canValidate, isViewer, expanded) {
            const layer = catalogLayerOf(m);
            const isCompanion = !!m.companion_of;
            const isCustom = m.config_mode === 'custom';
            const modelId = String(m.id);
            const ownerHas = String(m.tech_owner === null || m.tech_owner === undefined ? '' : m.tech_owner).trim() !== '';   // 146-A A2：纯空白（含全角空格）也算空
            const ownerText = ownerHas ? m.tech_owner : '—';   // #250 R4：空值统一「—」（目录页局部）

            const openBtn = catalogEl('button', {
                className: 'model-open-btn', type: 'button', 'data-entry': 'open-drawer', 'data-model-id': modelId,
                title: String(m.table_name) + (isCompanion ? ' [变更追踪伴生表]' : '') + (isCustom ? ' [手工模式]' : '') + '（点击查看详情）',
                text: m.table_name,
            });
            const mainKids = [openBtn];   // R2c（用户 12-07）：#id 移出模型格，改为首行第 2 格「编号」（.catalog-id，见 row1Kids）
            if (m.table_comment) mainKids.push(catalogEl('span', { className: 'catalog-comment', title: String(m.table_comment), text: m.table_comment }));   // R2b 第 3 批：模型格被压窄后中文名常被省略号截断，完整中文名放 title（经 el.title，空中文名上面的 if 已跳过）
            if (m.category === 'core') mainKids.push(catalogEl('span', { className: 'catalog-tag catalog-tag-core', text: '核心' }));
            if (isCustom) mainKids.push(catalogEl('span', { className: 'catalog-tag catalog-tag-custom', text: '自定义脚本' }));
            if (isCompanion) mainKids.push(catalogEl('span', { className: 'catalog-tag catalog-tag-companion', text: '伴生' }));
            if (m.design_notes) {
                mainKids.push(catalogEl('button', { className: 'catalog-notes-btn', type: 'button', 'data-entry': 'design-notes', title: '查看设计说明', 'aria-label': '查看设计说明', text: 'ⓘ' }));
            }

            const statusBadge = catalogBuildStatusBadge(m);   // 状态徽章（D-33）：构建函数见 catalogBuildStatusBadge
            const accView = catalogAcceptanceViewOf(m);   // 最近验收摘要：一个条目只算一次
            const ownerTitle = ownerHas ? String(m.tech_owner) : null;   // 负责人全名（占位「—」不加 title）
            const rel = m.rel === null || m.rel === undefined ? null : m.rel;
            // 上游 / 下游两个数字格：rel 为 null（关系未取到）时都显示「—」；title 写「上游 N」等，列头只在 ≥1200 才有这两列（R2c 删「实现说明」「对象」两列）
            const relCell = (kind, label, n) => catalogEl('span', { className: 'catalog-rel catalog-rel-' + kind, title: rel === null ? null : label + ' ' + catalogCount(n), text: rel === null ? '—' : String(catalogCount(n)) });
            const row1Kids = [
                catalogBuildExpandToggle(m, expanded),
                catalogEl('span', { className: 'catalog-id', text: '#' + modelId }),
                catalogEl('span', { className: 'catalog-layer ' + (catalogLayerClass[layer] || 'catalog-layer-other'), text: layer }),
                catalogEl('div', { className: 'catalog-main' }, mainKids),
                catalogEl('span', { className: 'catalog-domain', title: catalogDomainTitle(m.domain), 'data-domain-code': m.domain === null || m.domain === undefined ? '' : String(m.domain), text: catalogDomainText(m.domain) }),
                relCell('up', '上游', rel === null ? null : rel.up),
                relCell('down', '下游', rel === null ? null : rel.down),
                catalogEl('div', { className: 'catalog-cell catalog-status', title: statusBadge.title }, [statusBadge]),
                catalogBuildAcceptance(accView),
                // 负责人 · 最后更新叠在一格：负责人在上、更新时间在下；.catalog-owner 的类名与 title 不变
                catalogEl('div', { className: 'catalog-ownerbox' }, [
                    catalogEl('div', { className: 'catalog-cell catalog-owner', title: ownerTitle, text: ownerText }),
                    catalogEl('span', { className: 'catalog-updated', text: (m.updated_at === null || m.updated_at === undefined || String(m.updated_at).trim() === '') ? '—' : formatDateTimeUnified(m.updated_at) }),
                ]),
            ];
            if (!isViewer) row1Kids.push(catalogBuildActions(m, catalogActionSpecs(m, layer, canEdit, canValidate)));

            return catalogEl('div', { className: 'catalog-entry' + (isCompanion ? ' is-companion' : ''), 'data-id': modelId }, [
                catalogEl('div', { className: 'catalog-row1' }, row1Kids),
            ]);
        }

        /**
         * #250 R4 空结果区三分（方案 §4.2「空结果区『清除筛选』」行）：库里没有模型且四组都是「全部」→「暂无模型」无按钮；库里没有模型但有筛选 →「暂无模型」+「清除筛选」（146-A A1）；
         * 库里有模型：四组（视图 / 分层 / 状态 / 业务域）任一组不是「全部」→「没有符合筛选的模型」+「清除筛选」；四组都是「全部」、只有搜索词 →「没有符合搜索的模型」无按钮。
         * 节点仍是 div.catalog-empty[role=listitem]、#modelListBody 的唯一子元素；库里没有模型的判据与页头在册数同源（railCounts.total）。
         * 按钮 [data-catalog-act="empty-clear"] 由 catalogBindList 的 click 委托接到 catalogRailClear。
         */
        function catalogBuildEmpty() {
            const total = ModelCatalogCore.railCounts(allModelsData).total;
            const filtered = catalogRailKeys.some(k => catalogRailValue(k) !== '');
            if (total === 0 && !filtered) return catalogEl('div', { className: 'catalog-empty', role: 'listitem', text: '暂无模型' });
            if (!filtered) return catalogEl('div', { className: 'catalog-empty', role: 'listitem', text: '没有符合搜索的模型' });
            return catalogEl('div', { className: 'catalog-empty', role: 'listitem' }, [
                catalogEl('span', { className: 'catalog-empty-msg', text: total === 0 ? '暂无模型' : '没有符合筛选的模型' }),
                catalogEl('button', { className: 'catalog-act-btn catalog-empty-clear', type: 'button', 'data-catalog-act': 'empty-clear', text: '清除筛选' }),
            ]);
        }

        // 渲染当前页的模型列表。view 可选：事件处理函数算好一份视图后传入（一次事件一份视图）；不传则自己经 catalogViewRaw() 算一次（驱动直接写 currentPage = p; renderModelsPage()）
        function renderModelsPage(view) {
            view = view || catalogViewRaw(); // C4b：经核心按组分页（不在渲染里夹紧页码）
            if (!catalogComposing) { catalogRenderedQuery = getCatalogQuery(); }   // C4c-4（4a，P36）：记下这次画面所用的搜索词；4d：组字期间不记（列表照常渲染，但旧词仍是组字前的词）

            // 角色说明：viewer=只读, user=数据开发, publisher=发布者, admin=管理员
            const isViewer = catalogIsViewer();
            const list = document.getElementById('modelListBody');

            // 列头「操作」格：viewer 隐藏但节点保留
            const opHeader = document.getElementById('modelListOpHeader');
            if (opHeader) opHeader.style.display = isViewer ? 'none' : '';

            catalogCloseMenus();   // 任何一次渲染都关闭全部菜单

            const expandedHere = catalogExpandedOnPage(view);   // C4c-3：展开集合 ∩ 当前页 pageIds（驱动会直接写 currentPage，状态里的展开集合不一定都在当前页）
            const expandedSet = new Set(expandedHere);
            const entryEls = new Map();
            const frag = document.createDocumentFragment();
            // 空态只在数据至少成功套用过一次之后显示：从未成功（首次加载失败 / 数据还没到）时列表区留空，失败由 #catalogListNotice 说明，不矛盾（C4c-3 3c）
            if (view.totalModels === 0 && catalogListApplied) frag.appendChild(catalogBuildEmpty());
            view.pageGroups.forEach(g => {
                const kids = [];
                if (g.orphan) kids.push(catalogEl('div', { className: 'catalog-group-head', text: '主模型不在列表中' }));   // D-15：落单伴生组头
                g.members.forEach(m => {
                    // 权限判断（#77 P22）：页内内联的同源函数，经全局名调用，每行只算一次；ID 一律 String() 比较
                    //   R1：点击分发与地址参数入口经 catalogRowAbilities 现算同样两个函数（取法相同）；这里保持直接调用——verify-model-permission-id-types.js 与 verify-model-catalog-core.js 的 W:perm 钉着「renderModelsPage 里各恰一次」，不在本批围栏内改
                    const canEditThisModel = userCanEditModel(m);
                    const canValidateThisModel = userCanValidateModel(m);
                    const entryEl = catalogBuildEntry(m, canEditThisModel, canValidateThisModel, isViewer, expandedSet.has(String(m.id)));
                    entryEls.set(String(m.id), entryEl);
                    kids.push(entryEl);
                });
                frag.appendChild(catalogEl('div', { className: 'catalog-group', role: 'listitem', 'data-group': g.id }, kids));
            });
            expandedHere.forEach(key => entryEls.get(key).appendChild(catalogMakePane(key)));   // 展开区：只给「展开集合 ∩ 当前页」的条目建，loading / error / loaded 由事件态决定
            list.replaceChildren(frag);

            // 同步列头 / 排序条的图标 + active + aria-sort
            updateSortIcons();

            // 渲染分页控件
            renderPagination(view);

            catalogSyncListState();   // 契约 11：数据至少成功套用过一次后才是 "ready"（失败 "error"，数据到达前不设）；之后每次重渲染都不清
            catalogLoadDomains();   // 业务域映射：首次渲染时发一次请求
            document.dispatchEvent(new CustomEvent('modelcatalog:view-rendered', { detail: view }));
        }

        // 渲染分页控件
        function renderPagination(view) {
            const totalCount = view.totalModels;
            const totalPages = view.totalPages;
            const infoEl = document.getElementById('paginationInfo');
            const controlsEl = document.getElementById('paginationControls');

            // 如果总数为0或只有一页，隐藏分页
            if (totalCount === 0) {
                infoEl.innerHTML = '';
                controlsEl.innerHTML = '';
                return;
            }

            // 显示统计信息
            const startNum = (currentPage - 1) * pageSize + 1;
            const endNum = Math.min(currentPage * pageSize, view.totalGroups);
            infoEl.innerHTML = `共 <strong>${view.totalGroups}</strong> 组（${totalCount} 个模型），显示第 ${startNum}-${endNum} 组`;

            // 如果只有一页，不显示分页按钮
            if (totalPages <= 1) {
                controlsEl.innerHTML = '';
                return;
            }

            // 生成分页按钮
            let paginationHTML = '';

            // 上一页按钮
            const prevDisabled = currentPage === 1;
            paginationHTML += `<button onclick="goToPage(${currentPage - 1})"
                style="padding:6px 12px; border:1px solid ${prevDisabled ? '#e2e8f0' : '#cbd5e1'}; background:${prevDisabled ? '#f8fafc' : 'white'};
                border-radius:4px; cursor:${prevDisabled ? 'not-allowed' : 'pointer'}; color:${prevDisabled ? '#94a3b8' : '#334155'}; font-size:14px;"
                ${prevDisabled ? 'disabled' : ''}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: middle;"><polyline points="15 18 9 12 15 6"/></svg>
                上一页
            </button>`;

            // 页码按钮（最多显示5个页码）
            const maxVisiblePages = 5;
            let startPage = Math.max(1, currentPage - Math.floor(maxVisiblePages / 2));
            let endPage = Math.min(totalPages, startPage + maxVisiblePages - 1);
            if (endPage - startPage + 1 < maxVisiblePages) {
                startPage = Math.max(1, endPage - maxVisiblePages + 1);
            }

            // 第一页 + 省略号
            if (startPage > 1) {
                paginationHTML += `<button onclick="goToPage(1)" style="padding:6px 10px; border:1px solid #cbd5e1; background:white; border-radius:4px; cursor:pointer; color:#334155; font-size:14px; min-width:32px;">1</button>`;
                if (startPage > 2) {
                    paginationHTML += `<span style="padding:0 5px; color:var(--color-text-secondary);">...</span>`;
                }
            }

            // 中间页码
            for (let i = startPage; i <= endPage; i++) {
                const isActive = i === currentPage;
                paginationHTML += `<button onclick="goToPage(${i})"
                    style="padding:6px 10px; border:1px solid ${isActive ? 'var(--color-accent)' : '#cbd5e1'};
                    background:${isActive ? 'var(--color-accent-soft)' : 'white'}; color:${isActive ? 'var(--color-accent-hover)' : '#334155'};
                    border-radius:4px; cursor:pointer; font-size:14px; min-width:32px; font-weight:${isActive ? '600' : 'normal'};">${i}</button>`;
            }

            // 省略号 + 最后一页
            if (endPage < totalPages) {
                if (endPage < totalPages - 1) {
                    paginationHTML += `<span style="padding:0 5px; color:var(--color-text-secondary);">...</span>`;
                }
                paginationHTML += `<button onclick="goToPage(${totalPages})" style="padding:6px 10px; border:1px solid #cbd5e1; background:white; border-radius:4px; cursor:pointer; color:#334155; font-size:14px; min-width:32px;">${totalPages}</button>`;
            }

            // 下一页按钮
            const nextDisabled = currentPage === totalPages;
            paginationHTML += `<button onclick="goToPage(${currentPage + 1})"
                style="padding:6px 12px; border:1px solid ${nextDisabled ? '#e2e8f0' : '#cbd5e1'}; background:${nextDisabled ? '#f8fafc' : 'white'};
                border-radius:4px; cursor:${nextDisabled ? 'not-allowed' : 'pointer'}; color:${nextDisabled ? '#94a3b8' : '#334155'}; font-size:14px;"
                ${nextDisabled ? 'disabled' : ''}>
                下一页
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align: middle;"><polyline points="9 18 15 12 9 6"/></svg>
            </button>`;

            controlsEl.innerHTML = paginationHTML;
        }

        // 跳转到指定页
        function goToPage(page) {
            const totalPages = getCatalogView().totalPages; // 总页数唯一来源：核心视图（按组算）
            const p = Number(page);
            if (!Number.isInteger(p) || p < 1 || p > totalPages) return;
            const r = ModelCatalogCore.gotoPage(catalogSyncState(), { page: p, totalPages });
            catalogEventState = r.state;
            currentPage = r.state.page;
            renderModelsPage();
            // 滚动到表格顶部
            document.getElementById('modelListSection')?.scrollIntoView({ behavior: catalogScrollBehavior(), block: 'start' }); // #77 C3b：命名助手卡已迁出，滚动目标改为列表区块
        }

        // 设计备注气泡卡片
        function showDesignNotesPopover(iconEl, htmlContent) {
            // 关闭已有的 popover
            closeDesignNotesPopover();
            const rect = iconEl.getBoundingClientRect();
            const pop = document.createElement('div');
            pop.id = 'designNotesPopover';
            pop.style.cssText = 'position:fixed; z-index:9999; background:white; border:1px solid #e2e8f0; border-radius:10px; box-shadow:0 8px 30px rgba(0,0,0,0.15); padding:16px 18px; max-width:420px; min-width:240px; font-size:14px; line-height:1.7; color:#334155; word-break:break-word; white-space:pre-wrap;';
            // 标题行
            pop.innerHTML = '<div style="font-weight:600; color:var(--c-link); margin-bottom:8px; font-size:12px; display:flex; align-items:center; gap:5px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>设计说明</div><div style="color:var(--color-text-secondary);">' + htmlContent + '</div>';
            document.body.appendChild(pop);
            // 定位：图标下方居中，超出屏幕则调整
            let left = rect.left + rect.width / 2 - pop.offsetWidth / 2;
            let top = rect.bottom + 8;
            if (left < 10) left = 10;
            if (left + pop.offsetWidth > window.innerWidth - 10) left = window.innerWidth - pop.offsetWidth - 10;
            if (top + pop.offsetHeight > window.innerHeight - 10) top = rect.top - pop.offsetHeight - 8;
            pop.style.left = left + 'px';
            pop.style.top = top + 'px';
            // 点击其他地方关闭
            setTimeout(() => document.addEventListener('click', closeDesignNotesPopover, { once: true }), 0);
        }

        function closeDesignNotesPopover() {
            const old = document.getElementById('designNotesPopover');
            if (old) old.remove();
        }

        // ==================== C4c-2：菜单管理器 + 列表委托（全部同步执行：不经 rAF / setTimeout / await / microtask，DOM 契约 14）====================
        function catalogOpenMenus() {
            return Array.from(document.querySelectorAll('#modelListBody [role="menu"]')).filter(menu => !menu.hasAttribute('hidden'));
        }

        /** 菜单对应的触发按钮：同一条目内 aria-controls 指向该菜单 id 的 [data-menu]（按属性值比较，不拼选择器） */
        function catalogTriggerOf(menu) {
            const entry = menu.closest('[data-id]');
            if (!entry) return null;
            return Array.from(entry.querySelectorAll('[data-menu]')).find(t => t.getAttribute('aria-controls') === menu.id) || null;
        }

        function catalogSetMenu(trigger, menu, open) {
            if (open) menu.removeAttribute('hidden'); else menu.setAttribute('hidden', '');
            trigger.setAttribute('aria-expanded', open ? 'true' : 'false');   // aria-expanded 始终与菜单可见性一致
        }

        function catalogCloseMenus() {
            document.querySelectorAll('#modelListBody [data-menu]').forEach(trigger => {
                const menu = document.getElementById(trigger.getAttribute('aria-controls'));
                if (menu) catalogSetMenu(trigger, menu, false);
            });
        }

        /** 点 ⋯ / 验收触发按钮：切换本菜单，同时关闭其他已打开的菜单 */
        function catalogToggleMenu(trigger) {
            const menu = document.getElementById(trigger.getAttribute('aria-controls'));
            if (!menu) return;
            const wasOpen = !menu.hasAttribute('hidden');
            catalogCloseMenus();
            if (!wasOpen) catalogSetMenu(trigger, menu, true);
        }

        /** 条目选中（HEAD 语义：清掉其他再选中，重复点击保持选中）；P30：条目内任意点击都选中（含 ⋯、菜单项、设计说明） */
        function catalogSelectEntry(entry) {
            const list = document.getElementById('modelListBody');
            if (!list) return;
            list.querySelectorAll('.selected-row').forEach(e => e.classList.remove('selected-row'));
            entry.classList.add('selected-row');
        }

        function catalogRowOf(modelId) {
            const key = String(modelId);
            return allModelsData.find(r => String(r.id) === key) || null;
        }

        /** 行副本：点击时现取 JSON.parse(JSON.stringify(该行))，处理函数拿到的是独立副本（与改前的 JSON 字面量语义相同） */
        function catalogRowCopy(row) {
            return JSON.parse(JSON.stringify(row));
        }

        /** 处理函数一律在调用时经全局名取（不缓存引用）；MC 里与 app.js 同名的 openEditModal 以后声明者为准。全局名不是函数时只记 console.error 并返回 undefined（不抛 TypeError，菜单已由调用方关闭） */
        function catalogCall(name, args) {
            if (typeof window[name] !== 'function') {
                console.error('[catalog] 处理函数不存在：' + name);
                return undefined;
            }
            return window[name].apply(window, args);
        }

        // ==================== #121 C5b-1 R1：规格与分发只有一份条件（codex 134 号 M3、H1、H2、M2）====================
        // 「这一行现在有哪些操作、哪些可点」只由 catalogActionSpecs 决定。渲染（catalogBuildEntry）、点击分发、地址参数（?validate=1 / ?dev=1，Model_Center.html）三处都用同一个 catalogActionSpecs；分发与地址参数经 catalogRowSpecs 现算一次，
        // 分发与地址参数入口把算好的规格交给同一个 catalogResolveAct 找被点的那一项：找不到或置灰就什么都不做；找到且可点，由「动作词 + 种类」查下面的动作表得出要做什么（goto / call），表里不再判分层 / 伴生 / 状态；
        // 项可点而动作表没有对应分支（catalogActPlan 返回 null）时：点击侧按「规格过期」处理（零调用 + 重渲染），地址参数侧报 blocked「暂不支持」。

        /** 一行的分层（大写；缺失 / null 按空串，即「分层不认得」） */
        function catalogLayerOf(m) {
            return String(m.layer === null || m.layer === undefined ? '' : m.layer).toUpperCase();
        }

        /** 当前账号是不是只读账号（renderModelsPage 与 catalogRowAbilities 共用这一个判法；只读账号不建行操作区） */
        function catalogIsViewer() {
            return !!(currentUser && currentUser.role === 'viewer');
        }

        /** 一行当前的两种能力：点击分发与地址参数入口用（页内内联的同源函数，经全局名调用）；渲染在 renderModelsPage 里按同样的两个调用逐行取（静态守卫钉着那里各恰一次） */
        function catalogRowAbilities(m) {
            if (catalogIsViewer()) return { canEdit: false, canValidate: false };   // R2（codex 135 号 H1）：只读账号没有行操作区，地址参数入口同样按「不能编辑、不能验收」算（不调两个能力函数）
            return { canEdit: userCanEditModel(m), canValidate: userCanValidateModel(m) };
        }

        /** 用当前行数据与当前能力现算一次规格（分发、地址参数用；渲染按同一取法逐行算） */
        function catalogRowSpecs(m) {
            const ab = catalogRowAbilities(m);
            return catalogActionSpecs(m, catalogLayerOf(m), ab.canEdit, ab.canValidate);
        }

        /** 被点元素属于哪一组：「验收 ▾」下拉里的项与行内验收按钮都是 'validate'，「⋯」菜单里的项是 'more'（按所在菜单判断，不按动作词：validate-semantic 两组里都可能有） */
        function catalogActArea(el) {
            const menu = el.closest('[role="menu"]');
            return menu && String(menu.id).indexOf('catalog-menu-more-') === 0 ? 'more' : 'validate';
        }

        /** 在规格里找某一组的某个动作项；没有返回 null */
        function catalogFindSpecItem(specs, act, area) {
            if (area === 'more') return specs.more.find(i => i.act === act) || null;
            const v = specs.validate;
            if (v.kind === 'menu') return v.items.find(i => i.act === act) || null;
            return v.item.act === act ? v.item : null;
        }

        /**
         * 动作表：动作词 + 种类 → 要做什么。{ kind: 'goto', id, mode, step? }（进模型页，经 openWorkbench / location.replace 执行）或 { kind: 'call', fn, args }（调页内处理函数）。
         * 这里不再判分层 / 伴生 / 状态（规格已经决定「这一项存在且可点」）；唯一用到种类的地方：行内 validate 是跳转（标准）还是开验收弹窗（登记实现，只会是 ODS 的直接按钮）。分层只作验收弹窗的参数。
         */
        function catalogActPlan(m, act) {
            const layer = catalogLayerOf(m);
            switch (act) {
                case 'open': return { kind: 'goto', id: m.id, mode: 'view' };
                case 'dev': return { kind: 'goto', id: m.id, mode: 'dev' };
                case 'offline':
                case 'online': return { kind: 'goto', id: m.id, mode: 'dev', step: 'accept' };   // 下线 / 重新上线在模型页验收步骤里做
                case 'edit-info': return { kind: 'call', fn: 'openEditModal', args: [catalogRowCopy(m)] };
                case 'delete': return { kind: 'call', fn: 'deleteModel', args: [m.id] };
                case 'validate-structure': return { kind: 'call', fn: 'openValidationModal', args: [m.id, m.table_name, m.status, layer, 'structure'] };
                case 'validate-data': return { kind: 'call', fn: 'openValidationModal', args: [m.id, m.table_name, m.status, layer, 'data'] };
                case 'validate-semantic': return { kind: 'call', fn: 'openValidationModal', args: [m.id, m.table_name, m.status, layer, 'semantic'] };   // 标准 DIM 的「⋯」与登记实现 DIM 的「验收 ▾」两处同一调用
                case 'validate':
                    // 行内「验收」直接按钮：标准 ODS / DWD / DIM → 模型页验收地址；登记实现的 ODS → 目录页验收弹窗（登记实现的 DWD / DIM 走下拉，不会有直接按钮）
                    if (m.config_mode === 'custom') return { kind: 'call', fn: 'openValidationModal', args: [m.id, m.table_name, m.status, layer] };
                    return { kind: 'goto', id: m.id, mode: 'dev', step: 'accept' };
                default: return null;
            }
        }

        /**
         * 在已经算好的规格里找被点的项：{ item, plan }（点击分发与地址参数入口共用这一个函数；各入口只算一次规格，经 catalogRowSpecs，再传进来）。
         * item = 规格项或 null（这一行现在没有这一项）；plan = 项可点且动作表有对应分支时的动作，其余（没有项 / 置灰 / 动作表没有这一分支）为 null。
         */
        function catalogResolveAct(m, specs, act, area) {
            const item = catalogFindSpecItem(specs, act, area);
            return { item: item, plan: item && item.enabled ? catalogActPlan(m, act) : null };
        }

        /** 执行行内点击的导航或弹窗。 */
        function catalogRunPlan(plan) {
            if (plan.kind === 'goto') catalogCall('openWorkbench', plan.step ? [plan.id, plan.mode, plan.step] : [plan.id, plan.mode]);
            else catalogCall(plan.fn, plan.args);
        }

        /** 地址栏编辑与行菜单中的「编辑信息」共用权限和调用参数。 */
        function catalogAddressPlan(m) {
            const r = catalogResolveAct(m, catalogRowSpecs(m), 'edit-info', 'more');
            if (r.plan) return r.plan;
            return { kind: 'blocked', reason: r.item && r.item.reason ? r.item.reason : '暂不支持' };   // 置灰 → 规格给的原因；项可点而动作表没有分支（r.item.reason 为空）→ 「暂不支持」，不抛异常
        }

        /**
         * 规格过期后的焦点（冻结做法 F2「规格过期时」）：重渲染之后把焦点放回同一行的触发按钮。
         * area 'validate'（行内验收按钮或「验收 ▾」里的项）→ 该行现在的行内验收按钮，或「验收 ▾」触发按钮；area 'more'（⋯ 菜单里的项）→ 该行「⋯」触发按钮；
         * 目标按钮现在是 disabled（拿不到焦点）→ 该行的表名按钮；这一行不在当前页的 DOM 里（数据里已经没有，或被筛选 / 翻页挪走）→ 列表里第一个可聚焦的元素；列表里没有可聚焦的元素就不动焦点。
         * 菜单没有指向旧节点的引用：打开状态只存在节点上（hidden / aria-expanded），每次渲染 replaceChildren 之前先 catalogCloseMenus。
         */
        function catalogFocusAfterStale(modelId, area) {
            const list = document.getElementById('modelListBody');
            if (!list) return;
            const focusable = (b) => !!b && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !b.closest('[hidden]');
            const entry = catalogEntryEl(String(modelId));
            let target = null;
            if (entry) {
                target = area === 'more'
                    ? entry.querySelector('[data-menu="more"]')
                    : (entry.querySelector('.model-row-actions > [data-act="validate"]') || entry.querySelector('[data-menu="validate"]'));
                if (!focusable(target)) target = entry.querySelector('.model-open-btn');
            } else {
                target = Array.from(list.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')).find(b => focusable(b) && b.tabIndex >= 0) || null;
            }
            if (focusable(target)) target.focus();
        }

        /**
         * data-act 分发：点击时用当前行与当前能力重新算一次规格（catalogRowSpecs）、经 catalogResolveAct 在规格里找被点的项；
         * 这一行已不在数据里、被点的动作在规格里没有 / 置灰、或动作表没有对应分支，一律什么都不调用，并重渲染列表让用户看到当前状态（渲染后行数据变了、旧 DOM 过期的情形），再把焦点放回这一行的触发按钮（catalogFocusAfterStale）；
         * 否则按动作表执行。id 取 m.id（数字）。所有进模型页的跳转都经全局 openWorkbench(id, mode, step)。
         */
        function catalogDispatchAct(el) {
            const entry = el.closest('[data-id]');
            if (!entry) return;
            const modelId = entry.getAttribute('data-id');
            const area = catalogActArea(el);
            const m = catalogRowOf(modelId);
            const plan = m ? catalogResolveAct(m, catalogRowSpecs(m), el.getAttribute('data-act'), area).plan : null;
            if (!plan) { renderModelsPage(); catalogFocusAfterStale(modelId, area); return; }
            catalogRunPlan(plan);
        }

        /** 设计说明入口：气泡内容是转义后的文本（唯一的 escapeHtml 调用点；showDesignNotesPopover 用 innerHTML 拼它，所以必须在这里转义） */
        function catalogDispatchNotes(btn) {
            const entry = btn.closest('[data-id]');
            if (!entry) return;
            const m = catalogRowOf(entry.getAttribute('data-id'));
            if (!m) return;
            // 先撤掉上一个气泡留下的「点别处关闭」once 监听：本次点击还会冒泡到 document，不撤的话它会把刚建出的新气泡立刻删掉（二次打开回归，2c 预筛 MED-1）
            document.removeEventListener('click', closeDesignNotesPopover);
            showDesignNotesPopover(btn, escapeHtml(m.design_notes));
        }

        let catalogListBound = false;

        /** 列表容器上的 click 委托（一个监听）：选中 → 打开按钮交给 MC 的 C7 委托 → 菜单切换 → data-act 分发 → 设计说明；不 stopPropagation */
        function catalogBindList() {
            const list = document.getElementById('modelListBody');
            if (!list || catalogListBound) return;
            catalogListBound = true;
            list.addEventListener('click', function (ev) {
                const t = ev.target;
                if (!(t instanceof Element)) return;
                const entry = t.closest('[data-id]');
                const emptyClear = t.closest('[data-catalog-act="empty-clear"]');   // #250 R4：空结果区「清除筛选」（不在 [data-id] 条目里）→ 现有 catalogRailClear
                if (emptyClear && list.contains(emptyClear)) { catalogRailClear(); return; }
                if (entry && list.contains(entry)) catalogSelectEntry(entry);
                if (t.closest('.model-open-btn')) return;   // open-drawer 只由 MC 的 C7 委托处理（这里再处理会一次点击开两次抽屉）
                const expandBtn = t.closest('[data-expand-toggle]');   // C4c-3：展开按钮 / 面板重试 / 面板里的模型链接（均不带 data-act，不进 C4-0 矩阵）
                if (expandBtn && list.contains(expandBtn)) { if (entry) catalogToggleExpand(entry.getAttribute('data-id')); return; }
                const paneAct = t.closest('[data-pane-act]');
                if (paneAct && list.contains(paneAct)) { if (entry && paneAct.getAttribute('data-pane-act') === 'retry') catalogRetryExpand(entry.getAttribute('data-id')); return; }
                const openLink = t.closest('[data-open-model]');
                if (openLink && list.contains(openLink)) { catalogOpenModel(openLink); return; }
                const trigger = t.closest('[data-menu]');
                if (trigger && list.contains(trigger)) { catalogToggleMenu(trigger); return; }
                const actEl = t.closest('[data-act]');
                if (actEl && list.contains(actEl)) {
                    if (actEl.disabled || actEl.getAttribute('aria-disabled') === 'true') return;   // 置灰：什么都不调用，菜单保持打开
                    if (actEl.closest('[role="menu"]')) catalogCloseMenus();
                    catalogDispatchAct(actEl);
                    return;
                }
                const notes = t.closest('[data-entry="design-notes"]');
                if (notes && list.contains(notes)) catalogDispatchNotes(notes);
            });
        }

        // 点菜单和触发按钮以外的任何地方：关闭全部菜单
        document.addEventListener('click', function (e) {
            const t = e.target;
            if (t instanceof Element && t.closest('[role="menu"], [data-menu]')) return;
            catalogCloseMenus();
        });

        // Esc：有菜单打开才处理——关闭、焦点回到触发按钮；capture 阶段 stopPropagation，抽屉的 Esc 不会同时触发
        document.addEventListener('keydown', function (e) {
            if (e.key !== 'Escape') return;
            const open = catalogOpenMenus();
            if (!open.length) return;
            const trigger = catalogTriggerOf(open[0]);
            catalogCloseMenus();
            if (trigger) trigger.focus();
            e.stopPropagation();
        }, true);

        // #121 C5b-1（F2 最后一段）：菜单方向键。置灰项带 disabled、本来就拿不到焦点，所以只在「可用项」之间移动；同步执行（不经 rAF / setTimeout / await，DOM 契约 14）；带 Ctrl / Alt / Meta 的不处理。
        //   触发按钮上 ↓ / ↑：菜单没开就打开（同时关掉别的菜单），焦点到第一个 / 最后一个可用项；没有可用项时只打开、焦点留在触发按钮。
        //   菜单项上 ↓ / ↑：下一个 / 上一个可用项，到头循环；Home / End：首 / 末可用项。这几个键都 preventDefault（页面不滚动）。Esc、Tab、点外部的关闭由上面与下面的现有监听负责，这里不碰。
        function catalogUsableItems(menu) {
            return Array.from(menu.querySelectorAll('[role="menuitem"]')).filter(b => !b.disabled && b.getAttribute('aria-disabled') !== 'true');
        }

        document.addEventListener('keydown', function (e) {
            if (e.ctrlKey || e.altKey || e.metaKey) return;
            const key = e.key;
            if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return;
            const t = e.target;
            if (!(t instanceof Element)) return;
            const list = document.getElementById('modelListBody');
            if (!list || !list.contains(t)) return;
            const trigger = t.closest('[data-menu]');
            if (trigger && list.contains(trigger)) {
                if (key !== 'ArrowDown' && key !== 'ArrowUp') return;   // Home / End 在触发按钮上不处理
                const menu = document.getElementById(trigger.getAttribute('aria-controls'));
                if (!menu) return;
                e.preventDefault();
                if (menu.hasAttribute('hidden')) { catalogCloseMenus(); catalogSetMenu(trigger, menu, true); }
                const usable = catalogUsableItems(menu);
                if (usable.length) (key === 'ArrowDown' ? usable[0] : usable[usable.length - 1]).focus();
                return;
            }
            const menu = t.closest('[role="menu"]');
            if (!menu || !list.contains(menu) || menu.hasAttribute('hidden')) return;
            const usable = catalogUsableItems(menu);
            if (!usable.length) return;
            e.preventDefault();
            const at = usable.indexOf(t.closest('[role="menuitem"]'));
            let next;
            if (key === 'Home') next = usable[0];
            else if (key === 'End') next = usable[usable.length - 1];
            else if (key === 'ArrowDown') next = usable[at < 0 ? 0 : (at + 1) % usable.length];
            else next = usable[at < 0 ? usable.length - 1 : (at - 1 + usable.length) % usable.length];
            next.focus();
        });

        // C4d-b（LOW-9）：焦点移出菜单关闭——Tab / Shift+Tab 把焦点移到菜单与它的触发按钮之外时关闭全部菜单；不抢焦点（不调 focus）；菜单项之间、触发按钮 ↔ 菜单项移动不关。回调同步
        function catalogOnFocusIn(e) {
            const t = e.target;
            if (!(t instanceof Element)) return;
            const open = catalogOpenMenus();
            if (!open.length) return;
            const inside = open.some(menu => menu.contains(t) || (catalogTriggerOf(menu) || menu).contains(t));
            if (!inside) catalogCloseMenus();
        }
        document.addEventListener('focusin', catalogOnFocusIn);
