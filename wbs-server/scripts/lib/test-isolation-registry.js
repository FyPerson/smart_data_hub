/**
 * #106 S4a：测试脚本隔离登记表（纯数据模块，不做 I/O）。由全目录静态守卫 verify-test-isolation-static.js 读取。
 *
 * 一个脚本文件落入且只落入一类：MIGRATED（已迁移到 test-env，受分析器全部规则保护）/ EXEMPT（部署维护 / 演示 / 探针类，不是测试，不扫内容）/
 * INFRA（测试基础设施本身或隔离机制自己的测试，不扫内容）/ 未迁移基线（lib/test-isolation-baseline.json，只减不增）/ 其余（未登记，必须 Tier-1 零命中）。
 * 另有两个附加属性（不改变上面的分类，登记在下方）：SOURCE_READERS（只读 server.js 源码、不起进程）与 SELF_ISOLATED（自带隔离机制的套件：自己在临时目录里起被测服务，不走 test-env；
 * 可与 MIGRATED 并存，不能与 EXEMPT / INFRA / SOURCE_READERS / 基线并存）。
 *
 * EXEMPT 与 INFRA 两段由 S4-0 迁移配方（docs/local/多线并行/多线并行改造_S4-0迁移配方_20261019.json，HEAD 268d729c）的 status 逐文件生成：
 *   EXEMPT = status 'exempt-cand' 的 50 个 + 2 个追加（create_amount_metrics.js、sys-multidev-c0-reset.js）- 4 个 Tier-1 零命中的（修复批 2：豁免必须有必要，
 *   _probe-fastlane-exec-missing-col.js / _probe-fastlane-gate-disabled.js / fix-sys-intake-gate-violation.js / probe-process-type.js 移出，落到「其他」类）= 48，S4e-4 再追加 2 个（probe-assign-mode-history.js、probe-result-attachment-owner-consistency.js，由同名 verify-* 脚本改名而来）= 50；S5 把 5 个一次性脚本（apply / build-routes-corrections、3 个 probe-correction-*）移入 scripts/_archive/，删除对应条目 = 45；INFRA = status 'infra' 的 19 个，S7 追加 verify-lines-merge.js（line merge 自检，临时仓库内运行）= 20。
 *   按前缀套的理由已逐个核过，当时有 5 个不属实的单独改写（probe-correction-* 三个是只读源码探针——S5 已归档，条目不复存在；probe-getuserid-by-mobile 是钉钉接口探针、probe-notify-read-diagnosis 默认纯库内 SELECT）。
 * 守卫对 EXEMPT 另做：名字检查（不得以 verify- / test- / smoke- 开头、不得是 FAMILY 成员、理由非空）、Tier-1 零命中判过期（STALE），对 INFRA 做名字白名单（只允许这 20 个，新增须改守卫常量）。
 * S4b–S4e 迁移批次往 MIGRATED 追加（值为对象，以后可加字段；本批不加）。
 */
'use strict';

/**
 * 已迁移：S3b 的 8 个代表脚本（前 8 个）+ S4b1 的 12 个（e4fc425a）+ S4b2a 的 5 个（fa1dfc14）+ S4b2b 的 2 个（G2 / G3）+ S4c-1 的 27 个 + S4c-2 的 4 个（c2288509）+ S4d-1 的 17 个（43e461be）+ S4d-2 的 15 个（92e4350f）+ S4d-3 的 11 个（a88c1c2f）+ S4d-4 的 12 个（9e5df4f8）+ S4d-5 的 10 个，共 123 个；S6b 追加 verify-html-fingerprint-e2e.js 1 个，共 124 个。
 * 未登记：verify-issue-lite-void-migration.js / verify-periodic-push.js（没有 ready，按各自现有分类处理）；verify-issue-notify-v1740.js（纯函数、无 I/O）/ test-collab-resume.js（直接调启动器、不经 test-env）落「其他」类，须 Tier-1 零命中。
 */
const MIGRATED = Object.freeze({
    'verify-sys-rel-group.js': Object.freeze({}), // #142 关联组 C1：写侧接口验证，经 test-env 先 ready、库在进程私有临时目录
    'test-sys-overdue-hold-playwright.js': Object.freeze({}), // 超期自动暂缓 C4：备注天数（页面时钟固定）/ 恢复按钮矩阵 / 在册开发端到端恢复，经 test-env 自起实例
    'test-sys-hold-note-playwright.js': Object.freeze({}), // #208 C3：test-env 实例身份先行
    'test-sys-online-fault-playwright.js': Object.freeze({}), // #252 R3b：线上异常详情页动作 / 提示条 / 409，经 test-env 自起实例（夹具直连实例库）
    'test-sys-hold-note-mutations-playwright.js': Object.freeze({}), // C3 私有 HTML 副本、共享临时实例
    'test-codex-perm-e2e.js': Object.freeze({}),
    'test-requester-done-creator-visibility-playwright.js': Object.freeze({}),
    'test-sys-config-hide-playwright.js': Object.freeze({}),
    'verify-collab-attach-archive.js': Object.freeze({}),
    'verify-correction-creator-e2e.js': Object.freeze({}),
    'verify-dingtalk-file-helper.js': Object.freeze({}),
    'verify-issue-lite-archive-keeps-completion.js': Object.freeze({}),
    'verify-issue-lite-d4.js': Object.freeze({}),
    // S4b1（12，2026-12-11 删 smoke-legacy-archive-ui.js 后剩 11）
    'test-issue-lite-c4-playwright.js': Object.freeze({}),
    'test-issue-lite-d5-playwright.js': Object.freeze({}),
    'test-sys-config-flow-playwright.js': Object.freeze({}),
    'verify-h0-metadata-e2e.js': Object.freeze({}),
    'verify-issue-lite-c1.js': Object.freeze({}),
    'verify-issue-lite-c2.js': Object.freeze({}),
    'verify-issue-lite-completed.js': Object.freeze({}),
    'verify-issue-lite-d3.js': Object.freeze({}),
    'verify-issue-lite-search.js': Object.freeze({}),
    'verify-issue-lite-void.js': Object.freeze({}),
    'verify-quick-log.js': Object.freeze({}),
    // S4b2a（原 5 个；其中 test-model-workbench-baseline-playwright.js / test-model-workbench-playwright.js 两个旧工作台套件随旧页面在 #121 C3g 切换提交里退役，现 3 个）
    'test-model-catalog-baseline-playwright.js': Object.freeze({}),
    'test-model-catalog-playwright.js': Object.freeze({}),
    'test-sys-attachment-trace-playwright.js': Object.freeze({}),
    // S4b2b（2）
    'test-collab-external-source-playwright.js': Object.freeze({}),
    'verify-collab-external-source.js': Object.freeze({}),
    // S4c-1（27）：协作 18 个（A1 10 + A2 8）+ 需求跟踪 / 数据修正等 9 个（B）。verify-issue-notify-v1740.js 是纯函数、无 I/O，不登记（落「其他」类）
    'test-collab-archive-final-e2e.js': Object.freeze({}),
    'test-collab-attachment-owner-lock-e2e.js': Object.freeze({}),
    'test-collab-create-chat-e2e.js': Object.freeze({}),
    'test-collab-bypass-e2e.js': Object.freeze({}),
    'test-collab-friction-e2e.js': Object.freeze({}),
    'test-collab-multi-level-link-e2e.js': Object.freeze({}),
    'test-collab-template-e2e.js': Object.freeze({}),
    'test-collab-two-level-e2e.js': Object.freeze({}),
    'verify-collab-multifile-datascope.js': Object.freeze({}),
    'test-collab-admin-fix-e2e.js': Object.freeze({}),
    'test-admin-direct-e2e.js': Object.freeze({}),
    'test-collab-return-to-dev-e2e.js': Object.freeze({}),
    'test-collab-three-level-forward-e2e.js': Object.freeze({}),
    'test-collab-submit-export-e2e.js': Object.freeze({}),
    'test-collab-viewer-exporter-e2e.js': Object.freeze({}),
    'test-notify-requester-done-e2e.js': Object.freeze({}),
    'verify-collab-admin-close-exporting.js': Object.freeze({}),
    'verify-collab-direct-close-no-file.js': Object.freeze({}),
    'test-issue-c3-smoke.js': Object.freeze({}),
    'test-issue-c4-smoke.js': Object.freeze({}),
    'test-issue-c4a-smoke.js': Object.freeze({}),
    'test-issue-c5-smoke.js': Object.freeze({}),
    'test-issue-v1750-c4-chat-e2e.js': Object.freeze({}),
    'verify-issue-creator-edit.js': Object.freeze({}),
    'verify-issue-lite-creator-edit.js': Object.freeze({}),
    'verify-correction-creator-edit.js': Object.freeze({}),
    'test-sys-cross-phase-smoke.js': Object.freeze({}),
    // S4c-2（4）：test-collab-resume.js 直接调启动器、不经 test-env，不登记（落「其他」类，须 Tier-1 零命中）
    'verify-correction-e2e-http.js': Object.freeze({}),
    'verify-correction-relay-e2e.js': Object.freeze({}),
    'verify-legacy-archive-api.js': Object.freeze({}),
    'verify-uploads-guard.js': Object.freeze({}),
    // S4d-1（17）：Playwright 的 D-A 11 个（粘贴 / 附件选择 / 上传预览 / 模型中心 / 通知已读 / 统一样式）+ D-B 6 个（协作单显示与终态通知、issue-lite 粘贴与附件，直连实例库）
    'test-collab-data-scope-display-playwright.js': Object.freeze({}),
    'test-collab-direct-close-c-playwright.js': Object.freeze({}),
    'test-collab-paste-playwright.js': Object.freeze({}),
    'test-collab-template-display-playwright.js': Object.freeze({}),
    'test-collab-terminal-notify-playwright.js': Object.freeze({}),
    'test-corr-paste-playwright.js': Object.freeze({}),
    'test-corr-upload-preview-playwright.js': Object.freeze({}),
    'test-issue-lite-create-attach-playwright.js': Object.freeze({}),
    'test-issue-lite-paste-playwright.js': Object.freeze({}),
    'test-issue-tracker-paste-playwright.js': Object.freeze({}),
    'test-model-c3-drawer-playwright.js': Object.freeze({}),
    'test-model-c7-row-click-playwright.js': Object.freeze({}),
    'test-notify-read-unify-playwright.js': Object.freeze({}),
    'test-tracker-attach-picker-playwright.js': Object.freeze({}),
    'test-unify12-sticky-playwright.js': Object.freeze({}),
    // S4d-2（15）：分组 D-C 12 个（其中已红 3 个：att-inline / issue-p2-attachment / issue-c2b-change-notify，只做环境层并登记既有红）+ D-D 3 个（admin-direct / collab-multifile-m3 / viewer-exporter）。c6d 同时在 SOURCE_READERS（并存，先例 = S4b2a 的 catalog-baseline）
    'test-admin-direct-playwright.js': Object.freeze({}),
    'test-att-inline-playwright.js': Object.freeze({}),
    'test-collab-multifile-m3-playwright.js': Object.freeze({}),
    'test-issue-c2b-change-notify-playwright.js': Object.freeze({}),
    'test-issue-c4-create-chat-playwright.js': Object.freeze({}),
    'test-issue-c6a-playwright.js': Object.freeze({}),
    'test-issue-c6b-playwright.js': Object.freeze({}),
    'test-issue-c6c-playwright.js': Object.freeze({}),
    'test-issue-c6d-notify-playwright.js': Object.freeze({}),
    'test-issue-commit-groups-playwright.js': Object.freeze({}),
    'test-issue-h1-status-perm-playwright.js': Object.freeze({}),
    'test-issue-p2-attachment-playwright.js': Object.freeze({}),
    'test-issue-p4-worknote-playwright.js': Object.freeze({}),
    'test-notify-read-hide-query-playwright.js': Object.freeze({}),
    'test-viewer-exporter-playwright.js': Object.freeze({}),
    // S4d-3（11）：D-E 类——系统迭代工期 / 快速通道徽章 / 应急上线 / 预上线标志 / 超期理由 / 派生编号 / 逐人完成、周期取数、模型中心排序、通知统一验收、统计效率 e2e
    'test-sys-effort-days-playwright.js': Object.freeze({}),
    'test-sys-fastlane-auth-badge-playwright.js': Object.freeze({}),
    'test-periodic-fetch-playwright.js': Object.freeze({}),
    'test-sys-release-c7-playwright.js': Object.freeze({}),
    'test-sys-prerelease-flags-playwright.js': Object.freeze({}),
    'test-model-center-sort-playwright.js': Object.freeze({}),
    'test-notify-unify-acceptance-playwright.js': Object.freeze({}),
    'test-statistics-efficiency-e2e.js': Object.freeze({}),
    'test-sys-eta-overrun-reason-playwright.js': Object.freeze({}),
    'test-sys-derive-numbering-playwright.js': Object.freeze({}),
    'test-sys-rel-group-playwright.js': Object.freeze({}),   // #142 关联组 C3：列表前端，经 test-env 自起实例
    'test-sys-perdev-done-playwright.js': Object.freeze({}),
    // S4d-4（12）：D-F 类——系统迭代粘贴 / 估时生成 / 缺陷暂缓 / 对接人测试 / 上线管理 / 验收凭证 / 提交撤回 / 上线后验收失败备注 / 待我处理 / 快速通道，快捷日志，附件归档前端
    'test-sys-paste-playwright.js': Object.freeze({}),
    'test-quick-log-playwright.js': Object.freeze({}),
    'test-sys-eta-generation-playwright.js': Object.freeze({}),
    'test-sys-bug-hold-frontend-playwright.js': Object.freeze({}),
    'test-sys-liaison-test-frontend-playwright.js': Object.freeze({}),
    'test-sys-release-mgmt-playwright.js': Object.freeze({}),
    'test-attach-archive-frontend-playwright.js': Object.freeze({}),
    'test-sys-accept-evidence-playwright.js': Object.freeze({}),
    'test-sys-submit-withdraw-playwright.js': Object.freeze({}),
    'test-sys-post-release-accept-fail-note-playwright.js': Object.freeze({}),
    'test-sys-my-pending-playwright.js': Object.freeze({}),
    'test-sys-fastlane-playwright.js': Object.freeze({}),
    // S4d-5（10）：D-G 类——上线面板 C2b2 / 受理对接人 / 上线逾期 / 提交修订 / 上线改期 / 详情体验 / commit 列、徽章计算（含周期任务夹具编排器）、统一视觉基线（不进批跑）
    'test-sys-release-panel-c2b2-playwright.js': Object.freeze({}),
    'test-sys-intake-liaison-playwright.js': Object.freeze({}),
    'test-sys-release-overdue-playwright.js': Object.freeze({}),
    'test-sys-submit-amend-playwright.js': Object.freeze({}),
    'test-sys-release-date-change-playwright.js': Object.freeze({}),
    'test-sys-detail-ux-playwright.js': Object.freeze({}),
    'test-sys-commit-cols-playwright.js': Object.freeze({}),
    'test-badge-computed-playwright.js': Object.freeze({}),
    'run-badge-computed-with-pf-fixture.js': Object.freeze({}),
    'test-unify-visual-playwright.js': Object.freeze({}),
    // S6b（1）：页面缓存串注入的实例级检查（只读，经 test-env 起隔离实例；同时是 FAMILY 的需服务成员，不进验收批跑，见 lib/test-acceptance-batch.json 的 excluded）
    'verify-html-fingerprint-e2e.js': Object.freeze({}),
    // #121 C1a2（1）：7 个模型写路由入共用写锁的 HTTP e2e（经 test-env 起隔离实例，读实例数据根里的探针日志；是 FAMILY 的普通成员——run-verify-family.js 的 buildFamilyMembers 登记、自起实例，不在 SERVICE_MEMBERS 里，验收批跑清单里记在 excluded）
    'verify-mc-c1a2-lock-http.js': Object.freeze({}),
    // #121 C1b1（1）：注册 / 批量注册入共用写锁的 HTTP e2e（经 test-env 起隔离实例，读实例数据根里的探针日志；同样是 FAMILY 的普通成员，自起实例，验收批跑清单里记在 excluded）
    'verify-mc-c1b1-register-http.js': Object.freeze({}),
    // #121 C1b2（1）：删除 / 恢复入共用写锁的 HTTP e2e + 进程内单元（经 test-env 起隔离实例，读实例数据根里的探针日志；同样是 FAMILY 的普通成员，自起实例，验收批跑清单里记在 excluded；本脚本不读源码，不进 SOURCE_READERS）
    'verify-mc-c1b2-delete-restore-http.js': Object.freeze({}),
    'verify-mc-version-packages.js': Object.freeze({}),
    'verify-mc-save-version-http.js': Object.freeze({}),
    'verify-mc-info-versions-http.js': Object.freeze({}),
    // #121 C3a-2：模型页只读接口 GET /api/models/:id/page-state 的 HTTP 验证（经 test-env 起隔离实例，--self-test 的矩阵自证用进程内临时库 + 只挂本路由的临时应用，入口同样先 ready()）
    'verify-mc-page-state-http.js': Object.freeze({}),
    // #121 C3a-3：新模型页（Model_Workbench.html，C3g 切换提交之前叫临时文件名）骨架的浏览器用例 + 判别力自证（--self-test：对照组 + 17 个脚本 / 样式源码变异；经 test-env 起隔离实例，整表清场造数，只登记为独占 / 自起实例成员）
    //   #121 C3b-2：同一个文件加了「完整 SQL」页签的 U22–U34，造数之后经真实接口 save-version 造两个版本包；--self-test 变成 32 个变异（其中 15 个改 model-page-sql.js；codex 98 修订批后为 43 个，确认轮修订后为 48 个）。同批新增的纯 node 守卫 verify-model-page-sql.js 不用 test-env、没有 Tier-1 命中，落「其余」类不登记
    //   #121 C3b-3：同一个文件加了「字段口径」页签与双向定位的 U35–U43（版本包接口只经 patchModel / withPkg 替身或真实的 save-version 造出的包，没有新增造数）；--self-test 变成 84 个变异（新增 36 个，改 model-page-fields.js / model-page-sql.js / model-page.css）。同批新增的纯 node 守卫 verify-model-page-fields.js 同样不用 test-env、没有 Tier-1 命中，落「其余」类不登记。codex 99A / 99B 修订批（2026-11-20）另加 U51–U55（同名字段、最终输出投影、口径文字、点击路径陈旧核对、定位意图），并改了 U36 / U37 / U38 / U41 / U42；仍只经 patchModel / withPkg / servePkg 替身造包，没有新增造数；「已定位」提示用自建的浏览器上下文装受控时钟（不碰共享上下文）；--self-test 现为 204 个变异（本批新增 37 个）
    //   #121 C3b-5：同一个文件的收尾修订（页面收窄为「平台生成的语句」才判 DROP TABLE / 才支持按字段定位，另有 U41 / U47 / U50 / U38 的补强与 MP_ONLY / MP_MUT 的参数核对）；仍只经 patchModel / withPkg / servePkg 替身造包，没有新增造数；--self-test 现为 272 个变异（起点 258 个，本批退役 2 个、新增 16 个（含预筛修订批的 sql-manual-warn-class、sql-legend-manual-off、css-hl-no-bg）；退役的是 sql-locate-no-quoted、css-hl-needs-ref，sql-miss-files-off 改名并换锚点为 sql-miss-manual-off）。同批两个 node 守卫（verify-model-page-sql.js / verify-model-page-fields.js）已不带 --self-test
    //   #121 C3c-1：同一个文件加了「来源关联」页签的 U56–U59（基数判定的纯函数例子、来源与关联卡、上下游与实现与一致性、取数的懒加载 / 在途复用 / 过期回包 / 403 / 401 / 重试），并改写 U14 里「来源关联」的断言、给 U21 加两个新依赖的 404；仍只经 patchModel / listPatch / relPatch / withPkg / servePkg 替身改回包，没有新增造数，没有新增临时文件；--self-test 现为 387 个变异（起点 272 个，本批退役 0 个、新增 115 个：顺带的 css-manual-fg-warn 1 个，来源关联页签及其依赖脚本 114 个，含 DIM 右表物理主键列照生成器推导的 6 个、预筛修订的关联方式 / 主键 fail-closed / 自定义 FROM 与 APPLY / 未参与关联等 18 个、DIM 的 FDL 脚本分层与没有主表的占位 FROM 等 8 个；另有 drop-dep-check 的登记断言增加 2 个、sql-manual-warn-class 的断言全名随 LOW-A 改字）；断言由 480 变 549（退役 2、新增 71）。codex 102 修订批（起点 a77414c8）：--self-test 现为 411 个变异（387 个里退役 2 个、新增 26 个：合并 src-apply-with-customfrom / src-apply-nomain 为 src-apply-ignores-stmt，新增 2 个对生成器 DDL 主键约束的变异 gen-dim-ddl-pk-comment / gen-dwd-ddl-pk-comment，其余 24 个对应页面承诺收窄、失败快速结束、渲染期抛错清缓存、列表校验、套件补强）；断言现为 565（549 个里 13 条因期望修订而改名重写、新增 16 条；本批没有新增造数、没有新增临时文件）。codex 102 确认轮（起点 22934298）：--self-test 现为 418 个变异（411 个里退役 5 个、新增 12 个：退役 src-comment-nested / src-case-fold-ok / src-case-unknown-off / src-alias-case / src-no-block-comment，被集合级硬门取代；新增 src-block-comment-skipped、src-ok-short-old、src-name-clash-off、src-alias-clash-off、src-dict-rebuild-unguarded、src-fdl-empty-dict-skipped、src-same-id-old-gen-write、src-retry-reuses-inflight、src-task-write-unguarded、src-whenidle-agg-only、src-late-list-write、src-shape-not-per-request）；断言现为 570（565 个里 11 条因口径修订而改名重写、新增 16 个名字，其中 5 条全新：N_U56_CASE_ALIAS、N_U57_DIM_DICT_EMPTY、N_U57_DICT_FAULT、N_U59_RETRY_REPLACE、N_U59_FAST_SHAPE）；自检总时限 120 分钟。codex 102R2A（起点 12fe78ae）：--self-test 现为 421 个变异（418 个里退役 0 个、新增 3 个：src-cols-clash-off、src-pk-internal-clash、src-right-name-case-off；src-name-clash-off 与 src-fdl-left-not-forced 改了锚点）；断言现为 573（570 − 1 + 4：N_U56_CASE 改名重写，另有 3 条全新 N_U56_CASE_COLS / N_U56_CASE_PK / N_U56_NAME_CASE）；用例撞 180 秒上限时错误里附「卡在：」最近一步（页面打开阶段 / 最后一条断言），断言与变异数不变
    //   #121 C3c-3：同一个文件加了 U69–U73（共享模块 model-history.js 的两条回归、登记实现没有版本包时的实现对象展示与取数生命周期、版本包脚本下载、ADS 摘要），夹具 prepareDb 另直接写库造模型 240（挂五个实现对象）与 ADS 模型 241；没有新增临时文件、没有新增 HTTP 造数；--self-test 现为 618 个变异（起点 538 个，本批退役 0 个、新增 80 个；既有的 sql-miss-lost-in-empty、his-inline-fill 因源码改动换了锚点）；断言现为 676（起点 633 − 1 + 44）
    //   #121 C3c-3 codex 104 修订批（起点 f8ed4b7b）：夹具另造 ADS 模型 242（只填粒度）与 243（只填主键）；仍没有新增临时文件、没有新增 HTTP 造数；--self-test 现为 627 个变异（618 个里退役 3 个：impl-stage1-no-stale / impl-stage2-no-stale（请求层核对 current() 之后与请求后的核对互为双层，单独去掉任一层不再可观察）、sql-dl-without-copy（下载不再依赖复制，由 sql-dl-needs-copy 取代）；新增 12 个）；断言现为 685（676 − 6 + 15）
    'test-model-page-playwright.js': Object.freeze({}),
    'test-c6-auth-landing-playwright.js': Object.freeze({}),
    'verify-c7-retired-http.js': Object.freeze({}),
    'test-c7-task-retirement-playwright.js': Object.freeze({}),
    'verify-mc-acceptance-http.js': Object.freeze({}),
    'verify-mc-publish-http.js': Object.freeze({}),
    'verify-mc-access-guard.js': Object.freeze({}),
    'verify-mc-migration-tasks.js': Object.freeze({}),
    'verify-mc-migration-packages.js': Object.freeze({}),
    'verify-mc-migration-inventory.js': Object.freeze({}),
    'verify-mc-retire-migration.js': Object.freeze({}),
    'verify-mc-legacy-attachments-http.js': Object.freeze({}),
    'verify-mc-rollback-schema.js': Object.freeze({}),
    // #113 C1c：项目管理端到端冒烟
    'verify-sysbuild-e2e.js': Object.freeze({}),
    // #113 C2a：项目管理权限核心与项目端点（真实实例主跑 + 进程内变异自检）
    'verify-sysbuild-api.js': Object.freeze({}),
    // #113 C7：项目管理前端 Playwright（独立临时实例）。
    'verify-sysbuild-browser.js': Object.freeze({}),
    // #113 C9：部署前私有演练；普通模式进FAMILY，变异留阶段边界。
    'verify-sysbuild-predeploy.js': Object.freeze({}),
    // 故障记录 T1：后端接口测试（自起临时实例，钉钉走替身）。
    'verify-incident-api.js': Object.freeze({}),
    // 故障记录 T2：页面冒烟（Playwright，自起临时实例；登记方式照 test-quick-log-playwright.js，进验收批跑清单 test-acceptance-batch.json）。
    'test-incident-playwright.js': Object.freeze({}),
    // #252 线上异常 R1a：数据层验证（三张新表约束正反对照 + 旧库迁移 + 就绪核对反例）。先 await testEnv.ready()（隔离实例哨兵），被测库全是 mkdtemp 临时目录里的 sqlite 文件，不起服务、不连 3000。FAMILY 自动纳入（verify-sys-*）。
    'verify-sys-online-fault-schema.js': Object.freeze({}),
    // #252 线上异常 R2a：R2 流程验证（重建段提取 + 暂缓期冻结花名册，R2b–R2e 往里追加用例组）。先 await testEnv.ready()（隔离实例哨兵），被测库是 mkdtemp 临时目录里的 sqlite 文件，HTTP 只监听回环安全端口段，不连 3000、不碰业务库。FAMILY 自动纳入（verify-sys-*）。
    'verify-sys-online-fault-flow.js': Object.freeze({}),
});

/** 已迁移脚本里「豁免必须调用 ready()」的（显式列出，附理由；理由本身由分析器核对：这类脚本不得有任何网络 / 库 / 进程 I/O）。原在 verify-test-env-suite.js，S4a 搬来 */
const EXEMPT_NO_READY = Object.freeze({
    'verify-dingtalk-file-helper.js': '进程内替换 global.fetch 测 helper 的请求构造与响应解析，不联网、不开库、不起服务',
});

/** 豁免：部署维护 / 演示 / 探针类，不是测试（不扫内容）。值 = 登记理由（必填，非空白） */
const EXEMPT = Object.freeze({
    '_seed-collab-external-source.js': '本地一次性造数 / 配置 / 查询工具',
    '_set-sys-single-commit-group.js': '本地一次性造数 / 配置 / 查询工具',
    'backfill-notify-read-time-format.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'backfill-sys-datetime-seconds.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'backfill-sys-deadlock-reopen-round.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'backfill-sys-derive-root-seq.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'backfill-sys-dev-assignee-round.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'create_amount_metrics.js': '运维脚本，直连生产 192.168.1.100:3000，不是测试',
    'demo-seed-release-unify.js': '用于演示或观察环境，不是测试；用夹具的已 fail-closed（FX_NOT_READY），需要时另行重做',
    'fix-misclassified-superseded.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'fix-sql-validated-at-timezone.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'import-it-discovery-preview.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'import-legacy-archive.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'list-real-names.js': '本地一次性造数 / 配置 / 查询工具',
    'make-dc-ui-fixtures.js': '用于演示或观察环境，不是测试；用夹具的已 fail-closed（FX_NOT_READY），需要时另行重做',
    'migrate-commit-component-swap.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'migrate-correction-datafix-backfill-v2.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'migrate-correction-datafix-backfill.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'migrate-issue-lite-datadev-backfill.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'migrate-issue-lite-prod-reset.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'migrate-model-config-rev.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'migrate-retire-task-pool.js': '停服独占迁移工具，显式--db/只读脚本根/新报告路径；按旧迁移同构登记维护脚本，不是服务测试；本轮仅私有copy执行',
    'inspect-mc-retirement-backup.js': '停服演练前的离线盘点工具，只接收约定工作根内的 source，核对普通独立文件的输入指纹，SQLite 只读打开额外私有副本；不上服务。',
    'migrate-model-table-comment.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'migrate-release-executors.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'migrate-sys-issues-drop-config-release-check.js': '对真实库或源码的一次性维护 / 迁移脚本，故意作用于真实环境',
    'probe-assign-mode-history.js': '只读排查探针，作用于真实本地库 / 生产库：部署后 scp 到生产跑 assign_mode 合法性与索引巡检，查询全是 SELECT，但用默认（读写 + 库文件不存在即新建）模式打开库，库不存在时会新建空文件，不进测试体系（S4e-4 由同名 verify- 脚本改名而来，EXEMPT 禁止 verify- 前缀）',
    'probe-contact-response.js': '只读排查探针，作用于真实本地库',
    'probe-dingtalk-chat-add-user.js': '钉钉接口探针，故意用真实凭证调真实钉钉',
    'probe-dingtalk-chat-create.js': '钉钉接口探针，故意用真实凭证调真实钉钉',
    'probe-dingtalk-ding-send.js': '钉钉接口探针，故意用真实凭证调真实钉钉',
    'probe-dingtalk-disband.js': '钉钉接口探针，故意用真实凭证调真实钉钉',
    'probe-dingtalk-todo-create.js': '钉钉接口探针，故意用真实凭证调真实钉钉',
    'probe-dingtalk-todo-permission.js': '钉钉接口探针，故意用真实凭证调真实钉钉',
    'probe-dingtalk-unionid.js': '钉钉接口探针，故意用真实凭证调真实钉钉',
    'probe-dispatch-batch-pattern.js': '只读排查探针，作用于真实本地库',
    'probe-getuserid-by-mobile.js': '钉钉接口探针，故意用真实凭证调真实钉钉（读本地库取凭证，反查 userid）',
    'probe-my-pending-platform-admin.js': '用于演示或观察环境，不是测试；用夹具的已 fail-closed（FX_NOT_READY），需要时另行重做',
    'probe-notify-read-diagnosis.js': '只读诊断探针：默认纯库内 SELECT；--live 追加钉钉 readStatus 外呼（只读 API，不发消息不写库），作用于真实本地库',
    'probe-release-schedule-badge.js': '用于演示或观察环境，不是测试；用夹具的已 fail-closed（FX_NOT_READY），需要时另行重做',
    'probe-result-attachment-owner-consistency.js': '只读排查探针，作用于真实本地库 / 生产库：每月初跑一次的监控脚本（OPEN_READONLY，未解释项时退出码 1），也可 scp 到生产跑，不进测试体系（S4e-4 由同名 verify- 脚本改名而来，EXEMPT 禁止 verify- 前缀）',
    'probe-result-data-active-uniqueness.js': '只读排查探针，作用于真实本地库',
    'probe-s1-paste-thumb.js': '用于演示或观察环境，不是测试；用夹具的已 fail-closed（FX_NOT_READY），需要时另行重做',
    'probe-sys-deadline-normalize.js': '只读排查探针，作用于真实本地库',
    'seed-issue-lite-demo.js': '用于演示或观察环境，不是测试；用夹具的已 fail-closed（FX_NOT_READY），需要时另行重做',
    'sys-multidev-c0-reset.js': '多开发者演示环境重置工具，故意改本地库',
});

/** 测试基础设施本身，或隔离机制自己的测试（不扫内容）。值 = 登记理由（必填，非空白） */
const INFRA = Object.freeze({
    '_test-fixture.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    '_test-it-asset-ledger-server-wrapper.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'run-test-batch.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'run-verify-family.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-instance-config-keys.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-instance-external.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-instance-mode.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-instance-startup.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-lines-merge.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-lines-new-remove-suite.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-lines-new-remove.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-lines-run-suite.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-lines-run.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-lines-state.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-test-batch-suite.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-test-batch.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-test-env-suite.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-test-env.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-test-instance-suite.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
    'verify-test-instance.js': '测试基础设施本身，或隔离机制自己的测试，内容里故意出现真实库路径 / 3000 / .env 用于负向用例',
});

/**
 * 只读 server.js 源码做静态断言、不启动服务的脚本（附加属性：可与 MIGRATED / 基线 / 其他并存，不能与 EXEMPT / INFRA 并存）。值 = 登记理由（必填，非空白）。
 * 效果：这类文件里**sink 外**的 server.js 字符串字面量不算 T3 / R3；sink（spawn / spawnSync / fork / exec / execSync / execFile / execFileSync 的实参）与 require / require.resolve / import() 实参里的起主服务字符串照旧判 T3 / R3。
 * 硬门（修复批 2）：登记了的文件必须至少有一处 sink 外的 server.js 字面量，否则判过期（STALE）；且不得 require('child_process') / import('child_process')（含 node: 前缀与解构）、不得有任何 sink 调用（成员调用 X.exec(…) 只在文件 require 了 child_process 时才算，正则的 re.exec(…) 不算），出现即判红 SPAWN。
 * 约定（修复批 3）：登记文件读 server.js 源码时用 path.join 拼路径；require.resolve 与 require / import() 一样算 sink 内（不豁免）。命令串（`node ./server.js …`）在 sink 实参里一律判 T3，登记也不豁免。
 * 初始名单由 S4a 的工具从扫描集合生成，生成条件就是上面这几条（有 sink 外字面量、没有 sink 内字面量、不 require child_process、没有 sink 调用）。
 */
const SOURCE_READERS = Object.freeze({
    'verify-mc-publish-http.js': '只读server.js文本抽取真实验收上线能力函数，测试在私有SQLite与test-env HTTP实例运行，不直接启动主服务。',
    'verify-mc-acceptance-http.js': '只读server.js源码，抽取真实验收处理器和能力函数，在私有SQLite与数仓替身中执行；HTTP服务由test-env提供，不自起主服务。',
    'verify-mc-page-state-http.js': '只读server.js文本，按函数名切出真实的canEditModel / canOperateModel放进vm求值，作为矩阵自证的对照组；测试在私有SQLite与test-env HTTP实例运行，不直接启动主服务，文件没有require child_process。',
    'test-collab-bypass-e2e.js': '只读 server.js 源码做静态断言，不启动服务',
    'test-issue-c6d-notify-playwright.js': '只读 server.js 源码做静态断言，不启动服务',
    'test-issue-v1750-c4-chat-e2e.js': '只读 server.js 源码做静态断言，不启动服务',
    'test-model-catalog-baseline-playwright.js': 'checkBackendSearchFields 两处用 path.join(ROOT, \'server.js\') 读源码做「后端搜索字段」核对；不自起 server.js（隔离实例经 test-env 启动）；文件没有 require child_process',
    'verify-badge-alias.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-collab-attach-archive-static.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-collab-dingtalk-sendok.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-collab-expected-notify.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-collab-validation-status-coverage.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-correction-attach-archive-static.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-db-connections-writers.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-export-columns.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-html-asset-fingerprint.js': '读 server.js 里 public 静态挂载那一段的原文并在 vm 里执行（setHeaders 取原文而非照抄），再静态核对注入中间件挂载在它之前且只挂一次；被测中间件是进程内 express + 系统临时目录里的临时 publicDir，不启动 server.js，文件没有 require child_process；vm 执行 server.js 片段的先例 = verify-it-reconcile-r4-cases.js',
    'verify-html-fingerprint-browser.js': '读 server.js 里 public 静态挂载那一段的原文并在 vm 里执行（setHeaders 取原文而非照抄）；被测中间件是进程内 express（回环端口）+ 系统临时目录里的临时 publicDir / 仓库 public 的逐文件复制，浏览器由 Playwright 库内部启动 Chromium，不启动 server.js、不碰库；本文件不 require child_process；先例 = verify-html-asset-fingerprint.js（vm 读 static 段）与 test-model-catalog-baseline-playwright.js（Playwright 脚本已在 SOURCE_READERS）',
    'verify-issue-creator-edit.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-issue-lite-creator-edit.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-it-reconcile-r4-cases.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-mc-c1b1-register-http.js': '用例组 14 把 server.js / routes/model-center/lifecycle.js / routes/model-center/register.js 的源码读成文本（path.join 拼路径，CRLF 先换成 LF）逐处核对 COLLATE NOCASE 的落点与不改的几处原口径；服务由 test-env 起的隔离实例提供，不自起 server.js；文件没有 require child_process、无 sink 调用',
    'verify-mc-extended-properties-class-static.js': '只 readFileSync 读 server.js 原文与 routes/ utils/ 下的 .js 源码文本（path.join 拼路径，CRLF 先换成 LF），核对每处 sys.extended_properties 关联带 class = 1 且 server.js 里恰 8 处（#121 C5a / #241）；不 require child_process、无 sink 调用、不起服务、不开库；--self-test 全部在内存里对原文做改写',
    'verify-model-restore-api.js': '只读 server.js / routes/model-center/lifecycle.js / routes/model-center/write-lock-pending.js 源码做静态断言（恢复路由的中间件、删除 / 恢复路由不再自带写语句、待入锁名单不含这两个路由、NOCASE 落点）；恢复逻辑本体（routes/model-center/lifecycle.js）在进程内的 :memory: sqlite 上驱动，不启动服务、不碰任何落盘库',
    'verify-notify-read-endpoints.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-readonly-leader-exporter-block.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-record-quality-for-developer-submit.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-server-js-growth.js': '只 readFileSync 一次 server.js 原文（path.join 拼路径）做正则计数，核对端点数 / 建表数 / 绕过写法的计数等于写死的基线（#106 S13 / W6 止增长守卫）；不 require child_process、无 sink 调用、不起服务、不开库；--file 变异副本由调用方给路径，自证全部在内存里对原文做变异',
    'verify-sys-expiry-sweep-lifecycle.js': '只读 server.js 源码做静态断言，不启动服务',
    'verify-sys-liaison-test.js': '只读 server.js 源码做静态断言，不启动服务',
});

/**
 * 自带隔离机制的套件（S4b2b，锚点 §9b U7 = A）：不走 test-env，自己把源码复制到临时根、用空库建 schema、经副本里的 wrapper 起被测服务，或只对临时 sqlite 文件跑种子脚本。
 * 附加属性：可与 MIGRATED 并存（G2 既用 test-env 起隔离实例、又自带种子脚本黑盒用例）；不能与 EXEMPT / INFRA / SOURCE_READERS / 未迁移基线并存（红码 SELF_ISOLATED|CONFLICT）。值 = 登记理由（必填，非空白）。
 * 守卫对登记文件的硬规则（确定性规则，不做智能放行；全文见 verify-test-isolation-static.js 头注释）：
 *   · 只登记 SELF_ISOLATED 的文件按「其余」口径：Tier-1（T1–T5）全部零命中，T4 也必须为零（用了 test-env 就该登记 MIGRATED）；MIGRATED + SELF_ISOLATED 按 MIGRATED 口径（分析器 R1–R7 + Tier-1 补充命中）；
 *   · 起进程只许三种形态：起 node 且第一个脚本参数是 __filename（自调用）/ path.join(<非 __dirname>, 'scripts', '_test-it-asset-ledger-server-wrapper.js')（恰 3 个实参）/ path.join(__dirname, '_seed-*.js')（恰 2 个实参，文件名须在扫描集合里）；taskkill / powershell / git 放行；
 *     exec / execSync / fork 与其余形态一律红（SELF_ISOLATED|SPAWN_FORM）；child_process 只许 const { spawn, spawnSync, execFile, execFileSync } = require(…)（const + 语法简写）一种绑定，绑定出的名字只许作被调用，child_process 字符串字面量只许出现在这个声明里，不许用 worker_threads / cluster（SELF_ISOLATED|BINDING）；
 *   · 残余：wrapper 只保证库被重定向（IA_TEST_DB_PATH 必填 + 三层比对），不管 .env、uploads、外呼；F2 的第一个实参若解析到检出目录（如 ROOT），起的是检出目录的代码，守卫看不到——与非 SI 文件现状相同；
 *   · T3 只豁免「sink 外、require 类实参外、普通字符串字面量且值恰为 'server.js'」一种（读副本源码 / 变异规格用）；
 *   · 必须至少有一处被豁免的字面量、且 require 了 child_process，否则判过期（SELF_ISOLATED|STALE）。
 */
const SELF_ISOLATED = Object.freeze({
    'verify-collab-external-source.js': '隔离实例由 test-env 起；另在 os.tmpdir() 的独立 sqlite 文件上直接 spawn 种子脚本做黑盒用例（只经 path.join(__dirname, \'_seed-…\') 起 node，库路径与 --allow-db-override 成对，运行时断言挡住落到种子脚本默认库的组合）；读检出目录里的 server.js 源码做静态哨兵',
    'verify-model-config-rev-http.js': '把源码复制到临时根、空库由被测代码自建 schema、经副本里的 wrapper 起服务；服务进程带 net-guard 预加载拦非回环网络；也是 impl-objects / list-extras / relations 三个套件的共享助手',
    'verify-model-impl-objects.js': '借 verify-model-config-rev-http.js 的助手在临时根起源码副本服务（空库）；种子脚本只指向临时库（TARGET_DB 与 --allow-db-override 成对）；变异用例自调用本文件',
    'verify-model-impl-verify.js': '借 verify-model-config-rev-http.js 的助手把源码复制到临时根，被测实现对象模块在本进程内以工厂构造、挂在回环端口的 express 上；库是临时目录里的夹具 sqlite 文件（实现对象两表与唯一索引从副本 server.js 的建表 SQL 抠出，其余三张辅助表在测试里手写最小结构），读生产定义的 SQL Server 查询层全用桩；变异用例自调用本文件',
    'verify-model-list-extras.js': '借 verify-model-config-rev-http.js 的助手在临时根起源码副本服务（空库）；变异用例自调用本文件',
    'verify-model-relations.js': '借 verify-model-config-rev-http.js 的助手在临时根起源码副本服务（空库）；变异用例自调用本文件',
});

/**
 * 预留：合法地「提到」业务库路径字面量、但不以 sqlite 打开它的脚本（只读算业务库指纹证明「没被碰」、比对维护脚本默认路径常量、作为「禁止指向它」的防呆目标）。值 = 登记理由。
 * **修复批 2 起守卫硬门：本名单必须为空，非空即判红 DB_PATH_ASSERTERS|NOT_EMPTY。** 豁免的判据设计（含「打开」的判定）等第一批真实登记文件出现时与它们一起设计、送审，这里不预先放行。
 */
const DB_PATH_ASSERTERS = Object.freeze({
});

module.exports = { MIGRATED, EXEMPT_NO_READY, EXEMPT, INFRA, SOURCE_READERS, SELF_ISOLATED, DB_PATH_ASSERTERS };
