'use strict';
const assert = require('node:assert/strict');

const STAGES = '第七步首页与左栏顺序和阶段操作文案';
const CLOSEOUT_WORDING = '第七步抽屉遮罩与收尾页面用词';
const WORK_BACK_LINKS = '第七步意见与任务抽屉返回原页';
const ENV_BAR = '第七步固定测试环境入口栏';
const ADMIN_DIRECT = '平台管理员在阶段页直接完成阶段：填写后点确认，请求打到本阶段并收口';

// FB-2（前端修复批 2）新增场景与前端变异。mutation-check 的用例名静态扫描只认固定的几个场景文件，所以这些场景放在本文件里。
// 约定：签字类动作截住真实请求，核对请求体带了用户所看的版本标识（revision / event_id / object_version_id）。
// 按源码盲写（主会话放行浏览器前写成），选择器取自 sysbuild-*.js 当前源码；放行后需边跑边校。
const FB2_CONFIRM = 'FB2 抽屉确认默认折叠与签字请求体';
// FB-2f T12：原名「三种决定都要声明」与实际不符（循环只有异议与不认可，「确认认可」的勾选门槛由 stage8 的 decide() 测过，见 [decision-gate]），改名为实际覆盖范围
const FB2_PAGE = 'FB2 独立确认页异议与不认可都要声明并填原因';
const FB2_ROUTE = 'FB2 旧地址兜底到项目列表';
const FB2_DRAFT = 'FB2 草稿保存与发起绑定所见版本';
const FB2_REVIEW = 'FB2 任务复核绑定所见提交与按服务端标志的按钮';
const FB2_EFFECTIVE = 'FB2 已生效后又发起新版时并列显示';
const FB2_ARCHIVE = 'FB2 历史留痕归档上锁绑定所见事件与建档勾选';
const FB2_RAW = 'FB2 原始需求收悉与退回绑定所见版本';
const FB2_TASKENV = 'FB2 任务页固定测试环境带脱敏状态';
const FB2_NOTIFY_DRAFT = 'FB2 已有立项草稿时发送通知带最新依据';
const FB2_BASIS_SKIPPED = 'FB2 依据区展示即将发送的那一版';
const FB2_NOTIFY_409 = 'FB2 发送通知遇 409 后依据区一并刷新';
const FB2_NOTIFY_DRIFT = 'FB2 发送成功后立项状态变化则整段重绘';
const FB2_NOTIFY_NARROW = 'FB2 他人补传依据时复用路径发送通知不重绘';
const FB2_READ_DRIFT = 'FB2 查已读后立项状态变化则整段重绘并保留已读结果';
// FB-2f T21：原名写「发起失败」，实际被路由替身拒绝的是第一次「保存草稿」（PATCH 回 500），改名与实际一致
const FB2_QUICK_STALE = 'FB2 快捷弹窗新建草稿后首次保存失败再被他人改写则提示';
const FB2_CONFIRM_409 = 'FB2 抽屉原地确认遇 409 只在服务端给了原因时追加';
const FB2_BASIS_UNSENDABLE = 'FB2 依据与服务端口径对不上时置灰发送';
const STATE_CHANGED_SUFFIX = '立项状态已变化，请核对刷新后的页面再继续。'; // FB-2g G4：不预先断言「页面已刷新」
const FB2_QUICK_RETRY = 'FB2 快捷弹窗发起失败后同窗重试';
const FB2_WITHDRAWN = 'FB2 版本页已撤回版本的文案与进度';
const FB2_PLAN_EFFECTIVE = 'FB2 需求与计划卡及关口概览并列已生效与待确认';
const FB2_E2E_INIT ='FB2 端到端 新建立项依据到发送通知到领导确认';
const FB2_E2E_OVERALL = 'FB2 端到端 一键发起需求与计划双确认';
const FB2_TODO ='FB2 项目页待办被截掉时不说暂无待办';
const FB2E_REQ_BODY = 'FB2e 发送通知带页面所见的立项版本编号';
const FB2E_READS_DISAGREE = 'FB2e 渲染时依据区与名单读到的立项版本不一致则置灰发送';
const FB2E_CONFIRM_STATE = 'FB2e 确认人表态后他处查已读整段重绘';
const FB2E_INLINE_LOCK = 'FB2e 原地确认提交中锁定输入且409后保持不可提交';
const FB2E_CONFLICT_409 = 'FB2e 写请求遇409关表单重绘并提示服务端原因';
const FB2E_QUICK_GONE = 'FB2e 快捷弹窗绑定的草稿被撤回后不新建';
const FB2E_SELECT_LATEST = 'FB2e 选入最新立项依据用页面所见的修订';
const FB2E_REVIEW_REMIND = 'FB2e 复核提醒带页面所见的提交且遇409重绘';
const FB2E_REDRAW_FAIL = 'FB2e 重绘读取失败时成功提示补刷新失败后缀';
const FB2E_NOTIFY_RESULT = 'FB2e 通知一条都没发出与名单重读失败的提示';
const FB2E_SAVE_SUBMIT = 'FB2e 保存并发起按服务端标志置灰且与保存草稿互斥';
const FB2R_REPORT_IMPORT_NOTE = 'FB2r 周报带入后切换节点只提示不删正文';
const FB2E_WITHDRAW_409 = 'FB2e 版本页撤回遇409关弹窗重绘并提示服务端原因';
const FB2E_REISSUE_409 = 'FB2e 独立确认页改发遇409表单置为过期';
// FB-2f：签字 / 写入绑定「页面所见」的判别力补强——展示 → 经接口推进 → 点击 → 请求体仍带页面所见的标识、真实后端回 409
const FB2F_INLINE_STALE = 'FB2f 抽屉原地确认展开后改发再点提交仍带所见修订';
const FB2F_INLINE_OBJECT = 'FB2f 抽屉提交：处理器拦未勾声明与提出异议的请求体和结果';
const FB2F_RAW_STALE = 'FB2f 原始需求收悉与退回在他人传新版后仍带所见版本';
const FB2F_ARCHIVE_STALE = 'FB2f 归档上锁在登记被更正后仍带所见事件';
const FB2F_DRAFT_STALE = 'FB2f 草稿保存与发起在他人改写后仍带所见修订';
const FB2F_REVIEW_STALE = 'FB2f 任务复核在办理人补充提交后仍带所见提交';
const FB2F_READ_NO_DRIFT = 'FB2f 查已读后立项状态没变则只刷新名单不整段重绘';
const FB2F_LAZY_IDLE ='FB2f 抽屉确认块不点展开就不读任务详情也不记浏览';
const FB2F_TASK_ACTIONS ='FB2f 任务页直接完成与复核按钮的显隐只跟服务端动作标志';
const FB2F_PLAN_PARTIAL ='FB2f 一键设置关键节点计划中途失败的提示不重复句号并以刷新后的计划为准收尾';
const FB2F_OPINION_409 ='FB2f 意见与任务办理遇 409：关表单重绘并提示原因，初判的分类冲突留在表单里';
const FB2F_CUT_409 = 'FB2f 砍需求表态遇 409：本人表态与管理员代办都关表单重绘并提示原因';
// FB-2g 第一节（立项通知链，313 号）
const FB2G_SOURCE = 'FB2g 自动发起绑定页面所见的草稿来源并在依据区说明来源';
const FB2G_STATUS = 'FB2g 初始读取的版本编号相同而状态不同则置灰发送';
const FB2G_BUSY = 'FB2g 名单面板有操作在途时其余操作按钮不可点';
// FB-2g 第二节（其余七个前端文件，314 号）
const FB2G_CREATE_REV = 'FB2g 快捷弹窗建草稿后首次读取的修订与建草稿回包不同则停下不保存';
const FB2G_UPLOAD_KEY = 'FB2g 验收弹窗上传缓存按附件内容摘要与补充说明';
const FB2G_DIGEST = 'FB2g 需求与计划发起绑定预览所见的关键排期摘要';
const FB2G_TASK_RESULT = 'FB2g 直接标为完成绑定页面所见的复核轮次';
const FB2G_GOLIVE_409 = 'FB2g 上线与撤销上线遇409关表单且撤销带页面所见的上线事件';
const FB2G_SUBMIT_REVIEW_NULL = 'FB2g 首次提交复核也带复核事件编号';
const FB2G_REDRAW = 'FB2g 写后重绘三种收场写入结果与读取失败同时显示';
const FB2G_SUPERSEDED = 'FB2g 写后重绘期间又起了同地址重绘则旧提示不打';
const FB2G_QUICK_REPLACED = 'FB2g 快捷弹窗绑定的草稿被换成编号不同但正文与修订相同的新草稿则停下';
const FB2I_QUICK_OPEN_NO_REV = 'FB2i 验收弹窗打开时草稿没有修订则停在上传之前';
const FB2G_QUICK_ACCEPT_GONE ='FB2g 验收弹窗上传模式下绑定的草稿已失效则停在上传之前';
const FB2G_LOCK = 'FB2g 选入最新立项依据与组合发起占同一把忙锁并锁输入';
const FB2G_STALE_UPLOAD = 'FB2g 验收弹窗上传前草稿修订已变则停在上传之前';
const FB2G_ENTRY_409 = 'FB2g 登记作废遇409关表单并提示原因';
const FB2H_PM = 'FB2h 更换 PM 绑定打开表单时所见的现任 PM';
const FB2H_REISSUE_BUSY = 'FB2h 名单面板有发送在途时改发按钮不可点';
const FB2H_REISSUE_CHANGED = 'FB2h 确认人已变更行的改发按钮在途时不可点';
const FB2H_SOURCE_KIND ='FB2h 来源类别变化则整段重绘';
const FB2H_NODE_CLOSE ='FB2h 完成阶段绑定打开表单时所见的收口与重开事件';
const FB2Z_STAGE_EVENTS = 'FB2z-s4a 一并完成的阶段带页面所见的收口与重开事件（上线与结项）';
const FB2G_OTHER_MATERIALS ='FB2g 弹窗绑定的草稿里另有材料时提示一并送审';
const DECIDE_URL =/\/api\/sysbuild\/confirm-tasks\/\d+\/decide$/;
const TASK_GET_URL = /\/api\/sysbuild\/confirm-tasks\/\d+(\?|$)/;
const taskDetailUrl = (id) => new RegExp('/api/sysbuild/confirm-tasks/' + id + '(\\?|$)');

// FB-2o M1（333）/ FB-2q M1·M2（335）：提交处理「已结束」信号 = 提交按钮所在表单的忙锁（data-submitting）在「本次点击派发期间」曾进入 'true'，之后旧表单句柄上的标记明确写回 'false'（FB-2v LOW-2：不是「!== 'true'」，属性被移除不算完成）。
//   产品侧依据（读过再写，行号为本批所见）：
//   ① 弹窗表单（sysbuild-ui.js form()，快捷验收两例）：提交入口 :241 校验不过（:244 reportValidity、:248 缺必选）直接返回、不置标记；通过后 :253 置 'true'，
//      :257 `await submit(values, c)` 整个异步处理（含草稿身份检查、暂存附件、写草稿）都在 try 内，:259-261 finally 置 'false'——标记覆盖整个异步处理，成功路径上弹窗在 submit 内关闭（:299-304），表单脱离但 finally 仍把它写回 'false'；
//   ② 「保存并发起确认」（sysbuild-packages.js:652 A.command 里，首次保存冲突用例）：:654-655 提前返回不置标记；:666 置表单 'true'，:672-691 try/finally 覆盖保存 PATCH、提交 POST 与渲染，finally :688 置 'false'。
//   FB-2q M2：因为两处 finally（sysbuild-ui.js:259-261、sysbuild-packages.js:688）在表单卸载之后仍会把旧表单写回 'false'，完成信号只等「旧句柄上的标记明确写回 'false'（属性被移除不算）」，不再把「表单已脱离文档」当作完成（脱离文档时异步处理可能仍在继续）。
//   FB-2q M1：探针绑定的是同一个按钮句柄——armBusyProbe 取到按钮 ElementHandle、从它的 button.form / closest('form') 定位表单，并返回 { form, button, click }，调用点用 `await probe.click()` 点击（FB-2y 起，见下；
//   不再用定位器重新解析，页面重绘把按钮换掉时旧句柄会因「元素已脱离」而失败，不会点到新表单、再用旧表单的状态蒙混）。绑定时断言表单当前空闲（data-submitting !== 'true'）。
//   FB-2y（341 M3）：点击改为 probe.click()——在 page.evaluate 里同步调用按钮 click() 并立即读表单属性（取代 FB-2q 的「捕获阶段 click 监听 + setTimeout(0) 窗口」）；点击瞬间表单若已忙（info.atClick）等待时直接判失败（点击前的提交不算本次）。
//   ③ FB-2u M2（338）置忙时机已核（本批所见）：弹窗表单 sysbuild-ui.js:241 提交监听里，到 :253 置 'true' 之间没有 await；「保存并发起确认」走 sysbuild-ui.js:357-363 command 的点击回调（同步进入 work）、
//      sysbuild-packages.js:654-666 同样没有 await，所以两处置忙都发生在点击派发的同一个任务里——「只认本次点击派发期间的首次置忙」成立；完成条件为旧句柄上的标记明确写回 'false'（属性被移除不算）。
//   - 点击派发期间（click() 同步返回时）表单不是 'true'（点击没触发提交处理 / 提交由别的入口之后才触发 / 只在微任务或计时器里置忙）→ 报「点击派发期间表单没有置忙」；点击瞬间已忙报「点击时表单已忙」；不再等 8 秒后笼统报「忙锁从未进入」；
//   - 完成端读完整变化序列（含同一任务内 true→false 连续变化，记录的 oldValue 都在序列里）：置 'true' 之后、首次写 'false' 之前出现属性移除 → 报「忙锁没有明确写回 false」；
//   - 表单由提交按钮的 button.form / closest('form') 定位，并断言它包含用例要填的输入框（不再取弹窗里的第一个表单）。
async function armBusyProbe(page, submitButtonLocator, insideLocator, label) {
    const button = await submitButtonLocator.elementHandle({ timeout: 8000 });
    assert.ok(button, label + '：找不到提交按钮');
    const form = await button.evaluateHandle((b) => b.form || b.closest('form'));
    const insideHandle = await insideLocator.elementHandle({ timeout: 8000 });
    assert.ok(insideHandle, label + '：找不到要核对的输入框');
    const ok = await form.evaluate((f, el) => !!f && f.tagName === 'FORM' && f.contains(el), insideHandle);
    assert.ok(ok, label + '：提交按钮关联的表单不包含本用例填写的输入框（取到的不是提交所在表单）');
    const idle = await form.evaluate((f) => f.dataset.submitting !== 'true');
    assert.ok(idle, label + '：绑定探针时表单已处于忙锁（data-submitting="true"），无法区分是不是本次点击触发的');
    // FB-2y（341 M3）：探针不再靠「监听捕获阶段 click + setTimeout(0) 窗口」推定哪次置忙属于本次点击（那个窗口比同步派发宽：点击直接返回、随后微任务才置忙并复位，也会被记到本次头上）。
    //   改成两段：① 装 MutationObserver 记录表单 data-submitting 属性的完整变化序列（每条记录的「变化前的值」，序列 = 各记录的旧值 + 当前值）；
    //   ② probe.click() 在 page.evaluate 里同步调用按钮 click()，返回之前立即读表单该属性——产品置忙发生在点击派发的同一个任务里（依据 ③），所以此刻必须已是 'true'；
    //      微任务 / 计时器里才置忙的写法在这个时点读到的不是 'true'（evaluate 的调用栈还没退出，微任务不会插进来），报「点击派发期间表单没有置忙」。
    //   完成端（waitBusyDone）读序列：点击之后「置 'true' 之后、首次写 'false' 之前」不得出现属性移除（null）；移除之后另一操作再写 'false' 不算本次处理完成。
    await form.evaluate((f) => {
        const olds = []; // 每条记录的「变化前的值」
        const observer = new MutationObserver((records) => { for (const r of records) olds.push(r.oldValue); });
        observer.observe(f, { attributes: true, attributeFilter: ['data-submitting'], attributeOldValue: true });
        const flush = () => { for (const r of observer.takeRecords()) olds.push(r.oldValue); }; // 还没投递给回调的记录也算进来（takeRecords 取走后回调不会再收到它们）
        f.__sbrdSeq = {
            count: () => { flush(); return olds.length; },
            states: () => { flush(); return olds.concat([f.getAttribute('data-submitting')]); }, // states[i] = 第 i 条记录之前的值，最后一项 = 当前值
        };
    });
    const probe = { form, button, clicked: false, info: null };
    probe.click = async () => {
        // FB-2y-br2 L1：同步 b.click() 绕开了 Playwright 的可点击性检查（可见、可用、不被遮挡、稳定）。点击前先做一次 trial 点击（只做 actionability 检查，不派发事件），
        //   没过就按「点击没有到达提交按钮」失败，不让一个被遮挡 / 不可见的按钮被页内 click() 硬点通；经 boundedStep（FB-2y-br3 L-3：Playwright 自己的 action 超时 8000，与本文件其他 trial 点击对齐，外层期限 15000）。
        //   L-3：trial 之前先读一次 b.disabled——按钮本来就不可用时不进 trial（trial 会在这种情况下空等到超时，报的是「可点击性检查没过」而不是真实原因），直接走下面既有的 disabled 分支，由 waitBusyDone 报原「提交按钮不可用」。
        //   trial 失败文字附 Playwright 调用日志的最后一行（形如「element intercepts pointer events」），一眼看出是被遮挡 / 不可见 / 不稳定。
        const { boundedStep } = require('./sysbuild-browser-suite'); // 惰性加载：套件加载本文件，顶层 require 会成环
        // 竞态表现（FB-2y-br4 LOW-6）：先读到「可用」（false）、到 trial 点击之前按钮才变成不可用，会走 trial 分支并在 8 秒后报「点击前的可点击性检查没过」，
        //   调用日志里是 not enabled；这个窗口只有一次 evaluate 到 trial 之间的几毫秒，且只让本例红得更早、不会放过一次本该红的点击，接受。
        const alreadyDisabled = await button.evaluate((b) => !!b.disabled);
        if (!alreadyDisabled) {
            const trial = await boundedStep('忙锁探针：点击前可点击性检查', () => button.click({ trial: true, timeout: 8000 }), 15000);
            if (trial.state !== 'done') {
                let rawText;
                try { rawText = String((trial.raw && trial.raw.message) || (trial.error && trial.error.message)); } catch (_) { rawText = String(trial.error && trial.error.message); } // boundedStep 的 error 只保留首行；完整调用日志在原始拒绝值（raw）里，超时时没有 raw，用 error
                const logLines = rawText.replace(/\u001b\[[0-9;]*m/g, '').split('\n').map((s) => s.trim()).filter(Boolean); // 去掉终端颜色码
                const callLog = logLines.slice(1); // 首行是 Playwright 的超时说明，其后是 Call log
                const verdictLine = [...callLog].reverse().find((s) => /intercept|not visible|not stable|not enabled|not editable|receive|obscure|detached|outside/i.test(s)); // 优先取最后一条判定行（形如「<div> intercepts pointer events」）；末行常只是「waiting 500ms」
                const lastLog = verdictLine || callLog[callLog.length - 1] || '';
                throw new Error(label + '：点击没有到达提交按钮（点击前的可点击性检查没过：' + (logLines[0] || '') + (lastLog ? '；调用日志：' + lastLog.replace(/^-\s*/, '') : '') + '）');
            }
        }
        // FB-2z-br（344 M3）：①第一次读到 disabled 就保留这次「不可用」结果，不再点击（按钮在两次读取之间重新启用也不点——旧写法第二次 evaluate 重读 b.disabled，可能把一个本来读到不可用的按钮点出去）；
        //   ②trial 通过之后，在最终 evaluate 里同步复核按钮与原表单仍连接且关联（b.isConnected、f.isConnected、b.form / closest('form') 仍是原表单），任一不符不派发点击，报「已被替换 / 脱离」
        //   （trial 之后页面重绘把按钮或表单换掉时，页内 click() 对带直接点击监听器的旧按钮仍会派发事件，可能点到被遮挡或已脱离的控件）。
        //   FB-2z-br2（LOW-2）：③最终 evaluate 里同步再做一次「遮挡核对」——取按钮中心点的 document.elementFromPoint，命中的元素必须就是按钮或按钮的后代（b.contains(hit)），
        //   否则不点击、返回 occluded（trial 通过之后、最终点击之前出现的遮罩 / 弹层 / 别的控件盖住按钮，页内同步 click() 本来不会被拦）；④replaced / disabled / occluded 都在 probe.click() 里立即抛错（不再留到 waitBusyDone 才报）。
        probe.info = await button.evaluate((b, [f, skipClick]) => {
            const mark = f.__sbrdSeq.count(); // 点击之前的变化都不算本次
            const atClick = f.getAttribute('data-submitting');
            if (skipClick || b.disabled) return { disabled: true, mark, atClick, afterDispatch: atClick };
            if (!b.isConnected || !f.isConnected || (b.form || b.closest('form')) !== f) return { replaced: true, mark, atClick, afterDispatch: atClick };
            const rect = b.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            if (!hit || !b.contains(hit)) return { occluded: true, hit: hit ? hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '') + (typeof hit.className === 'string' && hit.className ? '.' + hit.className.trim().split(/\s+/).join('.') : '') : '（没有元素）', mark, atClick, afterDispatch: atClick };
            b.click(); // 同步派发（提交事件的同步部分也在这一句里跑完）
            return { disabled: false, mark, atClick, afterDispatch: f.getAttribute('data-submitting') }; // 派发一返回就读，微任务与计时器都还没跑
        }, [form, alreadyDisabled]);
        if (probe.info.replaced) throw new Error(label + '：点击没有到达提交按钮（可点击性检查通过之后，按钮或原表单已被替换 / 脱离文档，没有派发点击）');
        if (probe.info.disabled) throw new Error(label + '：点击没有到达提交按钮（提交按钮不可用，点击不会派发）');
        if (probe.info.occluded) throw new Error(label + '：点击没有到达提交按钮（最终点击前按钮中心被别的元素盖住：' + probe.info.hit + '，没有派发点击）');
        probe.clicked = true;
        return probe.info;
    };
    return probe;
}
async function waitBusyDone(page, probe, label) {
    const { form } = probe;
    if (!probe.clicked) throw new Error(label + '：点击没有到达提交按钮（探针没有收到本次点击：armBusyProbe 之后没有调用 probe.click()）');
    const info = probe.info;
    if (info.replaced) throw new Error(label + '：点击没有到达提交按钮（可点击性检查通过之后，按钮或原表单已被替换 / 脱离文档，没有派发点击）');
    if (info.disabled) throw new Error(label + '：点击没有到达提交按钮（提交按钮不可用，点击不会派发）');
    assert.notStrictEqual(info.atClick, 'true', label + '：点击时表单已忙（点击瞬间 data-submitting 已是 true），看到的忙锁不一定来自本次点击');
    assert.strictEqual(info.afterDispatch, 'true', label + '：点击派发期间表单没有置忙（点击同步返回时 data-submitting 是 ' + JSON.stringify(info.afterDispatch) + '，不是 "true"；本次点击没有同步触发提交处理，之后才出现的忙锁不算本次）');
    // 完成 = 旧表单句柄上的标记「明确写回 false」（产品 finally 写 'false'）；置 'true' 之后、首次 'false' 之前出现属性移除（null）不算完成，哪怕之后另一操作又写了 'false'。卸载后产品 finally 仍会写回，不把「已脱离文档」当完成
    let verdict = null;
    try {
        const handle = await page.waitForFunction(([f, mark]) => {
            const states = f.__sbrdSeq.states().slice(mark); // states[0] = 点击时的值，之后依次是点击之后每次写入的新值
            let busySeen = false;
            for (let i = 1; i < states.length; i += 1) {
                if (states[i] === 'true') busySeen = true;
                else if (busySeen && states[i] === null) return 'removed';
                else if (busySeen && states[i] === 'false') return 'done';
            }
            return null;
        }, [form, info.mark], { timeout: 8000 });
        verdict = await handle.jsonValue();
    } catch (e) { throw new Error(label + '：忙锁没有明确写回 false（8 秒内旧表单句柄上的 data-submitting 没有变成 "false"；属性被移除或一直为 true 都不算完成）：' + String(e && e.message).split('\n')[0]); }
    if (verdict !== 'done') throw new Error(label + '：忙锁没有明确写回 false（置 "true" 之后、首次写 "false" 之前属性已被移除；移除之后另一操作再写 "false" 不算本次处理完成）');
}

function fb2Cases(T) {
    const { people, api, project, assignParty, addMember, addBasis, submitInitiation, pageFor, visit, suffix, target, options, openStageCard, stageAttachment, env, sql } = T;
    // FB-2d：让知会行的「发送通知」在临时实例上真的成功。实例的外发走钉钉替身，收件人没有钉钉账号编号就判失败（页面会显示「收件人没有钉钉号」）；
    //   给收件人（需求方负责人，名单里的「仅知会」行）绑一个钉钉账号编号即可。提交立项时只自动发需求方领导的确认请求，知会行不会被自动发出，所以绑定没有时序问题。
    //   FB-2f T25：直写 users.dingtalk_user_id 之前先按人快照原值（同一个人只记第一次），每个用例结束时在 finally 里还原（文件末尾 restoreDing 包装；写法照 stage8 的 dingOrig / finally），
    //   这些账号是整套共用的夹具人物，不还原会让后面的用例带着前面绑的钉钉号运行。
    const dingOriginals = new Map();
    // FB-2g 第三节 Y6：逐个账号各自 try，某个还原失败不挡后面的账号继续还原；失败的账号留在 dingOriginals 里，错误收集后一并抛出
    //   预筛 L7：还原失败的账号记下是哪个用例留下的残留（dingResidueCase），之后的用例再遇到同一个残留时仍报最初的用例名，不把残留算到后面的用例头上
    const dingResidueCase = new Map();
    async function restoreDing(caseName) {
        const errors = [];
        for (const [id, original] of [...dingOriginals]) {
            try {
                await sql(env.dbPath, 'UPDATE users SET dingtalk_user_id = ? WHERE id = ?', [original, id]);
                dingOriginals.delete(id);
                dingResidueCase.delete(id);
            } catch (e) {
                if (!dingResidueCase.has(id)) dingResidueCase.set(id, caseName);
                errors.push('账号 ' + id + '（残留来自用例「' + dingResidueCase.get(id) + '」）：' + (e && e.message));
            }
        }
        if (errors.length) throw new Error('钉钉号还原失败（' + errors.length + ' 个）：' + errors.join('；'));
    }
    // FB-2g 第三节 X4：只绑钉钉号、不核立项名单（复核提醒的收件人不在立项名单里）；原值同样记进 dingOriginals，用例结束时由包装还原
    async function bindDingDirect(person) {
        if (!dingOriginals.has(person.id)) {
            const [row] = await sql(env.dbPath, 'SELECT dingtalk_user_id FROM users WHERE id = ?', [person.id]);
            assert.ok(row, '前置：能读到该账号的钉钉号原值');
            dingOriginals.set(person.id, row.dingtalk_user_id);
        }
        await sql(env.dbPath, 'UPDATE users SET dingtalk_user_id = ? WHERE id = ?', ['fb2-ding-' + person.id, person.id]);
    }
    // FB-2g 第三节 X7：挂起路由用例里的等待一律带上限（不让「请求没发出」把整套浏览器检查挂住）；定时器在等待结束时清掉
    const withTimeout = (promise, ms, what) => {
        let timer;
        return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(what + ' 未在 ' + ms + ' 毫秒内出现')), ms); })]).finally(() => clearTimeout(timer));
    };
    // FB-2h T9（319 M8）：请求、回包、点击放进同一个 Promise.all——监听先于点击登记、任何一个超时都立刻报错（不留悬空的 Promise），等待按「属于当前对象」的匹配函数过滤、带有限超时。
    //   matcher(url) 由调用方按对象编号写（例如 /\/tasks\/123\/result$/），默认只收 POST。返回 { request, response, body }（body 为请求体 JSON）。
    //   FB-2i B4（323 M4）：只等请求，拿到具体请求之后用 request.response() 取「这一次请求」的回包（不再按方法与地址另等一个回包，并发 / 重试时不会配错）；
    //   点击用 Promise.resolve().then(click) 接管同步异常；点击、请求、回包各自带超时（点击不会被超时取消，只是不再等它）。
    async function clickWithExchange(page, matcher, click, ms = 8000) {
        const wait = (what, promise) => withTimeout(promise, ms, what).catch((e) => { throw new Error(e.message.split('\n')[0]); });
        const requestWait = page.waitForRequest((r) => r.method() === 'POST' && matcher.test(r.url()), { timeout: ms });
        const [request] = await Promise.all([
            wait('请求', requestWait),
            wait('点击', Promise.resolve().then(() => click(ms))), // FB-2j M3（327）：点击回调接收 ms，调用方写 (ms) => locator.click({ timeout: ms })，点击自己也有上限（不再是等待放弃之后仍悬着 30 秒的 Playwright 默认超时）
        ]);
        const response = await wait('回包', request.response().then((res) => { if (!res) throw new Error('请求没有收到回包：' + request.url() + ' ' + (request.failure()?.errorText || '')); return res; }));
        return { request, response, body: request.postDataJSON() };
    }
    async function bindDingAfterAutoSend(pid, person) {
        if (!dingOriginals.has(person.id)) {
            const [row] = await sql(env.dbPath, 'SELECT dingtalk_user_id FROM users WHERE id = ?', [person.id]);
            assert.ok(row, '前置：能读到该账号的钉钉号原值');
            dingOriginals.set(person.id, row.dingtalk_user_id);
        }
        await sql(env.dbPath, 'UPDATE users SET dingtalk_user_id = ? WHERE id = ?', ['fb2-ding-' + person.id, person.id]);
        const state = await api(people.pm, 'GET', '/projects/' + pid + '/initiation/notifications');
        const row = state.recipients.find((r) => r.user_id === person.id);
        assert.ok(row && !row.needs_confirm && row.notify_status === 'not_sent' && row.can_send === true, '前置：该知会行还没发过、可发送：' + JSON.stringify(row && [row.needs_confirm, row.notify_status, row.can_send]));
    }
    // FB-2g 第二节夹具。overallReady：需求与计划确认「一键发起」的前置齐备（立项已生效、需求文档、全部节点有排期、双方负责人）——写法同 FB2_E2E_OVERALL。
    async function overallReady(label) {
        const pid = await project(label + '_' + suffix);
        await assignParty(pid, 'demand', label + '需求部门', people.owner, people.delegate);
        await assignParty(pid, 'dev', label + '开发方', people.admin);
        const ini = await submitInitiation(pid);
        const opened = await api(people.owner, 'GET', '/confirm-tasks/' + ini.task.task_id);
        await api(people.owner, 'POST', '/confirm-tasks/' + ini.task.task_id + '/decide', { revision_id: opened.revision.id, object_version_id: opened.task.object_version_id, decision: 'confirm', checkbox_text: opened.checkbox_texts.confirm });
        const required = await T.uploadPairMaterial(pid);
        const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
        for (const n of plan.nodes) await api(people.pm, 'POST', '/nodes/' + n.id + '/schedule', { kind: 'plan', planned_start: '2026-11-02', planned_end: '2026-11-30' }, 201);
        const overall = plan.nodes.find((n) => n.template_key === 'p_overall');
        return { pid, plan, overall, required };
    }
    // 批次验收包只有批次进入进行中才能提交：先把需求与计划确认走完（建需求与计划版本 → 发起 → 各确认人确认）。FB2G_QUICK_ACCEPT_GONE 与 acceptFixture({ active: true }) 共用。
    async function confirmScope(pid) {
        const scopeVid = (await api(people.pm, 'POST', '/packages/' + (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'overall' }, 201)).package.id + '/versions', {}, 201)).version.id;
        await T.preparePairVersion(pid, scopeVid, 'overall');
        await api(people.pm, 'POST', '/package-versions/' + scopeVid + '/submit', {});
        const scopeTasks = (await api(people.pm, 'GET', '/package-versions/' + scopeVid + '/confirm-tasks')).tasks;
        const projectView = await api(people.pm, 'GET', '/projects/' + pid);
        for (const task of scopeTasks) {
            const member = projectView.members.find((m) => m.id === task.current_revision.required_member_id);
            const person = Object.values(people).find((p) => p.id === member.user_id);
            assert.ok(person, '前置：确认人账号可识别');
            const seen = await api(person, 'GET', '/confirm-tasks/' + task.task_id);
            await api(person, 'POST', '/confirm-tasks/' + task.task_id + '/decide', { revision_id: seen.revision.id, object_version_id: seen.task.object_version_id, decision: 'confirm', checkbox_text: seen.checkbox_texts.confirm });
        }
    }
    // acceptFixture：批次验收快捷弹窗（「验收记录与确认」卡片抽屉里「一键发起验收确认」）；opts.draft = 先建好批次验收草稿（带一段正文）；opts.other = 草稿里另引用一项别的材料（立项依据版本）；
    //   opts.active = 批次已进入进行中（立项生效 + 需求与计划确认走完），发起验收确认才会成功（FB-2i B6：要从抓到的发起回包断言成功）
    async function acceptFixture(label, opts = {}) {
        let pid;
        if (opts.active) { pid = (await overallReady(label)).pid; await confirmScope(pid); }
        else pid = await project(label + '_' + suffix);
        const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
        const node = plan.nodes.find((n) => n.template_key === 'b_golive' && n.is_golive_milestone);
        const fx = { pid, plan, node, draft: null, other: null };
        if (opts.draft) {
            const pkg = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'batch_accept', batch_id: node.batch_id }, 201)).package.id;
            const vid = (await api(people.pm, 'POST', '/packages/' + pkg + '/versions', {}, 201)).version.id;
            const snapshot = { text: 'FB2g 已有草稿里的验收正文' };
            if (opts.other) {
                fx.other = await addBasis(pid);
                snapshot.material_version_ids = [fx.other.id];
            }
            await api(people.pm, 'PATCH', '/package-versions/' + vid, { snapshot_json: snapshot });
            fx.draft = { pkg, vid };
        }
        return fx;
    }
    async function openAcceptDialog(page, fx) {
        await visit(page, '#project=' + fx.pid + '&tab=plan&node=' + fx.node.id);
        const drawer = await openStageCard(page, '验收记录与确认');
        await drawer.getByRole('button', { name: '一键发起验收确认', exact: true }).click();
        const dialog = page.locator('#sbuiDialog');
        await dialog.getByRole('button', { name: '保存并发起验收确认', exact: true }).waitFor();
        return dialog;
    }
    const cases = [
        // F1 / F2 / F3（抽屉原地确认）+ Q7：打开抽屉不读任务详情；点「展开核对并确认」才读；提交请求体带所看的修订与对象版本
        [FB2_CONFIRM, async (page) => {
            const pid = await project('FB2抽屉确认_' + suffix);
            await assignParty(pid, 'demand', 'FB2需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const taskGets = [];
            page.on('request', (r) => { if (r.method() === 'GET' && TASK_GET_URL.test(r.url())) taskGets.push(r.url()); });
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const lazy = drawer.locator('.sbui-dtl-confirm-lazy');
            await lazy.waitFor();
            await page.waitForTimeout(400); // 给「自动展开」类回归留出触发时间
            await target('fb2-lazy-no-get', async () => {
                assert.strictEqual(taskGets.length, 0, '打开抽屉时不得 GET /confirm-tasks/:id（会写浏览凭据），实际 ' + taskGets.length + ' 次');
                await lazy.getByRole('button', { name: '展开核对并确认', exact: true }).waitFor();
            });
            // FB-2f T9：展开前注册详情回包监听，取回包里该决定的声明原文（不另用接口 GET：那会多写一条浏览记录）
            const detailResponse = page.waitForResponse((r) => r.request().method() === 'GET' && taskDetailUrl(ini.task.task_id).test(r.url()));
            detailResponse.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            await lazy.getByRole('button', { name: '展开核对并确认', exact: true }).click();
            const foot = drawer.locator('.sbui-dtl-confirm-foot');
            await foot.waitFor();
            const taskDetail = await (await detailResponse).json();
            await target('fb2-lazy-get-on-click', async () => assert.strictEqual(taskGets.length, 1, '点「展开核对并确认」后恰好读一次任务详情'));
            // F3：「提出异议」「不认可」也要先勾声明、并填原因，提交才可点
            const submit = foot.locator('button').first();
            const declaration = drawer.locator('.sbui-dtl-check');
            const reasonBox = drawer.locator('.sbui-dtl-reason-wrap textarea');
            await drawer.locator('.sbui-dtl-dtab', { hasText: '提出异议' }).click();
            await target('fb2-inline-declaration', async () => {
                assert.strictEqual(await declaration.isVisible(), true, '提出异议时也要显示声明勾选');
                assert.strictEqual(await submit.isDisabled(), true, '未勾声明、未填原因不可提交');
                await declaration.locator('input').check();
                assert.strictEqual(await submit.isDisabled(), true, '只勾声明不填原因仍不可提交');
                await reasonBox.fill('FB2 测试异议原因');
                assert.strictEqual(await submit.isDisabled(), false, '声明与原因都有后可提交');
            });
            // FB-2f T8：声明与原因两个条件缺一不可——只填原因没勾声明、只填空白勾了声明，都不可提交；「提出异议」「不认可」各走一遍（切换页签会清掉勾选）
            for (const label of ['提出异议', '不认可']) {
                await drawer.locator('.sbui-dtl-dtab', { hasText: label }).click();
                await declaration.locator('input').setChecked(false);
                await target('fb2f-inline-gate', async () => {
                    await reasonBox.fill('FB2f 只填了原因');
                    assert.strictEqual(await declaration.locator('input').isChecked(), false, label + '：前置：声明未勾');
                    assert.strictEqual(await submit.isDisabled(), true, label + '：只填原因、没勾声明不可提交');
                    await reasonBox.fill('   ');
                    await declaration.locator('input').check();
                    assert.strictEqual(await submit.isDisabled(), true, label + '：只填空白、勾了声明不可提交');
                    await reasonBox.fill('FB2f 原因与声明齐备');
                    assert.strictEqual(await submit.isDisabled(), false, label + '：原因与声明齐备后可提交');
                });
            }
            // 切回「确认认可」：切换会清掉勾选；重新勾选后提交，截住请求体
            await drawer.locator('.sbui-dtl-dtab', { hasText: '确认认可' }).click();
            await declaration.locator('input').check();
            // FB-2f T18：请求与回包监听都在点击之前注册，谓词带上当前任务编号
            const decideUrl = '/confirm-tasks/' + ini.task.task_id + '/decide';
            const decideRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(decideUrl));
            decideRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const decideResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(decideUrl));
            decideResponse.catch(() => {});
            await submit.click();
            const body = (await decideRequest).postDataJSON();
            await target('fb2-decide-body', async () => {
                assert.strictEqual(body.revision_id, ini.task.current_revision.id, '决定要带用户所看的修订编号');
                assert.strictEqual(body.object_version_id, ini.vid, '决定要带用户所看的对象版本编号');
                assert.strictEqual(body.decision, 'confirm');
                // FB-2f T9：声明原文与任务详情回包里该决定的声明逐字相等（不只是非空）；FB-2g 第三节 Y10：先断言详情回包里的声明是非空字符串，再逐字比较
                assert.ok(typeof taskDetail.checkbox_texts?.confirm === 'string' && taskDetail.checkbox_texts.confirm.trim().length > 0, '详情回包里「确认认可」的声明应是非空字符串，实际 ' + JSON.stringify(taskDetail.checkbox_texts?.confirm));
                assert.strictEqual(body.checkbox_text, taskDetail.checkbox_texts.confirm, '决定带的声明原文要与详情回包里「确认认可」的声明逐字相等');
            });
            assert.strictEqual((await decideResponse).status(), 200, '[fb2-decide-sent] 决定请求成功');
            assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + ini.vid)).version.status, 'effective', '[fb2-decide-sent] 原地确认真的发出并生效');
            // FB-2f T1a：提交处理器不得在点击时现读任务详情（现读会写一条新的浏览记录，再用重读到的修订提交，服务端照收）——整个用例期间详情只读过展开那一次
            await target('fb2-inline-no-reread-on-submit', async () => assert.strictEqual(taskGets.length, 1, '提交时不得重读任务详情，整个用例期间任务详情读取 ' + taskGets.length + ' 次'));
        }, 'owner'],
        // F3：独立确认页三种决定都要勾各自声明；异议 / 不认可另须填原因
        [FB2_PAGE, async (page) => {
            const pid = await project('FB2确认页声明_' + suffix);
            await assignParty(pid, 'demand', 'FB2需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            await visit(page, '?project=' + pid + '&rev=' + ini.task.current_revision.id);
            const submit = page.getByRole('button', { name: '提交本人的决定', exact: true });
            const checkbox = page.locator('.sbui-confirmation input[name="acknowledged"]');
            for (const decision of ['object', 'reject']) {
                await page.getByLabel(/^本人的决定/).selectOption(decision);
                await target('fb2-page-declaration', async () => {
                    assert.strictEqual(await checkbox.isVisible(), true, decision + '：也要显示声明勾选');
                    assert.strictEqual(await submit.isDisabled(), true, decision + '：未勾声明不可提交');
                    await checkbox.check();
                    assert.strictEqual(await submit.isDisabled(), true, decision + '：只勾声明不填原因仍不可提交');
                    await page.locator('.sbui-confirmation [name="reason"]').fill('FB2 原因 ' + decision);
                    assert.strictEqual(await submit.isDisabled(), false, decision + '：声明与原因齐备后可提交');
                });
                // FB-2f T8：声明与原因缺一不可——只填原因没勾声明、只填空白勾了声明，都不可提交
                await target('fb2f-page-gate', async () => {
                    await checkbox.uncheck();
                    await page.locator('.sbui-confirmation [name="reason"]').fill('FB2f 只填了原因');
                    assert.strictEqual(await submit.isDisabled(), true, decision + '：只填原因、没勾声明不可提交');
                    await page.locator('.sbui-confirmation [name="reason"]').fill('   ');
                    await checkbox.check();
                    assert.strictEqual(await submit.isDisabled(), true, decision + '：只填空白、勾了声明不可提交');
                });
                await page.locator('.sbui-confirmation [name="reason"]').fill('');
            }
        }, 'owner'],
        // F18：旧版 #/…/todo、#/…/help 地址兜底回项目列表。原症状地址：旧书签 #/projects/1/todo 打开后页面写「该页面尚未就绪」且停在原地址。
        [FB2_ROUTE, async (page) => {
            await visit(page, '#/projects/1/todo');
            await target('fb2-legacy-route', async () => {
                assert.strictEqual(await page.getByText('该页面尚未就绪', { exact: false }).count(), 0, '旧地址不得出现「该页面尚未就绪」');
                await page.getByRole('heading', { name: '我的项目', exact: true }).waitFor();
                // FB-2b LOW-14：地址断言放进同一个目标——兜底只显示列表而不替换地址，也要判红
                assert.ok(!new URL(page.url()).hash.includes('todo'), '地址应被替换成列表地址（原症状地址 #/projects/1/todo 不得留在地址栏）');
            });
            // FB-2f T19②：FB-2e 之后仍支持的四种旧地址逐个落到项目列表、地址被替换成列表地址
            await target('fb2f-legacy-routes-all', async () => {
                for (const legacy of ['#/projects/1/todo', '#/projects/1/help', '#todo=report_due', '#help=1']) {
                    await visit(page, legacy);
                    await page.getByRole('heading', { name: '我的项目', exact: true }).waitFor();
                    assert.strictEqual(await page.getByText('该页面尚未就绪', { exact: false }).count(), 0, legacy + '：不得出现「该页面尚未就绪」');
                    assert.strictEqual(new URL(page.url()).hash, '', legacy + '：地址应被替换成列表地址，实际 ' + new URL(page.url()).hash);
                }
            });
            // FB-2f T27（FB-2e F22 的反向条件）：含现行路由参数的地址不被兜底清掉——兜底判定若还原成「斜杠写法按整个地址正则扫」，这几条会被清成项目列表
            const pid = await project('FB2f旧地址反例_' + suffix);
            await target('fb2f-legacy-route-keeps-current', async () => {
                for (const current of ['#project=' + pid + '&name=todo', '#/x&rev=987654&name=help', '#/projects/1/todo&project=' + pid]) {
                    // 不用 visit：现行的修订地址（不存在的修订编号）加载失败时视图区为空、不可见；页面初始 aria-busy="true"，加载结束（含失败）后为 false，以此为完成信号。
                    //   先离开本页再进：只换 # 后面的部分不会重新加载文档，视图区还留着上一次的 aria-busy="false"，下面的等待会立刻命中、等不到本次渲染（FB-2f 预筛 MED-1）。
                    //   离开时去同源的 /api/version（不用 about:blank：套件注入的登录脚本在那里读不了 localStorage，会记成页面错误）。
                    await page.goto(env.baseUrl + '/api/version', { waitUntil: 'domcontentloaded' });
                    await page.goto(env.baseUrl + '/Sys_Build.html' + current, { waitUntil: 'domcontentloaded' });
                    await page.locator('#sbuiView[aria-busy="false"]').waitFor({ state: 'attached', timeout: 30000 });
                    assert.strictEqual(new URL(page.url()).hash, current, '含现行路由参数的地址不得被清掉：' + current + '，实际 ' + new URL(page.url()).hash);
                    assert.strictEqual(await page.getByText('该页面尚未就绪', { exact: false }).count(), 0, current + '：不得出现「该页面尚未就绪」');
                }
            });
        }],
        // 契约：草稿保存与发起都带用户所看那一版草稿的 revision
        [FB2_DRAFT, async (page) => {
            const pid = await project('FB2草稿版本标识_' + suffix);
            await assignParty(pid, 'demand', 'FB2需求部门', people.owner, people.delegate);
            const pkg = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'initiation' }, 201)).package.id;
            const vid = (await api(people.pm, 'POST', '/packages/' + pkg + '/versions', {}, 201)).version.id;
            const basis = await addBasis(pid);
            const rev0 = (await api(people.pm, 'GET', '/package-versions/' + vid)).version.revision;
            assert.ok(rev0, '草稿详情带 revision');
            await visit(page, '#project=' + pid + '&tab=packages&version=' + vid);
            await page.getByLabel(/^本版确认正文/).fill('FB2 草稿正文');
            await page.getByRole('group', { name: /^本版明确引用的材料版本/ }).getByRole('checkbox', { name: '立项依据 · v' + basis.version_no, exact: true }).check();
            const patchRequest = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith('/package-versions/' + vid));
            patchRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            await page.getByRole('button', { name: '保存本版草稿', exact: true }).click();
            const patch = await patchRequest;
            const saved = await (await patch.response()).json();
            await target('fb2-patch-revision', async () => {
                assert.strictEqual(patch.postDataJSON().expected_revision, rev0, '保存草稿要带打开时所见的 revision');
                assert.ok(saved.version && saved.version.revision && saved.version.revision !== rev0, '保存后回包给新的 revision');
            });
            const submitButton = page.getByRole('button', { name: '发起本版确认', exact: true });
            await submitButton.waitFor();
            const submitRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/package-versions/' + vid + '/submit'));
            submitRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            await submitButton.click();
            const submitted = (await submitRequest).postDataJSON();
            await target('fb2-submit-revision', async () => assert.strictEqual(submitted.expected_revision, saved.version.revision, '发起要带保存后重读到的 revision'));
        }],
        // 复核契约 + Q2 / Q3 按服务端标志：复核绑定所看的提交；办理人不见「直接标为完成」；自提交不可自批
        [FB2_REVIEW, async (page) => {
            const pid = await project('FB2任务复核_' + suffix);
            await addMember(pid, people.member);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const mk = async (title, assignee) => (await api(people.pm, 'POST', '/nodes/' + node.id + '/tasks', { title, assignee_user_id: assignee.id }, 201)).task;
            const memberTask = await mk('FB2他人提交任务', people.member);
            const ownTask = await mk('FB2自提交任务', people.pm);
            await api(people.member, 'POST', '/tasks/' + memberTask.id + '/submit-review', { text: 'FB2 已在测试环境核对', attachment_ids: [] });
            await api(people.pm, 'POST', '/tasks/' + ownTask.id + '/submit-review', { text: 'FB2 自己提交的说明', attachment_ids: [] });
            const submissionEvent = (await api(people.pm, 'GET', '/tasks/' + memberTask.id)).task.review.latest_submission.event_id;
            assert.ok(submissionEvent, '他人提交后任务带 latest_submission.event_id');
            const taskUrl = (task) => '#project=' + pid + '&tab=plan&node=' + node.id + '&work_task=' + task.id;
            // Q3：自己的提交自己不能复核（服务端 actions.review 为 false → 无复核按钮）
            await visit(page, taskUrl(ownTask));
            await page.getByRole('link', { name: '返回阶段', exact: true }).waitFor();
            await target('fb2-task-flags', async () => {
                assert.strictEqual(await page.getByRole('button', { name: '✓ 确认已到位（完成）', exact: true }).count(), 0, '自己提交的任务自己不能复核');
            });
            // Q2：办理人只能提交复核或取消，不见「直接标为完成」
            const holder = await pageFor(people.member, options.mutation);
            try {
                await visit(holder.page, taskUrl(memberTask));
                await holder.page.getByRole('link', { name: '返回阶段', exact: true }).waitFor();
                await target('fb2-task-flags', async () => {
                    assert.strictEqual(await holder.page.getByRole('button', { name: '直接标为完成', exact: true }).count(), 0, '办理人不能直接标为完成');
                    assert.strictEqual(await holder.page.getByRole('button', { name: '取消任务', exact: true }).count(), 1, '办理人可取消任务');
                });
            } finally { await holder.context.close(); }
            // 复核契约：他人提交的任务由 PM 复核，请求体带所看那次提交的 event_id
            await visit(page, taskUrl(memberTask));
            await page.getByRole('button', { name: '✓ 确认已到位（完成）', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            const reviewRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/tasks/' + memberTask.id + '/review'));
            reviewRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            await dialog.getByRole('button', { name: '确认到位并完成', exact: true }).click();
            const review = (await reviewRequest).postDataJSON();
            await target('fb2-review-binding', async () => {
                assert.strictEqual(review.expected_submission_event_id, submissionEvent, '复核要带所看那次提交的 event_id');
                assert.strictEqual(review.decision, 'approve');
            });
        }],
        // F4：已生效后又发起新版，卡片与抽屉并列「已生效 vN（当前依据）」与「vM 待确认」，不把未批准新版当作当前
        [FB2_EFFECTIVE, async (page) => {
            const pid = await project('FB2生效后新版_' + suffix);
            await assignParty(pid, 'demand', 'FB2需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            const opened = await api(people.owner, 'GET', '/confirm-tasks/' + ini.task.task_id);
            await api(people.owner, 'POST', '/confirm-tasks/' + ini.task.task_id + '/decide', {
                revision_id: opened.revision.id, object_version_id: opened.task.object_version_id, decision: 'confirm', checkbox_text: opened.checkbox_texts.confirm,
            });
            const pkgId = (await api(people.pm, 'GET', '/package-versions/' + ini.vid)).package.id;
            const v2 = (await api(people.pm, 'POST', '/packages/' + pkgId + '/versions', {}, 201)).version;
            await api(people.pm, 'PATCH', '/package-versions/' + v2.id, { snapshot_json: { text: 'FB2 二版立项正文', material_version_ids: [ini.basis.id] } });
            await api(people.pm, 'POST', '/package-versions/' + v2.id + '/submit', {});
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id);
            const card = page.locator('section.sbui-stage-card').filter({ has: page.getByRole('heading', { name: '立项依据与确认', exact: true }) }).first();
            await target('step6-card-effective-state', async () => {
                await card.locator('.sbui-current-basis').filter({ hasText: '已生效 v1（当前依据）' }).waitFor();
                await card.locator('.sbui-pending-notice').filter({ hasText: 'v2 待确认' }).waitFor();
                assert.strictEqual(await card.getByText('✓ 已完成', { exact: true }).count(), 0, '新版未批准前不显示「已完成」');
            });
            const drawer = await openStageCard(page, '立项依据与确认');
            await target('fb2-drawer-effective-note', async () => {
                await drawer.locator('.sbui-ver-compare .sbui-current-basis').filter({ hasText: '已生效 v1（当前依据）' }).waitFor();
                await drawer.locator('.sbui-ver-compare .sbui-pending-notice').filter({ hasText: 'v2' }).waitFor();
            });
        }],
        // Q4 + 契约：建登记的「历史留痕归档」勾选只在服务端 actions.create_archived 为真时出现；上锁请求带用户所看登记的 latest_event_id
        [FB2_ARCHIVE, async (page) => {
            const pid = await project('FB2归档上锁_' + suffix);
            await addMember(pid, people.member);
            const entry = (await api(people.pm, 'POST', '/projects/' + pid + '/entries', { type: 'issue', title: 'FB2 待上锁登记', body: '用于核对上锁绑定所见事件', source_party_id: null, no_written_evidence: true, no_evidence_reason: '现场沟通尚无书面原件' }, 201)).entry;
            const holder = await pageFor(people.member, options.mutation);
            try {
                // 非 PM 成员：能追加登记，但服务端不给 create_archived，对话框里不出现归档勾选
                await visit(holder.page, '#project=' + pid + '&tab=entries');
                await holder.page.getByRole('button', { name: '追加登记', exact: true }).click();
                const memberDialog = holder.page.locator('#sbuiDialog');
                await memberDialog.locator('[name="title"]').waitFor();
                await target('fb2-archive-checkbox-gate', async () => {
                    assert.strictEqual(await memberDialog.locator('[name="historical_archive"]').count(), 0, '非 PM 成员不能看到历史留痕归档勾选');
                });
            } finally { await holder.context.close(); }
            await visit(page, '#project=' + pid + '&tab=entries');
            await page.getByRole('button', { name: '追加登记', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="title"]').waitFor();
            await target('fb2-archive-checkbox-gate', async () => {
                assert.strictEqual(await dialog.locator('[name="historical_archive"]').count(), 1, 'PM 能看到历史留痕归档勾选');
            });
            // 上锁：请求体带读接口给的 latest_event_id
            const seen = (await api(people.pm, 'GET', '/entries/' + entry.id)).latest_event_id;
            assert.ok(seen, '登记详情带 latest_event_id');
            await visit(page, '#project=' + pid + '&tab=entries&entry=' + entry.id);
            await page.getByRole('button', { name: '设为历史留痕归档', exact: true }).click();
            const lockDialog = page.locator('#sbuiDialog');
            await lockDialog.locator('[name="checked"]').check();
            const lockRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/entries/' + entry.id + '/archive-lock'));
            lockRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            // FB-2f T18：上锁请求的回包监听在点击之前注册；等到回包并断言成功之后再读库
            const lockResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/entries/' + entry.id + '/archive-lock'));
            lockResponse.catch(() => {});
            await lockDialog.getByRole('button', { name: '确认锁定留痕', exact: true }).click();
            const lock = (await lockRequest).postDataJSON();
            await target('fb2-archive-lock-binding', async () => assert.strictEqual(lock.expected_event_id, seen, '上锁要带所看登记的最新事件编号'));
            assert.strictEqual((await lockResponse).status(), 200, '[fb2-archive-locked] 上锁请求成功');
            await page.getByText('历史留痕归档', { exact: false }).first().waitFor();
            assert.strictEqual((await api(people.pm, 'GET', '/entries/' + entry.id)).historical_archive, true, '[fb2-archive-locked] 上锁真的生效');
        }],
        // 契约：收悉 / 退回绑定用户所看的那一版原始需求（version_id）
        [FB2_RAW, async (page) => {
            const make = async (label) => {
                const pid = await project('FB2原始需求' + label + '_' + suffix);
                const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
                const overall = plan.nodes.find((n) => n.template_key === 'p_overall');
                const attachmentId = await stageAttachment(pid, 'fb2-raw-' + label + '.txt', 'FB2 原始需求附件 ' + label);
                const version = (await api(people.pm, 'POST', '/nodes/' + overall.id + '/materials/raw-requirements/versions', { body: 'FB2 原始诉求 ' + label, attachment_ids: [attachmentId] }, 201)).version;
                await visit(page, '#project=' + pid + '&tab=plan&node=' + overall.id + '&card=requirements-document');
                return { pid, overall, version, drawer: page.locator('.sbui-drawer') };
            };
            const ack = await make('收悉');
            const ackRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/materials/raw-requirements/ack'));
            ackRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            await ack.drawer.getByRole('button', { name: '✓ 已阅并接手整理', exact: true }).click();
            const ackBody = (await ackRequest).postDataJSON();
            await target('fb2-raw-ack-version', async () => assert.strictEqual(ackBody.version_id, ack.version.id, '收悉要带所看那一版原始需求的编号'));
            const back = await make('退回');
            await back.drawer.getByRole('button', { name: '有疑问 / 退回补充', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="reason"]').fill('请补充审批角色清单与历史数据迁移口径');
            const returnRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/materials/raw-requirements/return'));
            returnRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            await dialog.getByRole('button', { name: '确认退回补充', exact: true }).click();
            const returnBody = (await returnRequest).postDataJSON();
            await target('fb2-raw-return-version', async () => assert.strictEqual(returnBody.version_id, back.version.id, '退回要带所看那一版原始需求的编号'));
        }],
        // F23：任务页的固定测试环境条带「待脱敏 / 已脱敏 / 模拟数据」状态标签
        [FB2_TASKENV, async (page) => {
            const pid = await project('FB2任务页测试环境_' + suffix);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const dev = plan.nodes.find((n) => n.template_key === 'b_dev');
            await api(people.pm, 'PUT', '/projects/' + pid + '/test-env', { url: 'http://192.0.2.10:48081/fb2env_' + suffix, data_status: 'desensitized', account_guide: '联系开发方负责人领取账号', note: 'FB2' });
            const task = (await api(people.pm, 'POST', '/nodes/' + dev.id + '/tasks', { title: 'FB2 测试环境任务', assignee_user_id: people.pm.id }, 201)).task;
            await visit(page, '#project=' + pid + '&tab=plan&node=' + dev.id + '&work_task=' + task.id);
            await page.getByRole('link', { name: '返回阶段', exact: true }).waitFor();
            await target('fb2-task-env-badge', async () => {
                const strip = page.locator('.sbui-task-env-strip');
                await strip.getByText('固定测试环境：', { exact: false }).waitFor();
                await strip.getByText('数据已脱敏', { exact: true }).waitFor();
            });
        }],
        // FB-2b H-1：已有立项草稿时「发送通知」走自动建包路径，请求体必须带 basis_version_id（= 服务端 latest_basis_version_id），不能当成复用路径漏带
        [FB2_NOTIFY_DRAFT, async (page) => {
            const pid = await project('FB2草稿发送通知_' + suffix);
            await assignParty(pid, 'demand', 'FB2草稿通知需求部门', people.owner, people.delegate);
            const draft = await T.addInitiationDraft(pid);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const ownerRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '须本人上平台确认' }).first();
            await ownerRow.waitFor();
            const notifyRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/initiation/notify'));
            notifyRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const notifyResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/initiation/notify'));
            notifyResponse.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            await ownerRow.getByRole('button', { name: '发送通知', exact: true }).click();
            const body = (await notifyRequest).postDataJSON();
            await target('fb2-notify-draft-body', async () => assert.strictEqual(body.basis_version_id, draft.basis.id, '只有草稿时要带最新依据编号（写端点只把待确认 / 已生效当复用）'));
            const response = await notifyResponse;
            await target('fb2-notify-draft-sent', async () => {
                assert.strictEqual(response.status(), 200, '有草稿时发送通知应成功，实际 ' + response.status());
                assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + draft.vid)).version.status, 'pending', '发送通知同步发起草稿');
            });
        }],
        // FB-2b M-1：发送通知收到 409（页面所见已过期）后整段重绘抽屉：依据区也要刷新到最新依据，不只刷名单。409 是真实后端回的（FB-2g 第三节 Y12 起不再用路由替身：打开页面后另传新依据即真实触发）
        [FB2_NOTIFY_409, async (page) => {
            const pid = await project('FB2通知409_' + suffix);
            await assignParty(pid, 'demand', 'FB2通知409需求部门', people.owner, people.delegate);
            const basis1 = await T.addBasis(pid, 'FB2 409前的依据正文', 'fb2-409-v1.txt');
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const ownerRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '须本人上平台确认' }).first();
            await ownerRow.waitFor();
            await drawer.locator('.sbui-ug-prose').getByText('FB2 409前的依据正文', { exact: true }).waitFor();
            // 页面打开之后有人另传了新依据：页面所见已过期
            const basis2 = await T.addBasis(pid, 'FB2 409后的依据正文', 'fb2-409-v2.txt');
            assert.ok(basis2.id !== basis1.id, '第二次上传是另一版依据');
            // FB-2g 第三节 Y12：这里不再用路由替身造 409——页面打开之后又传了新依据，真实后端本来就回 409（initiation-notify.js 的「立项依据已更新」）；
            //   点击之前先登记响应监听，断言真实 409、提示含回包原因，并核对被拒的这一次没有建出内容包 / 版本（库里仍是空）
            const projectPackages = async () => (await sql(env.dbPath, 'SELECT COUNT(*) AS n FROM sysbuild_packages WHERE project_id = ?', [pid]))[0].n;
            assert.strictEqual(await projectPackages(), 0, '前置：还没有内容包');
            // FB-2f T6：点击之前注册请求监听，记下每一次发送通知的请求体；首次请求体带的必须是页面所见（基线打开页面时）的依据编号，不是点击时才读到的最新依据
            const notifyBodies = [];
            page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/initiation/notify')) notifyBodies.push(r.postDataJSON()); });
            const firstReply = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/initiation/notify'), { timeout: 8000 });
            firstReply.catch(() => {});
            await ownerRow.getByRole('button', { name: '发送通知', exact: true }).click();
            const staleReply = await firstReply;
            const staleReason = (await staleReply.json()).message;
            // FB-2g 第三节 预筛 M2：首次请求体带的是页面所见（打开页面时）的依据编号与「没有活动版本」的 null，不是点击时现读到的最新依据——独立标签，放在 409 断言之前
            await target('fb2-notify-409-first-body-basis', async () => {
                assert.ok(notifyBodies.length >= 1, '首次发送请求已被监听到');
                assert.strictEqual(notifyBodies[0].basis_version_id, basis1.id, '首次发送带页面所见的依据编号（打开页面时的那一版）' + basis1.id + '，实际 ' + JSON.stringify(notifyBodies[0]));
                assert.strictEqual(notifyBodies[0].expected_package_version_id, null, '页面所见没有活动版本，首次请求的 expected_package_version_id 为 null，实际 ' + JSON.stringify(notifyBodies[0]));
            });
            await target('fb2-notify-409-refresh', async () => {
                assert.strictEqual(staleReply.status(), 409, '页面打开之后依据换了版：真实后端 409，实际 ' + staleReply.status());
                assert.ok(staleReason, '前置：409 回包带原因');
                // FB-2h T13（320 H1）：按端点契约核错误码与原因（依据换版），不只看状态码与「有原因」
                assert.strictEqual((await staleReply.json()).code, 'SYSBUILD_STATE', '409 的错误码是 SYSBUILD_STATE');
                assert.ok(staleReason.includes('立项依据已更新'), '409 的原因是依据换版，实际 ' + staleReason);
                assert.strictEqual(await projectPackages(), 0, '被拒的发送没有建出内容包 / 版本');
                await page.locator('#sbuiNotice .sbui-notice.error').getByText(staleReason, { exact: false }).waitFor();
                await drawer.locator('.sbui-ug-prose').getByText('FB2 409后的依据正文', { exact: true }).waitFor();
                assert.strictEqual(await drawer.locator('.sbui-ug-prose').getByText('FB2 409前的依据正文', { exact: true }).count(), 0, '依据区已换成最新依据');
            });
            // FB-2c A-LOW-7：重绘后再点发送，请求体带的是新依据编号（不是页面旧所见的编号）
            // FB-2h T13（320 H1）：重试之前先比较该项目的发送意图条数（被拒的首次没有新增）；重试的请求 / 回包 / 点击放进同一个 Promise.all（T9），await 回包之后核成功与自动发起的结果
            const intentCount = async () => (await sql(env.dbPath, 'SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id = ?', [pid]))[0].n;
            const intentsBeforeRetry = await intentCount();
            const retry = await clickWithExchange(page, new RegExp('/projects/' + pid + '/initiation/notify$'), (ms) => drawer.locator('.sbui-init-notify-row').filter({ hasText: '须本人上平台确认' }).first().getByRole('button', { name: '发送通知', exact: true }).click({ timeout: ms }));
            const retryBody = retry.body;
            const retryResponse = retry.response;
            await target('fb2-notify-409-retry-body', async () => assert.strictEqual(retryBody.basis_version_id, basis2.id, '409 重绘后再发送应带新依据编号，实际 ' + retryBody.basis_version_id));
            await target('fb2h-notify-409-retry-succeeds', async () => {
                assert.strictEqual(intentsBeforeRetry, 0, '被拒的首次发送没有新增发送意图（重试之前该项目的发送意图条数仍为 0），实际 ' + intentsBeforeRetry);
                assert.strictEqual(retryResponse.status(), 200, '重试成功，实际 ' + retryResponse.status());
                const pkgs = await api(people.pm, 'GET', '/projects/' + pid + '/packages');
                const initiation = pkgs.packages.find((p) => p.type === 'initiation');
                assert.ok(initiation && initiation.versions.length === 1 && initiation.versions[0].status === 'pending', '自动发起后立项版本是待确认，实际 ' + JSON.stringify(initiation && initiation.versions.map((v) => v.status)));
                // FB-2i B1（323 H1）：重试回包之后再读该项目的发送意图。端点契约（routes/sysbuild/initiation-notify.js:531、:566-577）：带 user_id 的逐人发送，自动提交带 skipAutoIntent 不建确认请求意图，
                //   只在本人行为「须本人确认」且还没有意图时，手写一条该确认人的 confirm_request 意图（引用最新确认修订）——所以这一次重试恰好新增 1 条，收件人是需求方领导本人，引用的修订属于刚发起的立项版本；
                //   同一（用途、引用、收件人）不得出现第二条。
                const intents = await sql(env.dbPath, "SELECT i.purpose, i.ref_type, i.ref_id, i.recipient_user_id, t.object_version_id FROM sysbuild_send_intents i LEFT JOIN sysbuild_confirm_task_revisions r ON i.ref_type = 'confirm_revision' AND r.id = i.ref_id LEFT JOIN sysbuild_confirm_tasks t ON t.id = r.task_id WHERE i.project_id = ? ORDER BY i.id", [pid]);
                // 预筛 L1：唯一性对该项目的全部意图按（用途、引用、收件人）分组、每组恰 1 条，放在条数断言之前（先分清「重复」与「多发」）
                const groups = new Map();
                for (const i of intents) { const key = [i.purpose, i.ref_type, i.ref_id, i.recipient_user_id].join('|'); groups.set(key, (groups.get(key) || 0) + 1); }
                assert.deepStrictEqual(Array.from(groups.values()).filter((n) => n !== 1), [], '按（用途、引用、收件人）分组，每组恰 1 条，实际 ' + JSON.stringify(intents));
                assert.strictEqual(intents.length, intentsBeforeRetry + 1, '一次逐人发送恰好新增 1 条发送意图，实际 ' + JSON.stringify(intents));
                const only = intents[0];
                assert.strictEqual(only.purpose, 'confirm_request', '新增的是确认请求意图，实际 ' + JSON.stringify(only));
                assert.strictEqual(only.recipient_user_id, people.owner.id, '收件人是需求方领导本人，实际 ' + JSON.stringify(only));
                assert.strictEqual(only.object_version_id, initiation.versions[0].id, '意图引用的修订属于刚发起的立项版本，实际 ' + JSON.stringify(only));
            });
            // FB-2f T6：首次请求体——页面所见依据（basis1）与 FB-2e 新增的 expected_package_version_id（自动建包路径没有活动版本 = 明确的 null）。
            //   首次请求体的内容断言已前移到 [fb2-notify-409-first-body-basis]（预筛 M2）；这里只留请求数。
            await target('fb2-notify-409-first-body', async () => {
                assert.strictEqual(notifyBodies.length, 2, '首次与重试各一个发送请求，实际 ' + notifyBodies.length);
            });
        }],
        // FB-2c A-M1 / FB-2d LOW-1：真实路径下的发送后漂移。PM 打开抽屉时版本是「待确认」，之后需求方领导确认通过、版本变为「已生效」（真实接口），
        //   PM 再点知会行的「发送通知」（真实 POST，复用路径、回包 submitted 为假）：重读到的状态与渲染时不同（待确认 → 已生效），要整段重绘，
        //   并且本次发送的结果（已发送）不丢——提示里同时有成功文案与「状态已变化」后缀，样式仍是成功样式。
        //   （旧版本用路由替身在「无活动版本」时回 submitted:false，真实自动建包路径恒回 submitted:true，那种形态现实不存在。）
        [FB2_NOTIFY_DRIFT, async (page) => {
            const pid = await project('FB2发送后状态漂移_' + suffix);
            await assignParty(pid, 'demand', 'FB2状态漂移需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            await bindDingAfterAutoSend(pid, people.delegate);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const noticeRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '仅知会' }).first();
            await noticeRow.waitFor();
            await drawer.locator('.sbui-ug-tag').getByText('已冻结待确认', { exact: true }).waitFor();
            // 页面所见是「待确认」时，领导确认通过：版本变为已生效（页面还没刷新）
            const opened = await api(people.owner, 'GET', '/confirm-tasks/' + ini.task.task_id);
            await api(people.owner, 'POST', '/confirm-tasks/' + ini.task.task_id + '/decide', {
                revision_id: opened.revision.id, object_version_id: opened.task.object_version_id, decision: 'confirm', checkbox_text: opened.checkbox_texts.confirm,
            });
            assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + ini.vid)).version.status, 'effective', '前置：领导确认后版本已生效');
            await noticeRow.getByRole('button', { name: '发送通知', exact: true }).click();
            await target('fb2-notify-state-drift', async () => {
                const notice = page.locator('#sbuiNotice .sbui-notice:not(.error)').filter({ hasText: '发送立项知会通知。' }).filter({ hasText: STATE_CHANGED_SUFFIX });
                await notice.waitFor();
                assert.ok((await notice.innerText()).startsWith('已向「'), '提示以本次发送结果开头：' + await notice.innerText());
                await drawer.locator('.sbui-ug-tag').getByText('已确认冻结', { exact: true }).waitFor();
            });
        }],
        // FB-2d MED-1：复用路径下页面展示与发送绑定的是冻结依据，他人补传一版依据只改 latest_basis_version_id，页面所见与所发都没过期，不应整段重绘：
        //   只出成功文案、没有后缀；依据区那一块 DOM 还是原来的（给它打标记，重绘会丢标记），仍显示冻结的那版正文。
        [FB2_NOTIFY_NARROW, async (page) => {
            const pid = await project('FB2他人补传依据_' + suffix);
            await assignParty(pid, 'demand', 'FB2补传依据需求部门', people.owner, people.delegate);
            const frozenText = 'FB2 冻结版立项正文_' + suffix;
            await submitInitiation(pid, frozenText);
            await bindDingAfterAutoSend(pid, people.delegate);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const noticeRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '仅知会' }).first();
            await noticeRow.waitFor();
            await drawer.locator('.sbui-ug-prose').getByText(frozenText, { exact: false }).waitFor();
            await drawer.locator('.sbui-dtl-section').first().evaluate((el) => { el.dataset.fb2Kept = '1'; });
            await T.addBasis(pid, 'FB2 他人补传的新依据正文', 'fb2-narrow-v2.txt');
            await noticeRow.getByRole('button', { name: '发送通知', exact: true }).click();
            await target('fb2-notify-key-narrow', async () => {
                const success = page.locator('#sbuiNotice .sbui-notice').filter({ hasText: '发送立项知会通知。' });
                await success.waitFor();
                const text = await success.innerText();
                assert.ok(!text.includes(STATE_CHANGED_SUFFIX), '只补传了依据、冻结依据没变，不应提示状态已变化：' + text);
                assert.strictEqual(await page.locator('#sbuiNotice .sbui-notice.error').count(), 0, '成功样式');
                assert.strictEqual(await drawer.locator('.sbui-dtl-section[data-fb2-kept="1"]').count(), 1, '依据区没有被整段重绘');
                // FB-2f T26：原先这里还有两条正文断言（依据区仍显示冻结版正文 / 不显示他人补传的新依据正文）已删除——整段重绘之后重读到的仍是同一份冻结依据，
                //   这两条在重绘后同样成立，没有判别力；真正起作用的是上面「提示里没有状态变化后缀」与「DOM 标记仍在」两条。前置的冻结正文可见性在发送前已核（第 519 行附近）。
            });
            // FB-2g 第三节 Y8：两条正文断言恢复，放在单独的标签里（与上面的「没有重绘」标签分开，各自判红）：依据区仍显示冻结版正文、不显示他人补传的新依据正文。
            //   光看发送之后的页面没有判别力（没重绘时 DOM 没动），所以再整页重载一次：重新渲染出的依据区必须仍按冻结快照显示——显示逻辑改成「取最新一版依据」就在这一步露出来。
            await target('fb2-notify-narrow-text', async () => {
                const basisSection = () => drawer.locator('.sbui-dtl-section').first();
                const newText = 'FB2 他人补传的新依据正文';
                await basisSection().getByText(frozenText, { exact: false }).first().waitFor({ timeout: 8000 });
                // 按可见文本比（innerText）：折叠着的「立项依据历史版本」里本来就有他人补传的那一版，不算依据区显示
                const shownText = async () => basisSection().innerText();
                assert.ok(!(await shownText()).includes(newText), '发送之后依据区不显示他人补传的新依据正文：' + await shownText());
                await page.reload({ waitUntil: 'domcontentloaded' });
                await noticeRow.waitFor({ timeout: 15000 });
                await basisSection().getByText(frozenText, { exact: false }).first().waitFor({ timeout: 8000 });
                assert.ok(!(await shownText()).includes(newText), '重新渲染之后依据区仍按冻结快照显示，不出现他人补传的新依据正文：' + await shownText());
            });
        }],
        // FB-2d LOW-1 / MED-1：查已读后漂移。查已读本身不改立项状态，所以这里用路由替身把重读到的 notifications 回包里的 package_version.status 改成 effective 来造漂移
        //   （真实触发需要「查已读期间别人确认了立项」，时序不可控）；通知本身经真实接口发出。断言：提示保留本次已读结果（不是只剩后缀）并带后缀，抽屉已重绘。
        [FB2_READ_DRIFT, async (page) => {
            const pid = await project('FB2查已读后漂移_' + suffix);
            await assignParty(pid, 'demand', 'FB2查已读漂移需求部门', people.owner, people.delegate);
            await submitInitiation(pid);
            await bindDingAfterAutoSend(pid, people.delegate);
            const state = await api(people.pm, 'GET', '/projects/' + pid + '/initiation/notifications');
            const target1 = state.recipients.find((r) => !r.needs_confirm && r.can_send);
            assert.ok(target1, '前置：名单里有可发送的知会行');
            await api(people.pm, 'POST', '/projects/' + pid + '/initiation/notify', { user_id: target1.user_id, basis_version_id: state.frozen_basis_version_id });
            let drift = false;
            await page.route('**/initiation/notifications*', async (route) => {
                const response = await route.fetch();
                const json = await response.json();
                if (drift && json.package_version) json.package_version.status = 'effective';
                await route.fulfill({ response, json });
            });
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const noticeRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '仅知会' }).first();
            await noticeRow.waitFor();
            const queryButton = noticeRow.getByRole('button', { name: '查询已读', exact: true });
            await queryButton.waitFor();
            assert.strictEqual(await queryButton.isDisabled(), false, '前置：已发送的知会行可查已读');
            await drawer.locator('.sbui-dtl-section').first().evaluate((el) => { el.dataset.fb2Kept = '1'; });
            drift = true;
            await queryButton.click();
            await target('fb2-notify-read-drift', async () => {
                const notice = page.locator('#sbuiNotice .sbui-notice').filter({ hasText: STATE_CHANGED_SUFFIX });
                await notice.waitFor();
                const text = await notice.innerText();
                assert.ok(/^「[^」]+」\S/.test(text), '提示以本次查已读的结果开头（「某某」…），不是只剩后缀：' + text);
                // FB-2f T15：开头的名字是被查的那位收件人，且不是「尚未成功发送」那句（发送是成功的，不是兜底分支）
                assert.ok(text.startsWith('「' + target1.name + '」'), '提示开头是被查收件人的显示名「' + target1.name + '」：' + text);
                assert.ok(!text.includes('尚未成功发送'), '本次通知已成功发送，提示不得落到「尚未成功发送」：' + text);
                // 重绘之后该行的发送 / 已读标记：隔离实例的钉钉替身查不出「已读」，这里只能核到「已发送 · 待查已读」（来自重绘后的服务端名单），没法断言绿色的「✓ 已读」徽章
                const rowText = await drawer.locator('.sbui-init-notify-row').filter({ hasText: '仅知会' }).first().innerText();
                assert.ok(rowText.includes('已发送 · 待查已读'), '重绘之后该行仍显示已发送状态：' + rowText);
                assert.strictEqual(await drawer.locator('.sbui-dtl-section[data-fb2-kept="1"]').count(), 0, '依据区已整段重绘');
            });
            await page.unroute('**/initiation/notifications*');
        }],
        // FB-2f T15：查已读不漂移——不挂替身，立项状态没变：只刷新名单，提示不带「立项状态已变化」后缀，原区块标记仍在（证明没有整段重绘）
        [FB2F_READ_NO_DRIFT, async (page) => {
            const pid = await project('FB2f查已读不漂移_' + suffix);
            await assignParty(pid, 'demand', 'FB2f查已读不漂移需求部门', people.owner, people.delegate);
            await submitInitiation(pid);
            await bindDingAfterAutoSend(pid, people.delegate);
            const state = await api(people.pm, 'GET', '/projects/' + pid + '/initiation/notifications');
            const target1 = state.recipients.find((r) => !r.needs_confirm && r.can_send);
            assert.ok(target1, '前置：名单里有可发送的知会行');
            await api(people.pm, 'POST', '/projects/' + pid + '/initiation/notify', { user_id: target1.user_id, basis_version_id: state.frozen_basis_version_id });
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const noticeRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '仅知会' }).first();
            await noticeRow.waitFor();
            const queryButton = noticeRow.getByRole('button', { name: '查询已读', exact: true });
            await queryButton.waitFor();
            await drawer.locator('.sbui-dtl-section').first().evaluate((el) => { el.dataset.fb2Kept = '1'; });
            // FB-2g 第三节 Y2：隔离实例的钉钉替身查不出「已读」，用路由替身让点击之后的名单重读把目标收件人读成已读（只改被查那一行的两个字段，立项状态不动），
            //   断言重读到的名单真的进了页面：行上显示「✓ 已读」、依据区标记仍在（没有整段重绘）。
            let rereadStub = false;
            await page.route('**/initiation/notifications*', async (route) => {
                if (!rereadStub) return route.continue();
                const response = await route.fetch();
                const json = await response.json();
                const row = (json.recipients || []).find((r) => r.user_id === target1.user_id);
                if (row) { row.read_status = 'read'; row.read_at = '2026-12-01 10:00:00'; }
                await route.fulfill({ response, json });
            });
            try {
                const readResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/initiation/read-status'));
                readResponse.catch(() => {});
                rereadStub = true;
                await queryButton.click();
                await readResponse;
                await target('fb2f-read-roster-applied', async () => {
                    await noticeRow.getByText('✓ 已读', { exact: false }).first().waitFor({ timeout: 8000 });
                    assert.strictEqual(await drawer.locator('.sbui-dtl-section[data-fb2-kept="1"]').count(), 1, '重读到的已读状态进了名单，依据区仍没有被整段重绘');
                });
            } finally {
                await page.unroute('**/initiation/notifications*');
            }
            await target('fb2f-read-no-drift', async () => {
                const notice = page.locator('#sbuiNotice .sbui-notice').filter({ hasText: '「' + target1.name + '」' });
                await notice.waitFor();
                const text = await notice.innerText();
                assert.ok(!text.includes(STATE_CHANGED_SUFFIX), '立项状态没变，提示不带「立项状态已变化」后缀：' + text);
                assert.strictEqual(await drawer.locator('.sbui-dtl-section[data-fb2-kept="1"]').count(), 1, '依据区没有被整段重绘（只刷新名单）');
                assert.strictEqual(await noticeRow.getByRole('button', { name: '查询已读', exact: true }).count(), 1, '名单行仍在');
            });
        }],
        // FB-2c A-LOW-1：依据区与服务端口径对不上时不展示成「将发送」，并置灰发送：服务端给的依据编号在本页材料版本里找不到 / 服务端没给出可发送的依据
        [FB2_BASIS_UNSENDABLE, async (page) => {
            const pid = await project('FB2依据不可发送_' + suffix);
            await assignParty(pid, 'demand', 'FB2依据不可发送需求部门', people.owner, people.delegate);
            await T.addBasis(pid, 'FB2 不可发送的依据正文', 'fb2-unsendable-v1.txt');
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const cardUrl = '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation';
            // FB-2f T15：替身只改依据编号；前置——服务端（未替换的真实回包）对这些「须本人上平台确认」的行本来是可发送的，所以下面看到的置灰只可能来自前端的依据核对
            const realState = await api(people.pm, 'GET', '/projects/' + pid + '/initiation/notifications');
            const realRows = realState.recipients.filter((r) => r.needs_confirm);
            assert.ok(realRows.length > 0 && realRows.every((r) => r.can_send === true), '前置：服务端口径下目标行可发送：' + JSON.stringify(realRows.map((r) => [r.user_id, r.can_send])));
            let stubbed = 999999999;
            await page.route('**/initiation/notifications*', async (route) => {
                const response = await route.fetch();
                const json = await response.json();
                json.latest_basis_version_id = stubbed;
                await route.fulfill({ response, json });
            });
            const drawer = page.locator('.sbui-drawer');
            const sendButton = () => drawer.locator('.sbui-init-notify-row').filter({ hasText: '须本人上平台确认' }).first().getByRole('button', { name: '发送通知', exact: true });
            await visit(page, cardUrl);
            await target('fb2-basis-unsendable-missing', async () => {
                await drawer.locator('.sbui-basis-unsendable').getByText('依据刚有变化，请刷新后核对再发送', { exact: true }).waitFor();
                await sendButton().waitFor();
                assert.strictEqual(await sendButton().isDisabled(), true, '服务端给的依据编号在本页找不到时发送通知置灰');
            });
            stubbed = null;
            await page.reload();
            // FB-2d LOW-4：真实数据里 latest_basis_version_id 为空当且仅当没有合格依据，服务端此时已把 can_send 置假（initiation-notify.js:324、:329），
            //   按钮由服务端标志置灰，不靠前端这一层。本断言用替身造出「latest 为空而 can_send 为真」的形态，核的是前端的提示文案与兜底置灰，
            //   不是置灰逻辑的主保护。
            await target('fb2-basis-unsendable-empty', async () => {
                await drawer.locator('.sbui-basis-unsendable').getByText('当前没有可发送的立项依据', { exact: false }).waitFor();
                await sendButton().waitFor();
                assert.strictEqual(await sendButton().isDisabled(), true, '服务端没给出可发送的依据时发送通知置灰');
            });
            await page.unroute('**/initiation/notifications*');
        }],
        // FB-2b 6：没有活动版本时，依据区展示服务端 latest_basis_version_id 那一版（即将发送的版），最新上传的不可用时另起一行说明（服务端口径由路由替身注入）
        [FB2_BASIS_SKIPPED, async (page) => {
            const pid = await project('FB2所见即所发_' + suffix);
            await assignParty(pid, 'demand', 'FB2所见即所发需求部门', people.owner, people.delegate);
            const v1 = await T.addBasis(pid, 'FB2 依据第一版正文', 'fb2-basis-v1.txt');
            const v2 = await T.addBasis(pid, 'FB2 依据第二版正文', 'fb2-basis-v2.txt');
            assert.ok(v2.version_no > v1.version_no, '第二次上传的依据是更新的一版');
            await page.route('**/initiation/notifications*', async (route) => {
                const response = await route.fetch();
                const json = await response.json();
                json.latest_basis_version_id = v1.id; // 服务端按「最新合格版」口径回第一版（第二版不合格）
                await route.fulfill({ response, json });
            });
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            await target('fb2-basis-skipped', async () => {
                await drawer.locator('.sbui-basis-skipped').getByText('最新上传的 v' + v2.version_no + ' 不可用，本次按 v' + v1.version_no + ' 发起', { exact: true }).waitFor();
                // 第一版正文会同时出现在依据区（.sbui-ug-prose）与历史折叠区，所以限定到依据区那一块再断言
                await drawer.locator('.sbui-ug-prose').getByText('FB2 依据第一版正文', { exact: true }).waitFor();
                assert.strictEqual(await drawer.locator('.sbui-ug-prose').getByText('FB2 依据第二版正文', { exact: true }).count(), 0, '依据区不展示第二版正文（它不可用，本次不会发送）');
                assert.strictEqual(await drawer.getByText('FB2 依据第二版正文', { exact: true }).count(), 1, '第二版正文只出现在历史版本折叠区');
            });
            // FB-2c A-LOW-7：点发送，请求体带的依据编号就是依据区展示的那一版（v1），不是最新上传的 v2。
            //   服务端真实口径下 v2 才是最新合格版，所以这次发送服务端可能拒绝；这里只核请求体，不核响应状态
            const sendRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/initiation/notify'));
            sendRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const sendResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/initiation/notify'));
            sendResponse.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            await drawer.locator('.sbui-init-notify-row').filter({ hasText: '须本人上平台确认' }).first().getByRole('button', { name: '发送通知', exact: true }).click();
            const sendBody = (await sendRequest).postDataJSON();
            await target('fb2-basis-skipped-send-body', async () => assert.strictEqual(sendBody.basis_version_id, v1.id, '发送带的是依据区展示的那一版，实际 ' + sendBody.basis_version_id));
            await sendResponse;
            await page.unroute('**/initiation/notifications*');
        }],
        // FB-2b M-2：同一快捷弹窗第一次发起写过草稿后失败（开发方负责人缺失），补齐后重试成功，不误报「草稿已被他人修改」
        [FB2_QUICK_RETRY, async (page) => {
            const pid = await project('FB2快捷弹窗重试_' + suffix);
            await assignParty(pid, 'demand', 'FB2重试需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            const opened = await api(people.owner, 'GET', '/confirm-tasks/' + ini.task.task_id);
            await api(people.owner, 'POST', '/confirm-tasks/' + ini.task.task_id + '/decide', { revision_id: opened.revision.id, object_version_id: opened.task.object_version_id, decision: 'confirm', checkbox_text: opened.checkbox_texts.confirm });
            const required = await T.uploadPairMaterial(pid);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            for (const n of plan.nodes) await api(people.pm, 'POST', '/nodes/' + n.id + '/schedule', { kind: 'plan', planned_start: '2026-11-02', planned_end: '2026-11-30' }, 201);
            const overall = plan.nodes.find((n) => n.template_key === 'p_overall');
            // 打开弹窗前已有一份草稿（所见 revision = r0）：旧写法重试时拿 r0 去比自己写入后的 r1，会误报「已被他人修改」
            const pkgId = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'overall' }, 201)).package.id;
            const draft = (await api(people.pm, 'POST', '/packages/' + pkgId + '/versions', {}, 201)).version;
            await visit(page, '#project=' + pid + '&tab=plan&node=' + overall.id + '&card=project-plan');
            await page.locator('.sbui-drawer').getByRole('button', { name: '一键发起需求与计划双确认', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="text"]').fill('FB2 重试正文：第一次发起会因缺开发方负责人失败');
            const draftRevisionBefore = (await api(people.pm, 'GET', '/package-versions/' + draft.id)).version.revision; // FB-2f T17：访问前（打开弹窗时）的草稿修订
            const firstSubmit = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/package-versions/' + draft.id + '/submit'));
            firstSubmit.catch(() => {});
            await dialog.getByRole('button', { name: '保存并发起双确认', exact: true }).click();
            const firstReply = await firstSubmit;
            const firstMessage = (await firstReply.json()).message;
            await dialog.locator('p.sbui-error:not(:empty)').first().waitFor();
            const afterFirst = (await api(people.pm, 'GET', '/package-versions/' + draft.id)).version;
            assert.strictEqual(afterFirst.status, 'draft', '第一次发起失败，草稿仍是草稿');
            // FB-2f T17：第一次点击之后——发起被服务端拒绝（4xx）、弹窗里显示的是服务端那句原因（缺开发方负责人）、草稿修订已推进（保存确实写入了）、正文是第一次填的内容；这是「第二次重试带着旧修订会误报」的前提
            await target('fb2f-quick-retry-first-failure', async () => {
                assert.ok(firstReply.status() >= 400 && firstReply.status() < 500, '第一次发起被服务端拒绝（4xx），实际 ' + firstReply.status());
                assert.ok(firstMessage && firstMessage.includes('开发方'), '服务端原因指向缺开发方负责人，实际 ' + firstMessage);
                const errorText = await dialog.locator('p.sbui-error:not(:empty)').first().innerText();
                assert.ok(errorText.includes(firstMessage.split('\n')[0]), '弹窗里显示服务端给的原因：' + errorText + ' / ' + firstMessage);
                assert.notStrictEqual(afterFirst.revision, draftRevisionBefore, '第一次点击的保存已推进草稿修订');
                const text = (await api(people.pm, 'GET', '/package-versions/' + draft.id)).snapshot_json.text;
                assert.strictEqual(text, 'FB2 重试正文：第一次发起会因缺开发方负责人失败', '草稿正文是第一次填的内容');
            });
            await assignParty(pid, 'dev', 'FB2重试开发方', people.admin);
            await dialog.getByRole('button', { name: '保存并发起双确认', exact: true }).click();
            await target('fb2-quick-retry', async () => {
                await dialog.waitFor({ state: 'hidden' });
                assert.strictEqual(await page.getByText('草稿已被他人修改', { exact: false }).count(), 0, '同一弹窗自己写入后重试，不得误报「草稿已被他人修改」');
                const final = (await api(people.pm, 'GET', '/package-versions/' + draft.id));
                assert.strictEqual(final.version.status, 'pending', '补齐开发方负责人后重试发起成功');
                assert.ok(final.snapshot_json.material_version_ids.includes(required.id), '快照锁定了所选需求文档版本');
            });
        }],
        // FB-2d LOW-2：快捷弹窗首次建草稿（本窗口新建）后，保存草稿失败（PATCH 回 500，路由替身），期间另一个有权账号经接口改了这份草稿；
        //   同窗重试时必须提示「草稿已被他人修改」，不覆盖对方的改动。靠「本窗口新建草稿时也记下重读到的 revision」才有基准（packages.js draftExpectation.check 的 createdNow 分支）。
        [FB2_QUICK_STALE, async (page) => {
            const pid = await project('FB2快捷弹窗新建草稿被改_' + suffix);
            await assignParty(pid, 'demand', 'FB2新建草稿需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            const opened = await api(people.owner, 'GET', '/confirm-tasks/' + ini.task.task_id);
            await api(people.owner, 'POST', '/confirm-tasks/' + ini.task.task_id + '/decide', { revision_id: opened.revision.id, object_version_id: opened.task.object_version_id, decision: 'confirm', checkbox_text: opened.checkbox_texts.confirm });
            await T.uploadPairMaterial(pid);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            for (const n of plan.nodes) await api(people.pm, 'POST', '/nodes/' + n.id + '/schedule', { kind: 'plan', planned_start: '2026-11-02', planned_end: '2026-11-30' }, 201);
            const overall = plan.nodes.find((n) => n.template_key === 'p_overall');
            let patches = 0;
            await page.route(/\/api\/sysbuild\/package-versions\/\d+$/, async (route) => {
                if (route.request().method() !== 'PATCH') return route.continue();
                patches += 1;
                if (patches > 1) return route.continue();
                return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_INTERNAL', message: 'FB2 模拟保存草稿失败' }) });
            });
            await visit(page, '#project=' + pid + '&tab=plan&node=' + overall.id + '&card=project-plan');
            await page.locator('.sbui-drawer').getByRole('button', { name: '一键发起需求与计划双确认', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="text"]').fill('FB2 本窗口新建草稿的正文');
            await dialog.getByRole('button', { name: '保存并发起双确认', exact: true }).click();
            await dialog.locator('p.sbui-error:not(:empty)').filter({ hasText: 'FB2 模拟保存草稿失败' }).first().waitFor();
            assert.strictEqual(patches, 1, '前置：第一次保存草稿被替身拒绝');
            const pkgs = await api(people.pm, 'GET', '/projects/' + pid + '/packages');
            const draft = pkgs.packages.find((p) => p.type === 'overall').versions.find((v) => v.status === 'draft');
            assert.ok(draft, '前置：本窗口新建的草稿还在');
            const current = await api(people.pm, 'GET', '/package-versions/' + draft.id);
            await api(people.superAdmin, 'PATCH', '/package-versions/' + draft.id, { snapshot_json: { ...current.snapshot_json, text: 'FB2 他人改写的草稿正文' } });
            await dialog.getByRole('button', { name: '保存并发起双确认', exact: true }).click();
            await target('fb2-quick-created-draft-stale', async () => {
                await page.locator('#sbuiNotice .sbui-notice.error').getByText('草稿已被他人修改，请刷新后重试', { exact: true }).waitFor();
                assert.strictEqual(patches, 1, '提示出现时不应再发第二次保存（不覆盖他人的改动）');
                assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + draft.id)).snapshot_json.text, 'FB2 他人改写的草稿正文', '他人的改动没有被覆盖');
            });
            await page.unroute(/\/api\/sysbuild\/package-versions\/\d+$/);
        }],
        // FB-2d LOW-3：抽屉原地确认遇 409：固定句之后只在服务端确实给了原因（message / error）时追加；没给原因时只有固定句，不接「请求失败（409）」这类兜底文案。
        //   409 由路由替身造出（真实触发需要并发改任务）；同一个替身按 mode 先后回「带原因」和「不带原因」两种回包，中间刷新页面重新展开（409 后表单已作废、提交置灰）。
        [FB2_CONFIRM_409, async (page) => {
            const pid = await project('FB2确认409原因_' + suffix);
            await assignParty(pid, 'demand', 'FB2确认409需求部门', people.owner, people.delegate);
            await submitInitiation(pid);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const FIXED = '本次决定未提交。任务版本或资格已变化，请刷新页面后重新展开核对再决定。';
            let mode = 'with-reason';
            await page.route(DECIDE_URL, async (route) => {
                if (route.request().method() !== 'POST') return route.continue();
                const body = mode === 'with-reason' ? { code: 'SYSBUILD_STATE', message: 'FB2 已有人先于你处理' } : { code: 'SYSBUILD_STATE' };
                return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(body) });
            });
            const openAndSubmit = async () => {
                await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
                const drawer = page.locator('.sbui-drawer');
                await drawer.locator('.sbui-dtl-confirm-lazy').getByRole('button', { name: '展开核对并确认', exact: true }).click();
                const foot = drawer.locator('.sbui-dtl-confirm-foot');
                await foot.waitFor();
                await drawer.locator('.sbui-dtl-check input').check();
                const submit = foot.locator('button').first();
                await submit.click();
                return { drawer, submit, line: drawer.locator('div.sbui-error').filter({ hasText: '本次决定未提交' }) };
            };
            const first = await openAndSubmit();
            await target('fb2-confirm-409-reason', async () => {
                await first.line.waitFor();
                assert.strictEqual(await first.line.innerText(), FIXED + '\nFB2 已有人先于你处理', '固定句之后追加服务端给的原因');
                assert.strictEqual(await first.submit.isDisabled(), true, '409 后这份表单已过期，提交置灰');
            });
            mode = 'no-reason';
            await page.reload(); // 重新载入：同地址只改 hash 不会重载，reload 保证是全新的抽屉与表单（离开到 about:blank 会让页面脚本读 localStorage 报错）
            const second = await openAndSubmit();
            await target('fb2-confirm-409-no-reason', async () => {
                await second.line.waitFor();
                const text = await second.line.innerText();
                assert.strictEqual(text, FIXED, '服务端没给原因时只有固定句：' + text);
                assert.ok(!text.includes('操作失败，请稍后重试') && !text.includes('请求失败'), '不追加兜底文案：' + text);
                assert.strictEqual(await second.submit.isDisabled(), true, '409 后提交置灰');
            });
            await page.unroute(DECIDE_URL);
        }, 'owner'],
        // FB-2b M-3：版本页对已撤回的版本给「已撤回，未生效」的文案与进度，不显示「已生效并冻结」。
        //   后端撤回后版本状态记为 superseded（只在项目内容包列表的版本行带 withdrawn_at），所以页面要靠列表行区分「撤回」与「被新版替代」（后者见 FB2_PLAN_EFFECTIVE 末段）
        [FB2_WITHDRAWN, async (page) => {
            const pid = await project('FB2撤回版本页_' + suffix);
            await assignParty(pid, 'demand', 'FB2撤回需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            await api(people.pm, 'POST', '/package-versions/' + ini.vid + '/withdraw', { reason: 'FB2 撤回用于核对版本页文案' });
            await visit(page, '#project=' + pid + '&tab=packages&version=' + ini.vid);
            await target('fb2-version-withdrawn', async () => {
                await page.locator('.sbui-guide-title').getByText('该版已撤回，未生效', { exact: true }).waitFor();
                await page.locator('.sbui-flow-step.ended').getByText('已撤回，未生效', { exact: true }).waitFor();
                assert.strictEqual(await page.getByText('已完成：本版确认已生效并冻结', { exact: true }).count(), 0, '已撤回的版本不得显示成已生效并冻结');
            });
            // FB-2c A-LOW-3：面板标题与列表页都写「已撤回」（后端状态是 superseded）
            await target('fb2-version-withdrawn-panel-title', async () => {
                await page.locator('.sbui-panel-head h2').filter({ hasText: '· 已撤回' }).waitFor();
                assert.strictEqual(await page.locator('.sbui-panel-head h2').filter({ hasText: '已被替代' }).count(), 0, '面板标题不得写成「已被替代」');
            });
            const withdrawnNo = (await api(people.pm, 'GET', '/package-versions/' + ini.vid)).version.version_no;
            await visit(page, '#project=' + pid + '&tab=packages');
            await target('fb2-packages-list-withdrawn', async () => {
                const row = page.locator('tbody tr').filter({ hasText: '第 ' + withdrawnNo + ' 版' }).first();
                await row.getByText('已撤回', { exact: true }).waitFor();
                assert.strictEqual(await row.getByText('已被替代', { exact: true }).count(), 0, '列表页撤回过的版本不得写成「已被替代」');
            });
            // FB-2c A-LOW-2：撤回 / 替代只能靠项目内容包列表区分；列表读失败时版本页给中性文案和降级提示，不下「已撤回」或「被新版替代」的结论
            //   版本页是「列表底页 + 版本抽屉」两段加载（sysbuild-page.js:621 先画列表、sysbuild-packages.js:499 抽屉里再读一次列表）：列表第一次就读不到时整页报错、到不了版本页；
            //   这里模拟的是底页读到了、抽屉里再读时失败——挂上替身后第 1 次 GET 放行，第 2 次起返回 500
            let listGets = 0;
            await page.route('**/projects/*/packages', async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                listGets += 1;
                return listGets >= 2
                    ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_INTERNAL', message: 'FB2 模拟列表读取失败' }) })
                    : route.continue();
            });
            await visit(page, '#project=' + pid + '&tab=packages&version=' + ini.vid);
            await target('fb2-version-end-unknown', async () => {
                await page.locator('.sbui-guide-title').getByText('该版已结束，未生效（撤回 / 替代状态读取失败，刷新后重试）', { exact: true }).waitFor();
                await page.locator('.sbui-view-degraded').getByText('撤回 / 替代状态暂时读取失败', { exact: false }).waitFor();
                assert.strictEqual(listGets, 2, '底页与抽屉各读一次列表，实际 ' + listGets + ' 次');
                assert.strictEqual(await page.getByText('该版已被新版替代，不再是当前依据', { exact: true }).count(), 0, '读不到列表时不得下「被新版替代」的结论');
                assert.strictEqual(await page.getByText('该版已撤回，未生效', { exact: true }).count(), 0, '读不到列表时不得下「已撤回」的结论');
            });
            await page.unroute('**/projects/*/packages');
        }],
        // FB-2b M-3：「需求与计划」卡已生效又有待确认新版时并列显示，不只显示「✓ 已完成」
        //   FB-2f T21：「已生效 + 待确认」「被新版替代」都是在实例库里直接改数据合成的状态（下面各处注释说明了原因：正常流程到不了），所以这些段验证的是「字段到文案的映射」，不是真实流程里会出现的状态。
        [FB2_PLAN_EFFECTIVE, async (page) => {
            const pid = await project('FB2计划卡生效后新版_' + suffix);
            await assignParty(pid, 'demand', 'FB2计划卡需求部门', people.owner, people.delegate);
            await assignParty(pid, 'dev', 'FB2计划卡开发方', people.admin);
            const ini = await submitInitiation(pid);
            const opened = await api(people.owner, 'GET', '/confirm-tasks/' + ini.task.task_id);
            await api(people.owner, 'POST', '/confirm-tasks/' + ini.task.task_id + '/decide', { revision_id: opened.revision.id, object_version_id: opened.task.object_version_id, decision: 'confirm', checkbox_text: opened.checkbox_texts.confirm });
            const required = await T.uploadPairMaterial(pid);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            for (const n of plan.nodes) await api(people.pm, 'POST', '/nodes/' + n.id + '/schedule', { kind: 'plan', planned_start: '2026-11-02', planned_end: '2026-11-30' }, 201);
            const overall = plan.nodes.find((n) => n.template_key === 'p_overall');
            const pkgId = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'overall' }, 201)).package.id;
            const snapshot = { text: 'FB2 需求与计划正文', material_version_ids: [required.id] };
            const launch = async () => {
                const version = (await api(people.pm, 'POST', '/packages/' + pkgId + '/versions', {}, 201)).version;
                await api(people.pm, 'PATCH', '/package-versions/' + version.id, { snapshot_json: snapshot });
                await api(people.pm, 'POST', '/package-versions/' + version.id + '/submit', {});
                return version;
            };
            const confirmVersion = async (vid) => {
                const detail = await api(people.pm, 'GET', '/projects/' + pid);
                for (const task of (await api(people.pm, 'GET', '/package-versions/' + vid + '/confirm-tasks')).tasks) {
                    // 必需确认人按任务修订记录的 required_member_id 取（需求方由负责人本人确认，不是代理人）
                    const member = detail.members.find((m) => m.id === task.current_revision.required_member_id);
                    const person = Object.values(people).find((p) => p.id === member.user_id);
                    assert.ok(person, '夹具里要有实际的必需确认账号');
                    const view = await api(person, 'GET', '/confirm-tasks/' + task.task_id);
                    await api(person, 'POST', '/confirm-tasks/' + task.task_id + '/decide', { revision_id: view.revision.id, object_version_id: view.task.object_version_id, decision: 'confirm', checkbox_text: view.checkbox_texts.confirm });
                }
            };
            const v1 = await launch();
            await confirmVersion(v1.id);
            assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + v1.id)).version.status, 'effective', '第一版需求与计划已生效');
            // 总体规划包生效后接口不再允许出新版本（D1「范围已确认，不能再出新版本」，规则在 routes/sysbuild/rules.js:499-501，实例上实测 409），正常流程到不了「已生效 + 待确认」这个状态；
            //   这里在私有实例库里直接补一条待确认的第二版（只测页面对这种数据的显示，不经业务端点），第一版保持已生效。
            await sql(env.dbPath, "INSERT INTO sysbuild_package_versions (package_id, version_no, parent_overall_version_id, form, status, snapshot_json, created_by) SELECT package_id, version_no + 1, parent_overall_version_id, form, 'pending', snapshot_json, created_by FROM sysbuild_package_versions WHERE id = ?", [v1.id]);
            const v2 = (await sql(env.dbPath, 'SELECT id, version_no FROM sysbuild_package_versions WHERE package_id = ? AND status = ?', [pkgId, 'pending']))[0];
            assert.ok(v2 && v2.version_no === 2, '补出了待确认的第二版');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + overall.id);
            const card = page.locator('section.sbui-stage-card').filter({ has: page.getByRole('heading', { name: '项目计划与确认', exact: true }) }).first();
            await target('fb2-plan-card-effective-state', async () => {
                await card.locator('.sbui-current-basis').filter({ hasText: '已生效 v1（当前依据）' }).waitFor();
                await card.locator('.sbui-pending-notice').filter({ hasText: 'v' + v2.version_no + ' 待确认' }).waitFor();
                assert.strictEqual(await card.getByText('✓ 已完成', { exact: true }).count(), 0, '新版未批准前不显示「已完成」');
            });
            await visit(page, '#project=' + pid);
            const gate = page.locator('.sbui-gate-card').filter({ hasText: '需求与计划确认' }).first();
            await target('fb2-gate-overview-effective-pending', async () => {
                await gate.getByText('已生效 v1（当前依据）', { exact: true }).waitFor();
                await gate.getByText('v' + v2.version_no + ' 待确认', { exact: true }).waitFor();
                assert.strictEqual(await gate.evaluate((n) => n.classList.contains('done')), false, '新版待确认时关口卡不显示为已完成');
            });
            // 第一版被新版替代（不是撤回，库里没有撤回事件）：版本页文案不得写成「已撤回」
            await sql(env.dbPath, "UPDATE sysbuild_package_versions SET status = 'superseded' WHERE id = ?", [v1.id]);
            assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + v1.id)).version.status, 'superseded', '第一版已被替代');
            await visit(page, '#project=' + pid + '&tab=packages&version=' + v1.id);
            await target('fb2-version-superseded-not-withdrawn', async () => {
                await page.locator('.sbui-guide-title').getByText('该版已被新版替代，不再是当前依据', { exact: true }).waitFor();
                assert.strictEqual(await page.getByText('已撤回，未生效', { exact: false }).count(), 0, '被新版替代的版本不得写成已撤回');
                await page.locator('.sbui-panel-head h2').filter({ hasText: '· 已被替代' }).waitFor();
            });
            // FB-2c A-LOW-4：第一版生效过（effective_at 非空）才被替代，三步都走完：全打勾、没有「×」终止步，另起一行写「已被新版替代」
            await target('fb2-version-superseded-after-effective', async () => {
                await page.locator('.sbui-flow-ended-note').getByText('已被新版替代', { exact: true }).waitFor();
                assert.strictEqual(await page.locator('.sbui-flow-step.done').count(), 3, '生效后被替代的版本三步都打勾');
                assert.strictEqual(await page.locator('.sbui-flow-step.ended').count(), 0, '生效后被替代的版本没有终止步');
            });
            // 没生效过（effective_at 为空）也没有撤回事件的被替代版本：第三步标成终止步「已被新版替代」
            await sql(env.dbPath, "INSERT INTO sysbuild_package_versions (package_id, version_no, parent_overall_version_id, form, status, snapshot_json, created_by) SELECT package_id, version_no + 2, parent_overall_version_id, form, 'superseded', snapshot_json, created_by FROM sysbuild_package_versions WHERE id = ?", [v1.id]);
            const neverEffective = (await sql(env.dbPath, 'SELECT id FROM sysbuild_package_versions WHERE package_id = ? AND version_no = 3', [pkgId]))[0];
            assert.ok(neverEffective, '补出了没生效过的被替代版本');
            await visit(page, '#project=' + pid + '&tab=packages&version=' + neverEffective.id);
            await target('fb2-version-superseded-never-effective', async () => {
                await page.locator('.sbui-flow-step.ended').getByText('已被新版替代', { exact: true }).waitFor();
                assert.strictEqual(await page.locator('.sbui-flow-ended-note').count(), 0, '没生效过的被替代版本不显示生效后替代的附注');
            });
        }],
        // T3 M2-a 端到端：PM 在抽屉里「新建立项依据 → 发送通知」（自动建包并发起），领导在自己的抽屉里原地确认，版本生效
        [FB2_E2E_INIT, async (page) => {
            const pid = await project('FB2立项端到端_' + suffix);
            await assignParty(pid, 'demand', 'FB2端到端需求部门', people.owner, people.delegate);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const cardUrl = '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation';
            await visit(page, cardUrl);
            const drawer = page.locator('.sbui-drawer');
            await drawer.getByRole('button', { name: '新建立项依据', exact: true }).click();
            const basisDialog = page.locator('#sbuiDialog');
            await basisDialog.locator('[name="body"]').fill('FB2 端到端立项依据说明_' + suffix);
            await basisDialog.locator('[name="files"]').setInputFiles({ name: 'fb2-立项签报.txt', mimeType: 'text/plain', buffer: Buffer.from('FB2 立项签报原件') });
            await basisDialog.getByRole('button', { name: '保存立项依据', exact: true }).click();
            await basisDialog.waitFor({ state: 'hidden' });
            await drawer.getByRole('heading', { name: '项目人员与立项通知', exact: true }).waitFor();
            const basisId = (await api(people.pm, 'GET', '/projects/' + pid + '/materials')).materials.find((m) => m.material_key === 'initiation-basis').versions[0].id;
            const ownerRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '须本人上平台确认' }).first();
            await ownerRow.waitFor();
            const notifyRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/initiation/notify'));
            notifyRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            // FB-2f T18：回包监听挪到点击之前
            const notifyResponse = page.waitForResponse((r) => r.url().endsWith('/initiation/notify') && r.request().method() === 'POST');
            notifyResponse.catch(() => {});
            await ownerRow.getByRole('button', { name: '发送通知', exact: true }).click();
            const notifyBody = (await notifyRequest).postDataJSON();
            await target('fb2-e2e-notify-body', async () => {
                assert.strictEqual(notifyBody.user_id, people.owner.id, '通知发给领导本人');
                assert.strictEqual(notifyBody.basis_version_id, basisId, '自动建包路径带页面核对过的最新依据编号');
            });
            await notifyResponse;
            const pkgs = await api(people.pm, 'GET', '/projects/' + pid + '/packages');
            const version = pkgs.packages.find((p) => p.type === 'initiation').versions[0];
            await target('fb2-e2e-notify-launched', async () => assert.strictEqual(version.status, 'pending', '发送通知同步发起立项确认'));
            const holder = await pageFor(people.owner, options.mutation);
            try {
                await visit(holder.page, cardUrl);
                const lazy = holder.page.locator('.sbui-drawer .sbui-dtl-confirm-lazy');
                await lazy.getByRole('button', { name: '展开核对并确认', exact: true }).click();
                await holder.page.locator('.sbui-drawer .sbui-dtl-check input').check();
                const decided = holder.page.waitForResponse((r) => /\/confirm-tasks\/\d+\/decide$/.test(r.url()));
                decided.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
                await holder.page.locator('.sbui-drawer .sbui-dtl-confirm-foot button').first().click();
                await decided;
            } finally { await holder.context.close(); }
            assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + version.id)).version.status, 'effective', '[fb2-e2e-confirmed] 领导原地确认后版本生效');
        }],
        // T3 M2-b 端到端：材料、排期、双方负责人齐备后，PM 在「项目计划与确认」抽屉里一键发起需求与计划双确认
        [FB2_E2E_OVERALL, async (page) => {
            const pid = await project('FB2双确认端到端_' + suffix);
            const demandParty = await assignParty(pid, 'demand', 'FB2端到端需求部门', people.owner, people.delegate);
            const devParty = await assignParty(pid, 'dev', 'FB2端到端开发方', people.admin);
            const ini = await submitInitiation(pid);
            const opened = await api(people.owner, 'GET', '/confirm-tasks/' + ini.task.task_id);
            await api(people.owner, 'POST', '/confirm-tasks/' + ini.task.task_id + '/decide', { revision_id: opened.revision.id, object_version_id: opened.task.object_version_id, decision: 'confirm', checkbox_text: opened.checkbox_texts.confirm });
            const required = await T.uploadPairMaterial(pid);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            for (const n of plan.nodes) await api(people.pm, 'POST', '/nodes/' + n.id + '/schedule', { kind: 'plan', planned_start: '2026-11-02', planned_end: '2026-11-30' }, 201);
            const overall = plan.nodes.find((n) => n.template_key === 'p_overall');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + overall.id + '&card=project-plan');
            const drawer = page.locator('.sbui-drawer');
            await drawer.getByRole('button', { name: '一键发起需求与计划双确认', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            const patchRequest = page.waitForRequest((r) => r.method() === 'PATCH' && /\/package-versions\/\d+$/.test(r.url()));
            patchRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const submitRequest = page.waitForRequest((r) => r.method() === 'POST' && /\/package-versions\/\d+\/submit$/.test(r.url()));
            submitRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            // FB-2f T18：发起请求的回包监听放在点击之前（点击后才注册可能错过很快返回的回包）
            const submitResponse = page.waitForResponse((r) => r.request().method() === 'POST' && /\/package-versions\/\d+\/submit$/.test(r.url()));
            submitResponse.catch(() => {});
            await dialog.getByRole('button', { name: '保存并发起双确认', exact: true }).click();
            const patch = await patchRequest;
            // FB-2f T16：保存请求体带所选需求文档那一版（单设标签；原先只在发起之后读冻结快照时才能发现丢材料）
            // FB-2g 第三节 Y11：取到保存请求体后先断言所选版本，再等发起请求——保存阶段若被拒绝，发起请求不会来，先等发起请求会在进入材料标签之前超时
            await target('fb2-e2e-overall-patch-material', async () => {
                const patchBody = patch.postDataJSON();
                assert.ok(Array.isArray(patchBody.snapshot_json?.material_version_ids) && patchBody.snapshot_json.material_version_ids.includes(required.id), '保存请求体的 material_version_ids 含需求文档那一版 ' + required.id + '，实际 ' + JSON.stringify(patchBody.snapshot_json?.material_version_ids));
            });
            const patchResponse = await patch.response();
            const saved = await patchResponse.json();
            // FB-2h T20（320 建议）：在等发起请求之前先核保存回包——状态 200 且修订有值；保存被拒时发起请求不会来，先等发起请求会在这条断言之前超时，报成「没发起」而不是「保存失败」
            await target('fb2h-e2e-overall-saved', async () => {
                assert.strictEqual(patchResponse.status(), 200, '保存回包应为 200，实际 ' + patchResponse.status());
                assert.ok(saved.version && saved.version.revision, '保存回包带修订：' + JSON.stringify(saved.version));
            });
            const submitReq = await withTimeout(submitRequest, 8000, '发起请求（POST submit）');
            const submitted = submitReq.postDataJSON();
            // 比较修订之前：保存回包确为 200 且修订有值；保存与发起是同一个版本
            await target('fb2-e2e-overall-revision', async () => {
                assert.strictEqual(patchResponse.status(), 200, '保存回包应为 200，实际 ' + patchResponse.status());
                assert.ok(saved.version && saved.version.revision, '保存回包带修订：' + JSON.stringify(saved.version));
                assert.strictEqual(/\/package-versions\/(\d+)$/.exec(patch.url())[1], /\/package-versions\/(\d+)\/submit$/.exec(submitReq.url())[1], '保存与发起是同一个版本编号');
                assert.strictEqual(submitted.expected_revision, saved.version.revision, '一键发起的提交带保存后重读到的 revision');
            });
            await submitResponse;
            const pkgs = await api(people.pm, 'GET', '/projects/' + pid + '/packages');
            const version = pkgs.packages.find((p) => p.type === 'overall').versions[0];
            const tasks = await api(people.pm, 'GET', '/package-versions/' + version.id + '/confirm-tasks');
            await target('fb2-e2e-overall-launched', async () => {
                assert.strictEqual(version.status, 'pending', '一键发起后需求与计划版本待确认');
                assert.strictEqual(tasks.tasks.length, 2, '需求方 1 个 + 开发方 1 个确认任务');
                // FB-2f T16（H3）：必需确认人就是需求方负责人与开发方负责人（成员编号比对，写法同 stage8「发起本版确认」）
                assert.deepStrictEqual(tasks.tasks.map((task) => task.current_revision.required_member_id).sort((a, b) => a - b), [demandParty.delegate.member_id, devParty.delegate.member_id].sort((a, b) => a - b), '必需确认人是需求方负责人与开发方负责人');
                const snapshot = (await api(people.pm, 'GET', '/package-versions/' + version.id)).snapshot_json;
                assert.ok(snapshot.material_version_ids.includes(required.id), '快照锁定了所选需求文档版本');
            });
        }],
        // F14：服务端对待办设显示上限；本项目有被截掉的待办时，项目页不能说「暂无待办」，要提示还有几项并给入口（截掉的条数由路由替身注入，见 omitted_by_project）
        [FB2_TODO, async (page) => {
            const pid = await project('FB2待办被省略_' + suffix);
            await page.route('**/api/sysbuild/my/todo*', async (route) => {
                const response = await route.fetch();
                const json = await response.json();
                // FB-2e F17：两类被截（任务 3 + 办理 2），逐类给「类别名 N 项」，各带自己的入口
                // FB-2f T19③：六个类别都被截（条数各不相同，便于逐类核入口），总数 = 3 + 2 + 1 + 4 + 5 + 6 = 21
                json.omitted_by_project = {
                    ...(json.omitted_by_project || {}),
                    work_task: { ...((json.omitted_by_project || {}).work_task || {}), [pid]: 3 },
                    handle: { ...((json.omitted_by_project || {}).handle || {}), [pid]: 2 },
                    confirm: { ...((json.omitted_by_project || {}).confirm || {}), [pid]: 1 },
                    opinion: { ...((json.omitted_by_project || {}).opinion || {}), [pid]: 4 },
                    report_due: { ...((json.omitted_by_project || {}).report_due || {}), [pid]: 5 },
                    send_failed: { ...((json.omitted_by_project || {}).send_failed || {}), [pid]: 6 },
                };
                json.item_cap = json.item_cap || 20;
                await route.fulfill({ response, json });
            });
            await visit(page, '#project=' + pid);
            await target('fb2-todo-omitted', async () => {
                const box = page.locator('.sbui-todo-omitted');
                await box.getByText('本项目还有 21 项待办没有在此列出', { exact: false }).waitFor();
                // FB-2f T19③：「按类别分别给入口」——逐类核链接的 project 与 tab 参数等于该类别应去的页签（不再用子串正则）
                const expectedTabs = [['任务待完成 3 项', 'plan'], ['待办理 2 项', 'packages'], ['待你确认 1 项', 'packages'], ['意见待处理 4 项', 'opinions'], ['进度汇报待交 5 项', 'plan'], ['通知发送失败 6 项', 'notifications']];
                for (const [name, tab] of expectedTabs) {
                    const link = box.getByRole('link', { name, exact: true });
                    await link.waitFor();
                    const params = new URLSearchParams((await link.getAttribute('href')).replace(/^[^#]*#/, ''));
                    assert.deepStrictEqual([params.get('project'), params.get('tab')], [String(pid), tab], '「' + name + '」的入口应指向项目 ' + pid + ' 的 ' + tab + ' 页签，实际 ' + params.toString());
                }
                assert.strictEqual(await page.getByText('当前本项目暂无需要你立即处理的待办', { exact: true }).count(), 0, '有被截掉的待办时不能说「暂无待办」');
            });
            await page.unroute('**/api/sysbuild/my/todo*');
        }],
        // FB-2e F1（308 H1）：发送通知带页面所见的立项版本编号。复用路径（有待确认版本）= 渲染时那份读取里的版本编号；自动建包路径（只有草稿）= 明确的 null（键存在、值为 null）
        [FB2E_REQ_BODY, async (page) => {
            const isNotify = (r) => r.method() === 'POST' && r.url().endsWith('/initiation/notify');
            const pid = await project('FB2e通知带版本_' + suffix);
            await assignParty(pid, 'demand', 'FB2e带版本需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            await bindDingAfterAutoSend(pid, people.delegate);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const noticeRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '仅知会' }).first();
            await noticeRow.waitFor();
            const reuseRequest = page.waitForRequest(isNotify);
            reuseRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const reuseResponse = page.waitForResponse((r) => isNotify(r.request()));
            reuseResponse.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            await noticeRow.getByRole('button', { name: '发送通知', exact: true }).click();
            const reuseBody = (await reuseRequest).postDataJSON();
            await target('fb2e-notify-reuse-version', async () => assert.strictEqual(reuseBody.expected_package_version_id, ini.vid, '复用路径带渲染所见的立项版本编号，实际 ' + JSON.stringify(reuseBody)));
            await reuseResponse;
            // 自动建包路径：只有草稿（没有待确认 / 已生效版本）
            const pid2 = await project('FB2e通知带版本自动建包_' + suffix);
            await assignParty(pid2, 'demand', 'FB2e带版本自动需求部门', people.owner, people.delegate);
            await T.addInitiationDraft(pid2);
            const plan2 = await api(people.pm, 'GET', '/projects/' + pid2 + '/plan');
            const node2 = plan2.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid2 + '&tab=plan&node=' + node2.id + '&card=initiation');
            const ownerRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '须本人上平台确认' }).first();
            await ownerRow.waitFor();
            const autoRequest = page.waitForRequest(isNotify);
            autoRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const autoResponse = page.waitForResponse((r) => isNotify(r.request()));
            autoResponse.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            await ownerRow.getByRole('button', { name: '发送通知', exact: true }).click();
            const autoBody = (await autoRequest).postDataJSON();
            await target('fb2e-notify-auto-null-version', async () => {
                assert.ok(Object.prototype.hasOwnProperty.call(autoBody, 'expected_package_version_id'), '自动建包路径要显式带 expected_package_version_id：' + JSON.stringify(autoBody));
                assert.strictEqual(autoBody.expected_package_version_id, null, '自动建包路径的值是 null（页面所见没有活动版本）');
            });
            await autoResponse;
        }],
        // FB-2e F1 渲染期：依据区按 packages（抽屉打开前读）、名单按 notifications（之后读）——两份读取对不上（这里用路由替身只把 notifications 回包里的 package_version 去掉）时，页面所见本身不一致，发送置灰并提示刷新
        [FB2E_READS_DISAGREE, async (page) => {
            const pid = await project('FB2e读取不一致_' + suffix);
            await assignParty(pid, 'demand', 'FB2e读取不一致需求部门', people.owner, people.delegate);
            await submitInitiation(pid);
            await page.route('**/initiation/notifications*', async (route) => {
                const response = await route.fetch();
                const json = await response.json();
                json.package_version = null;
                await route.fulfill({ response, json });
            });
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const noticeRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '仅知会' }).first();
            await noticeRow.waitFor();
            await target('fb2e-reads-disagree-unsendable', async () => {
                await drawer.locator('.sbui-basis-unsendable').getByText('立项状态刚有变化，请刷新后核对再发送', { exact: true }).waitFor();
                assert.strictEqual(await noticeRow.getByRole('button', { name: '发送通知', exact: true }).isDisabled(), true, '页面所见不一致时发送通知置灰');
            });
            await page.unroute('**/initiation/notifications*');
        }],
        // FB-2e F2（308 M2）：复用路径的页面状态键含各须确认行的确认状态。领导异议后，PM 在旧页面上点「查询已读」，重读到的确认状态变了，整段重绘，顶部徽章变成「需求方领导有异议 · 待调整」
        [FB2E_CONFIRM_STATE, async (page) => {
            const pid = await project('FB2e确认状态变化_' + suffix);
            await assignParty(pid, 'demand', 'FB2e确认状态需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            await bindDingAfterAutoSend(pid, people.delegate);
            const state = await api(people.pm, 'GET', '/projects/' + pid + '/initiation/notifications');
            const notifyRow = state.recipients.find((r) => !r.needs_confirm && r.can_send);
            assert.ok(notifyRow, '前置：名单里有可发送的知会行');
            await api(people.pm, 'POST', '/projects/' + pid + '/initiation/notify', { user_id: notifyRow.user_id, basis_version_id: state.frozen_basis_version_id });
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const noticeRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '仅知会' }).first();
            await noticeRow.waitFor();
            const statusBar = drawer.locator('.sbui-dtl-status-bar');
            await statusBar.getByText('待需求方领导确认', { exact: true }).waitFor();
            const queryButton = noticeRow.getByRole('button', { name: '查询已读', exact: true });
            assert.strictEqual(await queryButton.isDisabled(), false, '前置：已发送的知会行可查已读');
            // 页面还没刷新时，需求方领导提出异议
            const opened = await api(people.owner, 'GET', '/confirm-tasks/' + ini.task.task_id);
            await api(people.owner, 'POST', '/confirm-tasks/' + ini.task.task_id + '/decide', {
                revision_id: opened.revision.id, object_version_id: opened.task.object_version_id, decision: 'object', checkbox_text: opened.checkbox_texts.object, reason: 'FB2e 领导提出的异议',
            });
            await queryButton.click();
            await target('fb2e-confirm-state-redraw', async () => {
                await statusBar.getByText('需求方领导有异议 · 待调整', { exact: true }).waitFor();
            });
        }],
        // FB-2e F4（308 M1）：抽屉原地确认请求期间锁住决定页签 / 声明勾选 / 原因输入并挂忙标记（抽屉不能被关掉）；409 之后清忙标记（可离开）、表单保持不可提交且输入仍锁
        [FB2E_INLINE_LOCK, async (page) => {
            const pid = await project('FB2e原地确认锁定_' + suffix);
            await assignParty(pid, 'demand', 'FB2e锁定需求部门', people.owner, people.delegate);
            await submitInitiation(pid);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            let release;
            const held = new Promise((resolve) => { release = resolve; });
            let reached;
            const arrived = new Promise((resolve) => { reached = resolve; });
            await page.route(DECIDE_URL, async (route) => {
                if (route.request().method() !== 'POST') return route.continue();
                reached();
                await held;
                return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_STATE', message: 'FB2e 已有人先于你处理' }) });
            });
            try { // FB-2g 第三节 X7：挂起的回包无论断言是否通过都放行，路由处理器在 finally 里注销；等待请求到达带 8 秒上限
                await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
                const drawer = page.locator('.sbui-drawer');
                await drawer.locator('.sbui-dtl-confirm-lazy').getByRole('button', { name: '展开核对并确认', exact: true }).click();
                const foot = drawer.locator('.sbui-dtl-confirm-foot');
                await foot.waitFor();
                const declaration = drawer.locator('.sbui-dtl-check input');
                const reason = drawer.locator('.sbui-dtl-reason-wrap textarea');
                const tabs = drawer.locator('.sbui-dtl-dtab');
                const submit = foot.locator('button').first();
                await declaration.check();
                await submit.click();
                await withTimeout(arrived, 8000, '原地确认的 decide 请求');
                await target('fb2e-inline-busy-drawer', async () => {
                    await drawer.getByRole('button', { name: '关闭抽屉', exact: true }).click();
                    await page.locator('#sbuiNotice .sbui-notice').getByText('正在提交，请稍候。', { exact: true }).waitFor();
                    assert.strictEqual(await drawer.isVisible(), true, '提交中抽屉不能被关掉');
                });
                const assertLocked = async (when) => {
                    for (const tab of await tabs.all()) assert.strictEqual(await tab.isDisabled(), true, when + '：决定页签锁定');
                    assert.strictEqual(await declaration.isDisabled(), true, when + '：声明勾选锁定');
                    assert.strictEqual(await reason.isDisabled(), true, when + '：原因输入锁定');
                };
                await target('fb2e-inline-inputs-locked', async () => assertLocked('提交中'));
                release();
                await drawer.locator('div.sbui-error').filter({ hasText: '本次决定未提交' }).waitFor();
                await target('fb2e-inline-409-locked', async () => {
                    assert.strictEqual(await submit.isDisabled(), true, '409 后提交保持置灰');
                    await assertLocked('409 后');
                });
                await target('fb2e-inline-409-released-busy', async () => {
                    await drawer.getByRole('button', { name: '关闭抽屉', exact: true }).click();
                    await drawer.waitFor({ state: 'hidden' });
                });
            } finally {
                release();
                await page.unroute(DECIDE_URL);
            }
        }, 'owner'],
        // FB-2e F8a / F8b（308 M5 / 310 M2）：页面所见已过期（真实的 409）时关闭表单、整页重绘并提示服务端原因。三处：退回原始需求（已有新版）、任务复核决定（提交已更新）、历史留痕上锁（登记已被更新）
        [FB2E_CONFLICT_409, async (page) => {
            const errorNotice = (text) => page.locator('#sbuiNotice .sbui-notice.error').getByText(text, { exact: false }).first();
            // ① 退回原始需求：打开页面后需求方又传了新版
            const rawPid = await project('FB2e原始需求409_' + suffix);
            const rawPlan = await api(people.pm, 'GET', '/projects/' + rawPid + '/plan');
            const overall = rawPlan.nodes.find((n) => n.template_key === 'p_overall');
            const att1 = await stageAttachment(rawPid, 'fb2e-raw-1.txt', 'FB2e 原始需求附件 1');
            await api(people.pm, 'POST', '/nodes/' + overall.id + '/materials/raw-requirements/versions', { body: 'FB2e 原始诉求 v1', attachment_ids: [att1] }, 201);
            await visit(page, '#project=' + rawPid + '&tab=plan&node=' + overall.id + '&card=requirements-document');
            const drawer = page.locator('.sbui-drawer');
            await drawer.getByRole('button', { name: '有疑问 / 退回补充', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="reason"]').fill('请补充审批角色清单与历史数据迁移口径');
            const att2 = await stageAttachment(rawPid, 'fb2e-raw-2.txt', 'FB2e 原始需求附件 2');
            await api(people.pm, 'POST', '/nodes/' + overall.id + '/materials/raw-requirements/versions', { body: 'FB2e 原始诉求 v2', attachment_ids: [att2] }, 201);
            await dialog.getByRole('button', { name: '确认退回补充', exact: true }).click();
            await target('fb2e-conflict-raw-return', async () => {
                await dialog.waitFor({ state: 'hidden' });
                await errorNotice('原始需求说明已有新版本').waitFor();
                await drawer.getByText('最新 v2', { exact: true }).waitFor();
            });
            // ② 任务复核决定：打开确认框之后开发又补充提交了
            const pid = await project('FB2e复核409_' + suffix);
            await addMember(pid, people.member);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const task = (await api(people.pm, 'POST', '/nodes/' + node.id + '/tasks', { title: 'FB2e复核409任务', assignee_user_id: people.member.id }, 201)).task;
            await api(people.member, 'POST', '/tasks/' + task.id + '/submit-review', { text: 'FB2e 第一次提交说明', attachment_ids: [] });
            const seenSubmission = (await api(people.pm, 'GET', '/tasks/' + task.id)).task.review.latest_submission.event_id;
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&work_task=' + task.id);
            await page.getByRole('button', { name: '✓ 确认已到位（完成）', exact: true }).click();
            const reviewEvent = (await api(people.pm, 'GET', '/tasks/' + task.id)).task.review.latest_review_event_id;
            await api(people.member, 'POST', '/tasks/' + task.id + '/submit-review', { text: 'FB2e 补充提交说明', attachment_ids: [], expected_review_event_id: reviewEvent });
            // FB-2g 第三节 X2：点击之前先登记响应监听；断言真实 409、提示含回包原因，并等到最新内容（补充提交的正文）出现——只关弹窗 + 提示、不重绘的写法到这里才露出
            assert.strictEqual(await page.getByText('FB2e 补充提交说明').count(), 0, '前置：页面还停在补充提交之前，看不到补充提交的正文');
            // FB-2h T16（320 M2）：点旧表单之前先记「对象状态与动作记录」——最新提交、最新复核事件与结论（任务读接口的 review 整块）、该任务的事件序列（编号 + 类型）；409 之后整体比较，不只比一个状态字段
            const reviewState = async () => ({
                task: (await api(people.pm, 'GET', '/tasks/' + task.id)).task,
                events: await sql(env.dbPath, "SELECT id, event_type FROM sysbuild_events WHERE object_type = 'work_task' AND object_id = ? ORDER BY id", [task.id]),
            });
            const reviewBeforeClick = await reviewState();
            const reviewReply = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/tasks/' + task.id + '/review'), { timeout: 8000 });
            reviewReply.catch(() => {});
            await dialog.getByRole('button', { name: '确认到位并完成', exact: true }).click();
            await target('fb2e-conflict-review', async () => {
                const reply = await reviewReply;
                assert.strictEqual(reply.status(), 409, '打开确认框之后开发补充提交：服务端 409，实际 ' + reply.status());
                const reason = (await reply.json()).message;
                assert.ok(reason && reason.includes('这条任务的提交已更新'), '回包带原因：' + reason);
                // FB-2g 第三节 Y12：③ 被拒之后库里没变——任务仍待复核（没有复核结论）；① 请求体带的是确认框打开时页面所见的那次提交
                const afterReview = (await api(people.pm, 'GET', '/tasks/' + task.id)).task;
                assert.strictEqual(afterReview.review.status, 'submitted', '被拒后任务仍待复核');
                assert.deepStrictEqual(await reviewState(), reviewBeforeClick, '被拒之后任务（最新提交、最新复核事件与结论）与事件序列和点击之前逐项相同：没有写入任何复核结论或事件');
                assert.strictEqual(reply.request().postDataJSON().expected_submission_event_id, seenSubmission, '请求体带页面所见的那次提交（补充提交之前的）');
                await dialog.waitFor({ state: 'hidden' });
                await errorNotice(reason).waitFor();
                await page.getByText('FB2e 补充提交说明').first().waitFor({ timeout: 8000 });
            });
            // ③ 历史留痕上锁：打开确认框之后登记被更正了
            const entryPid = await project('FB2e上锁409_' + suffix);
            const entry = (await api(people.pm, 'POST', '/projects/' + entryPid + '/entries', { type: 'issue', title: 'FB2e 待上锁登记', body: '用于核对上锁 409', source_party_id: null, no_written_evidence: true, no_evidence_reason: '现场沟通尚无书面原件' }, 201)).entry;
            await visit(page, '#project=' + entryPid + '&tab=entries&entry=' + entry.id);
            await page.getByRole('button', { name: '设为历史留痕归档', exact: true }).click();
            await dialog.locator('[name="checked"]').check();
            await api(people.superAdmin, 'POST', '/entries/' + entry.id + '/actions', { action: 'correct', text: 'FB2e 上锁前被更正的说明' }, 201);
            // FB-2g 第三节 X2：同上——真实 409、提示含回包原因，并等到最新留痕（更正后的说明）出现在页面上
            assert.strictEqual(await page.getByText('FB2e 上锁前被更正的说明').count(), 0, '前置：页面还停在更正之前，看不到更正后的说明');
            // FB-2h T16（320 M2）：点旧表单之前先记登记状态与动作记录（登记读接口整块 + 动作表逐行），409 之后整体比较
            const entryState = async () => ({
                entry: await api(people.pm, 'GET', '/entries/' + entry.id),
                actions: await sql(env.dbPath, 'SELECT id, action, text FROM sysbuild_entry_actions WHERE entry_id = ? ORDER BY id', [entry.id]),
                events: await sql(env.dbPath, "SELECT id, event_type FROM sysbuild_events WHERE project_id = ? AND object_type = 'entry' AND object_id = ? ORDER BY id", [entryPid, entry.id]),
            });
            const entryBeforeClick = await entryState();
            const lockReply = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/entries/' + entry.id + '/archive-lock'), { timeout: 8000 });
            lockReply.catch(() => {});
            await dialog.getByRole('button', { name: '确认锁定留痕', exact: true }).click();
            await target('fb2e-conflict-archive-lock', async () => {
                const reply = await lockReply;
                assert.strictEqual(reply.status(), 409, '打开确认框之后登记被更正：服务端 409，实际 ' + reply.status());
                const reason = (await reply.json()).message;
                assert.ok(reason && reason.includes('这条登记已被更新'), '回包带原因：' + reason);
                assert.strictEqual((await api(people.pm, 'GET', '/entries/' + entry.id)).historical_archive, false, 'FB-2g 第三节 Y12 ③：被拒之后这条登记没有被上锁');
                assert.deepStrictEqual(await entryState(), entryBeforeClick, '被拒之后登记读接口、动作记录与事件序列和点击之前逐项相同：没有任何写入');
                await dialog.waitFor({ state: 'hidden' });
                await errorNotice(reason).waitFor();
                await page.getByText('FB2e 上锁前被更正的说明').first().waitFor({ timeout: 8000 });
            });
        }],
        // FB-2e F11（308 M3）：快捷弹窗绑定的草稿（打开时所见）在别处被发起又撤回后，旧弹窗点提交要停下提示「草稿已变化」，不新建草稿、不新增版本
        [FB2E_QUICK_GONE, async (page) => {
            const pid = await project('FB2e快捷弹窗草稿被撤回_' + suffix);
            await assignParty(pid, 'demand', 'FB2e草稿被撤回需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            const opened = await api(people.owner, 'GET', '/confirm-tasks/' + ini.task.task_id);
            await api(people.owner, 'POST', '/confirm-tasks/' + ini.task.task_id + '/decide', { revision_id: opened.revision.id, object_version_id: opened.task.object_version_id, decision: 'confirm', checkbox_text: opened.checkbox_texts.confirm });
            const required = await T.uploadPairMaterial(pid);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            for (const n of plan.nodes) await api(people.pm, 'POST', '/nodes/' + n.id + '/schedule', { kind: 'plan', planned_start: '2026-11-02', planned_end: '2026-11-30' }, 201);
            await assignParty(pid, 'dev', 'FB2e草稿被撤回开发方', people.admin);
            const overall = plan.nodes.find((n) => n.template_key === 'p_overall');
            const pkgId = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'overall' }, 201)).package.id;
            const draft = (await api(people.pm, 'POST', '/packages/' + pkgId + '/versions', {}, 201)).version;
            await visit(page, '#project=' + pid + '&tab=plan&node=' + overall.id + '&card=project-plan');
            await page.locator('.sbui-drawer').getByRole('button', { name: '一键发起需求与计划双确认', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="text"]').fill('FB2e 旧弹窗里写的正文');
            // 另一个会话把这份草稿发起又撤回
            const current = await api(people.pm, 'GET', '/package-versions/' + draft.id);
            await api(people.pm, 'PATCH', '/package-versions/' + draft.id, { snapshot_json: { ...current.snapshot_json, text: 'FB2e 他人发起的正文', material_version_ids: [required.id] } });
            await api(people.pm, 'POST', '/package-versions/' + draft.id + '/submit', {});
            await api(people.pm, 'POST', '/package-versions/' + draft.id + '/withdraw', { reason: 'FB2e 撤回用于核对旧弹窗' });
            const versionCount = async () => (await api(people.pm, 'GET', '/projects/' + pid + '/packages')).packages.find((p) => p.type === 'overall').versions.length;
            const before = await versionCount();
            await dialog.getByRole('button', { name: '保存并发起双确认', exact: true }).click();
            await target('fb2e-quick-draft-gone', async () => {
                await page.locator('#sbuiNotice .sbui-notice.error').getByText('草稿已变化（已被发起、撤回或替换），请刷新后重试', { exact: true }).waitFor();
                assert.strictEqual(await versionCount(), before, '没有新建草稿 / 新增版本');
            });
        }],
        // FB-2g 第三节 X3（315 M2）：旧弹窗绑定的草稿 D1 被换成编号不同的新草稿 D2——D2 的正文与修订标识都与 D1 打开时一样（修订标识是快照内容的摘要，快照改回去就相同），
        //   所以只比修订的写法放得过去，只有比草稿编号的检查能挡住：停下提示「草稿已变化」，不写 D2、不再建版本。
        //   页面上比草稿编号的地方有两处：assertIdentity（sysbuild-packages.js:386，写之前先比列表里的草稿）与 expectation.check 的编号兜底（:79-80，保存之前再比一次）。
        //   变异 fb2g-quick-overall-identity-removed 把整个 expectation 换成什么都不比的空壳（两处同时放开），所以「提示、写请求为空、D2 修订与状态不变、版本数不变」都有变异背书。
        [FB2G_QUICK_REPLACED, async (page) => {
            const { pid, overall, required } = await overallReady('FB2g草稿被替换');
            const pkgId = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'overall' }, 201)).package.id;
            const d1 = (await api(people.pm, 'POST', '/packages/' + pkgId + '/versions', {}, 201)).version;
            const d1Open = await api(people.pm, 'GET', '/package-versions/' + d1.id);
            await visit(page, '#project=' + pid + '&tab=plan&node=' + overall.id + '&card=project-plan');
            await page.locator('.sbui-drawer').getByRole('button', { name: '一键发起需求与计划双确认', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="text"]').fill('FB2g 旧弹窗里写的正文');
            // 另一个会话把 D1 发起又撤回，再新建 D2，并把 D2 的快照改回 D1 打开时的样子
            await api(people.pm, 'PATCH', '/package-versions/' + d1.id, { snapshot_json: { ...d1Open.snapshot_json, text: 'FB2g 他人发起的正文', material_version_ids: [required.id] } });
            await api(people.pm, 'POST', '/package-versions/' + d1.id + '/submit', {});
            await api(people.pm, 'POST', '/package-versions/' + d1.id + '/withdraw', { reason: 'FB2g 撤回后另建草稿' });
            const d2 = (await api(people.pm, 'POST', '/packages/' + pkgId + '/versions', {}, 201)).version;
            await api(people.pm, 'PATCH', '/package-versions/' + d2.id, { snapshot_json: d1Open.snapshot_json });
            const d2Before = await api(people.pm, 'GET', '/package-versions/' + d2.id);
            assert.notStrictEqual(d2.id, d1.id, '前置：新草稿与旧草稿编号不同');
            assert.deepStrictEqual(d2Before.snapshot_json, d1Open.snapshot_json, '前置：新草稿的正文与旧草稿打开时相同');
            assert.strictEqual(d2Before.version.revision, d1Open.version.revision, '前置：新草稿的修订标识与旧草稿打开时相同');
            const writes = [];
            page.on('request', (r) => { if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(r.method()) && r.url().includes('/api/sysbuild/')) writes.push(r.method() + ' ' + new URL(r.url()).pathname); });
            const versionCount = async () => (await api(people.pm, 'GET', '/projects/' + pid + '/packages')).packages.find((p) => p.type === 'overall').versions.length;
            const before = await versionCount();
            await dialog.getByRole('button', { name: '保存并发起双确认', exact: true }).click();
            await target('fb2g-quick-draft-replaced', async () => {
                // 先等任一提示出现（错误或成功都算），再断言「没写任何东西」，最后才核提示文字：检查被放开时成功提示出现、写请求已发出，红灯落在写请求断言上
                await page.locator('#sbuiNotice .sbui-notice').first().waitFor({ timeout: 8000 });
                assert.deepStrictEqual(writes, [], '编号不同的新草稿：旧弹窗不得写任何东西，实际 ' + JSON.stringify(writes));
                await page.locator('#sbuiNotice .sbui-notice.error').getByText('草稿已变化（已被发起、撤回或替换），请刷新后重试', { exact: true }).waitFor({ timeout: 8000 });
                assert.strictEqual(await versionCount(), before, '没有新建草稿 / 新增版本');
                const after = await api(people.pm, 'GET', '/package-versions/' + d2.id);
                assert.strictEqual(after.version.revision, d2Before.version.revision, '新草稿的修订没有被旧弹窗改动');
                assert.strictEqual(after.version.status, 'draft', '新草稿仍是草稿（没有被旧弹窗发起）');
            });
        }],
        // FB-2g 第三节 X3（315 M2）：验收弹窗在「上传新的验收记录附件」模式下，绑定的草稿在打开之后被发起又撤回（列表里已没有草稿）——
        //   点发起必须停在上传之前：不暂存附件、不建材料版本、不写草稿 / 不建版本。
        [FB2G_QUICK_ACCEPT_GONE, async (page) => {
            // 批次验收包只有批次进入进行中才能提交：先把需求与计划确认走完（立项生效 → 需求与计划发起并由各确认人确认），再建验收草稿
            const ready = await overallReady('FB2g验收草稿失效');
            await confirmScope(ready.pid);
            const node = ready.plan.nodes.find((n) => n.template_key === 'b_golive' && n.is_golive_milestone);
            const accPkg = (await api(people.pm, 'POST', '/projects/' + ready.pid + '/packages', { type: 'batch_accept', batch_id: node.batch_id }, 201)).package.id;
            const accVid = (await api(people.pm, 'POST', '/packages/' + accPkg + '/versions', {}, 201)).version.id;
            await api(people.pm, 'PATCH', '/package-versions/' + accVid, { snapshot_json: { text: 'FB2g 已有草稿里的验收正文' } });
            const fx = { pid: ready.pid, node, draft: { pkg: accPkg, vid: accVid } };
            const dialog = await openAcceptDialog(page, fx);
            // FB-2j M4（327）：写请求监听与附件基线在「选文件」之前登记 / 读取（选文件、填正文阶段若有写入也要被看见）；监听挂到用例结束。这两个监听只收页面发出的请求，下面用 api() 在 node 侧做的发起 / 撤回不会混进来。
            const writes = [];
            page.on('request', (r) => { if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(r.method()) && r.url().includes('/api/sysbuild/')) writes.push(r.method() + ' ' + new URL(r.url()).pathname); });
            // FB-2h T18（320 M4）：按实际端点监听三类被禁止的写入——附件暂存（POST …/attachments/stage，见 FB2G_UPLOAD_KEY 同一端点）、材料版本（POST /nodes/<编号>/materials/acceptance-record/versions）、草稿写入（PATCH /package-versions/<编号>）。
            const forbidden = [];
            page.on('request', (r) => {
                const pathname = new URL(r.url()).pathname;
                if (r.method() === 'POST' && pathname.endsWith('/attachments/stage')) forbidden.push('暂存附件');
                if (r.method() === 'POST' && pathname === '/api/sysbuild/nodes/' + fx.node.id + '/materials/acceptance-record/versions') forbidden.push('建材料版本');
                if (r.method() === 'PATCH' && /\/api\/sysbuild\/package-versions\/\d+$/.test(pathname)) forbidden.push('写草稿');
            });
            // FB-2i B5（323）：写请求监听（writes / forbidden）从点击一直挂到用例结束——提交动作、提示出现、状态回读都做完之后再查一遍（迟到的写入不能漏）；
            //   再加服务端暂存记录核对：本项目的附件记录数与点击前一致，且没有这个文件名的记录（暂存附件落在 sysbuild_attachments，读不到请求也能从库里看出上传发生过）。
            const stagedCount = async () => (await sql(env.dbPath, 'SELECT COUNT(*) AS n FROM sysbuild_attachments WHERE project_id = ?', [fx.pid]))[0].n;
            const stagedByName = async () => (await sql(env.dbPath, 'SELECT COUNT(*) AS n FROM sysbuild_attachments WHERE project_id = ? AND original_name = ?', [fx.pid, 'fb2g-验收失效.txt']))[0].n; // 预筛 L2：按本用例的项目圈定，不按文件名查全库（别的用例同名文件不会误伤）
            const stagedAtOpen = await stagedCount();
            assert.strictEqual(await stagedByName(), 0, '前置：库里没有这个文件名的附件记录');
            await dialog.locator('[name="text"]').fill('FB2g 打开弹窗后写的验收结论');
            await dialog.locator('[name="files"]').setInputFiles({ name: 'fb2g-验收失效.txt', mimeType: 'text/plain', buffer: Buffer.from('FB2g 草稿失效后不应上传') });
            assert.strictEqual(await dialog.locator('[name="acc_mode"]').inputValue(), 'upload', '前置：弹窗在上传模式');
            assert.strictEqual(await stagedCount(), stagedAtOpen, '前置：选文件本身不会暂存附件（服务端附件记录数不变）');
            assert.deepStrictEqual([writes, forbidden], [[], []], '前置：选文件、填正文阶段页面没有发出任何写请求');
            await T.preparePairVersion(fx.pid, fx.draft.vid, 'batch_accept');
            await api(people.pm, 'POST', '/package-versions/' + fx.draft.vid + '/submit', {});
            await api(people.pm, 'POST', '/package-versions/' + fx.draft.vid + '/withdraw', { reason: 'FB2g 撤回后弹窗绑定的草稿失效' });
            const listed = (await api(people.pm, 'GET', '/projects/' + fx.pid + '/packages')).packages.find((p) => p.type === 'batch_accept' && p.batch_id === fx.node.batch_id);
            assert.strictEqual(listed.versions.filter((v) => v.status === 'draft').length, 0, '前置：列表里已没有草稿');
            const stagedBefore = await stagedCount(); // 点击前的基线：node 侧 preparePairVersion 自己暂存过附件，所以基线在这些准备做完之后读
            assert.deepStrictEqual([writes, forbidden], [[], []], '前置：准备阶段页面没有发出任何写请求');
            const staleNoticeBox = page.locator('#sbuiNotice .sbui-notice.error').getByText('草稿已变化（已被发起、撤回或替换），请刷新后重试', { exact: true });
            // FB-2l M3（330）/ FB-2o M1（333）：结束信号绑定到本次提交的表单——点击前从提交按钮定位关联表单（button.form），并在其上装「忙锁曾进入」探针；处理结束 = 本次点击之后忙锁曾进入、且旧表单句柄上的标记之后明确写回 'false'（属性被移除不算）（FB-2q M1/M2：点击用探针取得的同一个按钮句柄，不把「表单已卸载」当完成；见 armBusyProbe / waitBusyDone）
            const submitButton = dialog.getByRole('button', { name: '保存并发起验收确认', exact: true });
            const busyProbe = await armBusyProbe(page, submitButton, dialog.locator('[name="text"]'), 'fb2g-quick-accept');
            await busyProbe.click(); // FB-2q M1：点击探针绑定时取得的同一个按钮句柄；FB-2y M3：同步 click() 并立即读忙锁
            // 等操作结束（提示出现）或出现首个被禁止的写入——两者任一出现就先断言无写入，再核提示（写入发生时提示可能永远不出现，不能先等提示）
            for (let i = 0; i < 80 && forbidden.length === 0 && (await staleNoticeBox.count()) === 0; i += 1) await page.waitForTimeout(100);
            await target('fb2g-quick-accept-no-upload', async () => {
                assert.deepStrictEqual(forbidden, [], '绑定的草稿已失效：不得暂存附件 / 建材料版本 / 写草稿，实际 ' + JSON.stringify(forbidden));
                assert.deepStrictEqual(writes, [], '绑定的草稿已失效：任何写请求都不该发出，实际写请求 ' + JSON.stringify(writes));
                assert.strictEqual(await stagedCount(), stagedBefore, '服务端没有新增暂存附件记录（点击前 ' + stagedBefore + '）');
                assert.strictEqual(await stagedByName(), 0, '服务端没有这个文件名的附件记录');
            });
            await target('fb2h-quick-accept-notice', async () => {
                await staleNoticeBox.waitFor({ timeout: 8000 });
                const after = (await api(people.pm, 'GET', '/projects/' + fx.pid + '/packages')).packages.find((p) => p.type === 'batch_accept' && p.batch_id === fx.node.batch_id);
                assert.strictEqual(after.versions.length, listed.versions.length, '没有新建草稿 / 新增版本');
                // 状态回读做完之后的最终核对：监听一直挂着，迟到的写入 / 暂存也要落在这里
                //   FB-2j M4：用可观测的处理结束信号代替固定等待——提示已出现（上面），再等提交中的表单标记消失（按钮恢复可用 / 弹窗收场），处理已结束才做最终核对
                //   FB-2l M3：结束信号绑定本次提交的表单（busyProbe.form）；数据库回读（附件数、同名附件）先做，禁止写入与写请求为空放在全部回读之后作为最后两次断言
                await waitBusyDone(page, busyProbe, 'fb2g-quick-accept');
                assert.strictEqual(await stagedCount(), stagedBefore, '收尾再查：服务端没有新增暂存附件记录');
                assert.strictEqual(await stagedByName(), 0, '收尾再查：服务端没有这个文件名的附件记录');
                assert.deepStrictEqual(forbidden, [], '收尾再查：不得暂存附件 / 建材料版本 / 写草稿，实际 ' + JSON.stringify(forbidden));
                assert.deepStrictEqual(writes, [], '收尾再查：任何写请求都不该发出，实际写请求 ' + JSON.stringify(writes));
            });
        }],
        // FB-2i D1（预筛）：快捷弹窗绑定的是「打开时所见」的草稿，而打开时读到的草稿详情里没有修订（页面数据不完整）——
        //   点发起必须在任何上传 / 写入之前停下并提示「页面数据不完整，请刷新后再操作」，不能拿提交时重读到的修订顶替「打开时所见」（那样别人在打开之后的改动查不出来）。
        //   FB-2j H2（327）：路由替身只改写「打开弹窗时」那一次草稿详情 GET（计数：第 1 次删掉 version.revision，之后原样返回真实修订），并断言恰好改写 1 次——
        //   此前每次读取都删修订，「提交时重读草稿、拿重读到的修订顶替打开时所见」的缺陷读到的同样没有修订，测试照绿。现在重读是真实修订，这类缺陷会放行上传 / 写草稿而判红。
        //   变异 fb2i-quick-open-without-revision-continues 去掉 draftExpectation.assertIdentity 里的这道停下：上传模式下会先暂存附件，红在暂存 / 写草稿断言上；
        //   变异 fb2j-quick-open-revision-from-detail-reread 改成「提交时重读草稿详情、拿重读到的修订顶替打开时所见」：这才是 H2 的证据（修复前结构下存活、新结构下放行而判红，首红同一目标标签）；
        //   fb2j-quick-open-revision-from-reread（拿列表行的修订顶替）只是补充，旧结构下同样会红，不证明 H2。
        //   expectation.check 里没有再放一道同样的停下：两个快捷弹窗都是先 assertIdentity、后 check，同一条件在 check 里不可达，放进去只是没有断言的死代码。
        [FB2I_QUICK_OPEN_NO_REV, async (page) => {
            const fx = await acceptFixture('FB2i弹窗打开无修订', { draft: true });
            const draftUrl = new RegExp('/api/sysbuild/package-versions/' + fx.draft.vid + '(\\?.*)?$');
            // 先加载页面、打开阶段卡片，再装替身并点开弹窗：替身计到的第 1 次草稿详情 GET 就是「打开弹窗时」的那一次
            await visit(page, '#project=' + fx.pid + '&tab=plan&node=' + fx.node.id);
            const stageDrawer = await openStageCard(page, '验收记录与确认');
            let draftGets = 0;
            let rewrites = 0;
            await page.route(draftUrl, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                // FB-2l M2（330）：序号在处理器入口取成局部值——共享计数在 await fetch / json 之后再比，第二个 GET 在第一个等待期间进入时第一个响应也会跳过改写。
                //   只有本次请求是第 1 个匹配的 GET 才 fetch + 改写；之后的 GET 直接放行（不经解析与重新封装）
                const n = ++draftGets;
                if (n !== 1) return route.continue();
                const reply = await route.fetch();
                const json = await reply.json();
                delete json.version.revision; rewrites += 1;
                return route.fulfill({ response: reply, json });
            });
            await stageDrawer.getByRole('button', { name: '一键发起验收确认', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.getByRole('button', { name: '保存并发起验收确认', exact: true }).waitFor();
            //   FB-2j LOW①：打开弹窗之后草稿详情 GET 恰好 1 次，且被改写的就是这 1 次（读取总数与改写数一起断言，不只数改写次数）
            assert.deepStrictEqual([draftGets, rewrites], [1, 1], '前置：打开弹窗后草稿详情恰读 1 次且被改写的就是它，实际 [读取 ' + draftGets + '，改写 ' + rewrites + ']');
            // FB-2j M4（327）：写请求监听与附件基线在「选文件」之前登记 / 读取，监听挂到用例结束
            const writes = [];
            const forbidden = [];
            page.on('request', (r) => {
                const pathname = new URL(r.url()).pathname;
                if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(r.method()) && pathname.startsWith('/api/sysbuild/')) writes.push(r.method() + ' ' + pathname);
                if (r.method() === 'POST' && pathname.endsWith('/attachments/stage')) forbidden.push('暂存附件');
                if (r.method() === 'POST' && pathname === '/api/sysbuild/nodes/' + fx.node.id + '/materials/acceptance-record/versions') forbidden.push('建材料版本');
                if (r.method() === 'PATCH' && /\/api\/sysbuild\/package-versions\/\d+$/.test(pathname)) forbidden.push('写草稿');
            });
            const stagedCount = async () => (await sql(env.dbPath, 'SELECT COUNT(*) AS n FROM sysbuild_attachments WHERE project_id = ?', [fx.pid]))[0].n;
            const stagedBefore = await stagedCount();
            await dialog.locator('[name="text"]').fill('FB2i 打开弹窗后写的验收结论');
            await dialog.locator('[name="files"]').setInputFiles({ name: 'fb2i-打开无修订.txt', mimeType: 'text/plain', buffer: Buffer.from('FB2i 页面数据不完整时不应上传') });
            assert.strictEqual(await dialog.locator('[name="acc_mode"]').inputValue(), 'upload', '前置：弹窗在上传模式');
            assert.deepStrictEqual([writes, forbidden], [[], []], '前置：选文件、填正文阶段页面没有发出任何写请求');
            const incomplete = page.locator('#sbuiNotice .sbui-notice.error').getByText('页面数据不完整，请刷新后再操作', { exact: false });
            // FB-2l M3（330）/ FB-2o M1（333）：同上——从提交按钮定位关联表单并装「忙锁曾进入」探针，处理结束 = 本次点击之后忙锁曾进入、且旧表单句柄上的标记之后明确写回 'false'（属性被移除不算；点击用同一个按钮句柄）
            const submitButton = dialog.getByRole('button', { name: '保存并发起验收确认', exact: true });
            const busyProbe = await armBusyProbe(page, submitButton, dialog.locator('[name="text"]'), 'fb2i-quick-open-no-rev');
            await busyProbe.click(); // FB-2q M1：同一个按钮句柄；FB-2y M3：同步 click() 并立即读忙锁
            for (let i = 0; i < 80 && forbidden.length === 0 && (await incomplete.count()) === 0; i += 1) await page.waitForTimeout(100);
            await target('fb2i-quick-open-without-revision-stops', async () => {
                assert.deepStrictEqual(forbidden, [], '打开时没有草稿修订：不得暂存附件 / 建材料版本 / 写草稿，实际 ' + JSON.stringify(forbidden));
                await incomplete.first().waitFor({ timeout: 8000 });
                await waitBusyDone(page, busyProbe, 'fb2i-quick-open-no-rev');
                // 处理结束之后先做状态回读（数据库附件数、替身改写次数），写请求为空放在全部回读之后作为最后一次断言（FB-2l M3）
                assert.strictEqual(await stagedCount(), stagedBefore, '服务端没有新增暂存附件记录');
                assert.strictEqual(rewrites, 1, '替身始终只改写过打开弹窗时的那 1 次，实际 ' + rewrites + ' 次');
                assert.deepStrictEqual(forbidden, [], '收尾再查：打开时没有草稿修订：不得暂存附件 / 建材料版本 / 写草稿，实际 ' + JSON.stringify(forbidden));
                assert.deepStrictEqual(writes, [], '打开时没有草稿修订：任何写请求都不该发出，实际 ' + JSON.stringify(writes));
            });
        }],
        // FB-2e F12（308 M4）：「选入最新立项依据」用页面渲染时的草稿修订与快照写，点击时不现读：别人期间改过草稿则服务端 409，对方的正文不被覆盖
        [FB2E_SELECT_LATEST, async (page) => {
            const pid = await project('FB2e选入最新依据_' + suffix);
            await assignParty(pid, 'demand', 'FB2e选入依据需求部门', people.owner, people.delegate);
            const pkg = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'initiation' }, 201)).package.id;
            const vid = (await api(people.pm, 'POST', '/packages/' + pkg + '/versions', {}, 201)).version.id;
            const basis = await addBasis(pid);
            // 草稿先存一份自己的正文：页面表单预填的内容要与已存草稿一致，「选入最新依据」才直接写草稿（有未存改动时只勾选、不写）
            const initial = await api(people.pm, 'GET', '/package-versions/' + vid);
            await api(people.pm, 'PATCH', '/package-versions/' + vid, { snapshot_json: { ...initial.snapshot_json, text: 'FB2e 草稿原正文' }, expected_revision: initial.version.revision });
            const rev0 = (await api(people.pm, 'GET', '/package-versions/' + vid)).version.revision;
            await visit(page, '#project=' + pid + '&tab=packages&version=' + vid);
            const addButton = page.getByRole('button', { name: '选入最新立项依据', exact: true });
            await addButton.waitFor();
            // 页面已经展示草稿之后，另一个账号改了草稿正文
            const current = await api(people.pm, 'GET', '/package-versions/' + vid);
            await api(people.superAdmin, 'PATCH', '/package-versions/' + vid, { snapshot_json: { ...current.snapshot_json, text: 'FB2e 他人改写的草稿正文' } });
            const patchRequest = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith('/package-versions/' + vid));
            patchRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const patchResponse = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/package-versions/' + vid));
            patchResponse.catch(() => {});
            await addButton.click();
            const sent = (await patchRequest).postDataJSON();
            const response = await patchResponse;
            await target('fb2e-select-latest-revision', async () => {
                assert.strictEqual(sent.expected_revision, rev0, '选入最新依据带页面打开时所见的修订，实际 ' + sent.expected_revision);
                assert.strictEqual(response.status(), 409, '他人期间改过草稿，服务端 409');
                await page.locator('#sbuiNotice .sbui-notice.error').getByText('草稿已被他人修改，请刷新后重试', { exact: true }).waitFor();
                const after = await api(people.pm, 'GET', '/package-versions/' + vid);
                assert.strictEqual(after.snapshot_json.text, 'FB2e 他人改写的草稿正文', '他人的正文没有被覆盖');
                assert.ok(!(after.snapshot_json.material_version_ids || []).includes(basis.id), '依据没有被写进他人改过的草稿');
            });
            // FB-2i D1（预筛）：立项草稿页的两个「只保存」入口（「选入最新立项依据」sysbuild-packages.js 的补选处理函数、「保存本版草稿」initiationEditor 的表单提交）——
            //   页面读到的草稿详情里没有 version.revision（页面数据不完整）时在任何请求之前停下：不发 PATCH，提示「页面数据不完整，请刷新后再操作」（不再省略 expected_revision 照发）。
            //   路由替身只改 GET 回包（删掉 version.revision），其余是真实后端；重载之后页面按「没有修订」的草稿渲染。
            const draftUrl = new RegExp('/api/sysbuild/package-versions/' + vid + '(\\?.*)?$');
            const draftPatches = [];
            const onDraftPatch = (r) => { if (r.method() === 'PATCH' && new URL(r.url()).pathname.endsWith('/package-versions/' + vid)) draftPatches.push(r.method() + ' ' + new URL(r.url()).pathname); };
            await page.route(draftUrl, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                const reply = await route.fetch();
                const json = await reply.json();
                delete json.version.revision;
                return route.fulfill({ response: reply, json });
            });
            page.on('request', onDraftPatch);
            try {
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.locator('#sbuiView[aria-busy="false"]').waitFor({ timeout: 30000 });
                await addButton.click();
                await target('fb2i-select-latest-no-revision-no-request', async () => {
                    await page.getByText('页面数据不完整，请刷新后再操作', { exact: false }).first().waitFor({ timeout: 8000 });
                    await page.waitForTimeout(300);
                    assert.deepStrictEqual(draftPatches, [], '取不到页面所见的草稿修订：「选入最新立项依据」不得发出 PATCH，实际 ' + JSON.stringify(draftPatches));
                });
                await page.evaluate(() => document.getElementById('sbuiNotice').replaceChildren());
                await page.getByRole('button', { name: '保存本版草稿', exact: true }).click();
                await target('fb2i-initiation-save-no-revision-no-request', async () => {
                    await page.getByText('页面数据不完整，请刷新后再操作', { exact: false }).first().waitFor({ timeout: 8000 });
                    await page.waitForTimeout(300);
                    assert.deepStrictEqual(draftPatches, [], '取不到页面所见的草稿修订：「保存本版草稿」不得发出 PATCH，实际 ' + JSON.stringify(draftPatches));
                });
            } finally {
                page.off('request', onDraftPatch);
                await page.unroute(draftUrl);
            }
        }],
        // FB-2e F18（309 M7）：复核提醒带页面所见那次提交的事件编号；打开页面后开发又补充提交了，点提醒遇 409（无 block_code）整页重绘并提示服务端原因
        [FB2E_REVIEW_REMIND, async (page) => {
            const pid = await project('FB2e复核提醒_' + suffix);
            await addMember(pid, people.member);
            await assignParty(pid, 'demand', 'FB2e复核提醒需求部门', people.owner, people.delegate);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const task = (await api(people.pm, 'POST', '/nodes/' + node.id + '/tasks', { title: 'FB2e复核提醒任务', assignee_user_id: people.member.id }, 201)).task;
            await api(people.member, 'POST', '/tasks/' + task.id + '/submit-review', { text: 'FB2e 第一次提交说明', attachment_ids: [] });
            const seen = (await api(people.pm, 'GET', '/tasks/' + task.id)).task.review.latest_submission.event_id;
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&work_task=' + task.id);
            const remind = page.getByRole('button', { name: '通知复核', exact: true });
            await remind.waitFor();
            await page.locator('.sbui-panel').first().evaluate((el) => { el.dataset.fb2eKept = '1'; });
            const reviewEvent = (await api(people.pm, 'GET', '/tasks/' + task.id)).task.review.latest_review_event_id;
            await api(people.member, 'POST', '/tasks/' + task.id + '/submit-review', { text: 'FB2e 补充提交说明', attachment_ids: [], expected_review_event_id: reviewEvent });
            const request = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/tasks/' + task.id + '/notify-review'));
            request.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const response = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/tasks/' + task.id + '/notify-review'));
            response.catch(() => {});
            await remind.click();
            const body = (await request).postDataJSON();
            await target('fb2e-review-remind-binding', async () => assert.strictEqual(body.expected_submission_event_id, seen, '复核提醒要带页面所见那次提交的事件编号，实际 ' + JSON.stringify(body)));
            assert.strictEqual((await response).status(), 409, '前置：提交已更新，服务端 409');
            await target('fb2e-review-remind-409', async () => {
                await page.locator('#sbuiNotice .sbui-notice.error').getByText('这条任务的提交已更新', { exact: false }).waitFor();
                assert.strictEqual(await page.locator('.sbui-panel[data-fb2e-kept="1"]').count(), 0, '页面已整页重绘');
                // FB-2g 第三节 Y12 ③：被拒的提醒没有写出任何发送意图
                assert.strictEqual((await sql(env.dbPath, "SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id = ? AND purpose = 'work_task_review_notify'", [pid]))[0].n, 0, '被拒的提醒没有写发送意图');
            });
            // FB-2g 第三节 X4（310 H1 / 315 重发路径）：第一轮已提醒送达后页面给「确认重发复核提醒」；打开重发确认框之后，另一个会话让任务进入第二轮并已提醒第二轮，
            //   再点旧确认框的「确认再次发送」——请求要同时带 force_resend: true 与第一轮的提交事件编号，服务端真 409（不对新一轮重发），页面重绘到第二轮。
            // 预筛 L9：只绑真实收件人——需求方有代表人时复核提醒的收件人是代表人（work.js resolveReviewRecipients：responsibleUser 优先，没有才取负责人），负责人不收；
            //   只去掉负责人的绑定，代表人的绑定是复核提醒送达（页面才给「确认重发复核提醒」）的前置，不能去掉
            await bindDingDirect(people.delegate);
            const pid2 = await project('FB2g复核重发_' + suffix);
            await addMember(pid2, people.member);
            await assignParty(pid2, 'demand', 'FB2g复核重发需求部门', people.owner, people.delegate);
            const node2 = (await api(people.pm, 'GET', '/projects/' + pid2 + '/plan')).nodes.find((n) => n.template_key === 'p_initiation');
            const task2 = (await api(people.pm, 'POST', '/nodes/' + node2.id + '/tasks', { title: 'FB2g复核重发任务', assignee_user_id: people.member.id }, 201)).task;
            await api(people.member, 'POST', '/tasks/' + task2.id + '/submit-review', { text: 'FB2g 第一轮提交说明', attachment_ids: [] });
            const round1 = (await api(people.pm, 'GET', '/tasks/' + task2.id)).task.review.latest_submission.event_id;
            await visit(page, '#project=' + pid2 + '&tab=plan&node=' + node2.id + '&work_task=' + task2.id);
            const firstRemind = page.getByRole('button', { name: '通知复核', exact: true });
            await firstRemind.waitFor();
            const firstReply = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/tasks/' + task2.id + '/notify-review'), { timeout: 8000 });
            firstReply.catch(() => {});
            await firstRemind.click();
            assert.strictEqual((await firstReply).status(), 200, '前置：第一轮提醒送达');
            const resend = page.getByRole('button', { name: '确认重发复核提醒', exact: true });
            await resend.waitFor({ timeout: 8000 });
            await resend.click();
            const resendDialog = page.locator('#sbuiDialog');
            await resendDialog.getByRole('button', { name: '确认再次发送', exact: true }).waitFor();
            // 另一个会话：开发补充提交（第二轮），并已提醒第二轮
            const reviewEvent2 = (await api(people.pm, 'GET', '/tasks/' + task2.id)).task.review.latest_review_event_id;
            await api(people.member, 'POST', '/tasks/' + task2.id + '/submit-review', { text: 'FB2g 第二轮提交说明', attachment_ids: [], expected_review_event_id: reviewEvent2 });
            const round2 = (await api(people.pm, 'GET', '/tasks/' + task2.id)).task.review.latest_submission.event_id;
            assert.notStrictEqual(round2, round1, '前置：第二轮的提交事件编号与第一轮不同');
            await api(people.pm, 'POST', '/tasks/' + task2.id + '/notify-review', { expected_submission_event_id: round2 });
            const intentCount = async () => (await sql(env.dbPath, "SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id = ? AND purpose = 'work_task_review_notify'", [pid2]))[0].n;
            const intentsBefore = await intentCount();
            assert.strictEqual(await page.getByText('FB2g 第二轮提交说明').count(), 0, '前置：页面还停在第一轮，看不到第二轮的提交说明');
            const resendRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/tasks/' + task2.id + '/notify-review'), { timeout: 8000 });
            const resendReply = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/tasks/' + task2.id + '/notify-review'), { timeout: 8000 });
            resendRequest.catch(() => {});
            resendReply.catch(() => {});
            await resendDialog.getByRole('button', { name: '确认再次发送', exact: true }).click();
            const resendBody = (await resendRequest).postDataJSON();
            await target('fb2e-review-resend-binding', async () => {
                assert.strictEqual(resendBody.force_resend, true, '重发请求带 force_resend: true，实际 ' + JSON.stringify(resendBody));
                assert.strictEqual(resendBody.expected_submission_event_id, round1, '重发请求仍带页面所见的第一轮提交事件编号 ' + round1 + '，实际 ' + JSON.stringify(resendBody));
            });
            await target('fb2e-review-resend-409', async () => {
                const reply = await resendReply;
                assert.strictEqual(reply.status(), 409, '第二轮已提醒：旧确认框的重发被服务端拒绝，实际 ' + reply.status());
                const reason = (await reply.json()).message;
                assert.ok(reason && reason.includes('这条任务的提交已更新'), '回包带原因：' + reason);
                await resendDialog.waitFor({ state: 'hidden' });
                await page.locator('#sbuiNotice .sbui-notice.error').getByText(reason, { exact: false }).first().waitFor();
                await page.getByText('FB2g 第二轮提交说明').first().waitFor({ timeout: 8000 });
                assert.strictEqual(await intentCount(), intentsBefore, '被拒绝的重发没有新增发送意图');
            });
        }],
        // FB-2e F20（310 M4）：写成功后重绘页面读取失败（路由替身让项目详情读取回 500）时，成功提示补「页面刷新失败，请手动刷新」，不让用户以为页面已是最新
        [FB2E_REDRAW_FAIL, async (page) => {
            const pid = await project('FB2e重绘失败_' + suffix);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const overall = plan.nodes.find((n) => n.template_key === 'p_overall');
            const att = await stageAttachment(pid, 'fb2e-redraw.txt', 'FB2e 原始需求附件');
            await api(people.pm, 'POST', '/nodes/' + overall.id + '/materials/raw-requirements/versions', { body: 'FB2e 原始诉求', attachment_ids: [att] }, 201);
            await visit(page, '#project=' + pid + '&tab=plan&node=' + overall.id + '&card=requirements-document');
            const ack = page.locator('.sbui-drawer').getByRole('button', { name: '✓ 已阅并接手整理', exact: true });
            await ack.waitFor();
            const detailUrl = new RegExp('/api/sysbuild/projects/' + pid + '(\\?.*)?$');
            await page.route(detailUrl, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_INTERNAL', message: 'FB2e 模拟读取失败' }) });
            });
            await ack.click();
            await target('fb2e-redraw-failed-suffix', async () => {
                // FB-2g G14：提示现在是「写入结果（页面刷新失败，请手动刷新）」加一行读取失败的原因（两者同时显示），不再是单独一句——按包含匹配
                await page.locator('#sbuiNotice .sbui-notice').filter({ hasText: '已确认收悉原始需求，请继续整理并上传完整需求文档。（页面刷新失败，请手动刷新）' }).first().waitFor();
            });
            await page.unroute(detailUrl);
            // FB-2g G4（313 M4）：错误语气同样补后缀——收悉请求被替身回 409（带服务端原因），409 之后的整页重绘读取又失败（项目详情 500）：提示里要同时有服务端原因与「页面刷新失败」，且仍是错误样式
            const pid2 = await project('FB2g重绘失败错误语气_' + suffix);
            const plan2 = await api(people.pm, 'GET', '/projects/' + pid2 + '/plan');
            const overall2 = plan2.nodes.find((n) => n.template_key === 'p_overall');
            const att2 = await stageAttachment(pid2, 'fb2g-redraw.txt', 'FB2g 原始需求附件');
            await api(people.pm, 'POST', '/nodes/' + overall2.id + '/materials/raw-requirements/versions', { body: 'FB2g 原始诉求', attachment_ids: [att2] }, 201);
            await visit(page, '#project=' + pid2 + '&tab=plan&node=' + overall2.id + '&card=requirements-document');
            const ack2 = page.locator('.sbui-drawer').getByRole('button', { name: '✓ 已阅并接手整理', exact: true });
            await ack2.waitFor();
            const detailUrl2 = new RegExp('/api/sysbuild/projects/' + pid2 + '(\\?.*)?$');
            await page.route('**/raw-requirements/ack', async (route) => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_STATE', message: 'FB2g 原始需求已变化，请核对最新版本' }) }));
            await page.route(detailUrl2, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_INTERNAL', message: 'FB2g 模拟读取失败' }) });
            });
            await ack2.click();
            await target('fb2g-redraw-failed-error-suffix', async () => {
                const notice = page.locator('#sbuiNotice .sbui-notice.error').filter({ hasText: 'FB2g 原始需求已变化，请核对最新版本' }).first();
                await notice.waitFor();
                const text = await notice.innerText();
                assert.ok(text.includes('页面刷新失败，请手动刷新'), '409 之后重绘读取失败：错误语气的提示也补「页面刷新失败」：' + text);
            });
            await page.unroute(detailUrl2);
            await page.unroute('**/raw-requirements/ack');
        }],
        // FB-2e F3 / F6（309 M2 / M3）：①一条都没发出（汇总里 in_flight / 空汇总）时提示「本次未向…发出通知：原因」，不落到「已发送」；②发送成功、名单重读失败时保留成功提示并追加「名单暂未刷新…」
        [FB2E_NOTIFY_RESULT, async (page) => {
            const pid = await project('FB2e通知结果提示_' + suffix);
            await assignParty(pid, 'demand', 'FB2e通知结果需求部门', people.owner, people.delegate);
            await submitInitiation(pid);
            await bindDingAfterAutoSend(pid, people.delegate);
            let mode = 'in-flight';
            let rosterStatus = 0; // 0 = 放行；500 / 403 = 名单重读回这个状态码
            await page.route('**/initiation/notify', async (route) => {
                if (route.request().method() !== 'POST' || mode === 'real') return route.continue();
                // FB-2g G5：再加两组「已发起立项确认」的回包——投递失败（failed: 1）与对方已发送过（already_sent: 1）
                const summary = mode === 'in-flight' ? { sent: 0, failed: 0, skipped: 0, already_sent: 0, in_flight: 1, conflict: 0, gone: 0, confirm_changed: 0 }
                    : mode === 'skipped-submitted' ? { sent: 0, failed: 0, skipped: 1, already_sent: 0, in_flight: 0, conflict: 0, gone: 0, confirm_changed: 0 }
                        : mode === 'failed-submitted' ? { sent: 0, failed: 1, skipped: 0, already_sent: 0, in_flight: 0, conflict: 0, gone: 0, confirm_changed: 0 }
                            : mode === 'already-submitted' ? { sent: 0, failed: 0, skipped: 0, already_sent: 1, in_flight: 0, conflict: 0, gone: 0, confirm_changed: 0 } : {};
                return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ submitted: ['skipped-submitted', 'failed-submitted', 'already-submitted'].includes(mode), summary }) });
            });
            await page.route('**/initiation/notifications*', async (route) => {
                if (!rosterStatus) return route.continue();
                return route.fulfill({ status: rosterStatus, contentType: 'application/json', body: JSON.stringify({ code: rosterStatus === 403 ? 'SYSBUILD_FORBIDDEN' : 'SYSBUILD_INTERNAL', message: 'FB2e 名单读取失败' }) });
            });
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const noticeRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '仅知会' }).first();
            await noticeRow.waitFor();
            const sendButton = noticeRow.getByRole('button', { name: '发送通知', exact: true });
            await sendButton.click();
            await target('fb2e-notify-not-sent', async () => {
                await page.locator('#sbuiNotice .sbui-notice.error').filter({ hasText: '发出通知：另一次发送正在进行' }).first().waitFor();
                assert.strictEqual(await page.locator('#sbuiNotice .sbui-notice').filter({ hasText: '已向「' }).count(), 0, '一条都没发出时不能出现「已向…发送」的成功句');
            });
            mode = 'empty';
            await sendButton.click();
            await target('fb2e-notify-not-sent', async () => {
                await page.locator('#sbuiNotice .sbui-notice.error').filter({ hasText: '发出通知：状态已变化，请刷新后查看' }).first().waitFor();
            });
            // FB-2e R4：跳过（skipped）不再写「当前无需发送」，改为指向「通知处理」；回包 submitted 为真（这次发送同时发起了立项确认）时句尾补「（立项确认已发起）」
            mode = 'skipped-submitted';
            await sendButton.click();
            await target('fb2e-notify-skipped-started', async () => {
                const notice = page.locator('#sbuiNotice .sbui-notice.error').filter({ hasText: '该人员暂不满足发送条件，可在「通知处理」查看原因（立项确认已发起）' }).first();
                await notice.waitFor();
                assert.ok(!(await notice.innerText()).includes('当前无需发送'), '不再写「当前无需发送」');
            });
            await noticeRow.waitFor();
            // FB-2g G5（313 M5）：自动发起已提交（submitted: true）而投递失败 / 对方已发送过时，主句保持，句尾追加「（立项确认已发起）」，不让项目经理看不到「确认已经发起」
            mode = 'failed-submitted';
            await sendButton.click();
            await target('fb2g-notify-failed-started', async () => {
                const notice = page.locator('#sbuiNotice .sbui-notice.error').filter({ hasText: '发送立项通知失败' }).first();
                await notice.waitFor();
                assert.ok((await notice.innerText()).endsWith('可稍后重试或在「通知处理」核对。（立项确认已发起）'), '失败主句之后追加发起结果：' + await notice.innerText());
            });
            await noticeRow.waitFor();
            mode = 'already-submitted';
            await sendButton.click();
            await target('fb2g-notify-already-started', async () => {
                const notice = page.locator('#sbuiNotice .sbui-notice:not(.error)').filter({ hasText: '已发送过立项通知' }).first();
                await notice.waitFor();
                assert.ok((await notice.innerText()).endsWith('无需重复发送。（立项确认已发起）'), '已发送过的主句之后追加发起结果：' + await notice.innerText());
            });
            await noticeRow.waitFor();
            mode = 'real';
            rosterStatus = 500;
            await sendButton.click();
            await target('fb2e-notify-roster-stale', async () => {
                const success = page.locator('#sbuiNotice .sbui-notice:not(.error)').filter({ hasText: '名单暂未刷新，请稍后刷新页面查看。' });
                await success.waitFor();
                assert.ok((await success.innerText()).startsWith('已向「'), '保留本次发送的成功提示：' + await success.innerText());
            });
            // FB-2e R3：名单重读遇 403 / 404 不吞成「名单暂未刷新」，交给通用错误处理（清视图并显示「当前操作不可用」）。上一步重读失败 → 页面里的名单是旧的，发送按钮仍可点；这一步用替身回包（不再真发）触发重读
            mode = 'in-flight';
            rosterStatus = 403;
            await sendButton.click();
            await target('fb2e-roster-403-not-swallowed', async () => {
                await page.getByRole('heading', { name: '当前操作不可用', exact: true }).waitFor();
            });
            rosterStatus = 0;
            await page.unroute('**/initiation/notifications*');
            await page.unroute('**/initiation/notify');
        }],
        // FB-2e F14 / F15（309 M3 / M4）：服务端判不能发起（actions.submit 非真）且没有可在表单里补救的原因时「保存并发起确认」置灰（没有原因也置灰，提示「当前不能发起确认」；能补救的正文缺失仍可点）；
        //   「保存并发起确认」在飞时普通表单提交（保存本版草稿）被忙锁拦下，不并行发第二个写请求
        [FB2E_SAVE_SUBMIT, async (page) => {
            const pid = await project('FB2e保存并发起_' + suffix);
            await assignParty(pid, 'demand', 'FB2e保存并发起需求部门', people.owner, people.delegate);
            const pkg = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'initiation' }, 201)).package.id;
            const vid = (await api(people.pm, 'POST', '/packages/' + pkg + '/versions', {}, 201)).version.id;
            // 预筛 L2：草稿要选入合格的立项依据版本，保存之后的发起请求才会成功（只上传依据、不选入草稿时发起回 409 INITIATION_BASIS_MISSING，状态断言就没有意义）
            const basis = await addBasis(pid);
            await api(people.pm, 'PATCH', '/package-versions/' + vid, { snapshot_json: { text: 'FB2e 草稿正文', material_version_ids: [basis.id] } });
            const versionUrl = new RegExp('/api/sysbuild/package-versions/' + vid + '$');
            let stub = 'none';
            await page.route(versionUrl, async (route) => {
                if (route.request().method() !== 'GET' || stub === 'none') return route.continue();
                const response = await route.fetch();
                const json = await response.json();
                json.actions = { ...json.actions, submit: false };
                if (stub === 'no-reason') delete json.submit_block;
                else json.submit_block = { block_code: 'CONFIRMATION_TEXT_MISSING', message: 'FB2e 正文缺失（表单里能补）' };
                return route.fulfill({ response, json });
            });
            const saveSubmit = () => page.getByRole('button', { name: '保存并发起确认', exact: true });
            stub = 'no-reason';
            await visit(page, '#project=' + pid + '&tab=packages&version=' + vid);
            await saveSubmit().waitFor();
            await target('fb2e-save-submit-disabled', async () => {
                assert.strictEqual(await saveSubmit().isDisabled(), true, '服务端不给发起且没有原因时置灰');
                assert.strictEqual(await saveSubmit().getAttribute('title'), '当前不能发起确认');
            });
            stub = 'fixable';
            await page.reload();
            await saveSubmit().waitFor();
            await target('fb2e-save-submit-fixable', async () => assert.strictEqual(await saveSubmit().isDisabled(), false, '表单里能补救的原因（正文缺失）不置灰'));
            stub = 'none';
            await page.reload();
            await saveSubmit().waitFor();
            await page.getByLabel(/^本版确认正文/).fill('FB2e 保存并发起互斥');
            let patches = 0;
            let release;
            const held = new Promise((resolve) => { release = resolve; });
            let reached;
            const arrived = new Promise((resolve) => { reached = resolve; });
            await page.route(/\/api\/sysbuild\/package-versions\/\d+$/, async (route) => {
                if (route.request().method() !== 'PATCH') return route.continue();
                patches += 1;
                reached();
                await held;
                return route.continue();
            });
            try { // FB-2g 第三节 X7：挂起的保存请求无论断言是否通过都放行，两个路由处理器都在 finally 里注销；等待有 8 秒上限；PATCH 计数一直守到「保存并发起」整个流程（保存 → 发起）结束
                await saveSubmit().click();
                await withTimeout(arrived, 8000, '保存请求（PATCH）');
                // FB-2e R7：等待信号绑在被断言对象上——共用表单的守卫放行后会同步把普通保存按钮的文字改成「正在提交…」，所以 requestSubmit 返回时（同一次同步执行里）按钮文字仍不是「正在提交…」= 守卫拦下了第二次提交，不靠固定等待
                const plainSaveText = await page.locator('form:has([name="text"])').evaluate((f) => { f.requestSubmit(); return f.querySelector('button[type="submit"]').textContent; });
                await target('fb2e-save-busy-lock', async () => {
                    assert.notStrictEqual(plainSaveText, '正在提交…', '保存并发起在飞时，普通保存被忙锁拦下（按钮文字不应变成「正在提交…」）');
                    assert.strictEqual(patches, 1, '只有一个 PATCH，实际 ' + patches);
                });
                // 预筛 L2：发起请求的回包监听紧挨着放行登记——保存请求被挂住期间不可能有发起请求，登记晚一点不会漏；放行之后的第一个发起回包才是被断言对象
                const submitResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/package-versions/' + vid + '/submit'), { timeout: 8000 });
                submitResponse.catch(() => {});
                release();
                const submitReply = await submitResponse; // 放行后保存完成、紧接着发起：等到发起请求的回包，流程才算结束
                await target('fb2e-save-busy-lock', async () => {
                    assert.strictEqual(submitReply.status(), 200, '前置：保存之后发起请求已回包且成功（流程结束），实际状态 ' + submitReply.status() + ' ' + await submitReply.text().catch(() => ''));
                    assert.strictEqual(patches, 1, '保存并发起流程结束之后仍只有一个 PATCH（期间没有第二个写请求溜过去），实际 ' + patches);
                });
            } finally {
                release();
                await page.unroute(/\/api\/sysbuild\/package-versions\/\d+$/);
                await page.unroute(versionUrl);
            }
        }],
        // FB-2r Q11（用户 12-05 裁定）：进度汇报「一键带入」之后切换节点，不再按文字匹配自动删除正文（原 FB2E_REPORT_IMPORT / FB2G_IMPORT_ORDER 两个用例连同它们的 9 个场景一并删除：
        //   多份、同文多处、顺序歧义、份数不足、删除提示与各种未清文案都只为旧匹配逻辑存在），改为：带入过 → 提示恰为「上次带入的内容仍在正文里，请自行核对」（非错误样式），正文与切换前逐字全等；没带入过 → 不出提示；提示后再切换不重复。
        //   保留的旧断言：带入时已有内容只是空格也要另起一行（FB-2f T28②）。
        [FB2R_REPORT_IMPORT_NOTE, async (page) => {
            const pid = await project('FB2r周报带入提示_' + suffix);
            await assignParty(pid, 'dev', 'FB2r带入开发方', people.member, null);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'b_dev');
            const date = (await api(people.pm, 'GET', '/projects/' + pid)).project.created_at.slice(0, 10);
            await api(people.pm, 'POST', '/nodes/' + node.id + '/schedule', { kind: 'plan', planned_start: date, planned_end: date }, 201);
            await api(people.pm, 'POST', '/projects/' + pid + '/entries', { node_id: node.id, form: { kind: 'report_cycle', cycle: 'weekly', first_due_on: date, note: 'FB2r 带入节奏' } }, 201);
            await api(people.pm, 'POST', '/nodes/' + node.id + '/start', {});
            for (const [title, text] of [['FB2r带入任务甲_' + suffix, '甲已办结'], ['FB2r带入任务乙_' + suffix, '乙已办结']]) {
                const created = (await api(people.pm, 'POST', '/nodes/' + node.id + '/tasks', { title, assignee_user_id: people.member.id }, 201)).task;
                await api(people.pm, 'POST', '/tasks/' + created.id + '/result', { status: 'done', text });
            }
            // FB-2s M3：要有「从一个具体节点切到另一个具体节点」的场景，就得有第二个可选的开发节点。汇报表单的节点下拉只列有汇报视图的开发节点（plan.js 的 report 非空，
            //   report-core.developmentNodeOf：每个批次只认一个开发节点），默认批次只有一个，所以第二个开发节点必须在第二个批次里；产品没有「新增批次」的接口（批次只在建项目时由模板建出），
            //   这里照接口套件的做法（sysbuild-api-suite-confirm.js「夹具第二批」、sysbuild-api-suite-golive.js 的 batch2 夹具、sysbuild-api-suite-packages.js 的补批次夹具；按内容找，不记行号），在私有测试实例库里直接补一个批次，再经产品接口 POST /batches/:bid/nodes 建一个 G3 环节的自定义节点（它在该批次里就是开发节点）。
            await sql(env.dbPath, "INSERT INTO sysbuild_batches (project_id, seq, name, is_default, status) VALUES (?, 2, 'FB2s第二批', 0, 'planning')", [pid]);
            const batch2 = (await sql(env.dbPath, 'SELECT id FROM sysbuild_batches WHERE project_id = ? AND seq = 2', [pid]))[0].id;
            const node2 = (await api(people.pm, 'POST', '/batches/' + batch2 + '/nodes', { name: 'FB2s第二批开发', g_stage: 'G3' }, 201)).node;
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id);
            await page.getByRole('button', { name: '提交进度汇报', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            const nodeControl = dialog.locator('[name="node_id"]');
            const done = dialog.locator('[name="done"]');
            await target('fb2s-report-import-two-nodes', async () => {
                await nodeControl.waitFor({ timeout: 8000 }); // 弹窗是异步建出来的；evaluateAll 在元素还没出现时返回空数组，必须先等控件出现
                const optionValues = await nodeControl.locator('option').evaluateAll((list) => list.map((o) => o.value));
                assert.deepStrictEqual(optionValues.slice().sort(), ['', String(node.id), String(node2.id)].sort(), '前置：节点下拉里有空选项和两个具体开发节点，实际 ' + JSON.stringify(optionValues));
            });
            const importButton = dialog.getByRole('button', { name: '一键带入「本期进展」', exact: true });
            const NOTE = '上次带入的内容仍在正文里，请自行核对';
            const notices = page.locator('#sbuiNotice .sbui-notice');
            // FB-2r2 LOW-7：在文档上用捕获监听数「正文控件（name=done）收到的 input 事件」——不依赖控件节点是否被重绘；clearNotice 总在每次切换节点之前调用，顺带清零计数，所以「切换之后的计数」只含切换本身引起的事件。
            await page.evaluate(() => {
                if (window.__fb2rDoneInput) return;
                window.__fb2rDoneInput = { n: 0 };
                document.addEventListener('input', (e) => { if (e.target && e.target.getAttribute && e.target.getAttribute('name') === 'done') window.__fb2rDoneInput.n += 1; }, true);
            });
            const inputCount = () => page.evaluate(() => window.__fb2rDoneInput.n);
            const clearNotice = () => page.evaluate(() => { document.getElementById('sbuiNotice').replaceChildren(); window.__fb2rDoneInput.n = 0; });
            const settle = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))); // 切换节点的 change 处理是同步的；等两帧再数提示，防止「还没渲染」被当成「没有提示」
            const expectNoteAndBody = async (bodyBefore, what) => {
                await target('fb2r-report-import-note-shown', async () => {
                    await notices.first().waitFor({ timeout: 8000 }).catch(() => { throw new Error(what + '：切换之后没有出现提示'); }); // 失败文字带场景名，变异登记可以按「哪个场景首红」核对
                    assert.strictEqual(await notices.count(), 1, what + '：只有一条提示，实际 ' + await notices.count());
                    assert.strictEqual(await notices.first().innerText(), NOTE, what + '：提示文字全等');
                    assert.strictEqual(await page.locator('#sbuiNotice .sbui-notice.error').count(), 0, what + '：提示不是错误样式');
                });
                await target('fb2r-report-import-body-kept', async () => {
                    assert.strictEqual(await done.inputValue(), bodyBefore, what + '：正文与切换前逐字全等（不删、不改）');
                });
                // FB-2r2 LOW-7：切换节点不对正文控件派发 input 事件（正文没变，不应派发 input；防以后接上依赖 input 的逻辑时被误触发——目前正文控件上没有 input 监听）；计数在切换前由 clearNotice 清零
                await target('fb2r-report-import-no-input-event', async () => {
                    const inputs = await inputCount();
                    assert.strictEqual(inputs, 0, what + '：切换节点期间正文控件收到的 input 事件数应为 0，实际 ' + inputs);
                });
            };
            // FB-2s M2：「这次切换不该有提示」的三项断言——没有提示、正文与切换前逐字全等、正文控件没收到 input 事件；每次切换之后都做，不只看最后一次。
            //   ids 默认是「没带入过」那组标签；「提示出现过、标记复位之后再切换」把提示项换成 fb2r-report-import-note-once（原标签，旧变异登记按它首红）。
            const expectNoNote = async (bodyBefore, what, ids = {}) => {
                await settle();
                await target(ids.note || 'fb2r-report-import-no-note-without-import', async () => {
                    assert.strictEqual(await notices.count(), 0, what + '：不应出现提示，实际 ' + await notices.count() + ' 条');
                });
                await target(ids.body || 'fb2r-report-import-no-note-body-kept', async () => {
                    assert.strictEqual(await done.inputValue(), bodyBefore, what + '：正文与切换前逐字全等');
                });
                await target(ids.input || 'fb2r-report-import-no-note-no-input-event', async () => {
                    const inputs = await inputCount();
                    assert.strictEqual(inputs, 0, what + '：切换节点期间正文控件收到的 input 事件数应为 0，实际 ' + inputs);
                });
            };
            // ① 没带入过：来回切换节点都不出提示，正文不动、不派发 input——两次切换各自断言（FB-2s M2）
            const front = 'FB2r 用户自己写的前文';
            await nodeControl.selectOption(String(node.id));
            await done.fill(front);
            await clearNotice();
            await nodeControl.selectOption('');
            await expectNoNote(front, '没带入过：切到空选项');
            await clearNotice();
            await nodeControl.selectOption(String(node.id));
            await expectNoNote(front, '没带入过：切回具体节点');
            // ② 带入 → 切换节点：提示恰为约定文字（非错误样式），正文逐字不变
            await importButton.waitFor();
            await clearNotice(); // 计数清零
            await importButton.click();
            // 对照（证明计数器在工作）：带入按钮自己会派发一次 input，所以点完之后计数必须大于 0；下面「切换后为 0」才不是计数器根本没挂上
            assert.ok(await inputCount() > 0, '前置：一键带入派发了 input 事件，计数器在工作，实际计数 ' + await inputCount());
            const imported = await done.inputValue();
            const importedLines = imported.split('\n');
            assert.strictEqual(importedLines.length, 3, '前置：前文 1 行 + 带入 2 行，实际 ' + JSON.stringify(imported));
            assert.strictEqual(importedLines[0], front);
            await clearNotice();
            // FB-2s M3：带入后「从一个具体节点切到另一个具体节点」（不是切到空选项）——提示、正文、input 三项断言同上；切到空选项的场景在下面 ④ ⑤ ⑥ 保留
            await nodeControl.selectOption(String(node2.id));
            await expectNoteAndBody(imported, '带入后从具体节点切到另一具体节点');
            // ③ 提示之后再切换（这次从节点乙切回节点甲，也是具体节点之间）：没有新带入就不再提示（标记已复位），正文与 input 同样断言（FB-2s M2）
            await clearNotice();
            await nodeControl.selectOption(String(node.id));
            await expectNoNote(imported, '提示之后再切换（标记已复位）', { note: 'fb2r-report-import-note-once' });
            // ④ 带入时已有内容只是空格：另起一行（FB-2f T28②）；用户在带入内容后追加文字也不影响——切换节点仍只提示、正文逐字不变
            const blockText = importedLines.slice(1).join('\n');
            await done.fill('   ');
            await importButton.waitFor();
            await importButton.click();
            const spaceImported = await done.inputValue();
            await target('fb2f-report-import-space-only', async () => {
                assert.strictEqual(spaceImported, '   \n' + blockText, '带入块另起一行（已有内容只是空格也要换行），实际 ' + JSON.stringify(spaceImported));
            });
            const edited = spaceImported + '（补充）';
            await done.fill(edited);
            await clearNotice();
            await nodeControl.selectOption('');
            await expectNoteAndBody(edited, '带入后用户追加文字再切换节点');
            // ⑤ 连续带入两次：切换节点只一条提示，正文逐字不变
            //   FB-2y（339 M1）：从空选项切回节点甲这一次回切也单独做三项断言（提示已在上一步消耗了带入标记，所以不该再有提示；正文仍是 edited、没收到 input），再清空正文准备本场景
            await clearNotice();
            await nodeControl.selectOption(String(node.id));
            await expectNoNote(edited, '带入后追加文字、提示之后从空选项切回节点甲', { note: 'fb2r-report-import-note-once' });
            await done.fill('');
            await importButton.waitFor();
            await importButton.click();
            await importButton.click();
            const twice = await done.inputValue();
            assert.strictEqual(twice.split('\n').length, 4, '前置：两次带入各 2 行，实际 ' + JSON.stringify(twice));
            await clearNotice();
            await nodeControl.selectOption('');
            await expectNoteAndBody(twice, '连续带入两次后切换节点');
            // ⑥ 带入 → 用户手动清空正文 → 切换节点（FB-2s 建议段，锁住 hasImported 只记「带入过」、不看正文现在有没有内容）：提示照常出现一次，正文保持为空，不派发 input；再切换不再提示
            //   FB-2y（339 M1）：开头从空选项切回节点甲同样单独断言（无提示、正文仍是连续带入两次的 twice、没收到 input），再清空正文
            await clearNotice();
            await nodeControl.selectOption(String(node.id));
            await expectNoNote(twice, '连续带入两次、提示之后从空选项切回节点甲', { note: 'fb2r-report-import-note-once' });
            await done.fill('');
            await importButton.waitFor();
            await importButton.click();
            assert.notStrictEqual(await done.inputValue(), '', '前置：带入之后正文非空');
            await done.fill('');
            await clearNotice();
            await nodeControl.selectOption('');
            await expectNoteAndBody('', '带入后手动清空正文再切换节点');
            await clearNotice();
            await nodeControl.selectOption(String(node.id));
            await expectNoNote('', '清空正文后提示出现过一次、再切换', { note: 'fb2r-report-import-note-once' });
        }, 'member'],
        // FB-2e R5（同 F8a）：版本页撤回遇 409（他人先撤回了这一版）→ 弹窗关闭、整页重绘、提示服务端原因；不留着旧弹窗让用户再点一次提交
        [FB2E_WITHDRAW_409, async (page) => {
            const pid = await project('FB2e撤回409_' + suffix);
            await assignParty(pid, 'demand', 'FB2e撤回需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            await visit(page, '#project=' + pid + '&tab=packages&version=' + ini.vid);
            await page.getByRole('button', { name: '撤回本版确认', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="reason"]').fill('FB2e 旧弹窗里写的撤回原因');
            await api(people.pm, 'POST', '/package-versions/' + ini.vid + '/withdraw', { reason: 'FB2e 他人先撤回了这一版' });
            // FB-2g 第三节 Y12 ③：他人撤回之后记下这一版的整行与撤回事件条数，被拒的第二次撤回不得再改它们
            const versionRow = async () => (await sql(env.dbPath, 'SELECT * FROM sysbuild_package_versions WHERE id = ?', [ini.vid]))[0];
            const withdrawEvents = async () => (await sql(env.dbPath, "SELECT COUNT(*) AS n FROM sysbuild_events WHERE project_id = ? AND object_type = 'package_version' AND object_id = ? AND event_type = 'package_version_withdrawn'", [pid, ini.vid]))[0].n;
            const rowBefore = await versionRow();
            const eventsBefore = await withdrawEvents();
            assert.strictEqual(eventsBefore, 1, '前置：他人那次撤回留下一条撤回事件，实际 ' + eventsBefore);
            const response = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/package-versions/' + ini.vid + '/withdraw'));
            response.catch(() => {});
            await dialog.getByRole('button', { name: '撤回本版确认', exact: true }).click();
            const reply = await response;
            const body = await reply.json();
            assert.strictEqual(reply.status(), 409, '前置：他人已撤回，再撤回得 409，实际 ' + reply.status() + ' ' + JSON.stringify(body));
            await target('fb2e-withdraw-409', async () => {
                await dialog.waitFor({ state: 'hidden' });
                await page.locator('#sbuiNotice .sbui-notice.error').getByText(body.message, { exact: false }).waitFor();
                assert.strictEqual(await page.getByRole('button', { name: '撤回本版确认', exact: true }).count(), 0, '页面已重绘，撤回入口随服务端状态消失');
                assert.deepStrictEqual(await versionRow(), rowBefore, '被拒的第二次撤回没有改动这一版的任何字段');
                assert.strictEqual(await withdrawEvents(), eventsBefore, '被拒的第二次撤回没有再写撤回事件');
            });
        }],
        // FB-2e R5：独立确认页「PM 改发」遇 409（他人先改发了，页面所见修订已被替代）→ 表单置为过期（控件全禁用、提示「改发未提交…」），不自动重读详情
        [FB2E_REISSUE_409, async (page) => {
            const pid = await project('FB2e改发409_' + suffix);
            await assignParty(pid, 'demand', 'FB2e改发需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            await visit(page, '#task=' + ini.task.task_id);
            await page.getByText('PM 改发给当前具备资格的人', { exact: true }).click();
            const reason = page.locator('textarea[name="reason"]').last();
            await reason.fill('FB2e 旧页面里写的改发原因');
            const seenRevision = ini.task.current_revision.id; // 打开页面（表单）时所见的修订
            const others = await api(people.pm, 'POST', '/confirm-tasks/' + ini.task.task_id + '/reissue', { reason: 'FB2e 他人先改发', revision_id: seenRevision });
            assert.notStrictEqual(others.revision.id, seenRevision, '前置：他人改发产生了新修订');
            const reissueUrl = '/confirm-tasks/' + ini.task.task_id + '/reissue';
            // FB-2g 第三节 Y1：点击之前先登记请求 / 响应监听
            const reissueRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(reissueUrl), { timeout: 8000 });
            reissueRequest.catch(() => {});
            const reissueResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(reissueUrl), { timeout: 8000 });
            reissueResponse.catch(() => {});
            await page.getByRole('button', { name: '改发并保留旧修订', exact: true }).click();
            // 请求体的 revision_id 是打开表单时所见的那一版，不是点击时现读的最新修订（现读最新会让服务端照收、409 不出现）；放在 409 前置断言之前，红灯落在这一步
            await target('fb2e-reissue-request-revision', async () => {
                const sent = (await reissueRequest).postDataJSON();
                assert.strictEqual(sent.revision_id, seenRevision, '改发请求带打开表单时所见的修订 ' + seenRevision + '（最新是 ' + others.revision.id + '），实际 ' + JSON.stringify(sent));
            });
            // FB-2f T31：前置——改发回包确为 409，并取服务端给的原因（取接口回包的 message 比对，不写死文案）
            const reissueReply = await reissueResponse;
            assert.strictEqual(reissueReply.status(), 409, '前置：他人先改发后，再改发回 409，实际 ' + reissueReply.status());
            const serverReason = (await reissueReply.json()).message;
            assert.ok(serverReason, '前置：服务端 409 回包带原因');
            await target('fb2e-reissue-409-expired', async () => {
                const notice = page.locator('#sbuiNotice .sbui-notice.error').filter({ hasText: '改发未提交。任务已变化，请返回后重新打开这条确认' });
                await notice.waitFor(); // r1：固定句之后还接服务端原因，按包含匹配
                assert.ok((await notice.innerText()).includes(serverReason), '提示里要含服务端给的原因：' + serverReason + ' / ' + await notice.innerText()); // FB-2f T31
                assert.strictEqual(await page.getByRole('button', { name: '改发并保留旧修订', exact: true }).isDisabled(), true, '409 后改发提交置灰');
                assert.strictEqual(await reason.isDisabled(), true, '409 后改发原因输入锁定');
                // FB-2g 第三节 Y12 ③：被拒的改发没有再产生新修订——这条任务最新的修订仍是他人改发出来的那一条
                const latest = await sql(env.dbPath, 'SELECT MAX(id) AS id, COUNT(*) AS n FROM sysbuild_confirm_task_revisions WHERE task_id = ?', [ini.task.task_id]);
                assert.deepStrictEqual([latest[0].id, latest[0].n], [others.revision.id, 2], '被拒的改发没有产生新修订：最新修订仍是他人改发的那条，共 2 条');
            });
        }],
        // ── FB-2f 第一节（311 H1）：展示 → 经接口推进 → 点击 → 请求体仍带页面所见的标识，真实后端回 409 ──
        // T1b：抽屉原地确认——展开核对之后 PM 经接口改发（新修订），再点提交：请求体仍带展开时那一版修订（不得点击时现读最新修订提交），服务端 409，新修订零确认。
        //   危险点：服务端要求浏览记录不早于本修订创建时间，点击时重读（GET 会写一条新浏览记录）再用新修订提交，服务端会照收——只有这条测试拦得住。
        [FB2F_INLINE_STALE, async (page) => {
            const pid = await project('FB2f抽屉确认改发_' + suffix);
            await assignParty(pid, 'demand', 'FB2f抽屉改发需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            await drawer.locator('.sbui-dtl-confirm-lazy').getByRole('button', { name: '展开核对并确认', exact: true }).click();
            const foot = drawer.locator('.sbui-dtl-confirm-foot');
            await foot.waitFor();
            await drawer.locator('.sbui-dtl-check input').check();
            // 展开之后、点击之前：PM 改发出新修订
            const seenRevision = ini.task.current_revision.id;
            const reissued = await api(people.pm, 'POST', '/confirm-tasks/' + ini.task.task_id + '/reissue', { reason: 'FB2f 展开之后改发', revision_id: seenRevision });
            assert.notStrictEqual(reissued.revision.id, seenRevision, '前置：改发产生了新修订');
            const decideUrl = '/confirm-tasks/' + ini.task.task_id + '/decide';
            const decideRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(decideUrl));
            decideRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const decideResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(decideUrl));
            decideResponse.catch(() => {});
            await foot.locator('button').first().click();
            const body = (await decideRequest).postDataJSON();
            const response = await decideResponse;
            await target('fb2f-inline-stale-binding', async () => {
                assert.strictEqual(body.revision_id, seenRevision, '请求体要带展开时所见的修订编号，不得点击时现读最新修订，实际 ' + JSON.stringify(body));
                assert.strictEqual(response.status(), 409, '展开之后被改发，服务端拒绝，实际 ' + response.status());
                await drawer.locator('div.sbui-error').filter({ hasText: '本次决定未提交' }).waitFor();
                const revisions = await sql(env.dbPath, 'SELECT status FROM sysbuild_confirm_task_revisions WHERE id = ?', [reissued.revision.id]);
                assert.strictEqual(revisions[0].status, 'pending', '新修订仍待确认');
                const confirmations = await sql(env.dbPath, 'SELECT COUNT(*) AS n FROM sysbuild_confirmations WHERE task_revision_id = ?', [reissued.revision.id]);
                assert.strictEqual(confirmations[0].n, 0, '新修订零确认');
            });
        }, 'owner'],
        // T10 + T11：①点击处理器那一层的「请先勾选确认声明」拦截（用 evaluate 去掉置灰后点击，不得发出 decide 请求）；
        //   ②经抽屉真的提交一次「提出异议」：请求体 decision / checkbox_text（与详情回包逐字相等）/ reason，成功后修订状态为有异议（读接口）
        [FB2F_INLINE_OBJECT, async (page) => {
            const pid = await project('FB2f抽屉提出异议_' + suffix);
            await assignParty(pid, 'demand', 'FB2f抽屉异议需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const decideUrl = '/confirm-tasks/' + ini.task.task_id + '/decide';
            const decideRequests = [];
            page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith(decideUrl)) decideRequests.push(r); });
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const detailResponse = page.waitForResponse((r) => r.request().method() === 'GET' && taskDetailUrl(ini.task.task_id).test(r.url()));
            detailResponse.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            await drawer.locator('.sbui-dtl-confirm-lazy').getByRole('button', { name: '展开核对并确认', exact: true }).click();
            const foot = drawer.locator('.sbui-dtl-confirm-foot');
            await foot.waitFor();
            const detail = await (await detailResponse).json();
            const submit = foot.locator('button').first();
            await target('fb2f-inline-handler-gate', async () => {
                assert.strictEqual(await submit.isDisabled(), true, '前置：未勾声明时提交按钮置灰');
                await submit.evaluate((b) => { b.disabled = false; }); // 人为去掉置灰，只让点击处理器自己的拦截来挡
                // FB-2g Z1（FB-2f 预筛 LOW-1）：「提示出现」与「decide 请求发出」二选一，先到者定论——拦截被去掉时请求会照常发出，不再靠等提示 5 秒超时才判红，
                //   请求先到就由下面「没有发出请求」那条断言报错（失败信息写明已发出了几个请求）。两个等待都带 5 秒上限并把超时吞成 'none'，没赢的那个不会留下未处理的拒绝。
                const gateNotice = drawer.locator('div.sbui-error').filter({ hasText: '请先勾选确认声明' }).waitFor({ timeout: 5000 }).then(() => 'notice', () => 'none');
                const gateRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(decideUrl), { timeout: 5000 }).then(() => 'request', () => 'none');
                await submit.click();
                const firstSignal = await Promise.race([gateNotice, gateRequest]);
                // FB-2g 第三节 Y13（FB-2f 预筛 LOW-4）：信号先到之后再等约 1.5 秒（超时吞成 'none'），整个观察期内都不得有 decide 请求——「门禁只去掉 return、提示照出」的写法里
                //   提示与请求几乎同时出现、请求发出后页面还会重绘把提示冲掉，所以不能指望「提示先到」，而是按 decideRequests（点击之前注册的页面级监听，不会漏）数请求。
                //   提示本身放在请求断言之后：整个门禁连提示也去掉（只剩 return）时红在「应出现提示」。
                const lateRequest = await page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(decideUrl), { timeout: 1500 }).then(() => 'request', () => 'none');
                assert.strictEqual(decideRequests.length, 0, '未勾声明时处理器不得发出 decide 请求，观察期内实际 ' + decideRequests.length + ' 个（先到的信号：' + firstSignal + '；等待期间新到：' + lateRequest + '）');
                assert.strictEqual(firstSignal, 'notice', '未勾声明时应出现「请先勾选确认声明」提示，实际先到的是 ' + firstSignal);
            });
            await drawer.locator('.sbui-dtl-dtab', { hasText: '提出异议' }).click();
            await drawer.locator('.sbui-dtl-check input').check();
            await drawer.locator('.sbui-dtl-reason-wrap textarea').fill('FB2f 抽屉里提出的异议原因');
            const decideRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(decideUrl));
            decideRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const decideResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(decideUrl));
            decideResponse.catch(() => {});
            await submit.click();
            const body = (await decideRequest).postDataJSON();
            const response = await decideResponse;
            await target('fb2f-inline-object-body', async () => {
                assert.strictEqual(body.decision, 'object');
                // FB-2g 第三节 Y10：先断言详情回包里「提出异议」的声明是非空字符串，再与请求体逐字比较（两边都缺字段时逐字相等会假通过）
                assert.ok(typeof detail.checkbox_texts?.object === 'string' && detail.checkbox_texts.object.trim().length > 0, '详情回包里「提出异议」的声明应是非空字符串，实际 ' + JSON.stringify(detail.checkbox_texts?.object));
                assert.strictEqual(body.checkbox_text, detail.checkbox_texts.object, '异议的声明原文要与详情回包里「提出异议」的声明逐字相等，实际 ' + JSON.stringify(body.checkbox_text));
                assert.strictEqual(body.reason, 'FB2f 抽屉里提出的异议原因');
                assert.strictEqual(body.revision_id, ini.task.current_revision.id);
                assert.strictEqual(body.object_version_id, ini.vid);
                assert.strictEqual(response.status(), 200, '异议提交成功，实际 ' + response.status());
                const tasks = (await api(people.pm, 'GET', '/package-versions/' + ini.vid + '/confirm-tasks')).tasks;
                assert.strictEqual(tasks[0].current_revision.status, 'objected', '提交后任务修订状态为有异议');
            });
        }, 'owner'],
        // T2：原始需求收悉 / 退回——页面展示 v1 之后需求方又传了 v2：请求体仍带页面所见的 v1、真实后端 409、页面重绘（最新 v2）并显示服务端原因、没有留下收悉 / 退回记录
        [FB2F_RAW_STALE, async (page) => {
            const errorNotice = (text) => page.locator('#sbuiNotice .sbui-notice.error').getByText(text, { exact: false }).first();
            const make = async (label) => {
                const pid = await project('FB2f原始需求' + label + '_' + suffix);
                const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
                const overall = plan.nodes.find((n) => n.template_key === 'p_overall');
                const att1 = await stageAttachment(pid, 'fb2f-raw-' + label + '-1.txt', 'FB2f 原始需求附件 ' + label + ' 一');
                const v1 = (await api(people.pm, 'POST', '/nodes/' + overall.id + '/materials/raw-requirements/versions', { body: 'FB2f 原始诉求 ' + label + ' v1', attachment_ids: [att1] }, 201)).version;
                await visit(page, '#project=' + pid + '&tab=plan&node=' + overall.id + '&card=requirements-document');
                const drawer = page.locator('.sbui-drawer');
                await drawer.getByText('最新 v1', { exact: true }).waitFor();
                // 页面已经展示 v1 之后，需求方又传了 v2
                const att2 = await stageAttachment(pid, 'fb2f-raw-' + label + '-2.txt', 'FB2f 原始需求附件 ' + label + ' 二');
                const v2 = (await api(people.pm, 'POST', '/nodes/' + overall.id + '/materials/raw-requirements/versions', { body: 'FB2f 原始诉求 ' + label + ' v2', attachment_ids: [att2] }, 201)).version;
                assert.ok(v2.id !== v1.id, '前置：传了另一版');
                const review = async () => (await api(people.pm, 'GET', '/projects/' + pid + '/materials')).cards.find((card) => card.raw_requirements).raw_requirements.review;
                return { pid, overall, v1, v2, drawer, review };
            };
            const ack = await make('收悉');
            const ackUrl = '/materials/raw-requirements/ack';
            const ackRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(ackUrl));
            ackRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const ackResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(ackUrl));
            ackResponse.catch(() => {});
            await ack.drawer.getByRole('button', { name: '✓ 已阅并接手整理', exact: true }).click();
            const ackBody = (await ackRequest).postDataJSON();
            const ackReply = await ackResponse;
            await target('fb2f-raw-ack-stale', async () => {
                assert.strictEqual(ackBody.version_id, ack.v1.id, '收悉要带页面所见的那一版（v1），不得点击时现读最新版，实际 ' + JSON.stringify(ackBody));
                assert.strictEqual(ackReply.status(), 409, '展示之后有新版，服务端拒绝，实际 ' + ackReply.status());
                await errorNotice((await ackReply.json()).message).waitFor();
                await ack.drawer.getByText('最新 v2', { exact: true }).waitFor();
                assert.strictEqual(await ack.review(), null, '没有留下收悉记录');
            });
            const back = await make('退回');
            await back.drawer.getByRole('button', { name: '有疑问 / 退回补充', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="reason"]').fill('请补充审批角色清单与历史数据迁移口径');
            const returnUrl = '/materials/raw-requirements/return';
            const returnRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(returnUrl));
            returnRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const returnResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(returnUrl));
            returnResponse.catch(() => {});
            await dialog.getByRole('button', { name: '确认退回补充', exact: true }).click();
            const returnBody = (await returnRequest).postDataJSON();
            const returnReply = await returnResponse;
            await target('fb2f-raw-return-stale', async () => {
                assert.strictEqual(returnBody.version_id, back.v1.id, '退回要带页面所见的那一版（v1），不得点击时现读最新版，实际 ' + JSON.stringify(returnBody));
                assert.strictEqual(returnReply.status(), 409, '展示之后有新版，服务端拒绝，实际 ' + returnReply.status());
                await dialog.waitFor({ state: 'hidden' });
                await errorNotice((await returnReply.json()).message).waitFor();
                await back.drawer.getByText('最新 v2', { exact: true }).waitFor();
                assert.strictEqual(await back.review(), null, '没有留下退回记录');
            });
        }],
        // T3：归档上锁——页面展示登记之后 PM 经接口对该登记做一次更正（推进最新事件）：点上锁，请求体仍带页面所见的事件编号、真实 409、没有上锁
        [FB2F_ARCHIVE_STALE, async (page) => {
            const pid = await project('FB2f归档上锁_' + suffix);
            const entry = (await api(people.pm, 'POST', '/projects/' + pid + '/entries', { type: 'issue', title: 'FB2f 待上锁登记', body: '用于核对上锁绑定页面所见事件', source_party_id: null, no_written_evidence: true, no_evidence_reason: '现场沟通尚无书面原件' }, 201)).entry;
            const seen = (await api(people.pm, 'GET', '/entries/' + entry.id)).latest_event_id;
            assert.ok(seen, '登记详情带 latest_event_id');
            await visit(page, '#project=' + pid + '&tab=entries&entry=' + entry.id);
            const lockButton = page.getByRole('button', { name: '设为历史留痕归档', exact: true });
            await lockButton.waitFor();
            // 页面已经展示之后，PM 经接口更正了这条登记（规则 entry_correct：PM 可更正未归档、未作废的登记）
            await api(people.pm, 'POST', '/entries/' + entry.id + '/actions', { action: 'correct', text: 'FB2f 上锁前被更正的说明' }, 201);
            const advanced = (await api(people.pm, 'GET', '/entries/' + entry.id)).latest_event_id;
            assert.notStrictEqual(advanced, seen, '前置：更正推进了登记的最新事件');
            await lockButton.click();
            const lockDialog = page.locator('#sbuiDialog');
            await lockDialog.locator('[name="checked"]').check();
            const lockUrl = '/entries/' + entry.id + '/archive-lock';
            const lockRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(lockUrl));
            lockRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const lockResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(lockUrl));
            lockResponse.catch(() => {});
            await lockDialog.getByRole('button', { name: '确认锁定留痕', exact: true }).click();
            const lock = (await lockRequest).postDataJSON();
            const reply = await lockResponse;
            await target('fb2f-archive-stale-binding', async () => {
                assert.strictEqual(lock.expected_event_id, seen, '上锁要带页面所见的事件编号，不得点击时现读最新事件，实际 ' + JSON.stringify(lock));
                assert.strictEqual(reply.status(), 409, '展示之后登记被更正，服务端拒绝，实际 ' + reply.status());
                await lockDialog.waitFor({ state: 'hidden' });
                await page.locator('#sbuiNotice .sbui-notice.error').getByText((await reply.json()).message, { exact: false }).first().waitFor();
                assert.strictEqual((await api(people.pm, 'GET', '/entries/' + entry.id)).historical_archive, false, '没有上锁');
            });
        }],
        // T4：草稿保存与发起——页面展示草稿之后另一账号改了草稿正文：保存请求体仍带打开时的修订、回 409、提示草稿已被他人修改、对方正文未被覆盖；
        //   发起同理（先等保存后的重绘结束再推进，否则推进时机会落在重绘之前被页面读进去）
        [FB2F_DRAFT_STALE, async (page) => {
            const pid = await project('FB2f草稿他人改写_' + suffix);
            await assignParty(pid, 'demand', 'FB2f草稿需求部门', people.owner, people.delegate);
            const pkg = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'initiation' }, 201)).package.id;
            const vid = (await api(people.pm, 'POST', '/packages/' + pkg + '/versions', {}, 201)).version.id;
            const basis = await addBasis(pid);
            const rev0 = (await api(people.pm, 'GET', '/package-versions/' + vid)).version.revision;
            const staleNotice = () => page.locator('#sbuiNotice .sbui-notice.error').getByText('草稿已被他人修改', { exact: false }).first();
            const othersText = 'FB2f 他人改写的草稿正文';
            const othersEdit = async (text) => {
                const current = await api(people.pm, 'GET', '/package-versions/' + vid);
                await api(people.superAdmin, 'PATCH', '/package-versions/' + vid, { snapshot_json: { ...current.snapshot_json, text } });
            };
            await visit(page, '#project=' + pid + '&tab=packages&version=' + vid);
            await page.getByLabel(/^本版确认正文/).fill('FB2f 我填写的草稿正文');
            await page.getByRole('group', { name: /^本版明确引用的材料版本/ }).getByRole('checkbox', { name: '立项依据 · v' + basis.version_no, exact: true }).check();
            // 页面已展示草稿（所见修订 rev0）之后，另一个账号改了正文
            await othersEdit(othersText);
            const patchRequest = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith('/package-versions/' + vid));
            patchRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const patchResponse = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/package-versions/' + vid));
            patchResponse.catch(() => {});
            await page.getByRole('button', { name: '保存本版草稿', exact: true }).click();
            const patch = (await patchRequest).postDataJSON();
            const patched = await patchResponse;
            await target('fb2f-draft-save-stale', async () => {
                assert.strictEqual(patch.expected_revision, rev0, '保存要带打开时所见的修订，不得点击时现读最新修订，实际 ' + patch.expected_revision);
                assert.strictEqual(patched.status(), 409, '他人期间改过草稿，服务端拒绝，实际 ' + patched.status());
                await staleNotice().waitFor();
                assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + vid)).snapshot_json.text, othersText, '对方的正文没有被覆盖');
            });
            // 发起：先正常保存一次，等保存后的重绘结束（出现「发起本版确认」）再由另一账号推进
            await page.waitForFunction((text) => document.querySelector('[name="text"]') && document.querySelector('[name="text"]').value === text, othersText);
            await page.getByLabel(/^本版确认正文/).fill('FB2f 重新填写后保存');
            await page.getByRole('group', { name: /^本版明确引用的材料版本/ }).getByRole('checkbox', { name: '立项依据 · v' + basis.version_no, exact: true }).check();
            // FB-2g 第三节 Y5：点保存之前登记保存响应监听，断言保存成功，所见修订取保存回包里的修订（不另读接口）；再断言他人的改写让修订又往前走了一步，然后才点发起
            // FB-2h T15（320 M1）：保存前先给旧表单的正文框打标记；保存成功之后等「重读 + 表单替换完成」（新的正文框没有旧标记、且显示刚保存的正文），才推进他人的改写——否则他人的改写会落在页面重读之前，被读成「所见」
            await page.evaluate(() => { document.querySelector('[name="text"]').dataset.fb2hOldForm = '1'; });
            const saveResponse = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith('/package-versions/' + vid), { timeout: 8000 });
            saveResponse.catch(() => {});
            await page.getByRole('button', { name: '保存本版草稿', exact: true }).click();
            const savedReply = await saveResponse;
            assert.strictEqual(savedReply.status(), 200, '前置：这一次保存成功，实际 ' + savedReply.status());
            const seenRevision = (await savedReply.json()).version.revision;
            assert.ok(seenRevision && seenRevision !== rev0, '前置：保存回包带了新的修订 ' + seenRevision);
            const submitButton = page.getByRole('button', { name: '发起本版确认', exact: true });
            await submitButton.waitFor();
            await page.waitForFunction((text) => { const t = document.querySelector('[name="text"]'); return !!t && !t.dataset.fb2hOldForm && t.value === text; }, 'FB2f 重新填写后保存', { timeout: 8000 });
            await othersEdit('FB2f 他人在发起前又改写的正文');
            const advancedRevision = (await api(people.pm, 'GET', '/package-versions/' + vid)).version.revision;
            assert.notStrictEqual(advancedRevision, seenRevision, '前置：他人的改写让修订又往前走了一步');
            const { body: submitBody, response: submitted } = await clickWithExchange(page, new RegExp('/package-versions/' + vid + '/submit$'), (ms) => submitButton.click({ timeout: ms }));
            await target('fb2f-draft-submit-stale', async () => {
                assert.strictEqual(submitBody.expected_revision, seenRevision, '发起要带页面所见（保存后重绘读到）的修订，不得点击时现读最新修订，实际 ' + submitBody.expected_revision);
                assert.strictEqual(submitted.status(), 409, '发起前草稿被他人改写，服务端拒绝，实际 ' + submitted.status());
                await staleNotice().waitFor();
                const after = await api(people.pm, 'GET', '/package-versions/' + vid);
                assert.strictEqual(after.version.status, 'draft', '没有发起');
                assert.strictEqual(after.snapshot_json.text, 'FB2f 他人在发起前又改写的正文', '对方的正文没有被覆盖');
            });
        }],
        // T5：任务复核决定——复核页渲染之后办理人经接口补充提交一轮（待复核期间允许）：复核人点通过，请求体仍带页面所见的那次提交、回 409、任务仍待复核
        [FB2F_REVIEW_STALE, async (page) => {
            const pid = await project('FB2f复核过期_' + suffix);
            await addMember(pid, people.member);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const task = (await api(people.pm, 'POST', '/nodes/' + node.id + '/tasks', { title: 'FB2f复核过期任务', assignee_user_id: people.member.id }, 201)).task;
            await api(people.member, 'POST', '/tasks/' + task.id + '/submit-review', { text: 'FB2f 第一次提交说明', attachment_ids: [] });
            const seen = (await api(people.pm, 'GET', '/tasks/' + task.id)).task.review.latest_submission.event_id;
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&work_task=' + task.id);
            const approve = page.getByRole('button', { name: '✓ 确认已到位（完成）', exact: true });
            await approve.waitFor();
            // 页面渲染之后，办理人补充提交了一轮
            const reviewEvent = (await api(people.pm, 'GET', '/tasks/' + task.id)).task.review.latest_review_event_id;
            await api(people.member, 'POST', '/tasks/' + task.id + '/submit-review', { text: 'FB2f 补充提交说明', attachment_ids: [], expected_review_event_id: reviewEvent });
            const advanced = (await api(people.pm, 'GET', '/tasks/' + task.id)).task.review.latest_submission.event_id;
            assert.notStrictEqual(advanced, seen, '前置：补充提交推进了最新提交');
            await approve.click();
            const dialog = page.locator('#sbuiDialog');
            const reviewUrl = '/tasks/' + task.id + '/review';
            const reviewRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(reviewUrl));
            reviewRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const reviewResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(reviewUrl));
            reviewResponse.catch(() => {});
            await dialog.getByRole('button', { name: '确认到位并完成', exact: true }).click();
            const body = (await reviewRequest).postDataJSON();
            const reply = await reviewResponse;
            await target('fb2f-review-stale-binding', async () => {
                assert.strictEqual(body.expected_submission_event_id, seen, '复核要带页面所见的那次提交，不得点击时现读最新提交，实际 ' + JSON.stringify(body));
                assert.strictEqual(body.decision, 'approve');
                assert.strictEqual(reply.status(), 409, '展示之后提交已更新，服务端拒绝，实际 ' + reply.status());
                await dialog.waitFor({ state: 'hidden' });
                await page.locator('#sbuiNotice .sbui-notice.error').getByText((await reply.json()).message, { exact: false }).first().waitFor();
                const review = (await api(people.pm, 'GET', '/tasks/' + task.id)).task.review;
                assert.strictEqual(review.status, 'submitted', '任务仍待复核');
                assert.strictEqual(review.latest_submission.event_id, advanced);
                await page.getByText('FB2f 补充提交说明').first().waitFor({ timeout: 8000 }); // FB-2g 第三节 Y12 ④：重绘之后页面显示最新一轮的提交说明
            });
        }],
        // ── FB-2f T14：打开抽屉后不点「展开核对并确认」，等 3 秒——详情请求数为 0、库里该账号对该版本没有浏览记录（现有 FB2_CONFIRM 只等 400 毫秒，挡不住 1.5 秒后的自动展开）──
        //   这里的固定等待是有意保留的：断言的是「什么都没有发生」，没有可绑定的信号对象；等待时长大于变异里自动展开的延迟（1.5 秒）。
        [FB2F_LAZY_IDLE, async (page) => {
            const pid = await project('FB2f不点不读_' + suffix);
            await assignParty(pid, 'demand', 'FB2f不点不读需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const taskGets = [];
            page.on('request', (r) => { if (r.method() === 'GET' && TASK_GET_URL.test(r.url())) taskGets.push(r.url()); });
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const lazy = page.locator('.sbui-drawer .sbui-dtl-confirm-lazy');
            await lazy.waitFor();
            await page.waitForTimeout(3000);
            await target('fb2f-lazy-idle-no-read', async () => {
                assert.strictEqual(taskGets.length, 0, '没点展开时 3 秒内不得读任务详情，实际 ' + taskGets.length + ' 次：' + taskGets.join(' '));
                const views = await sql(env.dbPath, "SELECT COUNT(*) AS n FROM sysbuild_views WHERE user_id = ? AND object_type = 'package_version' AND object_version_id = ?", [people.owner.id, ini.vid]);
                assert.strictEqual(views[0].n, 0, '该账号对该版本没有浏览记录');
                await lazy.getByRole('button', { name: '展开核对并确认', exact: true }).waitFor();
            });
        }, 'owner'],
        // ── FB-2f T13：任务页「直接标为完成」「✓ 确认已到位（完成）」的显隐只跟服务端 actions 标志走 ──
        //   ①PM 打开未提交复核的任务：直接完成按钮恰好 1 个；②办理人在提交复核前打开自己的任务：没有该按钮（只有取消）；
        //   ③同一账号同一任务，用路由替身只改回包里的 actions.complete 真 ↔ 假：按钮显隐跟着变；actions.review 同理（待复核的任务，办理人页用替身置真能看到、PM 页置假就没了）
        [FB2F_TASK_ACTIONS, async (page) => {
            const pid = await project('FB2f任务按钮标志_' + suffix);
            await addMember(pid, people.member);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const first = (await api(people.pm, 'POST', '/nodes/' + node.id + '/tasks', { title: 'FB2f按钮标志任务甲', assignee_user_id: people.member.id }, 201)).task;
            const second = (await api(people.pm, 'POST', '/nodes/' + node.id + '/tasks', { title: 'FB2f按钮标志任务乙', assignee_user_id: people.member.id }, 201)).task;
            await api(people.member, 'POST', '/tasks/' + second.id + '/submit-review', { text: 'FB2f 乙任务已提交待复核', attachment_ids: [] });
            const holder = await pageFor(people.member, options.mutation);
            const taskHref = (task) => '#project=' + pid + '&tab=plan&node=' + node.id + '&work_task=' + task.id;
            // 同一地址再次 goto 只是同文档跳转、不会重新读任务详情：先回项目列表（无 hash），再进任务地址，保证任务详情重新读一次
            const fresh = async (pg, href) => { await visit(pg, ''); await visit(pg, href); };
            const complete = (pg) => pg.getByRole('button', { name: '直接标为完成', exact: true });
            const approve = (pg) => pg.getByRole('button', { name: '✓ 确认已到位（完成）', exact: true });
            const cancel = (pg) => pg.getByRole('button', { name: '取消任务', exact: true });
            // 路由替身：只改这条任务详情回包里的 actions
            const patchActions = async (pg, task, patch) => {
                const pattern = new RegExp('/api/sysbuild/tasks/' + task.id + '(\\?|$)');
                await pg.route(pattern, async (route) => {
                    if (route.request().method() !== 'GET') return route.continue();
                    const response = await route.fetch();
                    const json = await response.json();
                    json.task.actions = { ...json.task.actions, ...patch };
                    await route.fulfill({ response, json });
                });
                return pattern;
            };
            try {
                await visit(page, taskHref(first));
                await target('fb2f-task-complete-visible', async () => {
                    await complete(page).waitFor();
                    assert.strictEqual(await complete(page).count(), 1, 'PM 打开未提交复核的任务：「直接标为完成」恰好 1 个');
                });
                await visit(holder.page, taskHref(first));
                await cancel(holder.page).waitFor();
                await target('fb2f-task-complete-hidden-for-assignee', async () => {
                    assert.strictEqual(await complete(holder.page).count(), 0, '办理人提交复核之前打开自己的任务：没有「直接标为完成」');
                });
                // ③ 同一账号同一任务，只改回包里的 actions.complete
                let pattern = await patchActions(page, first, { complete: false });
                await fresh(page, taskHref(first));
                await cancel(page).waitFor();
                await target('fb2f-task-complete-flag-false', async () => assert.strictEqual(await complete(page).count(), 0, 'actions.complete 置假：PM 页没有「直接标为完成」'));
                await page.unroute(pattern);
                pattern = await patchActions(holder.page, first, { complete: true });
                await fresh(holder.page, taskHref(first));
                await target('fb2f-task-complete-flag-true', async () => {
                    await complete(holder.page).waitFor({ timeout: 8000 });
                    assert.strictEqual(await complete(holder.page).count(), 1, 'actions.complete 置真：办理人页出现「直接标为完成」');
                });
                await holder.page.unroute(pattern);
                // actions.review：乙任务已提交待复核
                await visit(page, taskHref(second));
                await target('fb2f-task-review-visible', async () => {
                    await approve(page).waitFor({ timeout: 8000 });
                    assert.strictEqual(await approve(page).count(), 1, 'PM 打开待复核任务：「✓ 确认已到位（完成）」恰好 1 个');
                });
                await visit(holder.page, taskHref(second));
                await target('fb2f-task-review-hidden-for-assignee', async () => {
                    // 先等乙任务的标题：办理人页是从甲任务页换过来的，只等「取消任务」会命中还没换掉的甲任务页（FB-2f 预筛 LOW-3）
                    await holder.page.getByText('FB2f按钮标志任务乙', { exact: false }).first().waitFor();
                    await cancel(holder.page).waitFor();
                    assert.strictEqual(await approve(holder.page).count(), 0, '办理人自己的任务：没有复核入口');
                });
                pattern = await patchActions(page, second, { review: false });
                await fresh(page, taskHref(second));
                await target('fb2f-task-review-flag-false', async () => {
                    await cancel(page).waitFor();
                    assert.strictEqual(await approve(page).count(), 0, 'actions.review 置假：PM 页没有「✓ 确认已到位（完成）」');
                });
                await page.unroute(pattern);
                pattern = await patchActions(holder.page, second, { review: true });
                await fresh(holder.page, taskHref(second));
                await target('fb2f-task-review-flag-true', async () => {
                    await approve(holder.page).waitFor({ timeout: 8000 });
                    assert.strictEqual(await approve(holder.page).count(), 1, 'actions.review 置真：办理人页出现复核入口');
                });
                await holder.page.unroute(pattern);
            } finally { await holder.context.close(); }
        }],
        // ── FB-2f T32：「一键设置关键节点计划」逐个保存，中途某个节点被服务端拒绝时的提示。
        //   原因本身以「。」结尾时不能出现「。。」，整句以「以刷新后的计划为准。」收尾；已保存 / 未保存（失败）/ 未提交三段要如实（失败的是第二个节点，前一个已存进库里）。
        [FB2F_PLAN_PARTIAL, async (page) => {
            // FB-2g 第三节 Y3：外包类项目的关键节点是 验收 / 正式上线 / 结项 三个（自建类只有两个），三段提示才都有内容
            const pid = (await api(people.pm, 'POST', '/projects', {
                system_name: 'FB2f计划中途失败_' + suffix, build_type: 'outsource', goal: '只供浏览器检查的项目目标',
                demand_parties: [{ name: '浏览器预置需求部门', leader_user_id: people.fixtureOwner.id, representative_user_id: people.fixtureDelegate.id }],
            }, 201)).project.id;
            await assignParty(pid, 'demand', 'FB2f计划需求部门', people.owner, people.delegate);
            await assignParty(pid, 'dev', 'FB2f计划开发方', people.outsider);
            // 项目计划卡要立项生效之后才给出待设置的关键节点
            const ini = await submitInitiation(pid);
            const opened = await api(people.owner, 'GET', '/confirm-tasks/' + ini.task.task_id);
            await api(people.owner, 'POST', '/confirm-tasks/' + ini.task.task_id + '/decide', { revision_id: opened.revision.id, object_version_id: opened.task.object_version_id, decision: 'confirm', checkbox_text: opened.checkbox_texts.confirm });
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const overall = plan.nodes.find((n) => n.template_key === 'p_overall');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + overall.id + '&card=project-plan');
            await page.locator('.sbui-drawer').getByRole('button', { name: '一键设置开发周期', exact: true }).click(); // 项目计划卡里打开「一键设置关键节点计划」弹窗的入口（排期未全时叫这个名字）
            const dialog = page.locator('#sbuiDialog');
            const ends = dialog.locator('input[name^="end_"]');
            const total = await ends.count();
            // FB-2g 第三节 Y3：至少三个节点可一键设置（已保存 / 未保存（失败）/ 未提交三段才都有内容）；按输入框的 name（end_<节点编号>）认出每个节点，请求逐个记节点编号
            assert.ok(total >= 3, '前置：至少三个关键节点可一键设置，实际 ' + total);
            const targetIds = (await ends.evaluateAll((list) => list.map((i) => Number(i.name.replace(/^end_/, '')))));
            const nameOf = new Map(plan.nodes.map((n) => [n.id, n.name]));
            for (const id of targetIds) assert.ok(nameOf.get(id), '前置：节点 ' + id + ' 能在计划里找到名称');
            // 预筛 L3：点击之前三个关键节点都还没有计划，之后「只有第 1 个有计划」才是这次保存的结果，不是原来就有
            const planBefore = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            assert.deepStrictEqual(targetIds.map((id) => !!planBefore.nodes.find((n) => n.id === id).current_plan), targetIds.map(() => false), '前置：点击之前三个关键节点都还没有计划');
            for (let i = 0; i < total; i += 1) await ends.nth(i).fill('2027-0' + (2 + i) + '-28');
            const reason = 'FB2f 该阶段当前不能设置计划。';
            let seen = 0;
            const schedulePosts = [];
            const scheduleBodies = []; // FB-2i 预筛 M2：记下每个排期请求的请求体，第 1 行的开始日 / 完成日按本次保存实际写入的值全等比较
            await page.route('**/api/sysbuild/nodes/*/schedule', async (route) => {
                if (route.request().method() !== 'POST') return route.continue();
                seen += 1;
                schedulePosts.push(Number(/\/nodes\/(\d+)\/schedule/.exec(route.request().url())[1]));
                scheduleBodies.push(route.request().postDataJSON());
                if (seen === 2) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_STATE', message: reason }) });
                return route.continue();
            });
            try {
                // 页面重绘的证据：点击之前给视图根的第一个子节点打标记，重绘（整页重读）会丢掉它
                await page.evaluate(() => { document.querySelector('#sbuiView').firstElementChild.dataset.fb2gPlanKept = '1'; });
                await dialog.getByRole('button', { name: '保存关键节点计划', exact: true }).click();
                const notice = page.locator('#sbuiNotice .sbui-notice.error').filter({ hasText: '失败原因' });
                let noticeText = '';
                await target('fb2f-plan-partial-notice', async () => {
                    await notice.waitFor({ timeout: 15000 });
                    const text = await notice.innerText();
                    noticeText = text;
                    assert.ok(!text.includes('。。'), '原因以「。」结尾时不得出现「。。」：' + text);
                    assert.ok(text.endsWith('以刷新后的计划为准。'), '整句以「以刷新后的计划为准。」收尾：' + text);
                    assert.ok(text.includes('失败原因：' + reason.replace(/。+$/, '') + '。以刷新后的计划为准。'), '失败原因后接固定收尾句：' + text);
                    assert.ok(/已保存：[^；]+；未保存（失败）：/.test(text), '第一个节点已保存、第二个节点明确未保存（服务端拒绝）：' + text);
                    assert.deepStrictEqual(schedulePosts, targetIds.slice(0, 2), '第二个失败后不再提交后面的节点：请求的节点依次是第 1、第 2 个，实际 ' + JSON.stringify(schedulePosts));
                });
                // 三段各自列出对的节点名：已保存 = 第 1 个；未保存（失败）= 第 2 个；未提交 = 第 3 个起
                await target('fb2f-plan-partial-segments', async () => {
                    const m = /已保存：(.*?)；未保存（失败）：(.*?)；未提交：(.*?)。失败原因：/.exec(noticeText);
                    assert.ok(m, '提示按「已保存：…；未保存（失败）：…；未提交：…。失败原因：」三段排列：' + noticeText);
                    const names = (ids) => ids.map((id) => nameOf.get(id));
                    assert.deepStrictEqual(m[1].split('、'), names(targetIds.slice(0, 1)), '已保存段只列第 1 个节点：' + noticeText);
                    assert.deepStrictEqual(m[2].split('、'), names(targetIds.slice(1, 2)), '未保存（失败）段只列第 2 个节点：' + noticeText);
                    assert.deepStrictEqual(m[3].split('、'), names(targetIds.slice(2)), '未提交段列第 3 个起的全部节点：' + noticeText);
                });
                // 落库与页面：接口读计划，只有第 1 个节点有计划；页面已重绘（标记丢失）
                await target('fb2f-plan-partial-persisted', async () => {
                    const after = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
                    const planned = targetIds.map((id) => !!after.nodes.find((n) => n.id === id).current_plan);
                    assert.deepStrictEqual(planned, targetIds.map((_, i) => i === 0), '只有第 1 个节点已有计划，实际（按弹窗顺序）' + JSON.stringify(planned));
                });
                // 预筛 L3：重绘之后页面上只有第 1 个节点显示已保存的排期，其余两个显示未排期
                // FB-2h T14（320 H2）：不再主动导航（visit）——导航会让「没有重绘」的变异也读到新页面而假通过。就在发起批量保存的这个视图（项目计划卡片抽屉）里：
                //   先等重绘的证据（打的标记丢失），再等自动刷新后的第 1 个节点内容（已保存的起止日期），然后核其余节点显示未排期标记「○」（文案「待设置预计完成日」）；没有重绘时失败落在本标签（页面断言）上。
                //   （原用例在全部阶段列表里核「暂未排期」；那个列表只在没选节点的视图里渲染，与发起批量保存的抽屉视图不是同一个，所以改用抽屉里的逐行排期。）
                await target('fb2f-plan-partial-page', async () => {
                    await page.waitForFunction(() => !document.querySelector('#sbuiView [data-fb2g-plan-kept="1"]'), null, { timeout: 8000 });
                    // 发起批量保存的项目计划卡片抽屉里本来就逐个列出这几个关键节点的排期（已排期：✓ 名称 + 起止日期；没排期：○ 名称 + 「未设计划」），重绘之后就在这个视图里核对，不再导航到别的页面
                    //   FB-2i B2（322 M5 / 323）：按节点名整段精确定位（名称 span 恰为「✓ 名」或「○ 名」，不用子串匹配，免得名称互为子串时串行），并断言第 1 行的起止日期、其余两行的未排期文案。
                    const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    const rowOf = (id) => page.locator('.sbui-drawer .sbui-plan-summary-row').filter({ has: page.locator('.sbui-plan-summary-name').filter({ hasText: new RegExp('^[✓○] ' + escapeRe(nameOf.get(id)) + '$') }) });
                    await rowOf(targetIds[0]).filter({ hasText: '→' }).waitFor({ timeout: 8000 }); // 自动刷新后的第 1 个节点内容（已保存的起止日期）出现，之后才读其余节点
                    const rowTexts = [];
                    for (const id of targetIds) {
                        assert.strictEqual(await rowOf(id).count(), 1, '抽屉里恰有一行节点 ' + nameOf.get(id));
                        rowTexts.push(await rowOf(id).innerText());
                    }
                    assert.deepStrictEqual(rowTexts.map((t) => t.includes('→')), targetIds.map((_, i) => i === 0), '只有第 1 个节点显示已保存的起止日期：' + JSON.stringify(rowTexts));
                    assert.deepStrictEqual(rowTexts.map((t) => t.startsWith('○')), targetIds.map((_, i) => i !== 0), '第 2、3 个节点显示未排期标记「○」：' + JSON.stringify(rowTexts));
                    // 第 1 行：「✓ 名称」+ 起止日期，截止日就是弹窗里填的第 1 个日期；其余行：「○ 名称」+ 未排期文案，不含任何日期
                    //   预筛 M2：开始日不再用「任意日期」通配——按第 1 个排期请求的请求体里实际写入的 planned_start / planned_end 全等比较（页面显示的就是服务端存下的那两个值）
                    const firstBody = scheduleBodies[0];
                    assert.ok(firstBody && /^\d{4}-\d{2}-\d{2}$/.test(firstBody.planned_start) && firstBody.planned_end === '2027-02-28', '前置：第 1 个排期请求写入了开始日与完成日 2027-02-28：' + JSON.stringify(firstBody));
                    assert.strictEqual(rowTexts[0].trim().replace(/\s+/g, ' '), '✓ ' + nameOf.get(targetIds[0]) + ' ' + firstBody.planned_start + ' → ' + firstBody.planned_end, '第 1 行与本次保存写入的开始日、完成日逐字相同：' + JSON.stringify(rowTexts[0]));
                    for (let i = 1; i < rowTexts.length; i += 1) {
                        assert.ok(new RegExp('^○ ' + escapeRe(nameOf.get(targetIds[i])) + '\\s+待设置预计完成日$').test(rowTexts[i].trim()), '第 ' + (i + 1) + ' 行是「○ 名称 待设置预计完成日」且不含日期：' + JSON.stringify(rowTexts[i]));
                    }
                });
            } finally {
                await page.unroute('**/api/sysbuild/nodes/*/schedule');
            }
        }],
        // ── FB-2f 第五节之二 T30：意见类入口与任务结果的 409 处理（FB-2e 收口时在 sysbuild-work.js 补的几处）──
        //   共同形态：弹窗打开之后经接口让页面所见状态变掉 → 在旧弹窗里提交 → 真实后端回 409 → 关弹窗、重绘、显示服务端原因；唯一例外是初判的「分类冲突」409（带 field=category）：弹窗留着、错误显示在表单里、已填内容保留。
        [FB2F_OPINION_409, async (page) => {
            const pid = await project('FB2f意见409_' + suffix);
            await assignParty(pid, 'demand', 'FB2f意见需求部门', people.owner, people.delegate);
            await assignParty(pid, 'dev', 'FB2f意见开发方', people.outsider);
            await addMember(pid, people.member);
            const dev = await pageFor(people.outsider, options.mutation);
            const href = (id) => '#project=' + pid + '&tab=opinions&opinion=' + id;
            const mk = async (person, title, extra) => (await api(person, 'POST', '/projects/' + pid + '/opinions', { title, body: 'FB2f 意见正文：' + title, ...extra }, 201)).opinion;
            const act = (person, id, body) => api(person, 'POST', '/opinions/' + id + '/actions', body);
            const errorNotice = (pg, text) => pg.locator('#sbuiNotice .sbui-notice.error').getByText(text, { exact: false }).first();
            // 点击之前注册请求与回包监听，点击后取请求体与回包
            const capture = async (pg, urlEnd, click) => {
                const req = pg.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(urlEnd));
                req.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
                const res = pg.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(urlEnd));
                res.catch(() => {});
                await click();
                return { body: (await req).postDataJSON(), reply: await res };
            };
            try {
                // ① 开发意见与工时（带 expected_mode）：打开弹窗之后，开发负责人经接口先交了评估（意见状态变了）
                const assessing = await mk(people.pm, 'FB2f待评估意见');
                await act(people.pm, assessing.id, { action: 'triage', category: 'requirement', decision: 'continue', text: 'FB2f 请开发评估' });
                await visit(dev.page, href(assessing.id));
                const assessButton = dev.page.getByRole('button', { name: '填写开发意见与工时', exact: true });
                await assessButton.click();
                const devDialog = dev.page.locator('#sbuiDialog');
                await devDialog.locator('[name="text"]').fill('FB2f 旧弹窗里填的开发意见');
                await devDialog.locator('[name="estimated_hours"]').fill('2');
                await act(people.outsider, assessing.id, { action: 'assess', text: 'FB2f 抢先提交的开发意见', estimated_hours: 1, attachment_ids: [], expected_mode: 'dev' });
                const assessSent = await capture(dev.page, '/opinions/' + assessing.id + '/actions', () => devDialog.getByRole('button', { name: '提交开发意见', exact: true }).click());
                await target('fb2f-assess-409', async () => {
                    assert.strictEqual(assessSent.body.action, 'assess');
                    assert.strictEqual(assessSent.body.expected_mode, 'dev', '提交带打开弹窗时页面所见的登记方式，实际 ' + JSON.stringify(assessSent.body));
                    assert.strictEqual(assessSent.reply.status(), 409, '意见状态已变，服务端拒绝，实际 ' + assessSent.reply.status());
                    const message = (await assessSent.reply.json()).message;
                    assert.ok(message, '前置：409 回包带原因');
                    await devDialog.waitFor({ state: 'hidden', timeout: 8000 });
                    await errorNotice(dev.page, message).waitFor({ timeout: 8000 });
                    await assessButton.waitFor({ state: 'detached', timeout: 8000 }); // 页面已重绘：意见不再待评估，入口没了
                    const events = await sql(env.dbPath, "SELECT COUNT(*) AS n FROM sysbuild_events WHERE object_type = 'opinion' AND object_id = ? AND event_type = 'opinion_assessed'", [assessing.id]);
                    assert.strictEqual(events[0].n, 1, '只有接口抢先提交的那一条评估，旧弹窗的没有写入');
                });

                // ② 保存初判·分类冲突：开发方提的意见、总体范围未确认、选「砍需求」→ 服务端 409（field=category）→ 弹窗仍开着、错误在表单里、已填的初判意见原样保留，改分类能再提交
                const fromDev = await mk(people.outsider, 'FB2f开发方提的意见', { estimated_hours: 0 });
                await visit(page, href(fromDev.id));
                await page.getByRole('button', { name: 'PM 初判', exact: true }).click();
                const dialog = page.locator('#sbuiDialog');
                await dialog.locator('[name="category"]').selectOption('cut');
                await dialog.locator('[name="decision"]').selectOption('continue');
                await dialog.locator('[name="text"]').fill('FB2f 已填的初判意见要保留');
                const categorySent = await capture(page, '/opinions/' + fromDev.id + '/actions', () => dialog.getByRole('button', { name: '保存初判', exact: true }).click());
                await target('fb2f-triage-category-409', async () => {
                    assert.strictEqual(categorySent.reply.status(), 409, '范围未确认选砍需求，服务端拒绝，实际 ' + categorySent.reply.status());
                    const reply = await categorySent.reply.json();
                    assert.strictEqual(reply.field, 'category', '前置：这是带 field=category 的 409，实际 ' + JSON.stringify(reply));
                    await dialog.locator('p.sbui-error').filter({ hasText: reply.message }).waitFor({ timeout: 8000 });
                    assert.strictEqual(await dialog.isVisible(), true, '分类冲突时弹窗仍开着');
                    assert.strictEqual(await dialog.locator('[name="text"]').inputValue(), 'FB2f 已填的初判意见要保留', '已填的初判意见原样保留');
                    assert.strictEqual(await page.getByRole('button', { name: 'PM 初判', exact: true }).count(), 1, '没有重绘：初判入口仍在');
                    assert.ok(!(await api(people.pm, 'GET', '/opinions/' + fromDev.id)).opinion.triage_text, 'FB-2g 第三节 Y12 ③：被拒的初判没有写入初判意见');
                });
                await target('fb2f-triage-category-resubmit', async () => {
                    await dialog.locator('[name="category"]').selectOption('requirement');
                    await dialog.getByRole('button', { name: '保存初判', exact: true }).click();
                    await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                    const saved = (await api(people.pm, 'GET', '/opinions/' + fromDev.id)).opinion;
                    assert.strictEqual(saved.category, 'requirement');
                    assert.strictEqual(saved.triage_text, 'FB2f 已填的初判意见要保留', '保留下来的初判意见随改过的分类一起提交');
                });

                // ③ 保存初判·意见已被别人初判：弹窗关闭、重绘、显示服务端原因
                const raced = await mk(people.pm, 'FB2f被抢先初判的意见');
                await visit(page, href(raced.id));
                const triageButton = page.getByRole('button', { name: 'PM 初判', exact: true });
                await triageButton.click();
                await dialog.locator('[name="category"]').selectOption('requirement');
                await dialog.locator('[name="decision"]').selectOption('continue');
                await dialog.locator('[name="text"]').fill('FB2f 旧弹窗里的初判意见');
                await act(people.pm, raced.id, { action: 'triage', category: 'requirement', decision: 'continue', text: 'FB2f 抢先完成的初判' });
                const racedSent = await capture(page, '/opinions/' + raced.id + '/actions', () => dialog.getByRole('button', { name: '保存初判', exact: true }).click());
                await target('fb2f-triage-state-409', async () => {
                    assert.strictEqual(racedSent.reply.status(), 409, '意见已被初判，服务端拒绝，实际 ' + racedSent.reply.status());
                    const reply = await racedSent.reply.json();
                    assert.notStrictEqual(reply.field, 'category', '前置：这是意见状态已变的 409，不带 field=category');
                    await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                    await errorNotice(page, reply.message).waitFor({ timeout: 8000 });
                    await triageButton.waitFor({ state: 'detached', timeout: 8000 });
                    assert.strictEqual((await api(people.pm, 'GET', '/opinions/' + raced.id)).opinion.triage_text, 'FB2f 抢先完成的初判', '没有覆盖抢先完成的初判');
                });

                // ④ 任务「直接标为完成」「取消任务」：经接口先把任务标完成，再在旧弹窗提交 → 弹窗关闭、重绘、显示「这条任务已有结果」
                const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
                const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
                for (const [label, status, titleText] of [['直接标为完成', 'done', 'FB2f直接完成任务'], ['取消任务', 'cancelled', 'FB2f取消任务']]) {
                    const task = (await api(people.pm, 'POST', '/nodes/' + node.id + '/tasks', { title: titleText, assignee_user_id: people.member.id }, 201)).task;
                    await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&work_task=' + task.id);
                    const entry = page.getByRole('button', { name: label, exact: true });
                    await entry.click();
                    await dialog.locator('[name="text"]').fill('FB2f 旧弹窗里的说明');
                    await api(people.pm, 'POST', '/tasks/' + task.id + '/result', { status: 'done', text: 'FB2f 抢先标完成', attachment_ids: [] });
                    const resultSent = await capture(page, '/tasks/' + task.id + '/result', () => dialog.getByRole('button', { name: label, exact: true }).click());
                    await target('fb2f-task-result-409', async () => {
                        assert.strictEqual(resultSent.body.status, status);
                        assert.strictEqual(resultSent.reply.status(), 409, label + '：任务已有结果，服务端拒绝，实际 ' + resultSent.reply.status());
                        const message = (await resultSent.reply.json()).message;
                        assert.ok(message.includes('这条任务已有结果'), '前置：服务端原因是任务已有结果，实际 ' + message);
                        await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                        await errorNotice(page, message).waitFor({ timeout: 8000 });
                        await entry.waitFor({ state: 'detached', timeout: 8000 });
                        assert.strictEqual((await api(people.pm, 'GET', '/tasks/' + task.id)).task.status, 'done', '任务仍是接口先标的完成');
                    });
                }
            } finally { await dev.context.close(); }
        }],
        // T30②：负责人表态。总体范围生效后，开发方提的意见初判为砍需求 → 待需求方负责人表态。
        //   本人表态：打开弹窗之后 PM 经接口撤回同意请求（意见已结论）；管理员代办：打开弹窗之后 PM 换了该部门的负责人（带 expected_delegation_id 的 409）
        [FB2F_CUT_409, async (page) => {
            const pid = await project('FB2f砍需求409_' + suffix);
            const demand = await assignParty(pid, 'demand', 'FB2f砍需求需求部门', people.owner, people.delegate);
            await assignParty(pid, 'dev', 'FB2f砍需求开发方', people.outsider);
            // 把总体范围做成生效：立项确认 → 排期 → 需求与计划包（需求方负责人与开发方负责人确认）
            const ini = await submitInitiation(pid);
            const opened = await api(people.owner, 'GET', '/confirm-tasks/' + ini.task.task_id);
            await api(people.owner, 'POST', '/confirm-tasks/' + ini.task.task_id + '/decide', { revision_id: opened.revision.id, object_version_id: opened.task.object_version_id, decision: 'confirm', checkbox_text: opened.checkbox_texts.confirm });
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            for (const n of plan.nodes) await api(people.pm, 'POST', '/nodes/' + n.id + '/schedule', { kind: 'plan', planned_start: '2026-11-02', planned_end: '2026-11-30' }, 201);
            const overallPackage = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'overall' }, 201)).package.id;
            const overallVersion = (await api(people.pm, 'POST', '/packages/' + overallPackage + '/versions', {}, 201)).version.id;
            await T.preparePairVersion(pid, overallVersion, 'overall');
            await api(people.pm, 'POST', '/package-versions/' + overallVersion + '/submit', {});
            const projectView = await api(people.pm, 'GET', '/projects/' + pid);
            for (const task of (await api(people.pm, 'GET', '/package-versions/' + overallVersion + '/confirm-tasks')).tasks) {
                const member = projectView.members.find((m) => m.id === task.current_revision.required_member_id);
                const person = Object.values(people).find((p) => p.id === member.user_id);
                assert.ok(person, '确认人账号可识别');
                const seen = await api(person, 'GET', '/confirm-tasks/' + task.task_id);
                await api(person, 'POST', '/confirm-tasks/' + task.task_id + '/decide', { revision_id: seen.revision.id, object_version_id: seen.task.object_version_id, decision: 'confirm', checkbox_text: seen.checkbox_texts.confirm });
            }
            const href = (id) => '#project=' + pid + '&tab=opinions&opinion=' + id;
            const cutOpinion = async (title) => {
                const opinion = (await api(people.outsider, 'POST', '/projects/' + pid + '/opinions', { title, body: 'FB2f 本期移出范围：' + title, estimated_hours: 0 }, 201)).opinion;
                const triaged = await api(people.pm, 'POST', '/opinions/' + opinion.id + '/actions', { action: 'triage', category: 'cut', decision: 'continue', text: 'FB2f 请原需求部门负责人表态' });
                assert.strictEqual(triaged.opinion.status, 'cut_approval', '前置：意见进入待需求方负责人表态');
                return opinion;
            };
            const errorNotice = (pg, text) => pg.locator('#sbuiNotice .sbui-notice.error').getByText(text, { exact: false }).first();
            const capture = async (pg, urlEnd, click) => {
                const req = pg.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(urlEnd));
                req.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
                const res = pg.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(urlEnd));
                res.catch(() => {});
                await click();
                return { body: (await req).postDataJSON(), reply: await res };
            };
            const approvalStatuses = async (id) => (await sql(env.dbPath, 'SELECT status FROM sysbuild_cut_approvals WHERE opinion_id = ?', [id])).map((r) => r.status);
            const responsible = await pageFor(people.delegate, options.mutation);
            const admin = await pageFor(people.superAdmin, options.mutation);
            try {
                // 本人表态：打开弹窗之后，PM 撤回了同意请求
                const personal = await cutOpinion('FB2f本人表态被撤回');
                await visit(responsible.page, href(personal.id));
                const personalButton = responsible.page.getByRole('button', { name: '本人表态', exact: true });
                await personalButton.click();
                const selfDialog = responsible.page.locator('#sbuiDialog');
                await selfDialog.locator('[name="decision"]').selectOption('agree');
                await api(people.pm, 'POST', '/opinions/' + personal.id + '/actions', { action: 'cut_withdraw', text: 'FB2f 表态前撤回同意请求' });
                const selfSent = await capture(responsible.page, '/opinions/' + personal.id + '/actions', () => selfDialog.getByRole('button', { name: '提交本人表态', exact: true }).click());
                await target('fb2f-cut-self-409', async () => {
                    assert.strictEqual(selfSent.body.action, 'cut_decide');
                    assert.strictEqual(selfSent.body.party_id, demand.id);
                    assert.strictEqual(Object.prototype.hasOwnProperty.call(selfSent.body, 'expected_delegation_id'), false, '本人表态不带代办对象，实际 ' + JSON.stringify(selfSent.body));
                    assert.strictEqual(selfSent.reply.status(), 409, '同意请求已撤回，服务端拒绝，实际 ' + selfSent.reply.status());
                    const message = (await selfSent.reply.json()).message;
                    assert.ok(message, '前置：409 回包带原因');
                    await selfDialog.waitFor({ state: 'hidden', timeout: 8000 });
                    await errorNotice(responsible.page, message).waitFor({ timeout: 8000 });
                    await personalButton.waitFor({ state: 'detached', timeout: 8000 });
                    assert.deepStrictEqual((await approvalStatuses(personal.id)).filter((s) => s !== 'pending'), [], '没有留下任何一个部门的表态');
                });

                // 管理员代办：打开弹窗之后，PM 把该部门的负责人换了人（授权编号变了）
                const proxied = await cutOpinion('FB2f代办表态遇换负责人');
                await visit(admin.page, href(proxied.id));
                const seenProxy = (await api(people.superAdmin, 'GET', '/opinions/' + proxied.id)).opinion.approvals[0].proxy_for;
                const seenDelegation = seenProxy.delegation_id;
                const proxyButton = admin.page.getByRole('button', { name: '管理员代办表态', exact: true });
                await proxyButton.evaluate((el) => { el.dataset.fb2gOldProxy = '1'; }); // FB-2g 第三节 Y4：旧页面上的入口打标记，重绘之后新入口没有这个标记
                await proxyButton.click();
                const adminDialog = admin.page.locator('#sbuiDialog');
                await adminDialog.locator('[name="decision"]').selectOption('agree');
                const party = (await api(people.pm, 'GET', '/projects/' + pid)).parties.find((p) => p.id === demand.id);
                await api(people.pm, 'PUT', '/parties/' + demand.id + '/people', {
                    leader_user_id: people.owner.id, representative_user_id: people.fixtureDelegate.id,
                    expected_appointment_id: party.owner.appointment_id, expected_delegation_id: party.delegate.delegation_id, reason: 'FB2f 代办表态前换负责人',
                });
                const nowProxy = (await api(people.superAdmin, 'GET', '/opinions/' + proxied.id)).opinion.approvals[0].proxy_for;
                const nowDelegation = nowProxy.delegation_id;
                assert.notStrictEqual(nowDelegation, seenDelegation, '前置：换人之后现任负责人的授权编号变了');
                assert.notStrictEqual(nowProxy.name, seenProxy.name, '前置：换人之后现任负责人的姓名也变了（重绘证据靠它）');
                // FB-2g 第三节 Y4：换人之后、提交之前，记下该意见全部表态记录的编号与状态（不过滤 pending 行）；被拒绝后逐行深度相等
                const approvalRows = async (id) => sql(env.dbPath, 'SELECT id, party_id, status, decided_by, delegation_id, decision_text, decided_at FROM sysbuild_cut_approvals WHERE opinion_id = ? ORDER BY id', [id]);
                const rowsBefore = await approvalRows(proxied.id);
                assert.ok(rowsBefore.length >= 1, '前置：该意见有表态记录');
                const proxySent = await capture(admin.page, '/opinions/' + proxied.id + '/actions', () => adminDialog.getByRole('button', { name: '提交代办表态', exact: true }).click());
                await target('fb2f-cut-proxy-409', async () => {
                    assert.strictEqual(proxySent.body.expected_delegation_id, seenDelegation, '代办带打开弹窗时所见的授权编号，实际 ' + JSON.stringify(proxySent.body));
                    assert.strictEqual(proxySent.reply.status(), 409, '负责人已换，服务端拒绝，实际 ' + proxySent.reply.status());
                    const message = (await proxySent.reply.json()).message;
                    assert.ok(message, '前置：409 回包带原因');
                    await adminDialog.waitFor({ state: 'hidden', timeout: 8000 });
                    await errorNotice(admin.page, message).waitFor({ timeout: 8000 });
                    assert.deepStrictEqual(await approvalRows(proxied.id), rowsBefore, '没有把代办表态记到没看见的人名下：该意见全部表态记录（编号、状态、表态人、授权、说明、时间）与被拒绝之前逐字段相同');
                });
                // FB-2g 第三节 Y4：重绘证据——旧页面上的入口（带标记）被新入口取代，从新入口打开的弹窗写明代的是换人之后的现任负责人
                await target('fb2f-cut-proxy-redraw', async () => {
                    await admin.page.waitForFunction(() => {
                        const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === '管理员代办表态');
                        return !!b && !b.dataset.fb2gOldProxy;
                    }, null, { timeout: 8000 });
                    await admin.page.getByRole('button', { name: '管理员代办表态', exact: true }).click();
                    await admin.page.locator('#sbuiDialog').getByText('代 ' + nowProxy.name + ' 表态', { exact: false }).waitFor({ timeout: 8000 });
                });
            } finally {
                await responsible.context.close();
                await admin.context.close();
            }
        }],
        // ── FB-2g G1（313 H1）：自动发起绑定草稿来源 ──
        //   ①已有草稿：依据区显示「沿用立项草稿 v1」与指向该版本页的查看链接；抽屉打开后经接口改了草稿正文，点发送——请求体带的是打开时的来源编号与修订（不是点击时现读的），
        //     真实后端回 409「立项草稿已变化」，整段重绘；重绘后再发，请求体带新修订、发送成功。
        //   ②上一版被撤回、没有草稿：说明按「上一版 v1 …新建草稿」，链接指向 v1。
        //   ③自动发起路径重读到来源的修订变了（路由替身改 auto_source.revision）：整段重绘并带状态变化后缀（页面状态键含来源编号与修订）。
        [FB2G_SOURCE, async (page) => {
            const notifyBodies = (pid) => { const list = []; page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith('/projects/' + pid + '/initiation/notify')) list.push(r.postDataJSON()); }); return list; };
            const pid = await project('FB2g草稿来源_' + suffix);
            await assignParty(pid, 'demand', 'FB2g草稿来源需求部门', people.owner, people.delegate);
            const draft = await T.addInitiationDraft(pid);
            const openRevision = (await api(people.pm, 'GET', '/package-versions/' + draft.vid)).version.revision;
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const bodies = notifyBodies(pid);
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const ownerRow = () => drawer.locator('.sbui-init-notify-row').filter({ hasText: '须本人上平台确认' }).first();
            await ownerRow().waitFor();
            await target('fb2g-source-line-draft', async () => {
                const line = drawer.locator('.sbui-init-auto-source');
                await line.waitFor();
                assert.ok((await line.innerText()).includes('本次发起会沿用立项草稿 v1 的正文与其他材料引用'), '来源是草稿：' + await line.innerText());
                const href = await line.getByRole('link', { name: '查看', exact: true }).getAttribute('href');
                assert.ok(href.includes('tab=packages') && href.includes('version=' + draft.vid), '「查看」指向该草稿的版本页：' + href);
            });
            // FB-2h H10（主会话裁定）：来源说明显示来源修订摘要的前 8 位，同一版本号、修订变了页面上可分辨
            await target('fb2h-source-revision-shown', async () => {
                const rev = drawer.locator('.sbui-init-auto-source .sbui-init-auto-source-rev');
                await rev.waitFor({ timeout: 8000 });
                assert.strictEqual(await rev.innerText(), '（来源修订 ' + openRevision.slice(0, 8) + '）', '来源说明显示打开时那一份草稿的修订摘要前 8 位');
            });
            // FB-2i P4（322 M4）：来源「查看」链接带抽屉所见的完整来源修订（seen_revision），先记下这条旧链接，等草稿被改、重试之后再打开它核对「看到的是另一份修订」的提示
            let staleSourceHref = null;
            await target('fb2i-source-link-carries-revision', async () => {
                staleSourceHref = await drawer.locator('.sbui-init-auto-source').getByRole('link', { name: '查看', exact: true }).getAttribute('href');
                assert.strictEqual(new URLSearchParams(staleSourceHref.replace(/^#/, '')).get('seen_revision'), openRevision, '「查看」链接带打开抽屉时那一份来源的完整修订，实际 ' + staleSourceHref);
            });
            // 抽屉打开之后，另一页面改了草稿正文（编号不变、修订变了）
            await drawer.locator('.sbui-dtl-section').first().evaluate((el) => { el.dataset.fb2gKept = '1'; });
            const cur = await api(people.pm, 'GET', '/package-versions/' + draft.vid);
            await api(people.pm, 'PATCH', '/package-versions/' + draft.vid, { snapshot_json: { ...cur.snapshot_json, text: 'FB2g 另一页面改过的立项草稿正文' }, expected_revision: cur.version.revision });
            const newRevision = (await api(people.pm, 'GET', '/package-versions/' + draft.vid)).version.revision;
            assert.notStrictEqual(newRevision, openRevision, '前置：草稿被改过，修订变了');
            const firstResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/projects/' + pid + '/initiation/notify'));
            firstResponse.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            await ownerRow().getByRole('button', { name: '发送通知', exact: true }).click();
            const first = await firstResponse;
            await target('fb2g-source-first-body', async () => {
                assert.strictEqual(bodies.length, 1, '点一次发一个请求，实际 ' + bodies.length);
                assert.strictEqual(bodies[0].expected_source_version_id, draft.vid, '带页面所见的来源版本编号：' + JSON.stringify(bodies[0]));
                assert.strictEqual(bodies[0].expected_source_revision, openRevision, '带打开抽屉时那一份的修订（不是点击时现读的 ' + newRevision + '）：' + JSON.stringify(bodies[0]));
                assert.strictEqual(first.status(), 409, '草稿已被改过，真实后端回 409，实际 ' + first.status());
            });
            await target('fb2g-source-409-redraw', async () => {
                await page.locator('#sbuiNotice .sbui-notice.error').getByText('立项草稿已变化，请刷新后重试', { exact: false }).waitFor();
                // FB-2h H10（318）：自动发起路径遇「立项草稿已变化」409，提示前加一句「来源已变更，请先重新查看来源再发送」（来源最后修改时间读接口没有，只改文案）
                assert.ok((await page.locator('#sbuiNotice .sbui-notice.error').filter({ hasText: '立项草稿已变化' }).first().innerText()).includes('来源已变更，请先重新查看来源再发送'), '409 提示带「来源已变更，请先重新查看来源再发送」');
                assert.strictEqual(await drawer.locator('.sbui-dtl-section[data-fb2g-kept="1"]').count(), 0, '依据区已整段重绘');
                await drawer.locator('.sbui-init-auto-source').waitFor();
                assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + draft.vid)).version.status, 'draft', '被拒的发送没有发起草稿');
            });
            // FB-2h H10：同一版本号、修订变了——重绘之后来源说明里的修订摘要随之变化
            await target('fb2h-source-revision-follows', async () => {
                const rev = drawer.locator('.sbui-init-auto-source .sbui-init-auto-source-rev');
                await rev.waitFor({ timeout: 8000 });
                assert.notStrictEqual(newRevision.slice(0, 8), openRevision.slice(0, 8), '前置：新旧修订的前 8 位不同');
                assert.strictEqual(await rev.innerText(), '（来源修订 ' + newRevision.slice(0, 8) + '）', '重绘后显示新修订的摘要前 8 位');
            });
            // FB-2i P4（322 M4）：打开抽屉时记下的旧「查看」链接带的是旧修订，草稿此刻已是新修订（仍是草稿）：版本页顶部明确提示「看到的是另一份修订」，不阻断阅读（页面主体照常显示）；
            //   链接带的修订与当前一致时没有提示。FB-2l L2（330）按现行为改写：核对在另开的页面里做，原抽屉不关、不离开页面——触发 409 之后已原地重绘的同一个抽屉直接重试（不「回到抽屉再整段重读」），
            //   重试请求带重绘后读到的新修订（见下面 fb2g-source-retry-body）。
            //   FB-2j 327 H1：这几条核对都在另开的页面（同一账号新开 page，经 pageFor 以便路由与收尾被跟踪）里做；原页面不 visit 走开、不重建抽屉——
            //   重试要点的就是触发 409 之后已原地重绘的那一个抽屉，这样「重绘后发送处理函数仍沿用打开时的旧修订」这类缺陷才会在 fb2g-source-retry-body 判红。
            //   偏离派单「同一 context」的说明（FB-2j 报告）：viewer 用 pageFor 新开上下文（同账号、独立 localStorage 与 window）。原因：①同一 context 里的第二个页面与原页面共享 localStorage / 登录态，
            //   本用例要的恰是「另一个页面核对、原抽屉不动」，新上下文才是真正独立的另一个窗口；②pageFor 才会把页面登记进收尾跟踪（路由回调异常、在途回调、unrouteAll），直接 context.newPage() 绕过这些；
            //   ③这些上下文（viewer、freshA、freshB）都在用例结束的 finally 里关闭，与本文件其余 pageFor 用法一致。
            const extraHolders = [];
            const openExtra = async () => { const holder = await pageFor(people.pm, options.mutation); extraHolders.push(holder); return holder.page; };
            let bodyError = null; // FB-2l M4：用例本体的首个失败（收尾关闭失败时据此决定是抛出还是附进消息）
            // FB-2o M3（333）：内层的 unroute 与外层的上下文关闭共用同一套「首错保留」——内层 finally 里的 unroute 不再直接 await（它一拒绝会顶替 try 里先失败的业务断言），
            //   改成 tryCleanup：全部清理都尝试，失败只记进 cleanupFailures；最外层 finally 统一处理：本体已有异常 → 清理失败附进原消息、不抛新错误；本体通过 → 清理失败单独抛出（计入失败）。
            const cleanupFailures = [];
            const tryCleanup = async (label, fn) => { try { await fn(); } catch (e) { cleanupFailures.push(label + '：' + String(e && e.message ? e.message : e)); } };
            try { // FB-2j 预筛 M-1：三个新上下文在 finally 里关闭
            const viewer = await openExtra();
            await target('fb2i-source-view-mismatch-notice', async () => {
                const mismatch = viewer.locator('.sbui-revision-mismatch');
                // FB-2j 预筛 M-2：「没有横幅」与等待都按三种横幅一起判（任何一种横幅出现都算有提示），变异 fb2j-version-page-fallthrough-unverifiable 在 mismatch 分支后加兜底误报「无法核对」，这里判红
                const anyBanner = '.sbui-revision-mismatch, .sbui-revision-state-changed, .sbui-revision-unverifiable';
                await visit(viewer, staleSourceHref);
                await mismatch.getByText('你在通知抽屉看到的是另一份修订，请回到抽屉重新核对后再发送', { exact: false }).waitFor({ timeout: 8000 });
                await viewer.getByRole('link', { name: '返回对方确认', exact: true }).waitFor({ timeout: 8000 });
                await visit(viewer, '#project=' + pid + '&tab=packages&version=' + draft.vid + '&seen_revision=' + newRevision);
                // 同文档内换地址：旧页面内容（含提示）要等新页面渲染完才换掉，所以等「提示消失且页面不在加载」再断言
                await viewer.waitForFunction((sel) => !document.querySelector(sel) && !!document.querySelector('#sbuiView[aria-busy="false"]'), anyBanner, { timeout: 8000 });
                await viewer.getByRole('link', { name: '返回对方确认', exact: true }).waitFor({ timeout: 8000 });
                assert.ok(new URL(viewer.url()).hash.includes('seen_revision=' + newRevision), '前置：页面在带当前修订的地址上');
                assert.strictEqual(await viewer.locator(anyBanner).count(), 0, '链接带的修订与当前一致：没有任何修订横幅（另一份修订 / 状态已变化 / 无法核对）');
            });
            // FB-2j 326 M3 ②：链接带修订、详情仍为草稿但读回包缺修订（路由替身只删草稿详情 GET 回包里的 version.revision）→ 提示「无法核对与抽屉所见是否一致」，不出现「另一份修订」，页面主体照常
            await target('fb2j-source-view-unverifiable-notice', async () => {
                const draftUrl = new RegExp('/api/sysbuild/package-versions/' + draft.vid + '(\\?.*)?$');
                let stripped = 0;
                await viewer.route(draftUrl, async (route) => {
                    if (route.request().method() !== 'GET') return route.continue();
                    const reply = await route.fetch();
                    const json = await reply.json();
                    delete json.version.revision;
                    stripped += 1;
                    return route.fulfill({ response: reply, json });
                });
                try {
                    await visit(viewer, '#project=' + pid + '&tab=packages&version=' + draft.vid + '&seen_revision=' + newRevision + '&fb2j=unverifiable');
                    // 同文档内换地址：旧页面内容还在，所以直接等新提示出现（带上限）；缺了这条提示就在这里超时、落在本目标标签
                    await viewer.locator('.sbui-revision-unverifiable').waitFor({ timeout: 8000 });
                    assert.ok(stripped >= 1, '前置：替身改写了草稿详情回包');
                    assert.strictEqual(await viewer.locator('.sbui-revision-unverifiable').count(), 1, '读回包缺修订：出现「无法核对」提示');
                    assert.strictEqual(await viewer.locator('.sbui-revision-unverifiable').innerText(), '无法核对与抽屉所见是否一致，请返回重新核对');
                    assert.strictEqual(await viewer.locator('.sbui-revision-mismatch, .sbui-revision-state-changed').count(), 0, '缺修订时不比较、也不报状态变化');
                    await viewer.getByRole('link', { name: '返回对方确认', exact: true }).waitFor({ timeout: 8000 }); // FB-2l M1：不阻断阅读——页面主体（返回链接）照常显示
                } finally { await tryCleanup('解除 viewer 路由', () => viewer.unroute(draftUrl)); }
            });
            // FB-2j 预筛 LOW⑥：读回包里版本状态缺失（读回包不可信）时归「无法核对」，不当成「状态已变化」——路由替身删掉草稿详情回包里的 version.status
            await target('fb2j-source-view-bad-status-unverifiable', async () => {
                // FB-2l M1（330）：在全新页面（openExtra 新上下文）里先装替身、再直接打开缺状态的完整地址——不复用上一场景的 viewer（旧视图里已有同样的「无法核对」横幅，
                //   同文档内换地址时旧横幅可能在本次响应渲染前就满足条件）；新页面没有旧视图，visit 返回时页面已按本次（被改写的）详情渲染完。
                const badView = await openExtra();
                const draftUrl = new RegExp('/api/sysbuild/package-versions/' + draft.vid + '(\\?.*)?$');
                let stripped = 0;
                await badView.route(draftUrl, async (route) => {
                    if (route.request().method() !== 'GET') return route.continue();
                    const reply = await route.fetch();
                    const json = await reply.json();
                    delete json.version.status;
                    stripped += 1;
                    return route.fulfill({ response: reply, json });
                });
                try {
                    await visit(badView, '#project=' + pid + '&tab=packages&version=' + draft.vid + '&seen_revision=' + newRevision + '&fb2j=bad-status');
                    assert.ok(stripped >= 1, '前置：替身删掉了草稿详情回包里的版本状态');
                    await badView.waitForFunction(() => !!document.querySelector('#sbuiView[aria-busy="false"]') && !!document.querySelector('.sbui-revision-unverifiable, .sbui-revision-state-changed'), null, { timeout: 8000 });
                    assert.strictEqual(await badView.locator('.sbui-revision-unverifiable').count(), 1, '版本状态缺失：出现「无法核对」提示');
                    assert.strictEqual(await badView.locator('.sbui-revision-state-changed, .sbui-revision-mismatch').count(), 0, '版本状态缺失：不报「状态已变化」、也不报「另一份修订」');
                    await badView.getByRole('link', { name: '返回对方确认', exact: true }).waitFor({ timeout: 8000 }); // 不阻断阅读：页面主体（返回链接）照常显示
                } finally { await tryCleanup('解除 badView 路由', () => badView.unroute(draftUrl)); }
            });
            // 重绘之后再发（就在触发 409、已原地重绘的同一个抽屉上点）：请求体带新读到的修订，发送成功
            const retryResponse = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/projects/' + pid + '/initiation/notify'));
            retryResponse.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            await ownerRow().getByRole('button', { name: '发送通知', exact: true }).click();
            const retry = await retryResponse;
            await target('fb2g-source-retry-body', async () => {
                assert.strictEqual(bodies.length, 2, '重试一个请求，累计 ' + bodies.length);
                assert.strictEqual(bodies[1].expected_source_revision, newRevision, '重绘后带新修订：' + JSON.stringify(bodies[1]));
                assert.strictEqual(retry.status(), 200, '带新修订发送成功，实际 ' + retry.status());
            });
            // FB-2j 326 M3 ①：重试发送成功之后这份草稿已被发起，不再是草稿；抽屉里打开时记下的旧链接带着修订，点开后详情是另一个状态 → 提示「抽屉所见草稿的状态已变化，请返回重新核对」，
            //   不比较草稿修订与冻结快照修订（所以也不会出现「另一份修订」提示），页面主体照常（不阻断阅读）。
            await target('fb2j-source-view-state-changed-notice', async () => {
                const now = (await api(people.pm, 'GET', '/package-versions/' + draft.vid)).version.status;
                assert.notStrictEqual(now, 'draft', '前置：重试发送之后该版本不再是草稿，实际 ' + now);
                await visit(viewer, staleSourceHref + '&fb2j=state-changed');
                await viewer.locator('.sbui-revision-state-changed').waitFor({ timeout: 8000 });
                assert.strictEqual(await viewer.locator('.sbui-revision-state-changed').innerText(), '抽屉所见草稿的状态已变化，请返回重新核对');
                assert.strictEqual(await viewer.locator('.sbui-revision-mismatch, .sbui-revision-unverifiable').count(), 0, '状态已变化时不比较修订、也不报无法核对');
                await viewer.getByRole('link', { name: '返回对方确认', exact: true }).waitFor({ timeout: 8000 });
            });
            // ②上一版被撤回、没有草稿
            const pid2 = await project('FB2g上一版来源_' + suffix);
            await assignParty(pid2, 'demand', 'FB2g上一版来源需求部门', people.owner, people.delegate);
            const ini2 = await submitInitiation(pid2);
            await api(people.pm, 'POST', '/package-versions/' + ini2.vid + '/withdraw', { reason: 'FB2g 撤回后没有草稿，核对上一版来源说明' });
            const plan2 = await api(people.pm, 'GET', '/projects/' + pid2 + '/plan');
            const node2 = plan2.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid2 + '&tab=plan&node=' + node2.id + '&card=initiation');
            await ownerRow().waitFor();
            await target('fb2g-source-line-previous', async () => {
                const line = drawer.locator('.sbui-init-auto-source');
                await line.waitFor();
                assert.ok((await line.innerText()).includes('本次发起会按上一版 v1 的正文与其他材料引用新建草稿'), '来源是上一版：' + await line.innerText());
                const href = await line.getByRole('link', { name: '查看', exact: true }).getAttribute('href');
                assert.ok(href.includes('tab=packages') && href.includes('version=' + ini2.vid), '「查看」指向上一版的版本页：' + href);
            });
            // FB-2i 预筛 M1：来源是上一版（撤回后没有草稿）时，「查看」链接不带 seen_revision，版本页不出现「另一份修订」横幅；
            //   FB-2l L2（330）按现行规则改写：地址里手填了 seen_revision 时，非草稿版本页不比较修订、不出现「另一份修订」「无法核对」，但会出现「状态已变化」横幅（抽屉所见是草稿、现在已不是）；
            //   不带 seen_revision 的链接（本来源链接就是这种）没有任何横幅。
            await target('fb2i-source-previous-no-banner', async () => {
                const href = await drawer.locator('.sbui-init-auto-source').getByRole('link', { name: '查看', exact: true }).getAttribute('href');
                assert.strictEqual(new URLSearchParams(href.replace(/^#/, '')).has('seen_revision'), false, '来源是上一版：链接不带 seen_revision，实际 ' + href);
                //   FB-2j 327 M1：两次打开各用一个全新的页面直接打开完整地址（visit 里已等页面渲染完），不在同文档内换地址——旧视图里的横幅不会被误当成新视图的，「没有横幅」的断言才有意义。
                //   FB-2j 326 M3：地址里手填的 seen_revision 对非草稿版本页现在会出现「状态已变化」提示（不再是无提示），但仍不出现「另一份修订」「无法核对」。
                const anyBanner = '.sbui-revision-mismatch, .sbui-revision-state-changed, .sbui-revision-unverifiable';
                const freshA = await openExtra();
                await visit(freshA, href);
                await freshA.getByRole('link', { name: '返回对方确认', exact: true }).waitFor({ timeout: 8000 });
                assert.strictEqual(await freshA.locator(anyBanner).count(), 0, '按链接打开上一版的版本页：没有任何修订横幅');
                const freshB = await openExtra();
                await visit(freshB, '#project=' + pid2 + '&tab=packages&version=' + ini2.vid + '&seen_revision=ffffffffffffffff');
                await freshB.getByRole('link', { name: '返回对方确认', exact: true }).waitFor({ timeout: 8000 });
                assert.strictEqual(await freshB.locator('.sbui-revision-mismatch, .sbui-revision-unverifiable').count(), 0, '非草稿版本页：地址里的 seen_revision 不同也不出现「另一份修订」「无法核对」横幅');
                assert.strictEqual(await freshB.locator('.sbui-revision-state-changed').count(), 1, '非草稿版本页：地址里带 seen_revision 时只出现「状态已变化」横幅');
            });
            // ③重读到来源修订变了 → 整段重绘（路由替身只改 auto_source.revision；发送用替身回一个「已发出、未发起」的结果，免得真的发起）
            //   FB-2g 第三节 W1（317 M3）：只覆盖合成状态。已核实「没有活动版本 + 查已读 + 重读名单」在真实接口上到不了：
            //   名单行只在存在待确认 / 已生效版本时才挂发送意图（routes/sysbuild/initiation-notify.js:270 `if (submittedVer && …)`），没有活动版本时 notify_status 恒为 not_sent、intent_id 为空，
            //   can_query_read 要求 intent_id（initiation-notify.js:337）→ 页面上「查询已读」置灰（public/assets/js/sysbuild-content.js:1645-1648），点不出请求；
            //   上一版（已撤回）的快照不可再改（只有草稿可 UPDATE，initiation-notify.js:522 `AND status = 'draft'`），来源修订在这条路径上也不会真实变化。
            //   所以这里的「来源修订漂移」只能由路由替身造；真实的来源变化路径（草稿被他人改写）由本用例第 ① 段（真实 409 + 重绘）覆盖，自动发起快照的继承内容由接口用例 T_W1 覆盖。
            let drift = false;
            await page.route('**/initiation/notifications*', async (route) => {
                const response = await route.fetch();
                const json = await response.json();
                if (drift && json.auto_source) json.auto_source = { ...json.auto_source, revision: 'ffffffffffffffff' };
                await route.fulfill({ response, json });
            });
            await page.route('**/initiation/notify', async (route) => {
                if (route.request().method() !== 'POST') return route.continue();
                return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ submitted: false, summary: { sent: 1, failed: 0, skipped: 0, already_sent: 0, in_flight: 0, conflict: 0, gone: 0, confirm_changed: 0 } }) });
            });
            try { // FB-2g 第三节 Y14：两个路由替身无论断言是否通过都注销
                await drawer.locator('.sbui-dtl-section').first().evaluate((el) => { el.dataset.fb2gKept = '1'; });
                drift = true;
                await ownerRow().getByRole('button', { name: '发送通知', exact: true }).click();
                await target('fb2g-source-key-drift', async () => {
                    const notice = page.locator('#sbuiNotice .sbui-notice').filter({ hasText: STATE_CHANGED_SUFFIX });
                    await notice.waitFor();
                    assert.ok((await notice.innerText()).startsWith('已向「'), '提示以本次发送结果开头：' + await notice.innerText());
                    assert.strictEqual(await drawer.locator('.sbui-dtl-section[data-fb2g-kept="1"]').count(), 0, '来源修订变了：依据区已整段重绘');
                });
            } finally {
                await tryCleanup('解除 notifications 路由', () => page.unroute('**/initiation/notifications*')); // FB-2o M3：两个都尝试，失败只记录
                await tryCleanup('解除 notify 路由', () => page.unroute('**/initiation/notify'));
            }
            } catch (caught) { bodyError = caught; throw caught;
            } finally { // FB-2j 预筛 M-1：辅助页（viewer / freshA / freshB / badView）的新上下文在用例结束时关闭（照本文件其他 pageFor 用法）
                // 补遗四 LOW-4：用 allSettled 并发关闭——某个 close 抛错不挡住其余、更不会盖掉用例本体的原失败（finally 里抛错会取代 try 里的异常）。
                // FB-2l M4（330）：allSettled 的结果不再丢弃——被拒的关闭结果收集起来：用例本体通过时把关闭失败抛出（计入失败，不留仍打开的辅助上下文）；
                //   本体已失败时保留首个失败、把关闭错误附进它的消息（不抛新错误顶替）。
                const closeResults = await Promise.allSettled(extraHolders.map((holder) => holder.context.close()));
                const closeFailures = closeResults.filter((r) => r.status === 'rejected').map((r) => String(r.reason && r.reason.message ? r.reason.message : r.reason));
                // FB-2o M3（333）：内层解除路由失败（cleanupFailures）与辅助上下文关闭失败合并成同一段清理失败文字，走同一条首错保留规则
                if (closeFailures.length || cleanupFailures.length) {
                    const text = [cleanupFailures.length ? '解除路由失败 ' + cleanupFailures.length + ' 个：' + cleanupFailures.join(' / ') : '', closeFailures.length ? '辅助页上下文关闭失败 ' + closeFailures.length + ' 个：' + closeFailures.join(' / ') : ''].filter(Boolean).join('；');
                    if (bodyError) { try { bodyError.message += '；另外' + text; } catch (_) { /* 消息不可写时保留原失败 */ } }
                    else throw new Error('[收尾] ' + text);
                }
            }
        }],
        // FB-2g G2（313 M1）：依据区按内容包列表读到的活动版本、名单按名单接口读到的——编号相同而状态不同（列表读到待确认、名单接口读到已生效）也算页面所见分裂：置灰发送并提示刷新
        [FB2G_STATUS, async (page) => {
            const pid = await project('FB2g状态不一致_' + suffix);
            await assignParty(pid, 'demand', 'FB2g状态不一致需求部门', people.owner, people.delegate);
            const ini = await submitInitiation(pid);
            // FB-2g 第三节 Y14：路由回调里只记录，断言放到回调之外（回调里抛错只会变成未处理的拒绝，不会落到用例的失败信息里）；unroute 放进 finally
            const seenVersionIds = [];
            await page.route('**/initiation/notifications*', async (route) => {
                const response = await route.fetch();
                const json = await response.json();
                seenVersionIds.push(json.package_version ? json.package_version.id : null);
                if (json.package_version) json.package_version.status = 'effective';
                await route.fulfill({ response, json });
            });
            try {
                const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
                const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
                await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
                const drawer = page.locator('.sbui-drawer');
                const noticeRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '仅知会' }).first();
                await noticeRow.waitFor();
                assert.ok(seenVersionIds.length >= 1 && seenVersionIds.every((id) => id === ini.vid), '前置：名单接口回的是同一个版本编号 ' + ini.vid + '，实际 ' + JSON.stringify(seenVersionIds));
                await target('fb2g-reads-disagree-status', async () => {
                    await drawer.locator('.sbui-basis-unsendable').getByText('立项状态刚有变化，请刷新后核对再发送', { exact: true }).waitFor();
                    assert.strictEqual(await noticeRow.getByRole('button', { name: '发送通知', exact: true }).isDisabled(), true, '编号相同而状态不同：发送通知置灰');
                });
            } finally {
                await page.unroute('**/initiation/notifications*');
            }
        }],
        // FB-2g G3（313 M2 / M3）：名单面板级忙锁。甲的发送请求被挂住时，乙的「查询已读」与其余「发送通知」都不可点；放行后按钮恢复，甲的结果提示出现
        [FB2G_BUSY, async (page) => {
            const pid = await project('FB2g名单忙锁_' + suffix);
            await assignParty(pid, 'demand', 'FB2g忙锁需求部门', people.owner, people.delegate);
            await assignParty(pid, 'dev', 'FB2g忙锁开发方', people.outsider);
            await submitInitiation(pid);
            await bindDingAfterAutoSend(pid, people.delegate);
            await bindDingAfterAutoSend(pid, people.outsider);
            const state = await api(people.pm, 'GET', '/projects/' + pid + '/initiation/notifications');
            // 先经接口发给需求方负责人（知会行）：之后它的「查询已读」可点；开发方负责人的行留着没发，用来在页面上点发送
            await api(people.pm, 'POST', '/projects/' + pid + '/initiation/notify', { user_id: people.delegate.id, basis_version_id: state.frozen_basis_version_id });
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const rowOf = (text) => drawer.locator('.sbui-init-notify-row').filter({ hasText: text }).first();
            const delegateQuery = rowOf('需求方负责人').getByRole('button', { name: '查询已读', exact: true });
            const devSend = rowOf('开发方负责人').getByRole('button', { name: '发送通知', exact: true });
            await devSend.waitFor();
            await delegateQuery.waitFor();
            assert.strictEqual(await devSend.isDisabled(), false, '前置：开发方负责人行可发送');
            assert.strictEqual(await delegateQuery.isDisabled(), false, '前置：已发送的需求方负责人行可查已读');
            // 挂住开发方负责人那次发送请求，放行前不回包
            let release;
            const gate = new Promise((resolve) => { release = resolve; });
            let held = false;
            await page.route('**/initiation/notify', async (route) => {
                if (route.request().method() !== 'POST' || held) return route.continue();
                held = true;
                await gate;
                return route.continue();
            });
            // FB-2g 第三节 Y14：挂起的回包无论断言是否通过都要放行，unroute 放进 finally
            try {
                const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/initiation/notify'), { timeout: 8000 });
                sent.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
                await devSend.click();
                await sent;
                try {
                    await target('fb2g-busy-locks-other-buttons', async () => {
                        assert.strictEqual(await delegateQuery.isDisabled(), true, '在途期间另一人的「查询已读」不可点');
                        assert.strictEqual(await devSend.isDisabled(), true, '在途期间发送按钮不可点');
                        const otherSends = await drawer.locator('.sbui-init-notify-row').getByRole('button', { name: /^(发送通知|重新发送)$/ }).evaluateAll((btns) => btns.map((b) => b.disabled));
                        assert.ok(otherSends.length >= 1 && otherSends.every((d) => d === true), '名单里所有发送按钮都不可点：' + JSON.stringify(otherSends));
                    });
                    await target('fb2g-busy-nav-lock', async () => {
                        assert.ok(await drawer.locator('[data-submitting="true"]').count() > 0, '在途期间抽屉带忙标记（共用层据此拦关闭 / 跳转）');
                    });
                } finally {
                    release();
                }
                await target('fb2g-busy-released', async () => {
                    await page.locator('#sbuiNotice .sbui-notice:not(.error)').filter({ hasText: '发送立项知会通知。' }).first().waitFor();
                    await delegateQuery.click({ trial: true, timeout: 8000 }); // 等到可点（trial：只做可操作性检查，不真点）
                    assert.strictEqual(await delegateQuery.isDisabled(), false, '放行后「查询已读」恢复可点');
                    assert.strictEqual(await drawer.locator('[data-submitting="true"]').count(), 0, '放行后忙标记已清除');
                });
            } finally {
                release();
                await page.unroute('**/initiation/notify');
            }
        }],
        // ═══════════════════════ FB-2g 第二节（314 号）═══════════════════════
        // G7（314 H1）：快捷弹窗新建草稿后，建草稿回包带初始修订；建后首次读取到的修订与它不同（间隙里草稿被改过）→ 停下，不保存不发起。
        //   路由替身只改建后首次读取（GET 版本详情）回包里的 revision；立项快捷弹窗 quickInitiation 已于 S3d 删除（立项卡片走 initiationGateDrawer，unifiedGateDrawer 遇立项卡片直接抛错），这里用需求与计划弹窗走同一个 draftExpectation。
        [FB2G_CREATE_REV, async (page) => {
            const fx = await overallReady('FB2g建后读修订');
            let patches = 0;
            let reads = 0;
            page.on('request', (r) => { if (r.method() === 'PATCH' && /\/package-versions\/\d+$/.test(r.url())) patches += 1; });
            await page.route(/\/api\/sysbuild\/package-versions\/\d+$/, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                reads += 1;
                const response = await route.fetch();
                const json = await response.json();
                json.version = { ...json.version, revision: 'ffffffffffffffff' };
                return route.fulfill({ response, json });
            });
            await visit(page, '#project=' + fx.pid + '&tab=plan&node=' + fx.overall.id + '&card=project-plan');
            await page.locator('.sbui-drawer').getByRole('button', { name: '一键发起需求与计划双确认', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="text"]').fill('FB2g 建后首次读取修订不同的正文');
            await dialog.getByRole('button', { name: '保存并发起双确认', exact: true }).click();
            await target('fb2g-created-revision-differs', async () => {
                await page.locator('#sbuiNotice .sbui-notice.error').getByText('草稿已被他人修改，请刷新后重试', { exact: true }).waitFor({ timeout: 8000 });
                assert.ok(reads >= 1, '前置：建后首次读取经过了替身');
                assert.strictEqual(patches, 0, '首次读取的修订与建草稿回包不同：不得保存草稿，实际 PATCH ' + patches + ' 次');
                const pkgs = await api(people.pm, 'GET', '/projects/' + fx.pid + '/packages');
                const version = pkgs.packages.find((p) => p.type === 'overall').versions[0];
                assert.strictEqual(version.status, 'draft', '草稿没有被发起');
                assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + version.id)).snapshot_json.text || '', '', '草稿正文没有被保存');
            });
            await page.unroute(/\/api\/sysbuild\/package-versions\/\d+$/);
            // FB-2h H1（318 建议①）：建草稿回包没有修订（页面数据不完整）→ 停下：不保存不发起，提示「页面数据不完整，请刷新后再操作」（草稿已建，留着）
            const fx2 = await overallReady('FB2h建草稿缺修订');
            let patchesNoRev = 0;
            page.on('request', (r) => { if (r.method() === 'PATCH' && new RegExp('/package-versions/\\d+$').test(r.url())) patchesNoRev += 1; });
            const createUrl = /\/api\/sysbuild\/packages\/\d+\/versions$/;
            await page.route(createUrl, async (route) => {
                if (route.request().method() !== 'POST') return route.continue();
                const response = await route.fetch();
                const json = await response.json();
                delete json.version.revision;
                return route.fulfill({ response, json });
            });
            try {
                await visit(page, '#project=' + fx2.pid + '&tab=plan&node=' + fx2.overall.id + '&card=project-plan');
                await page.locator('.sbui-drawer').getByRole('button', { name: '一键发起需求与计划双确认', exact: true }).click();
                const dialog2 = page.locator('#sbuiDialog');
                await dialog2.locator('[name="text"]').fill('FB2h 建草稿回包没有修订的正文');
                await dialog2.getByRole('button', { name: '保存并发起双确认', exact: true }).click();
                await target('fb2h-created-without-revision-stops', async () => {
                    // 错误显示在弹窗的表单错误区或全局提示里（取决于失败发生在弹窗提交的哪一层），这里只认页面上出现这句话
                    await page.getByText('页面数据不完整，请刷新后再操作', { exact: false }).first().waitFor({ timeout: 8000 });
                    assert.strictEqual(patchesNoRev, 0, '建草稿回包缺修订：不得保存草稿，实际 PATCH ' + patchesNoRev + ' 次');
                    const version = (await api(people.pm, 'GET', '/projects/' + fx2.pid + '/packages')).packages.find((p) => p.type === 'overall').versions[0];
                    assert.strictEqual(version.status, 'draft', '草稿没有被发起');
                });
            } finally {
                await page.unroute(createUrl);
            }
        }],
        // G8（314 H2）：上传缓存按暂存回包里的内容摘要（sha256）+ 补充说明。验收弹窗每次提交都先暂存；发起请求被路由替身拒绝 409，表单保持，同窗重试。
        //   ① 失败后原样重试：暂存两次、材料版本只建一次，保存请求引用同一个材料版本；② 移除文件后选同名同长度、内容不同的文件：再建一个材料版本，保存请求引用第二个；③ 只改补充说明：再建一个
        [FB2G_UPLOAD_KEY, async (page) => {
            const fx = await acceptFixture('FB2g上传缓存', {});
            const materialUrl = '/nodes/' + fx.node.id + '/materials/acceptance-record/versions';
            const materialIds = [];
            const patchBodies = [];
            let stages = 0;
            let submits = 0;
            let materialPosts = 0; // 请求事件是同步记的；回包里的材料版本编号在响应监听里异步记，读 materialIds 之前先等它追平 materialPosts
            page.on('request', (r) => {
                if (r.method() === 'POST' && r.url().endsWith('/attachments/stage')) stages += 1;
                if (r.method() === 'POST' && r.url().endsWith(materialUrl)) materialPosts += 1;
                if (r.method() === 'PATCH' && /\/package-versions\/\d+$/.test(r.url())) patchBodies.push(r.postDataJSON());
            });
            page.on('response', async (r) => {
                if (r.request().method() === 'POST' && r.url().endsWith(materialUrl) && r.status() === 201) materialIds.push((await r.json()).version.id);
            });
            await page.route(/\/api\/sysbuild\/package-versions\/\d+\/submit$/, async (route) => {
                submits += 1;
                return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_STATE', message: 'FB2g 缺少必需确认人（替身）' }) });
            });
            const dialog = await openAcceptDialog(page, fx);
            await dialog.locator('[name="text"]').fill('FB2g 验收结论正文');
            const pick = (content, name = 'fb2g-验收记录.txt') => dialog.locator('[name="files"]').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(content) });
            const sendButton = dialog.getByRole('button', { name: '保存并发起验收确认', exact: true });
            // FB-2h T8（319 M7）：每次提交都等「对应的 409 回包」（请求、回包、点击同一个 Promise.all），再等弹窗的提交按钮重新可点——不靠固定间隔轮询计数器
            const send = async () => {
                const before = submits;
                const ex = await clickWithExchange(page, /\/package-versions\/\d+\/submit$/, (ms) => sendButton.click({ timeout: ms }));
                assert.strictEqual(ex.response.status(), 409, '前置：发起请求被替身拒绝（409），实际 ' + ex.response.status());
                assert.strictEqual(submits, before + 1, '前置：发起请求发出并被替身拒绝一次');
                for (let i = 0; i < 80 && !(await sendButton.isEnabled()); i += 1) await page.waitForTimeout(100); // 弹窗可再提交
                assert.strictEqual(await sendButton.isEnabled(), true, '前置：409 之后弹窗的提交按钮重新可点');
                for (let i = 0; i < 50 && materialIds.length < materialPosts; i += 1) await page.waitForTimeout(100); // 等材料版本回包的监听记完
            };
            await pick('AAAA-第一份内容');
            await send();
            assert.strictEqual(materialIds.length, 1, '前置：第一次提交建了一个材料版本');
            await send();
            await target('fb2g-upload-retry-reuses', async () => {
                assert.strictEqual(stages, 2, '每次提交都先暂存（缓存键取暂存回包里的摘要），实际暂存 ' + stages + ' 次');
                assert.strictEqual(materialIds.length, 1, '失败后原样重试：材料版本只建一次，实际 ' + materialIds.length);
                assert.ok(patchBodies.length >= 2 && patchBodies.every((b) => (b.snapshot_json.material_version_ids || []).includes(materialIds[0])), '两次保存都引用同一个材料版本 ' + materialIds[0] + '：' + JSON.stringify(patchBodies.map((b) => b.snapshot_json.material_version_ids)));
            });
            // ② 先移除，再选同名同长度、内容不同的文件
            await dialog.getByRole('button', { name: '移除 fb2g-验收记录.txt', exact: true }).click();
            await pick('BBBB-第二份内容'); // 与第一份同长度（字节数相同）
            await send();
            await target('fb2g-upload-new-content-new-version', async () => {
                assert.strictEqual(Buffer.byteLength('AAAA-第一份内容'), Buffer.byteLength('BBBB-第二份内容'), '前置：两份内容同名同长度');
                assert.strictEqual(materialIds.length, 2, '内容不同：再建一个材料版本，实际 ' + materialIds.length);
                const last = patchBodies[patchBodies.length - 1];
                assert.ok((last.snapshot_json.material_version_ids || []).includes(materialIds[1]) && !(last.snapshot_json.material_version_ids || []).includes(materialIds[0]), '保存请求引用第二个材料版本：' + JSON.stringify(last.snapshot_json.material_version_ids) + ' / ' + JSON.stringify(materialIds));
            });
            // ③ 只改补充说明
            await dialog.locator('[name="acc_note"]').fill('FB2g 补充说明改了');
            await send();
            await target('fb2g-upload-note-new-version', async () => {
                assert.strictEqual(materialIds.length, 3, '只改补充说明：也要新版本，实际 ' + materialIds.length);
                // FB-2h T8：只改说明之后的保存请求引用的是新版本，去掉了旧版本
                const last = patchBodies[patchBodies.length - 1].snapshot_json.material_version_ids || [];
                assert.ok(last.includes(materialIds[2]) && !last.includes(materialIds[1]) && !last.includes(materialIds[0]), '只改补充说明：保存请求引用第三个材料版本、去掉前两个：' + JSON.stringify(last) + ' / ' + JSON.stringify(materialIds));
            });
            // FB-2h H2（318 M2）T12：同一内容、改了文件名重选 = 新建材料版本（展示文件名是材料版本的一部分，不能复用上一个版本）
            await dialog.getByRole('button', { name: '移除 fb2g-验收记录.txt', exact: true }).click();
            await pick('BBBB-第二份内容', 'fb2h-改名后的验收记录.txt');
            await send();
            await target('fb2h-upload-rename-new-version', async () => {
                assert.strictEqual(materialIds.length, 4, '同一内容改名重选：再建一个材料版本，实际 ' + materialIds.length);
                const last = patchBodies[patchBodies.length - 1].snapshot_json.material_version_ids || [];
                assert.ok(last.includes(materialIds[3]) && !last.includes(materialIds[2]), '保存请求引用改名后新建的材料版本、去掉上一个：' + JSON.stringify(last) + ' / ' + JSON.stringify(materialIds));
            });
            await page.unroute(/\/api\/sysbuild\/package-versions\/\d+\/submit$/);
        }],
        // G9（314 H3）：需求与计划发起绑定预览所见的关键排期摘要。①打开弹窗时重读材料数据（页面是旧的）；②预览之后经接口改了日期再发起：请求体带预览那一刻的摘要、服务端 409、整页重绘、重新打开预览是新日期；③版本页的直接发起同样带摘要
        [FB2G_DIGEST, async (page) => {
            const fx = await overallReady('FB2g排期摘要');
            const milestone = fx.plan.nodes.find((n) => n.is_golive_milestone);
            const digestOf = async () => (await api(people.pm, 'GET', '/projects/' + fx.pid + '/materials')).cards.find((card) => card.key === 'project-plan').plan_digest;
            const setStart = (start) => api(people.pm, 'POST', '/nodes/' + milestone.id + '/schedule', { kind: 'plan', planned_start: start, planned_end: '2026-11-30' }, 201);
            await visit(page, '#project=' + fx.pid + '&tab=plan&node=' + fx.overall.id + '&card=project-plan');
            const launch = page.locator('.sbui-drawer').getByRole('button', { name: '一键发起需求与计划双确认', exact: true });
            await launch.waitFor();
            // 页面渲染之后、打开弹窗之前，里程碑的计划开始日被改了
            await setStart('2026-11-03');
            await launch.click();
            const dialog = page.locator('#sbuiDialog');
            await target('fb2g-open-rereads-materials', async () => {
                await dialog.locator('.sbui-plan-summary-row').filter({ hasText: milestone.name }).filter({ hasText: '2026-11-03 → 2026-11-30' }).waitFor({ timeout: 8000 });
            });
            // 预览所见的摘要；之后再改一次日期（弹窗里还是旧预览）
            const previewDigest = await digestOf();
            await setStart('2026-11-04');
            assert.notStrictEqual(await digestOf(), previewDigest, '前置：改日期后摘要变化');
            await dialog.locator('[name="text"]').fill('FB2g 预览之后又改了排期的正文');
            // 弹窗此刻才建草稿，点之前还没有版本编号可按对象过滤；本用例只有这一个发起请求，匹配任意版本的 submit 即可（带 8 秒上限）
            const { body, response: reply } = await clickWithExchange(page, /\/package-versions\/\d+\/submit$/, (ms) => dialog.getByRole('button', { name: '保存并发起双确认', exact: true }).click({ timeout: ms }));
            await target('fb2g-digest-sent-409', async () => {
                assert.strictEqual(body.expected_plan_digest, previewDigest, '发起请求带预览那一刻的关键排期摘要，实际 ' + JSON.stringify(body));
                assert.strictEqual(reply.status(), 409, '预览之后排期变了：服务端拒绝，实际 ' + reply.status());
                await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                // FB-2h H6（318 风险②）：保存并发起的组合入口里，摘要不符发生在草稿已写入之后——提示写明「草稿已保存，发起未成功：」
                await page.locator('#sbuiNotice .sbui-notice.error').getByText('草稿已保存，发起未成功：关键排期已变化，请刷新后核对再发起', { exact: false }).first().waitFor({ timeout: 8000 });
                const version = (await api(people.pm, 'GET', '/projects/' + fx.pid + '/packages')).packages.find((p) => p.type === 'overall').versions[0];
                assert.strictEqual(version.status, 'draft', '草稿没有被发起');
            });
            // 重绘之后重新打开：预览显示新日期
            await page.locator('.sbui-drawer').getByRole('button', { name: '一键发起需求与计划双确认', exact: true }).click();
            await target('fb2g-digest-redraw-new-date', async () => {
                await dialog.locator('.sbui-plan-summary-row').filter({ hasText: milestone.name }).filter({ hasText: '2026-11-04 → 2026-11-30' }).waitFor({ timeout: 8000 });
            });
            // ③ 版本页直接发起（草稿已有，正文与材料经 preparePairVersion 备好）：请求体带版本页渲染时那份卡片的摘要
            await dialog.getByRole('button', { name: /^(取消|关闭)$/ }).first().click().catch(() => {});
            const draftVersion = (await api(people.pm, 'GET', '/projects/' + fx.pid + '/packages')).packages.find((p) => p.type === 'overall').versions[0];
            await T.preparePairVersion(fx.pid, draftVersion.id, 'overall');
            await visit(page, '#project=' + fx.pid + '&tab=packages&version=' + draftVersion.id);
            const direct = page.getByRole('button', { name: '发起本版确认', exact: true });
            await direct.waitFor();
            const directDigest = await digestOf();
            // FB-2h T2（319 M1）：版本页渲染之后、点发起之前，经接口再改一次关键节点日期：请求带的是渲染时的摘要（不是点击时现读的），服务端 409，草稿仍可编辑
            await setStart('2026-11-05');
            assert.notStrictEqual(await digestOf(), directDigest, '前置：版本页渲染后改日期，摘要变化');
            const direct409 = await clickWithExchange(page, new RegExp('/package-versions/' + draftVersion.id + '/submit$'), (ms) => direct.click({ timeout: ms }));
            await target('fb2g-version-page-digest', async () => {
                assert.strictEqual(direct409.body.expected_plan_digest, directDigest, '版本页的直接发起带渲染时的关键排期摘要（不是点击时现读的），实际 ' + JSON.stringify(direct409.body));
            });
            await target('fb2h-version-page-digest-409', async () => {
                assert.strictEqual(direct409.response.status(), 409, '渲染之后排期变了：服务端拒绝，实际 ' + direct409.response.status());
                const notice409 = page.locator('#sbuiNotice .sbui-notice.error').getByText('关键排期已变化，请刷新后核对再发起', { exact: false }).first();
                await notice409.waitFor({ timeout: 8000 });
                assert.ok(!(await notice409.innerText()).includes('草稿已保存'), '版本页直接发起没有先保存草稿，提示不带「草稿已保存」前缀（H6 只用于保存并发起的组合入口）');
                const after = (await api(people.pm, 'GET', '/projects/' + fx.pid + '/packages')).packages.find((p) => p.type === 'overall').versions.find((v) => v.id === draftVersion.id);
                assert.strictEqual(after.status, 'draft', '草稿没有被发起');
                await page.getByRole('button', { name: '发起本版确认', exact: true }).waitFor({ timeout: 8000 }); // 重绘之后草稿仍可编辑、可再发起
            });
            // FB-2h H1（318 M1）：页面读到的材料数据里没有关键排期摘要（页面数据不完整）→ 点发起不发请求，提示「页面数据不完整，请刷新后再操作」
            const materialsUrl = new RegExp('/api/sysbuild/projects/' + fx.pid + '/materials(\\?.*)?$');
            await page.route(materialsUrl, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                const response = await route.fetch();
                const json = await response.json();
                json.cards = json.cards.map((card) => (card.key === 'project-plan' ? { ...card, plan_digest: null } : card));
                return route.fulfill({ response, json });
            });
            const submitsSeen = [];
            page.on('request', (r) => { if (r.method() === 'POST' && /\/package-versions\/\d+\/submit$/.test(r.url())) submitsSeen.push(r.url()); });
            try {
                await page.reload({ waitUntil: 'domcontentloaded' }); // 同一地址的 goto 不重读；刷新后页面按「摘要缺失」的材料数据重新渲染
                await page.locator('#sbuiView[aria-busy="false"]').waitFor({ timeout: 30000 });
                const incompleteButton = page.getByRole('button', { name: '发起本版确认', exact: true });
                await incompleteButton.waitFor();
                await incompleteButton.click();
                await target('fb2h-version-page-incomplete-no-request', async () => {
                    await page.locator('#sbuiNotice .sbui-notice.error').getByText('页面数据不完整，请刷新后再操作', { exact: false }).first().waitFor({ timeout: 8000 });
                    assert.deepStrictEqual(submitsSeen, [], '摘要取不到：不得发出发起请求');
                });
            } finally {
                await page.unroute(materialsUrl);
            }
            // FB-2i P2（322 M2）：版本详情读回包里没有 version.revision（页面数据不完整）→ 顶部「发起本版确认」与组合入口「保存并发起确认」都在任何请求之前停下（不 PATCH、不 submit），提示「页面数据不完整，请刷新后再操作」
            const versionUrl = new RegExp('/api/sysbuild/package-versions/' + draftVersion.id + '(\\?.*)?$');
            const draftWrites = [];
            const onDraftWrite = (r) => { if (['POST', 'PATCH'].includes(r.method()) && new RegExp('/package-versions/' + draftVersion.id + '(/submit)?$').test(new URL(r.url()).pathname)) draftWrites.push(r.method() + ' ' + new URL(r.url()).pathname); };
            await page.route(versionUrl, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                const response = await route.fetch();
                const json = await response.json();
                delete json.version.revision;
                return route.fulfill({ response, json });
            });
            page.on('request', onDraftWrite);
            try {
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.locator('#sbuiView[aria-busy="false"]').waitFor({ timeout: 30000 });
                await page.getByRole('button', { name: '发起本版确认', exact: true }).click();
                await target('fb2i-version-page-no-revision-top-no-request', async () => {
                    await page.locator('#sbuiNotice .sbui-notice.error').getByText('页面数据不完整，请刷新后再操作', { exact: false }).first().waitFor({ timeout: 8000 });
                    assert.deepStrictEqual(draftWrites, [], '取不到页面所见的草稿修订：顶部发起不得发出任何写请求');
                });
                await page.evaluate(() => document.getElementById('sbuiNotice').replaceChildren());
                await page.getByRole('button', { name: '保存并发起确认', exact: true }).click();
                await target('fb2i-version-page-no-revision-combined-no-request', async () => {
                    await page.locator('#sbuiNotice .sbui-notice.error').getByText('页面数据不完整，请刷新后再操作', { exact: false }).first().waitFor({ timeout: 8000 });
                    assert.deepStrictEqual(draftWrites, [], '取不到页面所见的草稿修订：组合入口首次保存之前就停下，不 PATCH、不 submit');
                });
                // FB-2i D1（预筛）：同一页的第三个入口——需求与计划草稿表单的「保存本版草稿」（只保存，不发起）——同样在请求之前停下。错误显示在表单自己的错误槽里（A.form 的提交失败走 .sbui-error），所以按文字找
                await page.evaluate(() => document.getElementById('sbuiNotice').replaceChildren());
                await page.getByRole('button', { name: '保存本版草稿', exact: true }).click();
                await target('fb2i-version-page-no-revision-save-only-no-request', async () => {
                    await page.getByText('页面数据不完整，请刷新后再操作', { exact: false }).first().waitFor({ timeout: 8000 });
                    await page.waitForTimeout(300);
                    assert.deepStrictEqual(draftWrites, [], '取不到页面所见的草稿修订：只保存入口也不得发出 PATCH，实际 ' + JSON.stringify(draftWrites));
                });
            } finally {
                page.off('request', onDraftWrite);
                await page.unroute(versionUrl);
            }
            // FB-2i P5（322 L1）：组合入口里首次保存已成功、发起阶段才遇到修订冲突（路由替身只把发起的回包换成真实形态的 409，其余是真实后端）→ 提示「本次保存已成功，之后草稿又发生变化，确认未发起」；
            //   首次保存本身 409（替身换 PATCH 的回包）→ 保持原提示「草稿已被他人修改，请刷新后重试」，不说「保存已成功」。
            const conflictBody = { code: 'SYSBUILD_VERSION_CHANGED', message: '版本已变化（FB2i 替身）' };
            const submitUrl = new RegExp('/api/sysbuild/package-versions/' + draftVersion.id + '/submit$');
            const patchUrl = new RegExp('/api/sysbuild/package-versions/' + draftVersion.id + '$');
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.locator('#sbuiView[aria-busy="false"]').waitFor({ timeout: 30000 });
            //   FB-2j M4（327）：两条都填可辨认的正文，并核对两阶段的实际落库——前者首阶段 PATCH 成功落库、提交替身被命中；后者首次 PATCH 冲突后提交请求为零、正文未落库。
            const draftTextNow = async () => (await api(people.pm, 'GET', '/package-versions/' + draftVersion.id)).snapshot_json.text;
            const textBox = page.getByLabel(/^本期需求范围与边界说明/); // 需求与计划包的正文字段（sysbuild-packages.js:711 isOverall 的标签）
            const textA = 'FB2j 保存后发起冲突用例的可辨认正文';
            const textB = 'FB2j 首次保存冲突用例的可辨认正文';
            assert.ok(![textA, textB].includes(await draftTextNow()), '前置：草稿库里的正文还不是这两条可辨认正文');
            const patchesSeen = [];
            const submitsAfterFirst = [];
            // FB-2l M3（330）：同一版本的「保存成功响应到达」与「提交请求发出」按到达顺序记进同一个数组，成功分支断言保存响应先于提交请求（不能在保存响应到达之前就发出提交）
            const stageOrder = [];
            const onFirstStageRequest = (r) => {
                if (r.method() === 'PATCH' && patchUrl.test(r.url())) patchesSeen.push(r);
                if (r.method() === 'POST' && submitUrl.test(r.url())) { submitsAfterFirst.push(r.url()); stageOrder.push('submit-request'); }
            };
            const onFirstStageResponse = (resp) => { if (resp.request().method() === 'PATCH' && patchUrl.test(resp.url())) stageOrder.push('patch-response:' + resp.status()); };
            page.on('request', onFirstStageRequest);
            page.on('response', onFirstStageResponse);
            let submitStubHits = 0;
            await page.route(submitUrl, (route) => { submitStubHits += 1; return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(conflictBody) }); });
            try {
                await page.evaluate(() => document.getElementById('sbuiNotice').replaceChildren());
                await textBox.fill(textA);
                await page.getByRole('button', { name: '保存并发起确认', exact: true }).click();
                await target('fb2i-combined-submit-conflict-after-save', async () => {
                    const notice = page.locator('#sbuiNotice .sbui-notice.error').getByText('本次保存已成功，之后草稿又发生变化，确认未发起', { exact: false }).first();
                    await notice.waitFor({ timeout: 8000 });
                    assert.strictEqual(await page.locator('#sbuiNotice .sbui-notice.error').getByText('草稿已被他人修改，请刷新后重试', { exact: false }).count(), 0, '保存已成功时不用「草稿已被他人修改」的通用话术');
                    assert.strictEqual(patchesSeen.length, 1, '首阶段发出了 1 个保存请求，实际 ' + patchesSeen.length);
                    const patchReply = await patchesSeen[0].response();
                    assert.strictEqual(patchReply && patchReply.status(), 200, '首阶段保存成功（真实后端）');
                    assert.strictEqual(await draftTextNow(), textA, '首阶段保存已落库：库里是填写的可辨认正文');
                    assert.strictEqual(submitStubHits, 1, '提交请求被冲突替身命中 1 次，实际 ' + submitStubHits);
                    assert.deepStrictEqual(stageOrder, ['patch-response:200', 'submit-request'], '保存成功响应先到达、提交请求之后才发出（按到达顺序），实际 ' + JSON.stringify(stageOrder));
                });
            } finally {
                await page.unroute(submitUrl);
            }
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.locator('#sbuiView[aria-busy="false"]').waitFor({ timeout: 30000 });
            patchesSeen.length = 0; submitsAfterFirst.length = 0; stageOrder.length = 0;
            let patchStubHits = 0;
            await page.route(patchUrl, (route) => { if (route.request().method() !== 'PATCH') return route.continue(); patchStubHits += 1; return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(conflictBody) }); });
            try {
                await page.evaluate(() => document.getElementById('sbuiNotice').replaceChildren());
                await textBox.fill(textB);
                // FB-2o M1（333）：点击前从提交按钮定位关联表单并装「忙锁曾进入」探针（packages.js:666 置、:688 写回 'false'，覆盖保存 + 提交 + 渲染）；下面等到「本次处理结束」再回读草稿、再断言零提交
                const combinedButton = page.getByRole('button', { name: '保存并发起确认', exact: true });
                const combinedProbe = await armBusyProbe(page, combinedButton, textBox, 'fb2i-combined-first-save-conflict');
                await combinedProbe.click(); // FB-2q M1：同一个按钮句柄；FB-2y M3：同步 click() 并立即读忙锁
                await target('fb2i-combined-first-save-conflict-keeps-text', async () => {
                    await page.locator('#sbuiNotice .sbui-notice.error').getByText('草稿已被他人修改，请刷新后重试', { exact: false }).first().waitFor({ timeout: 8000 });
                    await waitBusyDone(page, combinedProbe, 'fb2i-combined-first-save-conflict'); // 本次处理已结束（旧表单句柄上的忙锁明确写回 'false'，属性被移除不算），之后才回读草稿
                    assert.strictEqual(await page.locator('#sbuiNotice .sbui-notice.error').getByText('本次保存已成功', { exact: false }).count(), 0, '首次保存本身冲突：不得说保存已成功');
                    assert.strictEqual(patchStubHits, 1, '首次保存被冲突替身命中 1 次，实际 ' + patchStubHits);
                    assert.strictEqual(await draftTextNow(), textA, '首次保存冲突：这次填写的正文没有落库（库里仍是上一条用例保存的正文）');
                    // FB-2l M3（330）：零提交断言放在最后一次草稿回读之后——回读期间若迟到地发出了提交请求，这里能看见
                    assert.deepStrictEqual(submitsAfterFirst, [], '首次保存冲突之后不得再发提交请求');
                });
            } finally {
                page.off('request', onFirstStageRequest);
                page.off('response', onFirstStageResponse);
                await page.unroute(patchUrl);
            }
        }],
        // G10（314 H4）：任务「直接标为完成」恒带页面所见的最新复核事件编号（页面看到没有复核记录 = null）。表单打开后办理人提交了一轮 → 请求体带 null、服务端 409、表单关闭、任务仍待复核
        [FB2G_TASK_RESULT, async (page) => {
            const pid = await project('FB2g直接完成绑定复核_' + suffix);
            await addMember(pid, people.member);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const task = (await api(people.pm, 'POST', '/nodes/' + node.id + '/tasks', { title: 'FB2g直接完成任务', assignee_user_id: people.member.id }, 201)).task;
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&work_task=' + task.id);
            const entry = page.getByRole('button', { name: '直接标为完成', exact: true });
            await entry.click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="text"]').fill('FB2g 旧表单里的完成说明');
            await api(people.member, 'POST', '/tasks/' + task.id + '/submit-review', { text: 'FB2g 表单打开后办理人提交了一轮', attachment_ids: [] });
            const { body, response: reply } = await clickWithExchange(page, new RegExp('/tasks/' + task.id + '/result$'), (ms) => dialog.getByRole('button', { name: '直接标为完成', exact: true }).click({ timeout: ms }));
            await target('fb2g-result-bound-review-round', async () => {
                assert.ok(Object.hasOwn(body, 'expected_review_event_id') && body.expected_review_event_id === null, '请求体带页面所见的复核事件编号（当时没有记录 = null），实际 ' + JSON.stringify(body));
                assert.strictEqual(reply.status(), 409, '打开表单之后有人提交了一轮：服务端 409，实际 ' + reply.status());
                const message = (await reply.json()).message;
                await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                await page.locator('#sbuiNotice .sbui-notice.error').getByText(message, { exact: false }).first().waitFor({ timeout: 8000 });
                const after = (await api(people.pm, 'GET', '/tasks/' + task.id)).task;
                assert.strictEqual(after.status, 'pending', '任务没有被标完成');
                assert.strictEqual(after.review.status, 'submitted', '任务仍待复核，那一轮还在');
                await page.getByText('FB2g 表单打开后办理人提交了一轮').first().waitFor({ timeout: 8000 }); // FB-2g 第三节 Y12 ④：重绘之后页面显示办理人刚提交的那一轮
            });
            // FB-2h T3（319 M2）：「提交后被退回」——退回事件编号 ≠ 提交事件编号。复核人退回上面那一轮，再重新打开表单直接标为完成：请求带的是表单打开时页面看到的退回事件编号（不是提交事件编号），服务端 200。
            const submitted = (await api(people.pm, 'GET', '/tasks/' + task.id)).task;
            await api(people.pm, 'POST', '/tasks/' + task.id + '/review', { expected_submission_event_id: submitted.review.latest_submission.event_id, decision: 'reject', text: 'FB2h 退回：请补充后再提交' });
            const rejected = (await api(people.pm, 'GET', '/tasks/' + task.id)).task;
            const rejectEventId = rejected.review.latest_review_event_id;
            assert.ok(rejectEventId > submitted.review.latest_submission.event_id, '前置：退回事件编号晚于提交事件编号');
            await page.reload({ waitUntil: 'domcontentloaded' }); // 同一地址的 goto 只是同文档跳转、不重读，页面会停在退回之前的数据
            await page.locator('#sbuiView[aria-busy="false"]').waitFor({ timeout: 30000 });
            await entry.click();
            await dialog.locator('[name="text"]').fill('FB2h 退回后线下补充核对，直接完成');
            const done = await clickWithExchange(page, new RegExp('/tasks/' + task.id + '/result$'), (ms) => dialog.getByRole('button', { name: '直接标为完成', exact: true }).click({ timeout: ms }));
            await target('fb2h-result-bound-reject-event', async () => {
                assert.strictEqual(done.body.expected_review_event_id, rejectEventId, '请求体带表单打开时页面看到的退回事件编号 ' + rejectEventId + '（不是提交事件编号 ' + submitted.review.latest_submission.event_id + '），实际 ' + JSON.stringify(done.body));
                assert.strictEqual(done.response.status(), 200, '退回后按页面所见的退回事件完成：200，实际 ' + done.response.status());
                assert.strictEqual((await api(people.pm, 'GET', '/tasks/' + task.id)).task.status, 'done', '任务已标完成');
            });
        }],
        // G11（314 H6 / M5）：上线与撤销上线遇 409 都关表单、整页重绘、提示服务端原因；撤销带页面所见的上线事件编号。交接读取与两个写请求用路由替身（真实触发要多个管理员交错，真实后端的 409 由 API 套件覆盖）
        [FB2G_GOLIVE_409, async (page) => {
            const pid = await project('FB2g上线409_' + suffix);
            const batch = (await api(people.pm, 'GET', '/projects/' + pid + '/plan')).batches[0];
            // FB-2h T4（319 M3）：交接读取按「真实批次状态」给两种替身——上线替身只给上线标志（没有最近事件）、撤销替身只给撤销标志（带最近上线事件）；两个写请求的 409 回包同时把读取替身切到「对方已处理」的状态，
            //   这样重绘之后页面上能看到的状态（哪个按钮在、最近事件是什么）与 409 之前不同，用例据此断言「真的按重读结果重绘了」，而不只是弹窗消失 + 提示出现。
            //   提交之前先登记属于本批次的重读响应监听（GET handover），等到那条回包再断言可见状态。
            let mode = 'golive';
            const seenEvent = (id, kind) => ({ id, kind, at: '2026-11-03 10:00:00', reason: null, by: null, by_name: null, attachment_ids: [], attachments: [] });
            await page.route(/\/api\/sysbuild\/batches\/\d+\/handover(\?.*)?$/, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                const response = await route.fetch();
                const json = await response.json();
                if (mode === 'golive') {
                    json.actions = { ...json.actions, golive: true, revoke_golive: false };
                    json.batch = { ...json.batch, last_golive_event: null };
                } else if (mode === 'regolive') {
                    json.actions = { ...json.actions, golive: true, revoke_golive: false };
                    json.batch = { ...json.batch, last_golive_event: seenEvent(424243, 'revoke') };
                } else if (mode === 'golive-undefined') { // FB-2i P3：可上线、但读回包里根本没有 last_golive_event 这个字段
                    json.actions = { ...json.actions, golive: true, revoke_golive: false };
                    json.batch = { ...json.batch };
                    delete json.batch.last_golive_event;
                } else if (mode === 'golive-no-id' || mode === 'golive-bad-id') { // FB-2i P3：事件对象缺 id / id 不是正整数
                    json.actions = { ...json.actions, golive: true, revoke_golive: false };
                    const broken = { ...seenEvent(1, 'revoke') };
                    if (mode === 'golive-no-id') delete broken.id; else broken.id = 'abc';
                    json.batch = { ...json.batch, last_golive_event: broken };
                } else if (mode === 'revoke-no-id') { // FB-2i P3：撤销入口、事件对象缺 id
                    json.actions = { ...json.actions, golive: false, revoke_golive: true };
                    const broken = { ...seenEvent(1, 'golive') };
                    delete broken.id;
                    json.batch = { ...json.batch, last_golive_event: broken };
                } else if (mode === 'incomplete') { // FB-2h H1：已上线（有撤销入口）却没带最近上线事件 = 页面数据不完整
                    json.actions = { ...json.actions, golive: false, revoke_golive: true };
                    json.batch = { ...json.batch, last_golive_event: null };
                } else {
                    json.actions = { ...json.actions, golive: false, revoke_golive: true };
                    json.batch = { ...json.batch, last_golive_event: seenEvent(424242, 'golive') };
                }
                return route.fulfill({ response, json });
            });
            const reasons = { golive: 'FB2g 上线状态已变化（替身）', revoke: 'FB2g 上线记录已变化，请刷新后核对再撤销（替身）' };
            const bodies = { golive: [], revoke: [] };
            await page.route(/\/api\/sysbuild\/batches\/\d+\/golive$/, async (route) => {
                bodies.golive.push(route.request().postDataJSON());
                mode = 'revoke'; // 对方已上线：重读之后应只剩撤销入口
                return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_STATE', message: reasons.golive }) });
            });
            await page.route(/\/api\/sysbuild\/batches\/\d+\/revoke-golive$/, async (route) => {
                bodies.revoke.push(route.request().postDataJSON());
                mode = 'regolive'; // 对方已撤销：重读之后应只剩上线入口，最近事件是撤销
                return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_STATE', message: reasons.revoke }) });
            });
            // 重读没有发生（没有重绘）时等待超时不在这里抛——失败要落在下面各目标标签的断言上（超时返回 null）
            const handoverRead = () => page.waitForResponse((r) => r.request().method() === 'GET' && new RegExp('/batches/' + batch.id + '/handover(\\?.*)?$').test(r.url()), { timeout: 8000 }).catch(() => null);
            await visit(page, '#project=' + pid + '&tab=handover');
            const dialog = page.locator('#sbuiDialog');
            const goliveButton = page.getByRole('button', { name: '确认试运行结束并正式上线', exact: true });
            const revokeButton = page.getByRole('button', { name: '撤销正式上线', exact: true });
            await goliveButton.click();
            await dialog.locator('[name="checked"]').check();
            await Promise.all([handoverRead(), dialog.getByRole('button', { name: '记录正式上线', exact: true }).click()]);
            await target('fb2g-golive-409-closes', async () => {
                await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                await page.locator('#sbuiNotice .sbui-notice.error').getByText(reasons.golive, { exact: false }).first().waitFor({ timeout: 8000 });
                assert.strictEqual(bodies.golive.length, 1, '上线请求发出一次');
                // FB-2h H7：首次上线页面没看到任何事件 = 显式带 null
                assert.ok(Object.hasOwn(bodies.golive[0], 'expected_golive_event_id') && bodies.golive[0].expected_golive_event_id === null, '上线请求带页面所见的上线事件编号（首次没有事件 = null），实际 ' + JSON.stringify(bodies.golive[0]));
                // T4：按重读结果重绘出的可见状态——对方已上线，只剩撤销入口、最近事件显示「正式上线」
                await revokeButton.waitFor({ timeout: 8000 });
                assert.strictEqual(await goliveButton.count(), 0, '重绘之后没有上线入口了');
                await page.getByText('正式上线', { exact: true }).first().waitFor({ timeout: 8000 });
            });
            await revokeButton.click();
            await dialog.locator('[name="reason"]').fill('FB2g 旧页面上的撤销原因');
            await Promise.all([handoverRead(), dialog.getByRole('button', { name: '记录撤销上线', exact: true }).click()]);
            await target('fb2g-revoke-sends-seen-event', async () => {
                assert.strictEqual(bodies.revoke.length, 1, '撤销请求发出一次');
                assert.strictEqual(bodies.revoke[0].expected_golive_event_id, 424242, '撤销请求带页面所见的上线事件编号，实际 ' + JSON.stringify(bodies.revoke[0]));
            });
            await target('fb2g-revoke-409-closes', async () => {
                await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                await page.locator('#sbuiNotice .sbui-notice.error').getByText(reasons.revoke, { exact: false }).first().waitFor({ timeout: 8000 });
                // T4：对方已撤销，重绘之后只剩上线入口，最近事件显示「撤销上线」
                await goliveButton.waitFor({ timeout: 8000 });
                assert.strictEqual(await revokeButton.count(), 0, '重绘之后没有撤销入口了');
                await page.getByText('撤销上线', { exact: true }).first().waitFor({ timeout: 8000 });
            });
            // FB-2h H7：页面看到的最近事件是撤销（编号 424243）时，再次上线请求带的是这个编号
            await goliveButton.click();
            await dialog.locator('[name="checked"]').check();
            await Promise.all([handoverRead(), dialog.getByRole('button', { name: '记录正式上线', exact: true }).click()]);
            await target('fb2h-golive-sends-seen-revoke-event', async () => {
                assert.strictEqual(bodies.golive.length, 2, '第二次上线请求发出');
                assert.strictEqual(bodies.golive[1].expected_golive_event_id, 424243, '再次上线请求带页面所见的最近事件编号（撤销事件），实际 ' + JSON.stringify(bodies.golive[1]));
            });
            // FB-2h H1（318 M1）：撤销入口在、却读不到最近上线事件编号 = 页面数据不完整：不打开表单、不发请求，提示「页面数据不完整，请刷新后再操作」
            mode = 'incomplete';
            await page.reload({ waitUntil: 'domcontentloaded' }); // 同一地址的 goto 只是同文档跳转、不重读；这里要让页面按「不完整」的读接口重新渲染
            await page.locator('#sbuiView[aria-busy="false"]').waitFor({ timeout: 30000 });
            await revokeButton.waitFor({ timeout: 8000 });
            const revokesBefore = bodies.revoke.length;
            await revokeButton.click();
            await target('fb2h-revoke-incomplete-no-request', async () => {
                await page.locator('#sbuiNotice .sbui-notice.error').getByText('页面数据不完整，请刷新后再操作', { exact: false }).first().waitFor({ timeout: 8000 });
                assert.strictEqual(await dialog.locator('[name="reason"]').count(), 0, '没有打开撤销表单');
                assert.strictEqual(bodies.revoke.length, revokesBefore, '没有发出撤销请求');
            });
            // FB-2i P3（322 M3）：上线表单只认显式 null（首次）与正整数；last_golive_event 字段缺失（undefined）、事件对象缺 id（或 id 不是正整数）都是页面数据不完整：
            //   在打开表单、暂存凭据之前提示刷新，不发请求。撤销入口共用同一校验（事件对象缺 id 同样不打开表单）。
            const stageRequests = [];
            page.on('request', (r) => { if (r.method() === 'POST' && /\/attachments\/stage$/.test(r.url())) stageRequests.push(r.url()); });
            //   FB-2j 327 风险段：四种坏数据各用独立的目标标签（各配定向变异），一种校验被放宽时红在对应的那一条，不再共用一个标签
            for (const [label, nextMode, button, tag] of [['事件字段缺失', 'golive-undefined', goliveButton, 'fb2j-golive-event-undefined-no-form'], ['事件对象缺 id', 'golive-no-id', goliveButton, 'fb2j-golive-event-no-id-no-form'], ['事件 id 不是正整数', 'golive-bad-id', goliveButton, 'fb2j-golive-event-bad-id-no-form'], ['撤销入口的事件对象缺 id', 'revoke-no-id', revokeButton, 'fb2j-revoke-event-no-id-no-form']]) {
                mode = nextMode;
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.locator('#sbuiView[aria-busy="false"]').waitFor({ timeout: 30000 });
                await button.waitFor({ timeout: 8000 });
                await page.evaluate(() => document.getElementById('sbuiNotice').replaceChildren());
                const goliveBefore = bodies.golive.length;
                const revokeBefore = bodies.revoke.length;
                const stageBefore = stageRequests.length;
                await button.click();
                await target(tag, async () => {
                    await page.locator('#sbuiNotice .sbui-notice.error').getByText('页面数据不完整，请刷新后再操作', { exact: false }).first().waitFor({ timeout: 8000 });
                    assert.strictEqual(await dialog.locator('[name="checked"], [name="reason"]').count(), 0, label + '：没有打开表单');
                    assert.deepStrictEqual([bodies.golive.length, bodies.revoke.length, stageRequests.length], [goliveBefore, revokeBefore, stageBefore], label + '：没有发出上线 / 撤销 / 暂存请求');
                });
            }
        }],
        // G12（314 M1）：办理人「提交完成待复核」首次也带 expected_review_event_id（当时没有记录 = null）。表单打开后另一个会话提交了第一轮 → 409、表单关闭并提示（此前回 400、表单留着出不去）
        [FB2G_SUBMIT_REVIEW_NULL, async (page) => {
            const pid = await project('FB2g首次提交复核_' + suffix);
            await addMember(pid, people.member);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const task = (await api(people.pm, 'POST', '/nodes/' + node.id + '/tasks', { title: 'FB2g首次提交复核任务', assignee_user_id: people.member.id }, 201)).task;
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&work_task=' + task.id);
            await page.getByRole('button', { name: '提交完成待复核', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="text"]').fill('FB2g 旧表单里的完成情况说明，已部署测试环境。');
            await api(people.member, 'POST', '/tasks/' + task.id + '/submit-review', { text: 'FB2g 另一个会话先提交了第一轮', attachment_ids: [] });
            const { body, response: reply } = await clickWithExchange(page, new RegExp('/tasks/' + task.id + '/submit-review$'), (ms) => dialog.getByRole('button', { name: '提交待复核', exact: true }).click({ timeout: ms }));
            await target('fb2g-submit-review-null-bound', async () => {
                assert.ok(Object.hasOwn(body, 'expected_review_event_id') && body.expected_review_event_id === null, '首次提交也带复核事件编号 null，实际 ' + JSON.stringify(body));
                assert.strictEqual(reply.status(), 409, '另一个会话先提交了第一轮：409（不是 400），实际 ' + reply.status());
                const message = (await reply.json()).message;
                await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                await page.locator('#sbuiNotice .sbui-notice.error').getByText(message, { exact: false }).first().waitFor({ timeout: 8000 });
                // FB-2g 第三节 Y12 ③ ④：库里只有另一个会话提交的那一轮（旧表单的没有写入）；重绘之后页面显示那一轮的说明
                const submissions = await sql(env.dbPath, "SELECT COUNT(*) AS n FROM sysbuild_events WHERE object_type = 'work_task' AND object_id = ? AND event_type = 'work_task_review_submitted'", [task.id]);
                assert.strictEqual(submissions[0].n, 1, '只有另一个会话提交的那一轮，旧表单的没有写入');
                await page.getByText('FB2g 另一个会话先提交了第一轮').first().waitFor({ timeout: 8000 });
            });
        }],
        // G14（314 M3）：写后重绘三种收场。①调用方上下文已失效就不重绘；②重读回 404 → 收场在「当前操作不可用」面板，写入结果追加成一行；③重读 500 → 读取失败原因与写入结果同时显示（成功 / 错误两种语气都补「页面刷新失败」）
        [FB2G_REDRAW, async (page) => {
            const makeProject = async (label) => {
                const pid = await project(label + suffix);
                const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
                const overall = plan.nodes.find((n) => n.template_key === 'p_overall');
                const att = await stageAttachment(pid, 'fb2g-redraw.txt', 'FB2g 原始需求附件');
                await api(people.pm, 'POST', '/nodes/' + overall.id + '/materials/raw-requirements/versions', { body: 'FB2g 原始诉求', attachment_ids: [att] }, 201);
                await visit(page, '#project=' + pid + '&tab=plan&node=' + overall.id + '&card=requirements-document');
                const ack = page.locator('.sbui-drawer').getByRole('button', { name: '✓ 已阅并接手整理', exact: true });
                await ack.waitFor();
                return { pid, ack, detailUrl: new RegExp('/api/sysbuild/projects/' + pid + '(\\?.*)?$') };
            };
            const RESULT = '已确认收悉原始需求，请继续整理并上传完整需求文档。';
            // ② 404
            const a = await makeProject('FB2g重绘404_');
            await page.route(a.detailUrl, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_NOT_FOUND', message: 'FB2g 模拟项目不可见' }) });
            });
            await a.ack.click();
            await target('fb2g-redraw-unavailable-keeps-result', async () => {
                const panel = page.locator('#sbuiView section.sbui-panel').filter({ has: page.getByRole('heading', { name: '当前操作不可用', exact: true }) });
                await panel.waitFor({ timeout: 8000 });
                const text = await panel.innerText();
                assert.ok(text.includes('FB2g 模拟项目不可见'), '面板里有读取失败的原因：' + text);
                assert.ok(text.includes('刚才的操作已完成：' + RESULT), '面板里追加了写入已完成的一行（成功语气带前缀）：' + text);
            });
            await page.unroute(a.detailUrl);
            // FB-2h T11：同一个「当前操作不可用」面板分支再用 403（重读时已无权查看）覆盖一次
            const a3 = await makeProject('FB2g重绘403_');
            await page.route(a3.detailUrl, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_FORBIDDEN', message: 'FB2h 模拟无权查看项目' }) });
            });
            await a3.ack.click();
            await target('fb2h-redraw-unavailable-403', async () => {
                const panel = page.locator('#sbuiView section.sbui-panel').filter({ has: page.getByRole('heading', { name: '当前操作不可用', exact: true }) });
                await panel.waitFor({ timeout: 8000 });
                const text = await panel.innerText();
                assert.ok(text.includes('FB2h 模拟无权查看项目'), '403：面板里有读取失败的原因：' + text);
                assert.ok(text.includes('刚才的操作已完成：' + RESULT), '403：面板里同样追加了写入已完成的一行：' + text);
            });
            await page.unroute(a3.detailUrl);
            // ③ 500（成功语气）
            const b = await makeProject('FB2g重绘500_');
            await page.route(b.detailUrl, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_INTERNAL', message: 'FB2g 模拟读取失败' }) });
            });
            await b.ack.click();
            await target('fb2g-redraw-read-error-with-result', async () => {
                const notice = page.locator('#sbuiNotice .sbui-notice').filter({ hasText: RESULT }).first();
                await notice.waitFor({ timeout: 8000 });
                const text = await notice.innerText();
                assert.ok(text.includes('页面刷新失败，请手动刷新'), '成功提示补「页面刷新失败」：' + text);
                assert.ok(text.includes('FB2g 模拟读取失败'), '读取失败的原因与写入结果同时显示：' + text);
            });
            await page.unroute(b.detailUrl);
            // ③ 409 之后 500（错误语气）
            const c = await makeProject('FB2g重绘409后500_');
            await page.route('**/raw-requirements/ack', async (route) => route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_STATE', message: 'FB2g 原始需求已变化，请核对最新版本' }) }));
            await page.route(c.detailUrl, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_INTERNAL', message: 'FB2g 模拟读取失败' }) });
            });
            await c.ack.click();
            await target('fb2g-redraw-409-read-error', async () => {
                const notice = page.locator('#sbuiNotice .sbui-notice.error').filter({ hasText: 'FB2g 原始需求已变化，请核对最新版本' }).first();
                await notice.waitFor({ timeout: 8000 });
                const text = await notice.innerText();
                assert.ok(text.includes('页面刷新失败，请手动刷新') && text.includes('FB2g 模拟读取失败'), '409 之后重读失败：错误语气同样同时显示写入原因与读取失败：' + text);
            });
            await page.unroute(c.detailUrl);
            await page.unroute('**/raw-requirements/ack');
            // ① 调用方上下文已失效：renderThenNotice 先核上下文、不重绘也不提示。
            //   界面路径上 A.request 返回后会先抛过期、根本走不到 renderThenNotice，所以这里在页面里直接用过期的上下文调 renderThenNotice（window.SysBuildUI 暴露了 state 与 renderThenNotice；上下文字段 session / view / token / userId 与 valid() 一致）。
            //   变异下 render() 在 evaluate 返回前就已发出项目详情 GET，结果是确定的，不需要固定等待。
            const d = await makeProject('FB2g重绘上下文先核_');
            let detailGets = 0;
            page.on('request', (r) => { if (r.method() === 'GET' && d.detailUrl.test(r.url())) detailGets += 1; });
            const stale = await page.evaluate(() => { const S = window.SysBuildUI.state; return { session: S.session, view: S.view - 1, token: S.token, userId: S.userId }; });
            const getsBefore = detailGets;
            await page.evaluate((c) => window.SysBuildUI.renderThenNotice(c, 'FB2g 不应出现的提示'), stale);
            await target('fb2g-redraw-ctx-first', async () => {
                assert.strictEqual(detailGets, getsBefore, '调用方上下文已失效：不得重绘（重读项目详情 ' + (detailGets - getsBefore) + ' 次）');
                assert.strictEqual(await page.locator('#sbuiNotice').getByText('FB2g 不应出现的提示').count(), 0, '调用方上下文已失效：不得出现提示');
            });
            // FB-2h H5（318 L1）：函数型提示只在「这一次重绘仍拥有视图」之后才求值。挂住这次重绘的详情读取 → 页面里再起一次同地址重绘（取代第一次）→ 放行 → 旧调用收场时函数没被调用、也没有提示。
            const e = await makeProject('FB2h函数型提示_');
            let hold;
            const holdGate = new Promise((resolve) => { hold = resolve; });
            let held;
            const heldArrived = new Promise((resolve) => { held = resolve; });
            let getsSeen = 0;
            await page.route(e.detailUrl, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                getsSeen += 1;
                if (getsSeen === 1) { held(); await holdGate; }
                return route.continue();
            });
            try {
                await page.evaluate(() => {
                    const A = window.SysBuildUI;
                    // FB-2i B8（323）：页内不丢弃 Promise——成功分支与失败分支各记各的结果（ok / error），最后一步只置完成标记；失败不会变成页面里未处理的拒绝，断言处区分「正常收场」与「抛错收场」
                    window.__fb2hFn = { calls: 0, done: false, ok: false, error: null };
                    A.renderThenNotice(A.context(), () => { window.__fb2hFn.calls += 1; return 'FB2h 函数型提示正文'; }, false)
                        .then(() => { window.__fb2hFn.ok = true; }, (err) => { window.__fb2hFn.error = String((err && err.message) || err); })
                        .then(() => { window.__fb2hFn.done = true; });
                });
                await withTimeout(heldArrived, 8000, '第一次重绘的详情读取（GET）');
                const secondRender = await withTimeout(page.evaluate(async () => { const r = await window.SysBuildUI.render(); return { mounted: r.mounted, failed: r.failed }; }), 8000, '第二次同地址重绘（render）');
                assert.deepStrictEqual(secondRender, { mounted: true, failed: false }, '前置：第二次同地址重绘已挂上新内容');
                hold();
                await page.waitForFunction(() => window.__fb2hFn.done === true, null, { timeout: 8000 });
                await target('fb2h-notice-fn-not-evaluated-when-superseded', async () => {
                    assert.deepStrictEqual(await page.evaluate(() => ({ ok: window.__fb2hFn.ok, error: window.__fb2hFn.error })), { ok: true, error: null }, '被取代的旧调用正常收场（没有抛错）');
                    assert.strictEqual(await page.evaluate(() => window.__fb2hFn.calls), 0, '这次重绘已被第二次重绘取代：函数型提示不得被调用');
                    assert.strictEqual(await page.locator('#sbuiNotice').getByText('FB2h 函数型提示正文').count(), 0, '这次重绘已被取代：提示不得打出');
                });
            } finally {
                hold();
                await page.unroute(e.detailUrl);
            }
        }],
        // FB-2g 第三节 X1（314 M3 ②）：写成功后的重绘还在等项目详情读取时，同一地址又起了一次重绘并已挂上新内容——第二次重绘一开始 clearView() 已中止旧读取，旧重绘回来时它的上下文已失效，
        //   写入结果的提示属于上一轮视图，不得打出（只核调用方上下文与账号 / 地址的守卫挡不住这一种：账号、地址都没变，变的只是视图令牌）。
        //   挂住写成功后的第一次详情读取 → 页面里直接调 SysBuildUI.render() 起第二次同地址重绘并等它挂载 → 放行旧读取 → 等旧的 renderThenNotice 收场（包一层记次）→ 断言没有旧提示。
        [FB2G_SUPERSEDED, async (page) => {
            const pid = await project('FB2g重绘被取代_' + suffix);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const overall = plan.nodes.find((n) => n.template_key === 'p_overall');
            const att = await stageAttachment(pid, 'fb2g-superseded.txt', 'FB2g 原始需求附件');
            await api(people.pm, 'POST', '/nodes/' + overall.id + '/materials/raw-requirements/versions', { body: 'FB2g 原始诉求', attachment_ids: [att] }, 201);
            await visit(page, '#project=' + pid + '&tab=plan&node=' + overall.id + '&card=requirements-document');
            const ack = page.locator('.sbui-drawer').getByRole('button', { name: '✓ 已阅并接手整理', exact: true });
            await ack.waitFor();
            const RESULT = '已确认收悉原始需求，请继续整理并上传完整需求文档。';
            const detailUrl = new RegExp('/api/sysbuild/projects/' + pid + '(\\?.*)?$');
            let gets = 0;
            let release;
            const gate = new Promise((resolve) => { release = resolve; });
            let reached;
            const arrived = new Promise((resolve) => { reached = resolve; });
            await page.route(detailUrl, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                gets += 1;
                if (gets === 1) { reached(); await gate; } // 只挂住写成功之后的第一次详情读取；第二次重绘的读取直接放行
                return route.continue();
            });
            try {
                await page.evaluate(() => {
                    const A = window.SysBuildUI;
                    const original = A.renderThenNotice;
                    window.__fb2gThenDone = 0;
                    A.renderThenNotice = async (...args) => { try { return await original.apply(A, args); } finally { window.__fb2gThenDone += 1; } };
                });
                await ack.click();
                // FB-2h T17（320 M3）：等待一律经 withTimeout（定时器在请求先到时清除，不留悬空计时器）；第二次 render() 与两帧等待也带上限，挂住时报明确的超时而不是拖住整套检查
                await withTimeout(arrived, 8000, '写成功之后的详情读取（GET）');
                const second = await withTimeout(page.evaluate(async () => { const r = await window.SysBuildUI.render(); return { mounted: r.mounted, failed: r.failed }; }), 8000, '第二次同地址重绘（render）');
                assert.deepStrictEqual(second, { mounted: true, failed: false }, '前置：第二次同地址重绘已挂上新内容');
                release();
                await page.waitForFunction(() => window.__fb2gThenDone === 1, null, { timeout: 8000 });
                await withTimeout(page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))), 8000, '两帧等待');
                await target('fb2g-redraw-superseded', async () => {
                    assert.strictEqual(await page.locator('#sbuiNotice').getByText(RESULT).count(), 0, '旧重绘的上下文已被第二次重绘取代：旧写入的提示不得打出');
                });
            } finally {
                release();
                await page.unroute(detailUrl);
            }
        }],
        // G15（314 M4）：「选入最新立项依据」的保存请求占同一把忙锁（保存与「保存并发起确认」不可点）；「保存并发起确认」运行期间锁输入、结束（含失败）恢复
        [FB2G_LOCK, async (page) => {
            const pid = await project('FB2g忙锁与输入_' + suffix);
            await assignParty(pid, 'demand', 'FB2g忙锁需求部门', people.owner, people.delegate);
            const pkg = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'initiation' }, 201)).package.id;
            const vid = (await api(people.pm, 'POST', '/packages/' + pkg + '/versions', {}, 201)).version.id;
            await addBasis(pid);
            // 草稿先存一份自己的正文（同 FB2E_SELECT_LATEST）：经接口建的草稿快照是 '{}'，而编辑器会预填项目目标，两者不一致时「选入最新立项依据」只勾选、不发保存请求
            const initial = await api(people.pm, 'GET', '/package-versions/' + vid);
            await api(people.pm, 'PATCH', '/package-versions/' + vid, { snapshot_json: { ...initial.snapshot_json, text: 'FB2g 忙锁草稿原正文' }, expected_revision: initial.version.revision });
            let mode = 'hold-ok';
            let release;
            let gate = new Promise((resolve) => { release = resolve; });
            let reached;
            let arrived = new Promise((resolve) => { reached = resolve; });
            // 带超时等待：保存请求没发出时 8 秒报错，不让整套浏览器套件挂住
            const patchSent = () => withTimeout(arrived, 8000, '保存请求（PATCH）'); // FB-2h T17：同一个带清除定时器的等待
            await page.route(/\/api\/sysbuild\/package-versions\/\d+$/, async (route) => {
                if (route.request().method() !== 'PATCH') return route.continue();
                if (mode === 'pass') return route.continue(); // FB-2h T6：保存直接放行（只挂住后面的发起请求）
                reached();
                await gate;
                if (mode === 'hold-fail') return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_INTERNAL', message: 'FB2g 模拟保存失败' }) });
                return route.continue();
            });
            try {
            await visit(page, '#project=' + pid + '&tab=packages&version=' + vid);
            const selectLatest = page.getByRole('button', { name: '选入最新立项依据', exact: true });
            const saveDraft = page.getByRole('button', { name: '保存本版草稿', exact: true });
            const combo = page.getByRole('button', { name: '保存并发起确认', exact: true });
            const formBoxes = () => page.locator('form').filter({ has: page.getByLabel(/^本版确认正文/) }).locator('input[type="checkbox"]');
            await selectLatest.waitFor();
            await combo.waitFor();
            await selectLatest.click();
            await patchSent();
            await target('fb2g-select-latest-busy', async () => {
                assert.strictEqual(await saveDraft.isDisabled(), true, '「选入」保存在途：普通保存不可点');
                assert.strictEqual(await combo.isDisabled(), true, '「选入」保存在途：保存并发起不可点');
                assert.ok(await page.locator('form[data-submitting="true"]').count() > 0, '「选入」保存在途：表单带忙标记');
            });
            // FB-2h H3（318 M3）：「选入」保存在途期间正文输入框与材料勾选框同样锁定（期间输入的内容不会进这次保存，也不该被悄悄丢掉）；放行之后恢复
            await target('fb2h-select-latest-inputs-locked', async () => {
                assert.strictEqual(await page.getByLabel(/^本版确认正文/).isDisabled(), true, '「选入」保存在途：正文输入框不可编辑');
                const boxes = await formBoxes().evaluateAll((list) => list.map((x) => x.disabled));
                assert.ok(boxes.length >= 1 && boxes.every((d) => d === true), '「选入」保存在途：材料勾选框不可点：' + JSON.stringify(boxes));
            });
            release();
            await page.locator('form[data-submitting="true"]').waitFor({ state: 'detached', timeout: 8000 });
            await selectLatest.waitFor({ state: 'detached', timeout: 8000 });
            await target('fb2h-select-latest-inputs-restored', async () => {
                assert.strictEqual(await page.getByLabel(/^本版确认正文/).isDisabled(), false, '「选入」保存结束：正文输入框恢复可编辑');
                const boxes = await formBoxes().evaluateAll((list) => list.map((x) => x.disabled));
                assert.ok(boxes.every((d) => d === false), '「选入」保存结束：材料勾选框恢复：' + JSON.stringify(boxes));
            });
            // 组合发起：挂住保存请求，期间输入框不可编辑；放行成失败后恢复
            mode = 'hold-fail';
            gate = new Promise((resolve) => { release = resolve; });
            arrived = new Promise((resolve) => { reached = resolve; });
            const textBox = page.getByLabel(/^本版确认正文/);
            await textBox.fill('FB2g 组合发起期间输入框锁定');
            await combo.click();
            await patchSent();
            await target('fb2g-combo-inputs-locked', async () => {
                assert.strictEqual(await textBox.isDisabled(), true, '组合发起运行期间正文输入框不可编辑');
                const boxes = await formBoxes().evaluateAll((list) => list.map((x) => x.disabled));
                assert.ok(boxes.length >= 1 && boxes.every((d) => d === true), '组合发起运行期间材料勾选框不可点：' + JSON.stringify(boxes));
            });
            release();
            await target('fb2g-combo-inputs-restored', async () => {
                await page.locator('#sbuiNotice .sbui-notice.error').getByText('FB2g 模拟保存失败', { exact: false }).first().waitFor({ timeout: 8000 });
                assert.strictEqual(await textBox.isDisabled(), false, '失败结束后正文输入框恢复可编辑');
                const boxes = await formBoxes().evaluateAll((list) => list.map((x) => x.disabled));
                assert.ok(boxes.every((d) => d === false), '失败结束后材料勾选框恢复：' + JSON.stringify(boxes));
            });
            // FB-2h T6（319 M5）：保存成功、发起请求挂住——在途期间正文、勾选框、按钮仍锁定；放行后恢复，或离开编辑页
            mode = 'pass';
            let releaseSubmit;
            const submitGate = new Promise((resolve) => { releaseSubmit = resolve; });
            let submitReached;
            const submitArrived = new Promise((resolve) => { submitReached = resolve; });
            await page.route(new RegExp('/api/sysbuild/package-versions/' + vid + '/submit$'), async (route) => {
                submitReached();
                await submitGate;
                return route.continue();
            });
            try {
                await textBox.fill('FB2h 保存成功后发起在途期间输入框仍锁定');
                await combo.click();
                await withTimeout(submitArrived, 8000, '发起请求（POST submit）');
                await target('fb2h-combo-inputs-locked-during-submit', async () => {
                    assert.strictEqual(await textBox.isDisabled(), true, '保存已成功、发起请求在途：正文输入框仍不可编辑');
                    const boxes = await formBoxes().evaluateAll((list) => list.map((x) => x.disabled));
                    assert.ok(boxes.length >= 1 && boxes.every((d) => d === true), '保存已成功、发起请求在途：材料勾选框仍不可点：' + JSON.stringify(boxes));
                    assert.strictEqual(await saveDraft.isDisabled(), true, '发起请求在途：普通保存不可点');
                    assert.strictEqual(await combo.isDisabled(), true, '发起请求在途：保存并发起不可点');
                });
                releaseSubmit();
                await target('fb2h-combo-inputs-after-submit', async () => {
                    // 放行之后：发起成功则离开编辑页（正文输入框消失），失败则恢复可编辑——两者必居其一，不能停在锁定态
                    let settled = false;
                    for (let i = 0; i < 80 && !settled; i += 1) {
                        settled = (await textBox.count()) === 0 || (await textBox.isDisabled()) === false;
                        if (!settled) await page.waitForTimeout(100);
                    }
                    assert.ok(settled, '放行发起请求之后：离开编辑页或恢复可编辑，不能停在锁定态');
                });
            } finally {
                releaseSubmit();
                await page.unroute(new RegExp('/api/sysbuild/package-versions/' + vid + '/submit$'));
            }
            } finally {
                release(); // 无论断言是否通过都放行挂起的保存请求，不留悬挂的路由处理
                await page.unroute(/\/api\/sysbuild\/package-versions\/\d+$/);
            }
        }],
        // G16（314 M5 · 上传前比修订）：验收弹窗绑定了打开时所见的草稿；另一个请求保存了草稿（编号不变、修订变）→ 点发起：不暂存附件、不建材料版本，提示草稿已被他人修改
        [FB2G_STALE_UPLOAD, async (page) => {
            const fx = await acceptFixture('FB2g上传前修订', { draft: true });
            let stages = 0;
            let materialPosts = 0;
            page.on('request', (r) => {
                if (r.method() !== 'POST') return;
                if (r.url().endsWith('/attachments/stage')) stages += 1;
                if (r.url().endsWith('/nodes/' + fx.node.id + '/materials/acceptance-record/versions')) materialPosts += 1;
            });
            const dialog = await openAcceptDialog(page, fx);
            await dialog.locator('[name="text"]').fill('FB2g 打开弹窗后写的验收结论');
            await dialog.locator('[name="files"]').setInputFiles({ name: 'fb2g-上传前.txt', mimeType: 'text/plain', buffer: Buffer.from('FB2g 上传前修订已变') });
            const current = await api(people.pm, 'GET', '/package-versions/' + fx.draft.vid);
            await api(people.pm, 'PATCH', '/package-versions/' + fx.draft.vid, { snapshot_json: { ...current.snapshot_json, text: 'FB2g 另一个请求保存的草稿正文' }, expected_revision: current.version.revision });
            await dialog.getByRole('button', { name: '保存并发起验收确认', exact: true }).click();
            await target('fb2g-assert-identity-revision', async () => {
                await page.locator('#sbuiNotice .sbui-notice.error').getByText('草稿已被他人修改，请刷新后重试', { exact: true }).waitFor({ timeout: 8000 });
                assert.strictEqual(stages, 0, '草稿修订已变：不得暂存附件，实际暂存 ' + stages + ' 次');
                assert.strictEqual(materialPosts, 0, '草稿修订已变：不得新建材料版本，实际 ' + materialPosts + ' 次');
            });
        }],
        // G16（314 M5 · 登记作废）：作废一条已被作废的登记 → 409：表单关闭、整页重绘、提示服务端原因
        [FB2G_ENTRY_409, async (page) => {
            const pid = await project('FB2g登记作废409_' + suffix);
            const entry = (await api(people.pm, 'POST', '/projects/' + pid + '/entries', { type: 'issue', title: 'FB2g 待作废登记', body: '用于核对作废遇 409', source_party_id: null, no_written_evidence: true, no_evidence_reason: '现场沟通尚无书面原件' }, 201)).entry;
            await visit(page, '#project=' + pid + '&tab=entries&entry=' + entry.id);
            const opener = page.getByRole('button', { name: '作废登记', exact: true });
            await opener.click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="reason"]').fill('FB2g 旧表单里的作废原因');
            await api(people.pm, 'POST', '/entries/' + entry.id + '/actions', { action: 'void', reason: 'FB2g 抢先作废' }, 201);
            // FB-2h T4：点之前先登记属于本项目的重读响应监听（409 之后整页重绘会重读项目详情），等到那条回包再断言可见状态；写请求的请求 / 回包 / 点击同一个 Promise.all（T9）
            //   FB-2h M2（预筛）：重读等待超时不在回调里抛（没有重绘时也要让失败落在下面的目标标签上）——reread 超时返回 null，「等到重读」的断言放进目标标签。
            let rereadSeen = null;
            const exchange = await clickWithExchange(page, new RegExp('/entries/' + entry.id + '/actions$'), async (ms) => {
                const reread = page.waitForResponse((r) => r.request().method() === 'GET' && new RegExp('/api/sysbuild/projects/' + pid + '(\\?.*)?$').test(r.url()), { timeout: 8000 }).catch(() => null);
                await dialog.getByRole('button', { name: '作废登记', exact: true }).click({ timeout: ms });
                rereadSeen = await reread;
            });
            const reply = exchange.response;
            await target('fb2g-entry-act-409-closes', async () => {
                assert.ok(rereadSeen, '409 之后整页重绘：8 秒内读到了项目详情的重读回包');
                assert.strictEqual(reply.status(), 409, '登记已被作废：服务端 409，实际 ' + reply.status());
                const message = (await reply.json()).message;
                await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                await page.locator('#sbuiNotice .sbui-notice.error').getByText(message, { exact: false }).first().waitFor({ timeout: 8000 });
                // FB-2g 第三节 Y12 ③ ④：库里这条登记只有抢先的那一次作废（旧表单的没有再写一条）；重绘之后页面上「作废登记」入口随状态消失
                const voids = await sql(env.dbPath, "SELECT text FROM sysbuild_entry_actions WHERE entry_id = ? AND action = 'void'", [entry.id]);
                assert.deepStrictEqual(voids.map((r) => r.text), ['FB2g 抢先作废'], '只有抢先的那一次作废记录，旧表单里的作废原因没有写入，实际 ' + JSON.stringify(voids));
                await opener.waitFor({ state: 'detached', timeout: 8000 });
                await page.getByText('已作废', { exact: true }).first().waitFor({ timeout: 8000 }); // T4：重绘之后页面显示这条登记已作废（按重读结果重绘）
            });
        }],
        // G17（314 M5 · 另有材料）：弹窗绑定的草稿里除本弹窗处理的那类材料外另有材料引用时，加一行「草稿里另有 N 项已选材料会一并送审」与「查看草稿」链接；没有时不出现
        [FB2G_OTHER_MATERIALS, async (page) => {
            const withOther = await acceptFixture('FB2g另有材料', { draft: true, other: true, active: true });
            const dialog = await openAcceptDialog(page, withOther);
            await target('fb2g-other-materials-line', async () => {
                const line = dialog.locator('.sbui-draft-other-materials');
                await line.waitFor({ timeout: 8000 });
                assert.ok((await line.innerText()).includes('草稿里另有 1 项已选材料会一并送审'), '提示行写明条数：' + await line.innerText());
                const href = await line.getByRole('link', { name: '查看草稿', exact: true }).getAttribute('href');
                assert.ok(href.includes('tab=packages') && href.includes('version=' + withOther.draft.vid), '「查看草稿」指向该草稿的版本页：' + href);
            });
            // FB-2h T8（319 M7）：弹窗保存并发起之后读草稿，原来引用的那项别的材料（立项依据版本）编号仍在（保存没有把它丢掉）
            await dialog.locator('[name="text"]').fill('FB2h 另有材料的草稿保存并发起后材料仍在');
            await dialog.locator('[name="files"]').setInputFiles({ name: 'fb2h-另有材料.txt', mimeType: 'text/plain', buffer: Buffer.from('FB2h 另有材料验收记录') });
            // FB-2i B6（323）：抓取本次运行里弹窗新建的验收记录材料版本编号（材料版本创建回包），草稿快照必须同时含它与原来那项材料；发起是否成功取自抓到的 submit 回包（不是靠后面读出的草稿推断）
            const createdMaterial = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/nodes/' + withOther.node.id + '/materials/acceptance-record/versions'), { timeout: 15000 });
            createdMaterial.catch(() => {}); // 没走到 await 就超时也不留未处理的拒绝；await 处仍等原 Promise
            const submitExchange = await clickWithExchange(page, new RegExp('/package-versions/' + withOther.draft.vid + '/submit$'), (ms) => dialog.getByRole('button', { name: '保存并发起验收确认', exact: true }).click({ timeout: ms }));
            await target('fb2h-other-materials-kept-after-save', async () => {
                assert.strictEqual(submitExchange.response.status(), 200, '保存并发起成功（取自抓到的发起回包），实际 ' + submitExchange.response.status());
                const createdBody = await (await createdMaterial).json();
                const newVersionId = Number(createdBody.version && createdBody.version.id);
                assert.ok(Number.isInteger(newVersionId) && newVersionId > 0, '抓到本次弹窗新建的验收记录材料版本编号：' + JSON.stringify(createdBody));
                assert.notStrictEqual(newVersionId, Number(withOther.other.id), '前置：新建的验收记录材料版本不是原来那项材料');
                const saved = await api(people.pm, 'GET', '/package-versions/' + withOther.draft.vid);
                const ids = (saved.snapshot_json.material_version_ids || []).map(Number);
                assert.ok(ids.includes(Number(withOther.other.id)), '保存并发起之后草稿里仍引用原来的那项材料 ' + withOther.other.id + '：' + JSON.stringify(ids));
                assert.ok(ids.includes(newVersionId), '同时带上了本次弹窗新建的验收记录材料版本 ' + newVersionId + '：' + JSON.stringify(ids));
            });
            const without = await acceptFixture('FB2g没有另有材料', { draft: true });
            const dialog2 = await openAcceptDialog(page, without);
            await dialog2.getByRole('button', { name: '保存并发起验收确认', exact: true }).waitFor();
            await target('fb2g-other-materials-absent', async () => {
                assert.strictEqual(await dialog2.locator('.sbui-draft-other-materials').count(), 0, '草稿里没有别的材料：不显示提示行');
            });
        }],
        // ═══════════════════════ FB-2h（317 / 318 / 319 号）═══════════════════════
        // H8（318 M6）：更换 PM 绑定打开表单时所见的现任 PM。平台管理员打开「更换 PM」表单之后，另一次更换已把现任 PM 换成别人 →
        //   提交：请求体带打开表单时所见的现任 PM（不是点击时现读的），服务端 409「项目 PM 已变更」，表单关闭、整页重绘（页面显示新的现任 PM）、提示服务端原因；库里 PM 仍是抢先更换后的那一位。
        [FB2H_PM, async (page) => {
            const pid = await project('FB2h更换PM_' + suffix);
            const pmOf = async () => (await api(people.admin, 'GET', '/projects/' + pid)).project.pm_user_id;
            assert.strictEqual(await pmOf(), people.pm.id, '前置：现任 PM 是项目创建时的 PM');
            await visit(page, '#project=' + pid);
            await page.locator('.sbui-project-more summary').click(); // 「更换 PM」在项目页头的「更多」折叠菜单里
            await page.getByRole('button', { name: '更换 PM', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="pm_user_id"]').selectOption(String(people.member.id));
            await dialog.locator('[name="reason"]').fill('FB2h 旧表单里的更换原因');
            // 表单打开之后，另一次更换已把现任 PM 换成 delegate
            await api(people.admin, 'POST', '/projects/' + pid + '/pm', { pm_user_id: people.delegate.id, reason: 'FB2h 抢先更换' }, 200);
            const eventsBefore = (await sql(env.dbPath, "SELECT COUNT(*) AS n FROM sysbuild_events WHERE project_id = ? AND event_type = 'project_pm_changed'", [pid]))[0].n;
            const change = await clickWithExchange(page, new RegExp('/projects/' + pid + '/pm$'), (ms) => dialog.getByRole('button', { name: '保存', exact: true }).click({ timeout: ms }));
            await target('fb2h-pm-sends-seen-pm', async () => {
                assert.strictEqual(change.body.expected_pm_user_id, people.pm.id, '请求体带打开表单时所见的现任 PM ' + people.pm.id + '（不是点击时现读的 ' + people.delegate.id + '），实际 ' + JSON.stringify(change.body));
            });
            await target('fb2h-pm-409-closes-and-redraws', async () => {
                assert.strictEqual(change.response.status(), 409, '现任 PM 已被换掉：服务端 409，实际 ' + change.response.status());
                const message = (await change.response.json()).message;
                assert.ok(message.startsWith('项目 PM 已变更'), '原因是「项目 PM 已变更」：' + message);
                await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                await page.locator('#sbuiNotice .sbui-notice.error').getByText(message, { exact: false }).first().waitFor({ timeout: 8000 });
                assert.strictEqual(await pmOf(), people.delegate.id, '被拒之后 PM 仍是抢先更换的那一位');
                assert.strictEqual((await sql(env.dbPath, "SELECT COUNT(*) AS n FROM sysbuild_events WHERE project_id = ? AND event_type = 'project_pm_changed'", [pid]))[0].n, eventsBefore, '被拒的请求没有写事件');
                await page.getByText(people.delegate.display_name, { exact: false }).first().waitFor({ timeout: 8000 }); // 重绘之后页面显示新的现任 PM
            });
        }, 'admin'],
        // H7（318 M5 · 阶段收口）：完成阶段绑定打开表单时所见的最近一次收口 / 重开事件。读接口用路由替身给（真实触发要先把阶段做到可收口，真实后端的 409 与编号语义由 API 套件 T_H7_CLOSE 覆盖）；
        //   替身的收口写请求回 409 SYSBUILD_STATE。①首次没有事件：请求带 null；②页面看到最近事件 77：请求带 77、409 之后整页重绘（替身切到「已收口」，完成入口消失）；③读不到该字段：不打开表单、不发请求。
        [FB2H_NODE_CLOSE, async (page) => {
            const pid = await project('FB2h阶段收口绑定_' + suffix);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            let mode = 'first';
            await page.route(new RegExp('/api/sysbuild/projects/' + pid + '/plan(\\?.*)?$'), async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                const response = await route.fetch();
                const json = await response.json();
                json.nodes = json.nodes.map((n) => {
                    if (n.id !== node.id) return n;
                    if (mode === 'closed') return { ...n, actions: { ...n.actions, close: false } };
                    const base = { ...n, actions: { ...n.actions, close: true }, close_blockers: [] };
                    if (mode === 'incomplete') { delete base.last_close_event_id; return base; }
                    return { ...base, last_close_event_id: mode === 'first' ? null : 77 };
                });
                return route.fulfill({ response, json });
            });
            const closeBodies = [];
            await page.route(new RegExp('/api/sysbuild/nodes/' + node.id + '/close$'), async (route) => {
                closeBodies.push(route.request().postDataJSON());
                if (closeBodies.length === 1) mode = 'seen77'; // 第一次被拒之后，页面重读到的最近事件是 77
                else mode = 'closed';
                return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_STATE', message: 'FB2h 阶段的收口 / 重开记录已变化（替身）' }) });
            });
            const dialog = page.locator('#sbuiDialog');
            const closeButton = page.getByRole('button', { name: '完成阶段', exact: true });
            try {
                await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id);
                await closeButton.click();
                await dialog.locator('[name="checked"]').check();
                await dialog.getByRole('button', { name: '确认完成', exact: true }).click();
                await target('fb2h-close-sends-null-event', async () => {
                    await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                    assert.ok(closeBodies.length === 1 && Object.hasOwn(closeBodies[0], 'expected_node_event_id') && closeBodies[0].expected_node_event_id === null, '首次没有收口事件：请求显式带 null，实际 ' + JSON.stringify(closeBodies));
                    await page.locator('#sbuiNotice .sbui-notice.error').getByText('FB2h 阶段的收口 / 重开记录已变化（替身）', { exact: false }).first().waitFor({ timeout: 8000 });
                });
                await closeButton.waitFor({ timeout: 8000 });
                await closeButton.click();
                await dialog.locator('[name="checked"]').check();
                await dialog.getByRole('button', { name: '确认完成', exact: true }).click();
                await target('fb2h-close-sends-seen-event', async () => {
                    await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                    assert.strictEqual(closeBodies.length, 2, '第二次收口请求发出');
                    assert.strictEqual(closeBodies[1].expected_node_event_id, 77, '请求带页面所见的最近收口事件编号 77，实际 ' + JSON.stringify(closeBodies[1]));
                    await closeButton.waitFor({ state: 'detached', timeout: 8000 }); // 409 之后按重读结果整页重绘：替身已是「不可收口」，完成入口消失
                });
                // ③ 读接口没给 last_close_event_id：页面数据不完整，不发请求
                mode = 'incomplete';
                await page.reload({ waitUntil: 'domcontentloaded' }); // 同一地址的 goto 不重读
                await page.locator('#sbuiView[aria-busy="false"]').waitFor({ timeout: 30000 });
                await closeButton.waitFor({ timeout: 8000 });
                await closeButton.click();
                await target('fb2h-close-incomplete-no-request', async () => {
                    await page.locator('#sbuiNotice .sbui-notice.error').getByText('页面数据不完整，请刷新后再操作', { exact: false }).first().waitFor({ timeout: 8000 });
                    assert.strictEqual(await dialog.locator('[name="checked"]').count(), 0, '没有打开收口表单');
                    assert.strictEqual(closeBodies.length, 2, '没有再发出收口请求');
                });
            } finally {
                await page.unroute(new RegExp('/api/sysbuild/nodes/' + node.id + '/close$'));
                await page.unroute(new RegExp('/api/sysbuild/projects/' + pid + '/plan(\\?.*)?$'));
            }
        }, 'pm'],
        // FB-2z-s4b（s4a 预筛 MED-1）：「一并完成」勾选的阶段带页面所见的收口 / 重开事件（expected_stage_events，候选项 last_close_event_id，没有过 = null）。
        //   读接口用替身给出三个候选阶段（甲 null、乙 555、丙 7；ids 取不会与真实阶段相撞的 9101-9103）；上线与结项的写请求用替身截下请求体并回 409（不改库）。
        //   ① 勾选甲乙 → 请求体 complete_node_ids = [9101, 9102]、expected_stage_events = { 9101: null, 9102: 555 }（含 null、不含没勾的丙）；
        //   ② 候选乙缺 last_close_event_id（页面数据不完整）→ 勾选后提示「页面数据不完整，请刷新后再操作」、不发请求。
        [FB2Z_STAGE_EVENTS, async (page) => {
            const pid = await project('FB2z阶段事件绑定_' + suffix);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            let mode = 'ok';
            const cand = (id, name, event) => { const c = { id, name, status: 'in_progress' }; if (event !== undefined) c.last_close_event_id = event; return c; };
            const candidates = () => [cand(9101, 'FB2z替身阶段甲', null), cand(9102, 'FB2z替身阶段乙', mode === 'incomplete' ? undefined : 555), cand(9103, 'FB2z替身阶段丙', 7)];
            const planUrl = new RegExp('/api/sysbuild/projects/' + pid + '/plan(\\?.*)?$');
            const handoverUrl = /\/api\/sysbuild\/batches\/\d+\/handover(\?.*)?$/;
            const closeUrl = new RegExp('/api/sysbuild/nodes/' + node.id + '/close$');
            const goliveUrl = /\/api\/sysbuild\/batches\/\d+\/golive$/;
            await page.route(planUrl, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                const response = await route.fetch();
                const json = await response.json();
                json.nodes = json.nodes.map((n) => (n.id !== node.id ? n : { ...n, actions: { ...n.actions, close: true }, close_blockers: [], last_close_event_id: null, completion_candidates: candidates() }));
                return route.fulfill({ response, json });
            });
            await page.route(handoverUrl, async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                const response = await route.fetch();
                const json = await response.json();
                json.actions = { ...json.actions, golive: true, revoke_golive: false };
                json.batch = { ...json.batch, last_golive_event: null };
                json.completion_candidates = candidates();
                return route.fulfill({ response, json });
            });
            const closeBodies = [];
            const goliveBodies = [];
            await page.route(closeUrl, async (route) => {
                closeBodies.push(route.request().postDataJSON());
                return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_STATE', message: 'FB2z 结项请求被替身拒绝' }) });
            });
            await page.route(goliveUrl, async (route) => {
                goliveBodies.push(route.request().postDataJSON());
                return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ code: 'SYSBUILD_STATE', message: 'FB2z 上线请求被替身拒绝' }) });
            });
            const dialog = page.locator('#sbuiDialog');
            const stageBox = (id) => dialog.locator('input[name="complete_node_ids[]"][value="' + id + '"]');
            const goliveButton = page.getByRole('button', { name: '确认试运行结束并正式上线', exact: true });
            const closeButton = page.getByRole('button', { name: '完成阶段', exact: true });
            try {
                // 上线：勾选甲、乙
                await visit(page, '#project=' + pid + '&tab=handover');
                await goliveButton.click();
                await dialog.locator('[name="checked"]').check();
                await stageBox(9101).check();
                await stageBox(9102).check();
                await dialog.getByRole('button', { name: '记录正式上线', exact: true }).click();
                await target('fb2z-golive-stage-events-body', async () => {
                    await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                    assert.strictEqual(goliveBodies.length, 1, '上线请求发出一次，实际 ' + JSON.stringify(goliveBodies));
                    assert.deepStrictEqual(goliveBodies[0].complete_node_ids, [9101, 9102], '上线请求带勾选的阶段');
                    assert.deepStrictEqual(goliveBodies[0].expected_stage_events, { 9101: null, 9102: 555 }, '上线请求带每个勾选阶段的页面所见事件编号（含 null、不含没勾的阶段），实际 ' + JSON.stringify(goliveBodies[0]));
                });
                // 上线：候选乙缺字段
                mode = 'incomplete';
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.locator('#sbuiView[aria-busy="false"]').waitFor({ timeout: 30000 });
                await goliveButton.click();
                await dialog.locator('[name="checked"]').check();
                await stageBox(9101).check();
                await stageBox(9102).check();
                await dialog.getByRole('button', { name: '记录正式上线', exact: true }).click();
                await target('fb2z-golive-stage-incomplete-no-request', async () => {
                    await dialog.locator('p.sbui-error').getByText('页面数据不完整，请刷新后再操作', { exact: false }).first().waitFor({ timeout: 8000 });
                    assert.strictEqual(goliveBodies.length, 1, '候选缺字段：没有再发出上线请求，实际 ' + JSON.stringify(goliveBodies));
                });
                await dialog.getByRole('button', { name: '关闭', exact: true }).click();
                await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                // 结项（阶段完成）：勾选甲、乙
                mode = 'ok';
                await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id);
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.locator('#sbuiView[aria-busy="false"]').waitFor({ timeout: 30000 });
                await closeButton.click();
                await dialog.locator('[name="checked"]').check();
                await stageBox(9101).check();
                await stageBox(9102).check();
                await dialog.getByRole('button', { name: '确认完成', exact: true }).click();
                await target('fb2z-close-stage-events-body', async () => {
                    await dialog.waitFor({ state: 'hidden', timeout: 8000 });
                    assert.strictEqual(closeBodies.length, 1, '完成阶段请求发出一次，实际 ' + JSON.stringify(closeBodies));
                    assert.deepStrictEqual(closeBodies[0].complete_node_ids, [9101, 9102], '完成请求带勾选的阶段');
                    assert.deepStrictEqual(closeBodies[0].expected_stage_events, { 9101: null, 9102: 555 }, '完成请求带每个勾选阶段的页面所见事件编号（含 null、不含没勾的阶段），实际 ' + JSON.stringify(closeBodies[0]));
                });
                // 结项：候选乙缺字段
                mode = 'incomplete';
                await page.reload({ waitUntil: 'domcontentloaded' });
                await page.locator('#sbuiView[aria-busy="false"]').waitFor({ timeout: 30000 });
                await closeButton.click();
                await dialog.locator('[name="checked"]').check();
                await stageBox(9101).check();
                await stageBox(9102).check();
                await dialog.getByRole('button', { name: '确认完成', exact: true }).click();
                await target('fb2z-close-stage-incomplete-no-request', async () => {
                    await dialog.locator('p.sbui-error').getByText('页面数据不完整，请刷新后再操作', { exact: false }).first().waitFor({ timeout: 8000 });
                    assert.strictEqual(closeBodies.length, 1, '候选缺字段：没有再发出完成请求，实际 ' + JSON.stringify(closeBodies));
                });
            } finally {
                await page.unroute(goliveUrl);
                await page.unroute(closeUrl);
                await page.unroute(handoverUrl);
                await page.unroute(planUrl);
            }
        }, 'pm'],
        // H11（317 M2）：「改发给当前需求方领导」与发送 / 查已读同一把名单面板忙锁。需求方领导提出异议后名单里出现改发按钮；另一行的发送请求在途时改发按钮不可点，放行后恢复。
        //   只读核对（报告第 0 项）：撤回提交与改发的互斥由服务端状态判定，本用例只核按钮在途置灰。
        [FB2H_REISSUE_BUSY, async (page) => {
            const pid = await project('FB2h改发忙锁_' + suffix);
            await assignParty(pid, 'demand', 'FB2h改发忙锁需求部门', people.owner, people.delegate);
            await assignParty(pid, 'dev', 'FB2h改发忙锁开发方', people.outsider);
            const ini = await submitInitiation(pid);
            await bindDingAfterAutoSend(pid, people.outsider);
            const opened = await api(people.owner, 'GET', '/confirm-tasks/' + ini.task.task_id);
            await api(people.owner, 'POST', '/confirm-tasks/' + ini.task.task_id + '/decide', { revision_id: opened.revision.id, object_version_id: opened.task.object_version_id, decision: 'object', checkbox_text: opened.checkbox_texts.object, reason: 'FB2h 领导提出的异议' });
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const devSend = drawer.locator('.sbui-init-notify-row').filter({ hasText: '开发方负责人' }).first().getByRole('button', { name: '发送通知', exact: true });
            const reissue = drawer.getByRole('button', { name: /^改发给当前需求方领导/ }).first();
            await devSend.waitFor();
            await reissue.waitFor();
            assert.strictEqual(await reissue.isDisabled(), false, '前置：没有操作在途时改发按钮可点');
            let release;
            const gate = new Promise((resolve) => { release = resolve; });
            let reached;
            const arrived = new Promise((resolve) => { reached = resolve; });
            await page.route('**/initiation/notify', async (route) => {
                if (route.request().method() !== 'POST') return route.continue();
                reached();
                await gate;
                return route.continue();
            });
            try {
                await devSend.click();
                await withTimeout(arrived, 8000, '发送请求（POST notify）');
                await target('fb2h-reissue-locked-while-busy', async () => {
                    assert.strictEqual(await reissue.isDisabled(), true, '名单面板有发送在途：改发按钮不可点');
                });
                release();
                await target('fb2h-reissue-restored-after-busy', async () => {
                    await page.locator('#sbuiNotice .sbui-notice').first().waitFor({ timeout: 8000 });
                    await reissue.click({ trial: true, timeout: 8000 });
                    assert.strictEqual(await reissue.isDisabled(), false, '放行后改发按钮恢复可点');
                });
            } finally {
                release();
                await page.unroute('**/initiation/notify');
            }
        }, 'pm'],
        // H11 / M4（预筛）：另一处改发按钮——名单里服务端标「确认人已变更」（confirm_owner_changed）的行，在动作栏里画 reBtn2「改发给当前需求方领导（姓名）」。
        //   读接口用路由替身给 confirm_owner_changed: true（真实造该状态要换需求方领导，这里只核按钮在途置灰与恢复；服务端对改发的判定由接口用例覆盖）。
        [FB2H_REISSUE_CHANGED, async (page) => {
            const pid = await project('FB2h改发2忙锁_' + suffix);
            await assignParty(pid, 'demand', 'FB2h改发2忙锁需求部门', people.owner, people.delegate);
            await assignParty(pid, 'dev', 'FB2h改发2忙锁开发方', people.outsider);
            const ini = await submitInitiation(pid);
            await bindDingAfterAutoSend(pid, people.outsider);
            const opened = await api(people.owner, 'GET', '/confirm-tasks/' + ini.task.task_id);
            await page.route('**/initiation/notifications*', async (route) => {
                const response = await route.fetch();
                const json = await response.json();
                json.recipients = (json.recipients || []).map((r) => (r.needs_confirm === true
                    ? { ...r, confirm_owner_changed: true, task_id: r.task_id != null ? r.task_id : ini.task.task_id, revision_id: r.revision_id != null ? r.revision_id : opened.revision.id, confirm_note: 'FB2h 确认人已变更（替身）' }
                    : r));
                await route.fulfill({ response, json });
            });
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
            const drawer = page.locator('.sbui-drawer');
            const devSend = drawer.locator('.sbui-init-notify-row').filter({ hasText: '开发方负责人' }).first().getByRole('button', { name: '发送通知', exact: true });
            const reissue2 = drawer.getByRole('button', { name: /^改发给当前需求方领导（/ }).first();
            await devSend.waitFor();
            await reissue2.waitFor({ timeout: 8000 });
            assert.strictEqual(await reissue2.isDisabled(), false, '前置：没有操作在途时「确认人已变更」行的改发按钮可点');
            let release;
            const gate = new Promise((resolve) => { release = resolve; });
            let reached;
            const arrived = new Promise((resolve) => { reached = resolve; });
            await page.route('**/initiation/notify', async (route) => {
                if (route.request().method() !== 'POST') return route.continue();
                reached();
                await gate;
                return route.continue();
            });
            try {
                await devSend.click();
                await withTimeout(arrived, 8000, '发送请求（POST notify）');
                await target('fb2h-reissue2-locked-while-busy', async () => {
                    assert.strictEqual(await reissue2.isDisabled(), true, '名单面板有发送在途：「确认人已变更」行的改发按钮不可点');
                });
                release();
                await target('fb2h-reissue2-restored-after-busy', async () => {
                    await page.locator('#sbuiNotice .sbui-notice').first().waitFor({ timeout: 8000 });
                    await reissue2.click({ trial: true, timeout: 8000 });
                    assert.strictEqual(await reissue2.isDisabled(), false, '放行后改发按钮恢复可点');
                });
            } finally {
                release();
                await page.unroute('**/initiation/notify');
                await page.unroute('**/initiation/notifications*');
            }
        }, 'pm'],
        // H12（317 M3）：页面状态键含来源类别。发送之后重读名单，来源编号、修订都不变、只有「草稿 / 上一版」类别变了——也算立项状态已变化：提示带「立项状态已变化」后缀、依据区整段重绘（同 FB2G_SOURCE ③ 的写法）。
        [FB2H_SOURCE_KIND, async (page) => {
            const pid = await project('FB2h来源类别_' + suffix);
            await assignParty(pid, 'demand', 'FB2h来源类别需求部门', people.owner, people.delegate);
            const draft = await T.addInitiationDraft(pid);
            const seen = [];
            let drift = false;
            await page.route('**/initiation/notifications*', async (route) => {
                const response = await route.fetch();
                const json = await response.json();
                seen.push(json.auto_source ? [json.auto_source.version_id, json.auto_source.revision, json.auto_source.status] : null);
                // 发送之后的重读：来源编号、修订都不变，只有类别由「草稿」变成「上一版」
                if (drift && json.auto_source) json.auto_source = { ...json.auto_source, status: 'superseded' };
                await route.fulfill({ response, json });            });
            await page.route('**/initiation/notify', async (route) => {
                if (route.request().method() !== 'POST') return route.continue();
                return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ submitted: false, summary: { sent: 1, failed: 0, skipped: 0, already_sent: 0, in_flight: 0, conflict: 0, gone: 0, confirm_changed: 0 } }) });
            });
            try {
                const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
                const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
                await visit(page, '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation');
                const drawer = page.locator('.sbui-drawer');
                const ownerRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '须本人上平台确认' }).first();
                await ownerRow.waitFor();
                assert.ok(seen.length >= 1 && seen.every((s) => s && s[0] === draft.vid && s[2] === 'draft'), '前置：渲染时读到的来源是同一份草稿 ' + draft.vid + '，实际 ' + JSON.stringify(seen));
                await drawer.locator('.sbui-dtl-section').first().evaluate((el) => { el.dataset.fb2hKept = '1'; });
                drift = true;
                await ownerRow.getByRole('button', { name: '发送通知', exact: true }).click();
                await target('fb2h-source-kind-drift', async () => {
                    const notice = page.locator('#sbuiNotice .sbui-notice').filter({ hasText: STATE_CHANGED_SUFFIX });
                    await notice.waitFor({ timeout: 8000 });
                    assert.strictEqual(await drawer.locator('.sbui-dtl-section[data-fb2h-kept="1"]').count(), 0, '来源编号与修订相同、类别变了：依据区已整段重绘');
                });
            } finally {
                await page.unroute('**/initiation/notifications*');
                await page.unroute('**/initiation/notify');
            }
        }, 'pm'],
    ];
    // FB-2f T25：每个用例结束（成功或失败）都还原 bindDingAfterAutoSend 改过的钉钉号
    return cases.map(([name, run, ...rest]) => [name, async (...args) => {
        // FB-2g 第三节 Y6：还原失败不能只打印——共用夹具人物带着钉钉号留给后面的用例，会让后面的结果失真。
        //   用例本体通过而还原失败 → 抛还原的错误；用例本体失败 → 抛本体原来的错误（失败原因不被盖掉），还原的错误追加到信息末尾。
        // FB-2h T19（320 M5）：本用例开始前，仅在有残留（上一个用例的还原失败、dingOriginals 里还留着账号）时先重试一次还原；仍失败 → 本用例失败且不跑主体，
        //   错误信息沿用 restoreDing 记下的原始归因（「残留来自用例「X」」，不算到本用例头上）——不带着前一个用例遗留的钉钉号去跑，结果会失真。
        if (dingOriginals.size > 0) {
            try { await restoreDing(name); } catch (residueError) {
                throw new Error('[开始前] 上一个用例留下的钉钉号残留重试还原仍失败，本用例主体未执行：' + residueError.message);
            }
        }
        let bodyFailed = false;
        let bodyError;
        let result;
        try { result = await run(...args); } catch (e) { bodyFailed = true; bodyError = e; }
        let restoreError = null;
        try { await restoreDing(name); } catch (e) { restoreError = e; }
        if (bodyFailed) {
            if (restoreError) {
                console.error('  （用例失败之外，钉钉号还原也失败：' + restoreError.message + '）');
                // 预筛 L7：本体错误不是对象（例如直接抛了字符串）时也要带上还原的错误——包成 Error，不丢本体原因
                if (bodyError && typeof bodyError === 'object') {
                    bodyError.message = String(bodyError.message) + '\n[另：' + restoreError.message + ']'; // 失败记录取 message；堆栈里是创建时的旧文案，所以同时单独打印一行
                } else {
                    bodyError = new Error(String(bodyError) + '\n[另：' + restoreError.message + ']');
                }
            }
            throw bodyError;
        }
        if (restoreError) throw restoreError;
        return result;
    }, ...rest]);
}

function defineCases(T) {
    const { people, api, project, visit, suffix, target, env, preparePairVersion } = T;
    return [...fb2Cases(T), [STAGES, async (page) => {
        const title = '阶段顺序走查_' + suffix;
        const pid = await project(title);
        const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
        const stage = (key) => plan.nodes.find((node) => node.template_key === key);
        const initiation = stage('p_initiation');
        const scope = stage('p_overall');
        const dev = stage('b_dev');
        const milestone = plan.nodes.find((node) => node.is_golive_milestone);
        const closing = stage('p_closing');
        // 需求与计划确认须有开发方负责人共同确认（任务不止一个）：按任务的必需确认人逐个找到账号确认。
        const confirmPackage = async (vid) => {
            await api(people.pm, 'POST', '/package-versions/' + vid + '/submit', {});
            const { tasks } = await api(people.pm, 'GET', '/package-versions/' + vid + '/confirm-tasks');
            const members = (await api(people.pm, 'GET', '/projects/' + pid)).members;
            for (const item of tasks) {
                const member = members.find((m) => m.id === item.current_revision.required_member_id);
                const person = Object.values(people).find((p) => p.id === member.user_id);
                assert.ok(person, '确认人账号可识别');
                const task = await api(person, 'GET', '/confirm-tasks/' + item.task_id);
                await api(person, 'POST', '/confirm-tasks/' + item.task_id + '/decide', {
                    revision_id: task.revision.id, object_version_id: task.task.object_version_id,
                    decision: 'confirm', checkbox_text: task.checkbox_texts.confirm,
                });
            }
        };
        // R2：立项必须带书面依据附件（无书面依据声明取消）：上传带附件的依据版本并选入立项草稿。
        const basis = await T.addBasis(pid);
        const initPkg = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'initiation' }, 201)).package;
        const initVer = (await api(people.pm, 'POST', '/packages/' + initPkg.id + '/versions', {}, 201)).version;
        await api(people.pm, 'PATCH', '/package-versions/' + initVer.id, { snapshot_json: { text: '阶段顺序走查立项确认正文', material_version_ids: [basis.id] } });
        await confirmPackage(initVer.id);
        await T.assignParty(pid, 'dev', '阶段顺序走查开发方', people.outsider);
        for (const node of [milestone, closing]) {
            await api(people.pm, 'POST', '/nodes/' + node.id + '/schedule', { kind: 'plan', planned_start: '2026-11-01', planned_end: '2026-11-20' }, 201);
        }
        const scopePkg = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'overall' }, 201)).package;
        const scopeVer = (await api(people.pm, 'POST', '/packages/' + scopePkg.id + '/versions', {}, 201)).version;
        await preparePairVersion(pid, scopeVer.id, 'overall');
        await confirmPackage(scopeVer.id);
        const expected = [initiation, scope, ...plan.nodes.filter((node) => node.batch_id !== null), closing];
        await visit(page, '#scope=mine');
        const card = page.locator('article.sbui-project-card').filter({ hasText: title });
        await card.waitFor();
        assert.deepStrictEqual(await card.locator('[aria-label="阶段进度"] > span').evaluateAll((items) => items.map((item) => item.title)),
            expected.map((node, index) => node.name + (index < 2 ? ' · 已完成' : ' · 未开始')));
        const current = card.getByRole('link', { name: dev.name, exact: true });
        await current.click();

        const rail = page.getByRole('navigation', { name: '项目导航' });
        await rail.waitFor();
        const stageLinks = rail.locator('a[href*="&node="]');
        await target('step7-stage-rail-order', async () => {
            assert.deepStrictEqual(await stageLinks.evaluateAll((items) => items.map((item) => Number(new URLSearchParams(item.hash.slice(1)).get('node')))), expected.map((node) => node.id));
        });
        await page.getByRole('button', { name: '开始阶段', exact: true }).waitFor();
        assert.equal(await stageLinks.first().locator('.sbui-rail-dot').getAttribute('title'), '已完成');
        await stageLinks.first().click();
        await target('step7-stage-completed-label', () => page.getByRole('heading', { name: initiation.name + ' · 已完成', exact: true }).waitFor());
        await page.getByRole('button', { name: '重开阶段', exact: true }).click();
        const dialog = page.locator('#sbuiDialog');
        await dialog.locator('[name="reason"]').fill('本次亲验需复核阶段结束');
        await dialog.getByRole('button', { name: '重开阶段', exact: true }).click();
        await page.getByRole('button', { name: '完成阶段', exact: true }).click();
        await dialog.getByRole('heading', { name: '完成阶段 · ' + initiation.name, exact: true }).waitFor();
        await dialog.locator('[name="checked"]').check();
        await dialog.getByRole('button', { name: '确认完成', exact: true }).click();
        await page.getByRole('heading', { name: initiation.name + ' · 已完成', exact: true }).waitFor();
    }], [CLOSEOUT_WORDING, async (page) => {
        const pid = await project('收尾界面走查_' + suffix);
        const projectPath = '/projects/' + pid;
        const plan = await api(people.pm, 'GET', projectPath + '/plan');
        const closing = plan.nodes.find((node) => node.template_key === 'p_closing');
        const initiation = plan.nodes.find((node) => node.template_key === 'p_initiation');
        await api(people.pm, 'POST', '/nodes/' + closing.id + '/start', {});
        const closingAddress = '#project=' + pid + '&tab=plan&node=' + closing.id;
        const pkg = (await api(people.pm, 'POST', projectPath + '/packages', { type: 'initiation' }, 201)).package;
        const { version } = await api(people.pm, 'POST', '/packages/' + pkg.id + '/versions', {}, 201);
        const versionAddress = '#project=' + pid + '&tab=packages&version=' + version.id;

        await visit(page, versionAddress);
        const drawer = page.getByRole('dialog', { name: '确认内容', exact: true });
        const shade = page.getByRole('button', { name: '关闭抽屉遮罩', exact: true });
        await drawer.waitFor();
        await target('step7-drawer-shade-no-visible-text', async () => {
            await shade.waitFor();
            assert.strictEqual(await shade.textContent(), '');
        });
        await shade.click({ position: { x: 16, y: 16 } });
        await drawer.waitFor({ state: 'hidden' });
        assert.strictEqual(new URL(page.url()).hash, '#project=' + pid + '&tab=packages');

        await visit(page, versionAddress);
        const back = drawer.getByRole('link', { name: '返回立项阶段', exact: true });
        await target('step7-initiation-back-link', () => back.waitFor());
        await back.click();
        await page.getByRole('heading', { name: initiation.name + ' · 未开始', exact: true }).waitFor();

        await visit(page, closingAddress);
        const blockers = page.locator('.sbui-checklist').filter({ hasText: '不能结项' });
        const stageLink = blockers.getByRole('link', { name: '查看阶段：' + closing.name, exact: true }).first();
        await target('step7-closing-stage-link', async () => {
            await stageLink.waitFor();
            assert.strictEqual(await stageLink.textContent(), '查看阶段');
            assert.strictEqual(await stageLink.getAttribute('href'), closingAddress);
        });

        await page.getByRole('link', { name: '全部记录', exact: true }).click();
        await page.getByRole('link', { name: '上线与交接', exact: true }).click();
        await target('step7-handover-title', () => page.getByRole('heading', { name: '上线与交接', exact: true }).waitFor());
    }], [WORK_BACK_LINKS, async (page) => {
        const pid = await project('抽屉返回走查_' + suffix);
        const projectPath = '/projects/' + pid;
        const { nodes } = await api(people.pm, 'GET', projectPath + '/plan');
        const node = nodes.find((entry) => entry.template_key === 'p_initiation');
        const { opinion } = await api(people.pm, 'POST', projectPath + '/opinions', {
            title: '返回走查意见', body: '用于核对意见返回地址。',
        }, 201);
        const { task } = await api(people.pm, 'POST', '/nodes/' + node.id + '/tasks', {
            title: '返回走查任务', assignee_user_id: people.pm.id,
        }, 201);

        async function checkReturn(hash, entryName, drawerName, returnName, pageHeading, failure) {
            await visit(page, hash);
            const expected = env.baseUrl + '/Sys_Build.html' + hash;
            const drawer = page.getByRole('dialog', { name: drawerName, exact: true });
            const entry = page.getByRole('link', { name: entryName, exact: true });
            await entry.click();
            await drawer.getByRole('link', { name: returnName, exact: true }).waitFor();
            await drawer.getByRole('button', { name: '关闭抽屉', exact: true }).click();
            await drawer.waitFor({ state: 'hidden' });
            assert.strictEqual(page.url(), expected, '关闭抽屉应返回原页');

            await entry.click();
            const back = drawer.getByRole('link', { name: returnName, exact: true });
            await back.waitFor();
            const opened = page.url();
            await back.click();
            await page.waitForURL((url) => url.href !== opened);
            await target(failure, async () => {
                assert.strictEqual(page.url(), expected, '返回地址应与关闭抽屉一致');
                await drawer.waitFor({ state: 'hidden' });
                await page.getByRole('heading', { name: pageHeading, exact: true }).waitFor();
            });
        }

        const opinions = '#project=' + pid + '&tab=opinions';
        await checkReturn(opinions + '&opinions=all', opinion.title, '意见', '返回意见', '意见', 'step7-opinion-back-address');
        await checkReturn(opinions, opinion.title, '意见', '返回意见', '意见', 'step7-opinion-back-address');
        await checkReturn('#project=' + pid + '&tab=plan&node=' + node.id, task.title, '任务', '返回阶段',
            node.name + ' · 未开始', 'step7-task-back-address');
    }], [ENV_BAR, async (page) => {
        // R1–R6 新增保护：开发 / 测试 / 验收阶段置顶「固定测试环境入口」栏（sysbuild-plan.js testEnvBar）。
        const pid = await project('测试环境入口_' + suffix);
        const { nodes } = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
        const dev = nodes.find((node) => node.template_key === 'b_dev');
        await visit(page, '#project=' + pid + '&tab=plan&node=' + dev.id);
        const bar = page.locator('section.sbui-test-env-bar');
        await target('step7-testenv-empty', async () => {
            await bar.getByText('固定测试环境入口', { exact: true }).waitFor();
            await bar.getByText('未登记', { exact: true }).waitFor();
            await bar.getByRole('button', { name: '登记测试地址', exact: true }).waitFor();
        });
        await bar.getByRole('button', { name: '登记测试地址', exact: true }).click();
        const dialog = page.locator('#sbuiDialog');
        const url = 'http://192.0.2.10:48081/crmtest_' + suffix;
        await dialog.locator('[name="url"]').fill(url);
        await dialog.locator('[name="data_status"]').selectOption('desensitized');
        await dialog.locator('[name="account_guide"]').fill('联系开发方负责人领取测试账号');
        await dialog.locator('[name="note"]').fill('已部署查询与导出模块');
        await dialog.getByRole('button', { name: '保存测试环境', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
        await target('step7-testenv-persisted', async () => {
            const saved = (await api(people.pm, 'GET', '/projects/' + pid + '/test-env')).test_env;
            assert.deepStrictEqual([saved.url, saved.data_status, saved.account_guide, saved.note], [url, 'desensitized', '联系开发方负责人领取测试账号', '已部署查询与导出模块']);
        });
        await target('step7-testenv-shown', async () => {
            await bar.getByRole('link', { name: url, exact: true }).waitFor();
            await bar.getByText('联系开发方负责人领取测试账号', { exact: false }).waitFor();
            await bar.getByRole('button', { name: '维护测试地址', exact: true }).waitFor();
        });
    }], [ADMIN_DIRECT, async () => {
        // codex 371 H-1：直接完成弹窗曾在提交时引用已删除的变量，点确认后请求发不出去；接口用例直调接口、原先的浏览器检查只打开弹窗，都没抓到。
        //   本用例真点确认：核对请求打到本阶段、回 200、弹窗关闭、阶段已收口，且普通阶段带了完成日期。
        const pid = await project('直接完成走查_' + suffix);
        const { nodes } = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
        const node = nodes.find((entry) => entry.template_key === 'p_initiation');
        const admin = await T.pageFor(people.superAdmin, T.options.mutation);
        await visit(admin.page, '#project=' + pid + '&tab=plan&node=' + node.id);
        await admin.page.getByRole('button', { name: '管理员直接完成', exact: true }).click();
        const dialog = admin.page.locator('#sbuiDialog');
        await dialog.locator('[name="reason"]').waitFor();
        await dialog.locator('[name="actual_end"]').fill('2026-09-29');
        await dialog.locator('[name="reason"]').fill('按线下 OA 审批补录立项');
        await dialog.locator('[name="checked"]').check();
        const urlEnd = '/admin-complete';
        const req = admin.page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(urlEnd), { timeout: 8000 });
        req.catch(() => {});
        const res = admin.page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(urlEnd), { timeout: 8000 });
        res.catch(() => {});
        await dialog.getByRole('button', { name: '确认直接完成', exact: true }).click();
        await target('step7-admin-direct-submit', async () => {
            const sent = await req;
            assert.ok(sent.url().endsWith('/nodes/' + node.id + urlEnd), '请求打到本阶段，实际 ' + sent.url());
            assert.deepStrictEqual([sent.postDataJSON().actual_end, sent.postDataJSON().reason], ['2026-09-29', '按线下 OA 审批补录立项']);
            assert.strictEqual((await res).status(), 200, '直接完成成功');
            await dialog.waitFor({ state: 'hidden', timeout: 8000 });
            const after = (await api(people.pm, 'GET', '/projects/' + pid + '/plan')).nodes.find((entry) => entry.id === node.id);
            assert.deepStrictEqual([after.status, after.actual_end], ['closed', '2026-09-29']);
        });
    }]];
}

const MUTATIONS = [
    { id: 'step7-admin-direct-wrong-node', file: 'sysbuild-plan.js', from: "try { await A.request('/nodes/' + node.id + '/admin-complete',", to: "try { await A.request('/nodes/' + (node.id + 1) + '/admin-complete',", expect: ADMIN_DIRECT, expectFailure: '[step7-admin-direct-submit]' },
    { id: 'step7-testenv-url-hidden', file: 'sysbuild-plan.js', from: 'bar.appendChild(urlRow);', to: 'void urlRow;', expect: ENV_BAR, expectFailure: '[step7-testenv-shown]' },
    { id: 'step7-testenv-empty-badge-missing', file: 'sysbuild-plan.js', from: "left.appendChild(A.badge('未登记', 'neutral'));", to: 'void 0;', expect: ENV_BAR, expectFailure: '[step7-testenv-empty]' },
    { id: 'step7-testenv-save-wrong-url', file: 'sysbuild-plan.js', from: '                    url: v.url,\n', to: "                    url: v.url + '/x',\n", expect: ENV_BAR, expectFailure: '[step7-testenv-persisted]' },
    { id: 'step7-rail-restores-old-order', file: 'sysbuild-page.js', from: 'for (const id of plan.display_stage_ids)', to: "for (const id of plan.nodes.filter((node) => node.status !== 'cancelled').map((node) => node.id))", expect: STAGES, expectFailure: '[step7-stage-rail-order]' },
    { id: 'step7-stage-restores-closed-label', file: 'sysbuild-plan.js', from: "closed: '已完成'", to: "closed: '已收口'", expect: STAGES, expectFailure: '[step7-stage-completed-label]' },
    { id: 'step7-drawer-restores-visible-shade-label', file: 'sysbuild-ui.js', from: "const shade = button('', close);", to: "const shade = button('关闭抽屉遮罩', close);", expect: CLOSEOUT_WORDING, expectFailure: '[step7-drawer-shade-no-visible-text]' },
    { id: 'step7-initiation-restores-node-back-link', file: 'sysbuild-packages.js', from: "A.link('返回立项阶段'", to: "A.link('返回立项节点'", expect: CLOSEOUT_WORDING, expectFailure: '[step7-initiation-back-link]' },
    { id: 'step7-closing-restores-node-link', file: 'sysbuild-plan.js', from: "A.link('查看阶段'", to: "A.link('查看节点 #' + id", expect: CLOSEOUT_WORDING, expectFailure: '[step7-closing-stage-link]' },
    { id: 'step7-handover-restores-old-title', file: 'sysbuild-plan.js', from: "A.panel('上线与交接')", to: "A.panel('收口与上线')", expect: CLOSEOUT_WORDING, expectFailure: '[step7-handover-title]' },
    { id: 'step7-opinion-restores-old-back-link', file: 'sysbuild-work.js', from: "A.link('返回意见', back)", to: "A.link('返回意见', href(pid))", expect: WORK_BACK_LINKS, expectFailure: '[step7-opinion-back-address]' },
    { id: 'step7-task-restores-old-back-link', file: 'sysbuild-work.js', from: "A.link('返回阶段', back)", to: "A.link('返回阶段', taskHref(pid, task.node_id))", expect: WORK_BACK_LINKS, expectFailure: '[step7-task-back-address]' },
    // FB-2：F1/F2/F3 抽屉原地确认
    { id: 'fb2-inline-eager-open', file: 'sysbuild-content.js', from: 'A.append(box, [head, hintLine, open, err, body]);\n        return box;', to: 'A.append(box, [head, hintLine, open, err, body]);\n        setTimeout(() => open.click(), 0);\n        return box;', expect: FB2_CONFIRM, expectFailure: '[fb2-lazy-no-get]' },
    { id: 'fb2-inline-declaration-only-confirm', file: 'sysbuild-content.js', from: 'const needsCheck = !!currentDecision;', to: "const needsCheck = currentDecision === 'confirm';", expect: FB2_CONFIRM, expectFailure: '[fb2-inline-declaration]' },
    { id: 'fb2-inline-decide-version-binding', file: 'sysbuild-content.js', from: 'object_version_id: taskData.task.object_version_id,\n                        decision,', to: 'object_version_id: taskData.task.object_version_id + 999999,\n                        decision,', expect: FB2_CONFIRM, expectFailure: '[fb2-decide-body]' },
    { id: 'fb2-page-declaration-only-confirm', file: 'sysbuild-confirm.js', from: 'const needsCheck = allowed.includes(selection.value);', to: "const needsCheck = selection.value === 'confirm';", expect: FB2_PAGE, expectFailure: '[fb2-page-declaration]' },
    // F18
    { id: 'fb2-legacy-route-not-handled', file: 'sysbuild-ui.js', from: "if ((legacySlash || params.has('todo') || params.has('help')) && !hasRouteParam) {", to: 'if (false) {', expect: FB2_ROUTE, expectFailure: '[fb2-legacy-route]' },
    { id: 'fb2-scope-switch-hidden', file: 'sysbuild-page.js', from: 'if (data.actions && data.actions.list_all === true) {', to: 'if (false) {', expect: '只读账号的入口', expectFailure: '[scope-switch-restored]' },
    // 契约：草稿版本标识
    { id: 'fb2-patch-drops-revision', file: 'sysbuild-packages.js', from: 'const draftBody = (snapshot, revision) => ({ snapshot_json: snapshot, expected_revision: requireRevision(revision) });', to: 'const draftBody = (snapshot, revision) => ({ snapshot_json: snapshot });', expect: FB2_DRAFT, expectFailure: '[fb2-patch-revision]' },
    { id: 'fb2-submit-drops-revision', file: 'sysbuild-packages.js', from: 'const submitBody = (revision, planDigest) => Object.assign({ expected_revision: requireRevision(revision) }, planDigest ? { expected_plan_digest: planDigest } : {});', to: 'const submitBody = (revision, planDigest) => Object.assign({}, planDigest ? { expected_plan_digest: planDigest } : {});', expect: FB2_DRAFT, expectFailure: '[fb2-submit-revision]' },
    // 复核契约与按服务端标志
    { id: 'fb2-review-drops-submission-binding', file: 'sysbuild-work.js', from: 'attachment_ids, expected_submission_event_id: expected } }, cc);', to: 'attachment_ids } }, cc);', expect: FB2_REVIEW, expectFailure: '[fb2-review-binding]' },
    { id: 'fb2-task-complete-ignores-flag', file: 'sysbuild-work.js', from: 'if (task.actions?.complete === true) {', to: 'if (true) {', expect: FB2_REVIEW, expectFailure: '[fb2-task-flags]' },
    { id: 'fb2-task-review-ignores-flag', file: 'sysbuild-work.js', from: "if (task.actions?.review === true) {\n            buttons.appendChild(A.command('✓ 确认已到位（完成）'", to: "if (true) {\n            buttons.appendChild(A.command('✓ 确认已到位（完成）'", expect: FB2_REVIEW, expectFailure: '[fb2-task-flags]' },
    // F4：已生效又发起新版（H1：立项卡 / 抽屉）。FB-2b LOW-15：原名 step6-effective-card-shows-unapproved-as-current 与实际行为不符——它删的是「已生效 vN（当前依据）」那一行，改名为 fb2-effective-card-drops-effective-line；
    //   另加 isDone 变异：新版待确认时仍把卡片当作已完成（FB-2b M-3 / LOW-8）
    { id: 'fb2-gate-card-done-ignores-pending', file: 'sysbuild-content.js', from: "function compactGateCard(cfg, detail, node, matCard, confCard, data, packageData, c) {\n        const pkg = (packageData.packages || []).find((item) => item.type === confCard.key && item.batch_id === confCard.batch_id);\n        const pending = pkg?.versions?.find((v) => v.status === 'pending') || null;\n        const draftVer = pkg?.versions?.find((v) => v.status === 'draft') || null;\n        const effective = pkg?.versions?.find((v) => v.status === 'effective') || null;\n        const activeVer = pending || effective || draftVer || null;\n        const isDone = !!effective && !pending;", to: "function compactGateCard(cfg, detail, node, matCard, confCard, data, packageData, c) {\n        const pkg = (packageData.packages || []).find((item) => item.type === confCard.key && item.batch_id === confCard.batch_id);\n        const pending = pkg?.versions?.find((v) => v.status === 'pending') || null;\n        const draftVer = pkg?.versions?.find((v) => v.status === 'draft') || null;\n        const effective = pkg?.versions?.find((v) => v.status === 'effective') || null;\n        const activeVer = pending || effective || draftVer || null;\n        const isDone = !!effective;", expect: FB2_EFFECTIVE, expectFailure: '[step6-card-effective-state]' },
    { id: 'fb2-effective-card-drops-effective-line', file: 'sysbuild-content.js', from: "if (effective) {\n                lines.unshift(A.el('span', 'sbui-current-basis'", to: "if (false) {\n                lines.unshift(A.el('span', 'sbui-current-basis'", expect: FB2_EFFECTIVE, expectFailure: '[step6-card-effective-state]' },
    { id: 'fb2-drawer-effective-note-missing', file: 'sysbuild-content.js', from: 'if (!effective || !pending) return null;', to: 'return null;', expect: FB2_EFFECTIVE, expectFailure: '[fb2-drawer-effective-note]' },
    { id: 'fb2-archive-lock-wrong-event', file: 'sysbuild-entries.js', from: "body: { expected_event_id: expectedEventId } }", to: "body: { expected_event_id: expectedEventId + 1 } }", expect: FB2_ARCHIVE, expectFailure: '[fb2-archive-lock-binding]' },
    { id: 'fb2-archive-checkbox-always', file: 'sysbuild-entries.js', from: "canArchive === true ? { name: 'historical_archive'", to: "true ? { name: 'historical_archive'", expect: FB2_ARCHIVE, expectFailure: '[fb2-archive-checkbox-gate]' },
    { id: 'fb2-raw-ack-drops-version', file: 'sysbuild-content.js', from: "raw-requirements/ack', { method: 'POST', body: { version_id: shownRawVersionId } }", to: "raw-requirements/ack', { method: 'POST', body: {} }", expect: FB2_RAW, expectFailure: '[fb2-raw-ack-version]' },
    { id: 'fb2-raw-return-drops-version', file: 'sysbuild-content.js', from: "body: { reason, version_id: versionId } }", to: "body: { reason } }", expect: FB2_RAW, expectFailure: '[fb2-raw-return-version]' },
    { id: 'fb2-task-env-badge-missing', file: 'sysbuild-work.js', from: 'if (A.testEnvBadge) bar.appendChild(A.testEnvBadge(env));', to: 'void 0;', expect: FB2_TASKENV, expectFailure: '[fb2-task-env-badge]' },
    { id: 'fb2-e2e-notify-no-basis', file: 'sysbuild-content.js', from: 'body.basis_version_id = curState.latest_basis_version_id;', to: 'void curState.latest_basis_version_id;', expect: FB2_E2E_INIT, expectFailure: '[fb2-e2e-notify-body]' },
    // FB-2h T20：一键发起的提交不带保存回包的修订（保存与发起失去「提交的就是刚保存的这一版」的绑定）——落在 [fb2-e2e-overall-revision]（759 号日志：只有本用例判红）
    { id: 'fb2h-e2e-overall-submit-omits-revision', file: 'sysbuild-packages.js', from: 'body: submitBody(savedRevision, planDigest) }, c), true);\n        return { id: savedId', to: 'body: submitBody(undefined, planDigest) }, c), true);\n        return { id: savedId', expect: FB2_E2E_OVERALL, expectFailure: '[fb2-e2e-overall-revision]' },
    { id: 'fb2-e2e-overall-drops-material', file: 'sysbuild-packages.js', from: 'keptIds.push(reqVerId);\n            const nextSnapshot = Object.assign({}, freshVer.snapshot_json, {\n                text,\n                material_version_ids: Array.from(new Set(keptIds)),\n            });\n            await expectation.check(', to: 'void reqVerId;\n            const nextSnapshot = Object.assign({}, freshVer.snapshot_json, {\n                text,\n                material_version_ids: Array.from(new Set(keptIds)),\n            });\n            await expectation.check(', expect: FB2_E2E_OVERALL, expectFailure: '[fb2-e2e-overall-patch-material]' }, // FB-2f T16：改指保存请求体的新标签（原指向发起之后才读的冻结快照）
    // FB-2b
    { id: 'fb2-notify-draft-reuses-frozen-path', file: 'sysbuild-content.js', from: 'if (initiationReusePath(curState)) {\n                                if (curState.frozen_basis_ok === false)', to: 'if (curState.package_version) {\n                                if (curState.frozen_basis_ok === false)', expect: FB2_NOTIFY_DRAFT, expectFailure: '[fb2-notify-draft-body]' },
    // FB-2c A-LOW-8：还原修复前的写法——409 后只重读名单、刷名单、提示原因，不重绘依据区
    { id: 'fb2-notify-409-refreshes-roster-only', file: 'sysbuild-content.js', from: "await A.renderThenNotice(cc, (sourceChanged ? '来源已变更，请先重新查看来源再发送\\n' : '') + A.errorText(err), true);", to: "                                    curState = await A.request('/projects/' + detail.project.id + '/initiation/notifications', null, cc); A.assertCurrent(cc); renderRoster(); A.notice(A.errorText(err), true);", expect: FB2_NOTIFY_409, expectFailure: '[fb2-notify-409-refresh]' },
    { id: 'fb2-notify-body-wrong-basis-after-409', file: 'sysbuild-content.js', from: 'body.basis_version_id = curState.latest_basis_version_id;', to: 'body.basis_version_id = Number(curState.latest_basis_version_id) - ((window.__fb2NotifySeq = (window.__fb2NotifySeq || 0) + 1) > 1 ? 1 : 0);', expect: FB2_NOTIFY_409, expectFailure: '[fb2-notify-409-retry-body]' }, // FB-2h M2：只让第二次及之后的请求带错编号（首次请求体已有独立标签 fb2-notify-409-first-body-basis 在前，原写法会让首次请求先判红、重试标签永远不是首个失败点）
    { id: 'fb2-notify-body-not-the-shown-basis', file: 'sysbuild-content.js', from: 'body.basis_version_id = curState.latest_basis_version_id;', to: 'body.basis_version_id = Number(curState.latest_basis_version_id) + 1;', expect: FB2_BASIS_SKIPPED, expectFailure: '[fb2-basis-skipped-send-body]' },
    { id: 'fb2-notify-state-drift-roster-only', file: 'sysbuild-content.js', from: "if (rr.drifted) { await A.renderThenNotice(cc, message[0] + '\\n' + STATE_CHANGED_SUFFIX, message[1]); return; }\n                            if (rr.applied) renderRoster();", to: "if (rr.applied) renderRoster();", expect: FB2_NOTIFY_DRIFT, expectFailure: '[fb2-notify-state-drift]' },
    // FB-2d MED-1：漂移分支丢本次结果（只剩后缀）
    { id: 'fb2-notify-drift-drops-result', file: 'sysbuild-content.js', from: "await A.renderThenNotice(cc, message[0] + '\\n' + STATE_CHANGED_SUFFIX, message[1]);", to: 'await A.renderThenNotice(cc, STATE_CHANGED_SUFFIX, message[1]);', expect: FB2_NOTIFY_DRIFT, expectFailure: '[fb2-notify-state-drift]' },
    // FB-2d MED-1：键收窄被还原（复用路径仍把最新依据放进键，他人补传依据就触发重绘）
    { id: 'fb2-notify-key-includes-latest', file: 'sysbuild-content.js', from: "s.frozen_basis_version_id ?? null, s.frozen_basis_ok ?? null, confirmRowsKey(s)]);", to: "s.frozen_basis_version_id ?? null, s.frozen_basis_ok ?? null, confirmRowsKey(s), s.latest_basis_version_id ?? null]);", expect: FB2_NOTIFY_NARROW, expectFailure: '[fb2-notify-key-narrow]' },
    // FB-2d LOW-1：查已读分支的漂移检查删除
    { id: 'fb2-notify-read-drift-roster-only', file: 'sysbuild-content.js', from: "if (rr.drifted) { await A.renderThenNotice(cc, readNotice + '\\n' + STATE_CHANGED_SUFFIX); return; }\n                            if (rr.applied) renderRoster();", to: "if (rr.applied) renderRoster();", expect: FB2_READ_DRIFT, expectFailure: '[fb2-notify-read-drift]' },
    // FB-2d LOW-2：本窗口新建的草稿不记 revision（还原成 createdNow 就直接返回）
    // 已删除变异 fb2-quick-created-draft-not-recorded（FB-2g 第二节 G7 裁定）：它守的那一行（建草稿后用建后首次读取的修订回填 own.revision）已被 G7 改写成 sysbuild-packages.js draftExpectation.check 里的分支（建草稿回包的修订在 created() 就记下），原锚点不再存在、兜底分支在 FB2_QUICK_STALE 场景里走不到；语义由 fb2g-created-revision-not-recorded（FB2G_CREATE_REV）接替。
    // FB-2d LOW-3：原地确认 409 的追加部分删除 / 还原成恒追加（errorText 恒非空）
    { id: 'fb2-confirm-409-drops-server-reason', file: 'sysbuild-content.js', from: "(serverReason ? '\\n' + A.errorText(err) : '')", to: "''", expect: FB2_CONFIRM_409, expectFailure: '[fb2-confirm-409-reason]' },
    { id: 'fb2-confirm-409-always-appends', file: 'sysbuild-content.js', from: "(serverReason ? '\\n' + A.errorText(err) : '')", to: "(A.errorText(err) ? '\\n' + A.errorText(err) : '')", expect: FB2_CONFIRM_409, expectFailure: '[fb2-confirm-409-no-reason]' },
    { id: 'fb2-basis-unsendable-send-enabled', file: 'sysbuild-content.js', from: 'const canSend = r.can_send === true && !basisSendBlock;', to: 'const canSend = r.can_send === true;', expect: FB2_BASIS_UNSENDABLE, expectFailure: '[fb2-basis-unsendable-missing]' },
    { id: 'fb2-basis-missing-id-not-flagged', file: 'sysbuild-content.js', from: '} else if (!sendMat) {', to: '} else if (false) {', expect: FB2_BASIS_UNSENDABLE, expectFailure: '[fb2-basis-unsendable-missing]' },
    { id: 'fb2-basis-empty-id-not-flagged', file: 'sysbuild-content.js', from: 'if (!sendId) {\n                    // FB-2c A-LOW-1', to: 'if (false) {\n                    // FB-2c A-LOW-1', expect: FB2_BASIS_UNSENDABLE, expectFailure: '[fb2-basis-unsendable-empty]' },
    { id: 'fb2-basis-area-shows-latest-not-sent', file: 'sysbuild-content.js', from: 'const shownMat = sendMat || latestMat;', to: 'const shownMat = latestMat;', expect: FB2_BASIS_SKIPPED, expectFailure: '[fb2-basis-skipped]' },
    { id: 'fb2-version-panel-title-ignores-withdrawn', file: 'sysbuild-packages.js', from: "const panelState = wasWithdrawn ? '已撤回' : endUnknown", to: "const panelState = false ? '已撤回' : endUnknown", expect: FB2_WITHDRAWN, expectFailure: '[fb2-version-withdrawn-panel-title]' },
    { id: 'fb2-packages-list-ignores-withdrawn', file: 'sysbuild-packages.js', from: "v.status === 'superseded' && v.withdrawn_at ? '已撤回'", to: "false ? '已撤回'", expect: FB2_WITHDRAWN, expectFailure: '[fb2-packages-list-withdrawn]' },
    { id: 'fb2-version-end-unknown-claims-conclusion', file: 'sysbuild-packages.js', from: "const endUnknown = data.version.status === 'superseded' && !data.version.effective_at && !endKnown && !wasWithdrawn;", to: 'const endUnknown = false;', expect: FB2_WITHDRAWN, expectFailure: '[fb2-version-end-unknown]' },
    { id: 'fb2-version-superseded-after-effective-ended-step', file: 'sysbuild-packages.js', from: 'const supersededAfterEffective = st === \'superseded\' && !withdrawnEnd && !!data.version.effective_at;', to: 'const supersededAfterEffective = false;', expect: FB2_PLAN_EFFECTIVE, expectFailure: '[fb2-version-superseded-after-effective]' },
    { id: 'fb2-version-never-effective-treated-as-effective', file: 'sysbuild-packages.js', from: "!withdrawnEnd && !!data.version.effective_at;", to: '!withdrawnEnd && true;', expect: FB2_PLAN_EFFECTIVE, expectFailure: '[fb2-version-superseded-never-effective]' },
    { id: 'fb2-quick-retry-keeps-open-revision', file: 'sysbuild-packages.js', from: 'saved(id, revision) { own = { id, revision: revision || null }; },', to: 'saved() {},', expect: FB2_QUICK_RETRY, expectFailure: '[fb2-quick-retry]' },
    { id: 'fb2-version-page-withdrawn-as-effective', file: 'sysbuild-packages.js', from: "wasWithdrawn ? '该版已撤回，未生效'", to: "false ? '该版已撤回，未生效'", expect: FB2_WITHDRAWN, expectFailure: '[fb2-version-withdrawn]' },
    { id: 'fb2-version-page-ignores-withdrawn-at', file: 'sysbuild-packages.js', from: 'if (ver.withdrawn_at) wasWithdrawn = true;', to: 'if (false) wasWithdrawn = true;', expect: FB2_WITHDRAWN, expectFailure: '[fb2-version-withdrawn]' },
    { id: 'fb2-version-page-superseded-as-withdrawn', file: 'sysbuild-packages.js', from: 'if (ver.withdrawn_at) wasWithdrawn = true;', to: 'wasWithdrawn = true;', expect: FB2_PLAN_EFFECTIVE, expectFailure: '[fb2-version-superseded-not-withdrawn]' },
    { id: 'fb2-plan-card-drops-effective-line', file: 'sysbuild-content.js', from: "            if (effective) {\n                content.push(A.append(A.el('div', 'sbui-material-summary'), [", to: "            if (false) {\n                content.push(A.append(A.el('div', 'sbui-material-summary'), [", expect: FB2_PLAN_EFFECTIVE, expectFailure: '[fb2-plan-card-effective-state]' },
    { id: 'fb2-plan-card-done-ignores-pending', file: 'sysbuild-content.js', from: "function compactPlanConfirmCard(detail, node, reqCard, planCard, packageData, c) {\n        const pkg = (packageData.packages || []).find((item) => item.type === 'overall' && item.batch_id === null);\n        const pending = pkg?.versions?.find((v) => v.status === 'pending') || null;\n        const draftVer = pkg?.versions?.find((v) => v.status === 'draft') || null;\n        const effective = pkg?.versions?.find((v) => v.status === 'effective') || null;\n        const activeVer = pending || effective || draftVer || null;\n        const isDone = !!effective && !pending;", to: "function compactPlanConfirmCard(detail, node, reqCard, planCard, packageData, c) {\n        const pkg = (packageData.packages || []).find((item) => item.type === 'overall' && item.batch_id === null);\n        const pending = pkg?.versions?.find((v) => v.status === 'pending') || null;\n        const draftVer = pkg?.versions?.find((v) => v.status === 'draft') || null;\n        const effective = pkg?.versions?.find((v) => v.status === 'effective') || null;\n        const activeVer = pending || effective || draftVer || null;\n        const isDone = !!effective;", expect: FB2_PLAN_EFFECTIVE, expectFailure: '[fb2-plan-card-effective-state]' },
    { id: 'fb2-gate-overview-done-ignores-pending', file: 'sysbuild-packages.js', from: 'const isDone = !!effective && !pendingNew;', to: 'const isDone = !!effective;', expect: FB2_PLAN_EFFECTIVE, expectFailure: '[fb2-gate-overview-effective-pending]' },
    { id: 'fb2-todo-omitted-says-calm', file: 'sysbuild-page.js', from: 'if (!parts.length && omittedTotal === 0) {', to: 'if (!parts.length) {', expect: FB2_TODO, expectFailure: '[fb2-todo-omitted]' },
    // ── FB-2e ──
    // F17：被截待办逐类入口还原成「只挂第一类的入口」
    { id: 'fb2e-todo-omitted-single-entry', file: 'sysbuild-page.js', from: "A.link((omittedLabels[x.category] || x.category) + ' ' + x.n + ' 项', omittedTargets[x.category] || { project: id, tab: 'overview' }),", to: "A.link((omittedLabels[x.category] || x.category) + ' ' + x.n + ' 项', omittedTargets[omitted[0].category]),", expect: FB2_TODO, expectFailure: '[fb2-todo-omitted]' },
    // F1：发送请求不带页面所见的立项版本编号（复用路径 / 自动建包路径各一条）
    { id: 'fb2e-notify-reuse-omits-version', file: 'sysbuild-content.js', from: 'body.expected_package_version_id = curState.package_version.id;', to: 'void curState.package_version.id;', expect: FB2E_REQ_BODY, expectFailure: '[fb2e-notify-reuse-version]' },
    { id: 'fb2e-notify-auto-omits-version', file: 'sysbuild-content.js', from: 'body.expected_package_version_id = null;', to: 'void 0;', expect: FB2E_REQ_BODY, expectFailure: '[fb2e-notify-auto-null-version]' },
    // F1 渲染期：两份读取对不上时不置灰
    { id: 'fb2e-reads-disagree-not-checked', file: 'sysbuild-content.js', from: 'if (readsDisagree) {', to: 'if (false) {', expect: FB2E_READS_DISAGREE, expectFailure: '[fb2e-reads-disagree-unsendable]' },
    // F2：确认状态不进页面状态键
    { id: 'fb2e-confirm-state-not-in-key', file: 'sysbuild-content.js', from: 's.frozen_basis_ok ?? null, confirmRowsKey(s)]);', to: 's.frozen_basis_ok ?? null]);', expect: FB2E_CONFIRM_STATE, expectFailure: '[fb2e-confirm-state-redraw]' },
    // F4：忙标记缺失 / 输入不锁 / 409 后重新放开
    { id: 'fb2e-inline-busy-marker-missing', file: 'sysbuild-content.js', from: "submitBtn.dataset.submitting = 'true';", to: 'void 0;', expect: FB2E_INLINE_LOCK, expectFailure: '[fb2e-inline-busy-drawer]' },
    { id: 'fb2e-inline-inputs-not-locked', file: 'sysbuild-content.js', from: 'lockInputs(true);', to: 'void 0;', expect: FB2E_INLINE_LOCK, expectFailure: '[fb2e-inline-inputs-locked]' },
    { id: 'fb2e-inline-409-reenables', file: 'sysbuild-content.js', from: 'expired = true;', to: 'expired = false; lockInputs(false);', expect: FB2E_INLINE_LOCK, expectFailure: '[fb2e-inline-409-locked]' },
    // F8a / F8b：没有 409 的专门处理（还原成只在表单里显示错误、弹窗不关、页面不重绘）
    { id: 'fb2e-raw-return-no-409-handling', file: 'sysbuild-content.js', from: "try { await A.request('/nodes/' + node.id + '/materials/raw-requirements/return', { method: 'POST', body: { reason, version_id: versionId } }, cc); } catch (err) { if (await reloadOnConflict(err, cc)) return; throw err; }", to: "await A.request('/nodes/' + node.id + '/materials/raw-requirements/return', { method: 'POST', body: { reason, version_id: versionId } }, cc);", expect: FB2E_CONFLICT_409, expectFailure: '[fb2e-conflict-raw-return]' },
    { id: 'fb2e-review-no-409-handling', file: 'sysbuild-work.js', from: "try { await A.request('/tasks/' + task.id + '/review', { method: 'POST', body: { decision, text: v.text || null, attachment_ids, expected_submission_event_id: expected } }, cc); } catch (err) {\n                if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }\n                throw err;\n            }", to: "await A.request('/tasks/' + task.id + '/review', { method: 'POST', body: { decision, text: v.text || null, attachment_ids, expected_submission_event_id: expected } }, cc);", expect: FB2E_CONFLICT_409, expectFailure: '[fb2e-conflict-review]' },
    // FB-2g 第三节 X2：窄变异——保留「关弹窗 + 提示服务端原因」，只去掉重绘（页面停在旧内容），红灯落在「等到最新内容」那一步
    { id: 'fb2g-conflict-review-no-redraw', file: 'sysbuild-work.js', from: "if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }\n                throw err;\n            }\n            await A.renderThenNotice(cc, isApprove ?", to: "if (err && err.status === 409 && A.valid(cc)) { A.notice(A.errorText(err), true); return; }\n                throw err;\n            }\n            await A.renderThenNotice(cc, isApprove ?", expect: FB2E_CONFLICT_409, expectFailure: '[fb2e-conflict-review]' },
    { id: 'fb2g-conflict-archive-lock-no-redraw', file: 'sysbuild-entries.js', from: "if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }\n                throw err;\n            }\n            await A.renderThenNotice(cc, '已设为历史留痕归档", to: "if (err && err.status === 409 && A.valid(cc)) { A.notice(A.errorText(err), true); return; }\n                throw err;\n            }\n            await A.renderThenNotice(cc, '已设为历史留痕归档", expect: FB2E_CONFLICT_409, expectFailure: '[fb2e-conflict-archive-lock]' },
    { id: 'fb2e-archive-lock-no-409-handling', file: 'sysbuild-entries.js', from: "try { await A.request('/entries/' + e.id + '/archive-lock', { method: 'POST', body: { expected_event_id: expectedEventId } }, cc); } catch (err) {\n                if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }\n                throw err;\n            }", to: "await A.request('/entries/' + e.id + '/archive-lock', { method: 'POST', body: { expected_event_id: expectedEventId } }, cc);", expect: FB2E_CONFLICT_409, expectFailure: '[fb2e-conflict-archive-lock]' },
    // F11：还原成「列表里没找到草稿就新建」（不核绑定的草稿）
    { id: 'fb2e-quick-draft-rebuilds', file: 'sysbuild-packages.js', from: "await expectation.assertIdentity(listedDraft, cc);\n            let packageId = pkg ? pkg.id : null;\n            if (!packageId) {\n                const createdPkg = await A.request('/projects/' + detail.project.id + '/packages', { method: 'POST', body: { type: 'overall' } }, cc);", to: "let packageId = pkg ? pkg.id : null;\n            if (!packageId) {\n                const createdPkg = await A.request('/projects/' + detail.project.id + '/packages', { method: 'POST', body: { type: 'overall' } }, cc);", expect: FB2E_QUICK_GONE, expectFailure: '[fb2e-quick-draft-gone]' },
    // F12：还原成点击时现读最新草稿再写
    { id: 'fb2e-select-latest-reads-at-click', file: 'sysbuild-packages.js', from: "await guardRevision(cc, () => A.request('/package-versions/' + v.version.id, { method: 'PATCH', body: draftBody({ ...v.snapshot_json, material_version_ids: Array.from(new Set(ids)) }, openRevision) }, cc));", to: "const fresh = await A.request('/package-versions/' + v.version.id, null, cc);\n                const freshIds = Array.from(new Set([...(fresh.snapshot_json.material_version_ids || []), latest.id]));\n                await guardRevision(cc, () => A.request('/package-versions/' + v.version.id, { method: 'PATCH', body: draftBody({ ...fresh.snapshot_json, material_version_ids: freshIds }, fresh.version.revision) }, cc));", expect: FB2E_SELECT_LATEST, expectFailure: '[fb2e-select-latest-revision]' },
    // F18：复核提醒不带所见提交 / 遇无 block_code 的 409 不重绘
    { id: 'fb2e-review-remind-omits-binding', file: 'sysbuild-work.js', from: 'if (reviewNotify === true && expectedSubmissionEventId) body.expected_submission_event_id = expectedSubmissionEventId;', to: 'void expectedSubmissionEventId;', expect: FB2E_REVIEW_REMIND, expectFailure: '[fb2e-review-remind-binding]' },
    { id: 'fb2e-review-remind-409-not-handled', file: 'sysbuild-work.js', from: '|| (reviewNotify === true && err.status === 409))) {', to: ')) {', expect: FB2E_REVIEW_REMIND, expectFailure: '[fb2e-review-remind-409]' },
    // F20：重绘失败时不补后缀（还原成原判据：只看视图是否仍是当前）
    { id: 'fb2e-redraw-failed-no-suffix', file: 'sysbuild-ui.js', from: "notice(shown.text + '（页面刷新失败，请手动刷新）' + (redraw.errorText ? '\\n' + redraw.errorText : ''), shown.tone);", to: "notice(shown.text + (redraw.errorText ? '\\n' + redraw.errorText : ''), shown.tone);", expect: FB2E_REDRAW_FAIL, expectFailure: '[fb2e-redraw-failed-suffix]' },
    // F3 / F6：一条都没发出仍落到成功句 / 名单重读失败不补尾巴
    { id: 'fb2e-notify-not-sent-says-sent', file: 'sysbuild-content.js', from: ": !s.sent ? ['本次未向「' + nameClean + '」发出通知：' + notSentReason, true]", to: ": false ? ['本次未向「' + nameClean + '」发出通知：' + notSentReason, true]", expect: FB2E_NOTIFY_RESULT, expectFailure: '[fb2e-notify-not-sent]' },
    // R4：未发出句尾不补「立项确认已发起」 / 跳过原因还原成「当前无需发送」
    { id: 'fb2e-notify-not-sent-drops-started-tail', file: 'sysbuild-content.js', from: "if (!s.sent && resp.submitted === true) message[0] += '（立项确认已发起）';", to: 'void 0;', expect: FB2E_NOTIFY_RESULT, expectFailure: '[fb2e-notify-skipped-started]' }, // FB-2g G5：追加统一放在主句生成之后，from 随之改写
    { id: 'fb2e-notify-skipped-says-no-need', file: 'sysbuild-content.js', from: "'该人员暂不满足发送条件，可在「通知处理」查看原因'", to: "'该人员当前无需发送'", expect: FB2E_NOTIFY_RESULT, expectFailure: '[fb2e-notify-skipped-started]' },
    // R5：版本页撤回没有 409 的专门处理 / 独立确认页改发 409 后不置过期
    { id: 'fb2e-withdraw-no-409-handling', file: 'sysbuild-packages.js', from: "try { await A.request('/package-versions/' + data.version.id + '/withdraw', { method: 'POST', body: { reason: v.reason } }, cc); } catch (err) {\n                if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }\n                throw err;\n            }", to: "await A.request('/package-versions/' + data.version.id + '/withdraw', { method: 'POST', body: { reason: v.reason } }, cc);", expect: FB2E_WITHDRAW_409, expectFailure: '[fb2e-withdraw-409]' },
    { id: 'fb2e-reissue-409-not-expired', file: 'sysbuild-confirm.js', from: "reissueForm.dataset.expired = 'true';", to: 'void 0;', expect: FB2E_REISSUE_409, expectFailure: '[fb2e-reissue-409-expired]' },
    // R3：名单重读遇 403 / 404 被吞成「名单暂未刷新」
    { id: 'fb2e-roster-403-swallowed', file: 'sysbuild-content.js', from: 'if (err && (err.status === 403 || err.status === 404)) throw err;', to: 'void 0;', expect: FB2E_NOTIFY_RESULT, expectFailure: '[fb2e-roster-403-not-swallowed]' },
    { id: 'fb2e-notify-roster-stale-tail-dropped', file: 'sysbuild-content.js', from: "A.notice(message[0] + (rr.failed ? '\\n' + ROSTER_STALE_TAIL : ''), message[1]);", to: 'A.notice(message[0], message[1]);', expect: FB2E_NOTIFY_RESULT, expectFailure: '[fb2e-notify-roster-stale]' },
    // F14 / F15：置灰判据还原成「只看有原因的外部阻塞」/ 表单忙锁不认 data-submitting
    { id: 'fb2e-save-submit-not-disabled', file: 'sysbuild-packages.js', from: 'if (vData.actions.submit !== true && !isDraftContentBlock(vData.submit_block)) {', to: 'if (externalBlock) {', expect: FB2E_SAVE_SUBMIT, expectFailure: '[fb2e-save-submit-disabled]' },
    { id: 'fb2e-save-busy-lock-missing', file: 'sysbuild-ui.js', from: "busy || f.dataset.submitting === 'true' || ", to: 'busy || ', expect: FB2E_SAVE_SUBMIT, expectFailure: '[fb2e-save-busy-lock]' },
    // ── FB-2f 第一节：「点击时现读」类变异——在提交处理器发请求之前对同一资源读一次，请求体里的标识改用读到的最新值（「+999999」「丢字段」这两类现有变异打不到这种形态）──
    // T1a：抽屉原地确认提交前重读任务详情（会多写一条浏览记录）；请求体仍带展开时的修订，只靠详情读取次数拦
    { id: 'fb2f-inline-decide-rereads', file: 'sysbuild-content.js', from: "const res = await A.request('/confirm-tasks/' + taskData.task.id + '/decide', {", to: "await A.request('/confirm-tasks/' + taskData.task.id, null, c);\n                const res = await A.request('/confirm-tasks/' + taskData.task.id + '/decide', {", expect: FB2_CONFIRM, expectFailure: '[fb2-inline-no-reread-on-submit]' },
    // T1b：重读并用重读到的修订与对象版本提交（展开之后被改发时服务端会照收）
    { id: 'fb2f-inline-decide-fresh-revision', file: 'sysbuild-content.js', from: "const res = await A.request('/confirm-tasks/' + taskData.task.id + '/decide', {\n                    method: 'POST',\n                    body: {\n                        revision_id: taskData.revision.id,\n                        object_version_id: taskData.task.object_version_id,", to: "const freshTask = await A.request('/confirm-tasks/' + taskData.task.id, null, c);\n                const res = await A.request('/confirm-tasks/' + taskData.task.id + '/decide', {\n                    method: 'POST',\n                    body: {\n                        revision_id: freshTask.revision.id,\n                        object_version_id: freshTask.task.object_version_id,", expect: FB2F_INLINE_STALE, expectFailure: '[fb2f-inline-stale-binding]' },
    // T2：收悉 / 退回时现读最新版原始需求并用它的编号
    { id: 'fb2f-raw-ack-fresh-version', file: 'sysbuild-content.js', from: "try { await A.request('/nodes/' + node.id + '/materials/raw-requirements/ack', { method: 'POST', body: { version_id: shownRawVersionId } }, cc); } catch (err) {", to: "try { const freshMaterials = await A.request('/projects/' + detail.project.id + '/materials', null, cc); const freshRaw = (freshMaterials.materials.find((m) => m.material_key === 'raw-requirements').versions || []).slice().sort((a, b) => b.id - a.id)[0]; await A.request('/nodes/' + node.id + '/materials/raw-requirements/ack', { method: 'POST', body: { version_id: freshRaw.id } }, cc); } catch (err) {", expect: FB2F_RAW_STALE, expectFailure: '[fb2f-raw-ack-stale]' },
    { id: 'fb2f-raw-return-fresh-version', file: 'sysbuild-content.js', from: "try { await A.request('/nodes/' + node.id + '/materials/raw-requirements/return', { method: 'POST', body: { reason, version_id: versionId } }, cc); } catch (err) {", to: "try { const freshMaterials = await A.request('/projects/' + A.state.detail.project.id + '/materials', null, cc); const freshRaw = (freshMaterials.materials.find((m) => m.material_key === 'raw-requirements').versions || []).slice().sort((a, b) => b.id - a.id)[0]; await A.request('/nodes/' + node.id + '/materials/raw-requirements/return', { method: 'POST', body: { reason, version_id: freshRaw.id } }, cc); } catch (err) {", expect: FB2F_RAW_STALE, expectFailure: '[fb2f-raw-return-stale]' },
    // T3：上锁时现读登记的最新事件编号
    { id: 'fb2f-archive-lock-fresh-event', file: 'sysbuild-entries.js', from: "try { await A.request('/entries/' + e.id + '/archive-lock', { method: 'POST', body: { expected_event_id: expectedEventId } }, cc); } catch (err) {", to: "try { const freshEntry = await A.request('/entries/' + e.id, null, cc); await A.request('/entries/' + e.id + '/archive-lock', { method: 'POST', body: { expected_event_id: freshEntry.latest_event_id } }, cc); } catch (err) {", expect: FB2F_ARCHIVE_STALE, expectFailure: '[fb2f-archive-stale-binding]' },
    // T4：草稿保存（立项草稿编辑页的「保存本版草稿」）/ 发起（「发起本版确认」）时现读草稿修订
    { id: 'fb2f-draft-save-fresh-revision', file: 'sysbuild-packages.js', from: "await guardRevision(cc, () => A.request('/package-versions/' + v.version.id, { method: 'PATCH', body: draftBody(snapshot, openRevision) }, cc));", to: "const freshDraft = await A.request('/package-versions/' + v.version.id, null, cc);\n            await guardRevision(cc, () => A.request('/package-versions/' + v.version.id, { method: 'PATCH', body: draftBody(snapshot, freshDraft.version.revision) }, cc));", expect: FB2F_DRAFT_STALE, expectFailure: '[fb2f-draft-save-stale]' },
    { id: 'fb2f-draft-submit-fresh-revision', file: 'sysbuild-packages.js', from: "assertSavedDraft(); const openRevision = requireRevision(data.version.revision); await guardRevision(cc, () => A.request('/package-versions/' + data.version.id + '/submit', { method: 'POST', body: submitBody(openRevision, requirePlanDigest()) }, cc));", to: "assertSavedDraft(); const freshV = await A.request('/package-versions/' + data.version.id, null, cc); await guardRevision(cc, () => A.request('/package-versions/' + data.version.id + '/submit', { method: 'POST', body: submitBody(freshV.version.revision, requirePlanDigest()) }, cc));", expect: FB2F_DRAFT_STALE, expectFailure: '[fb2f-draft-submit-stale]' },
    // T5：复核决定时现读任务的最新提交事件
    { id: 'fb2f-review-fresh-submission', file: 'sysbuild-work.js', from: 'const expected = task.review?.latest_submission?.event_id;', to: "const expected = (await A.request('/tasks/' + task.id, null, cc)).task.review?.latest_submission?.event_id;", expect: FB2F_REVIEW_STALE, expectFailure: '[fb2f-review-stale-binding]' },
    // T6：点「发送通知」时现读立项状态（重读名单）再据此组请求体——首次请求带的不再是页面所见的依据
    // FB-2i B1（323 H1）：后端「重复插入意图」无法从前端单处变异，所以本条是等价变异（预筛 L1 注明）：行内「发送通知」请求不带 user_id（变成整名单发送：自动提交按常规建确认请求意图，另给知会行建知会意图），
    //   重试后意图条数多于「一次逐人发送新增 1 条」，红灯落在重试成功标签的条数断言上（不是分组唯一性断言——整名单发送各条意图的收件人 / 引用不同，分组仍各 1 条）
    { id: 'fb2i-notify-retry-sends-whole-roster', file: 'sysbuild-content.js', from: 'const body = { user_id: r.user_id };', to: 'const body = {};', expect: FB2_NOTIFY_409, expectFailure: '[fb2h-notify-409-retry-succeeds]' },
    { id: 'fb2f-notify-reads-state-at-click', file: 'sysbuild-content.js', from: 'const body = { user_id: r.user_id };', to: "curState = await A.request('/projects/' + detail.project.id + '/initiation/notifications', null, cc);\n                            const body = { user_id: r.user_id };", expect: FB2_NOTIFY_409, expectFailure: '[fb2-notify-409-first-body-basis]' }, // FB-2g 第三节 Y12 / 预筛 M2：点击时现读状态 = 首次请求就带最新依据（服务端也就不再 409），红灯落在首次请求体断言上；该断言放在「真实 409」之前，所以先于 [fb2-notify-409-refresh] 判红
    // ── FB-2f 第二节：声明门槛与决定提交 ──
    // T8：置灰条件改成「需要原因时只看原因、否则只看勾选」（抽屉 / 独立确认页各一条）
    { id: 'fb2f-inline-gate-reason-or-check', file: 'sysbuild-content.js', from: 'submitBtn.disabled = submitting || expired || !currentDecision || (needsCheck && !checkInput.checked) || (needsReason && !reasonInput.value.trim());', to: 'submitBtn.disabled = submitting || expired || !currentDecision || (needsReason ? !reasonInput.value.trim() : !checkInput.checked);', expect: FB2_CONFIRM, expectFailure: '[fb2f-inline-gate]' },
    { id: 'fb2f-page-gate-reason-or-check', file: 'sysbuild-confirm.js', from: "submit.disabled = checkbox.checked !== true || (d !== 'confirm' && !reason.value.trim());", to: "submit.disabled = d !== 'confirm' ? !reason.value.trim() : checkbox.checked !== true;", expect: FB2_PAGE, expectFailure: '[fb2f-page-gate]' },
    // T9：声明原文写死（不取详情回包里该决定的声明）
    { id: 'fb2f-inline-decide-text-hardcoded', file: 'sysbuild-content.js', from: 'checkbox_text: taskData.checkbox_texts[decision],', to: "checkbox_text: '我已阅读并确认本次内容',", expect: FB2_CONFIRM, expectFailure: '[fb2-decide-body]' },
    // T10：去掉点击处理器里的「未勾选声明」拦截（用例已人为去掉置灰，只剩这一层）
    { id: 'fb2f-inline-handler-gate-removed', file: 'sysbuild-content.js', from: "if (!checkInput.checked) { errLine.textContent = '请先勾选确认声明'; return; }", to: 'void 0;', expect: FB2F_INLINE_OBJECT, expectFailure: '[fb2f-inline-handler-gate]' },
    // FB-2g 第三节 Y13：门禁只去掉 return、提示照出——提示先到、请求随后才发出，只看「提示先到」会放过；红灯落在「提示之后不得发出 decide 请求」那条断言
    { id: 'fb2f-inline-handler-gate-return-dropped', file: 'sysbuild-content.js', from: "if (!checkInput.checked) { errLine.textContent = '请先勾选确认声明'; return; }", to: "if (!checkInput.checked) { errLine.textContent = '请先勾选确认声明'; }", expect: FB2F_INLINE_OBJECT, expectFailure: '[fb2f-inline-handler-gate]' },
    // T11：任何决定都带「确认认可」的声明原文
    { id: 'fb2f-inline-object-uses-confirm-text', file: 'sysbuild-content.js', from: 'checkbox_text: taskData.checkbox_texts[decision],', to: 'checkbox_text: taskData.checkbox_texts.confirm,', expect: FB2F_INLINE_OBJECT, expectFailure: '[fb2f-inline-object-body]' },
    // T19③：被截断待办的入口按类别核 href——意见类的入口指错页签
    { id: 'fb2f-todo-omitted-opinion-wrong-tab', file: 'sysbuild-page.js', from: "opinion: { project: id, tab: 'opinions' },", to: "opinion: { project: id, tab: 'plan' },", expect: FB2_TODO, expectFailure: '[fb2-todo-omitted]' },
    // T15：查已读之后恒整段重绘（不看立项状态有没有变）
    { id: 'fb2f-notify-read-always-redraws', file: 'sysbuild-content.js', from: "if (rr.drifted) { await A.renderThenNotice(cc, readNotice + '\\n' + STATE_CHANGED_SUFFIX); return; }", to: 'if (true) { await A.renderThenNotice(cc, readNotice); return; }', expect: FB2F_READ_NO_DRIFT, expectFailure: '[fb2f-read-no-drift]' },
    // T14：打开后 1.5 秒自动触发展开（读详情会写浏览记录）
    { id: 'fb2f-lazy-auto-expands-after-delay', file: 'sysbuild-content.js', from: "let opening = false;\n        const open = A.button('展开核对并确认', async () => {", to: "let opening = false;\n        setTimeout(() => { const auto = box.querySelector('button'); if (auto) auto.click(); }, 1500);\n        const open = A.button('展开核对并确认', async () => {", expect: FB2F_LAZY_IDLE, expectFailure: '[fb2f-lazy-idle-no-read]' },
    // ── FB-2f T13：直接标为完成 / 复核入口的显隐 ──
    { id: 'fb2f-task-complete-never-shown', file: 'sysbuild-work.js', from: 'if (task.actions?.complete === true) {', to: 'if (false) {', expect: FB2F_TASK_ACTIONS, expectFailure: '[fb2f-task-complete-visible]' },
    { id: 'fb2f-task-complete-always-shown', file: 'sysbuild-work.js', from: 'if (task.actions?.complete === true) {', to: 'if (true) {', expect: FB2F_TASK_ACTIONS, expectFailure: '[fb2f-task-complete-hidden-for-assignee]' },
    { id: 'fb2f-task-review-never-shown', file: 'sysbuild-work.js', from: "if (task.actions?.review === true) {\n            buttons.appendChild(A.command('✓ 确认已到位（完成）'", to: "if (false) {\n            buttons.appendChild(A.command('✓ 确认已到位（完成）'", expect: FB2F_TASK_ACTIONS, expectFailure: '[fb2f-task-review-visible]' },
    { id: 'fb2f-task-review-always-shown', file: 'sysbuild-work.js', from: "if (task.actions?.review === true) {\n            buttons.appendChild(A.command('✓ 确认已到位（完成）'", to: "if (true) {\n            buttons.appendChild(A.command('✓ 确认已到位（完成）'", expect: FB2F_TASK_ACTIONS, expectFailure: '[fb2f-task-review-hidden-for-assignee]' },
    // T32：失败原因不去结尾句号
    { id: 'fb2f-plan-partial-keeps-period', file: 'sysbuild-content.js', from: "A.errorText(err).replace(/。+$/, '') + '。以刷新后的计划为准。'", to: "A.errorText(err) + '。以刷新后的计划为准。'", expect: FB2F_PLAN_PARTIAL, expectFailure: '[fb2f-plan-partial-notice]' },
    // ── FB-2r Q11：周报带入——切换节点只提示、不删正文；带入时「已有内容只是空格也要换行」（FB-2f T28）──
    //   原来针对按文字匹配清除的变异（fb2e-report-import-substring-match、fb2h-* 歧义判据、fb2i-* 跨块 / 提示文案、fb2j-* 份数判据、fb2g-report-import-forward-order 等）随清除逻辑一并删除。
    { id: 'fb2f-report-import-newline-trim-condition', file: 'sysbuild-entries.js', from: "const inserted = (existing ? '\\n' : '') + block;", to: "const inserted = (existing.trim() ? '\\n' : '') + block;", expect: FB2R_REPORT_IMPORT_NOTE, expectFailure: '[fb2f-report-import-space-only]' },
    // 带入过、切换节点时不再给提示：首红 fb2r-report-import-note-shown
    { id: 'fb2r-report-import-note-dropped', file: 'sysbuild-entries.js', from: "if (hasImported) A.notice('上次带入的内容仍在正文里，请自行核对');", to: 'if (hasImported) void 0;', expect: FB2R_REPORT_IMPORT_NOTE, expectFailure: '[fb2r-report-import-note-shown]' },
    // 提示用错误样式：首红同一目标（提示文字全等 + 非错误样式）
    { id: 'fb2r-report-import-note-as-error', file: 'sysbuild-entries.js', from: "if (hasImported) A.notice('上次带入的内容仍在正文里，请自行核对');", to: "if (hasImported) A.notice('上次带入的内容仍在正文里，请自行核对', true);", expect: FB2R_REPORT_IMPORT_NOTE, expectFailure: '[fb2r-report-import-note-shown]' },
    // 没带入过也提示：首红 fb2r-report-import-no-note-without-import
    { id: 'fb2r-report-import-note-without-import', file: 'sysbuild-entries.js', from: "if (hasImported) A.notice('上次带入的内容仍在正文里，请自行核对');", to: "if (true) A.notice('上次带入的内容仍在正文里，请自行核对');", expect: FB2R_REPORT_IMPORT_NOTE, expectFailure: '[fb2r-report-import-no-note-without-import]' },
    // 切换节点时又去改正文（清空）：首红 fb2r-report-import-body-kept（正文与切换前逐字全等）
    { id: 'fb2r-report-import-body-cleared', file: 'sysbuild-entries.js', from: "if (hasImported) A.notice('上次带入的内容仍在正文里，请自行核对');", to: "if (hasImported) { doneControl.value = ''; A.notice('上次带入的内容仍在正文里，请自行核对'); }", expect: FB2R_REPORT_IMPORT_NOTE, expectFailure: '[fb2r-report-import-body-kept]' },
    // 提示之后不复位「带入过」标记：再切一次节点又提示一遍，首红 fb2r-report-import-note-once
    { id: 'fb2r-report-import-flag-not-reset', file: 'sysbuild-entries.js', from: '                hasImported = false;\n                const node = nodes.find((n) => String(n.id) === nodeControl.value);', to: '                const node = nodes.find((n) => String(n.id) === nodeControl.value);', expect: FB2R_REPORT_IMPORT_NOTE, expectFailure: '[fb2r-report-import-note-once]' },
    // FB-2r2 LOW-7：切换节点时对正文控件派发 input 事件（正文不变、提示照出）：首红 fb2r-report-import-no-input-event
    { id: 'fb2r-report-import-input-dispatched', file: 'sysbuild-entries.js', from: "if (hasImported) A.notice('上次带入的内容仍在正文里，请自行核对');", to: "if (hasImported) { A.notice('上次带入的内容仍在正文里，请自行核对'); doneControl.dispatchEvent(new Event('input', { bubbles: true })); }", expect: FB2R_REPORT_IMPORT_NOTE, expectFailure: '[fb2r-report-import-no-input-event]' },
    // FB-2s M2：没带入过时切换节点反而派发 input 事件（带入过的路径不变）：首红 fb2r-report-import-no-note-no-input-event（场景 ① 第一次切换之后）
    { id: 'fb2s-report-import-input-without-import', file: 'sysbuild-entries.js', from: "if (hasImported) A.notice('上次带入的内容仍在正文里，请自行核对');", to: "if (hasImported) A.notice('上次带入的内容仍在正文里，请自行核对'); else doneControl.dispatchEvent(new Event('input', { bubbles: true }));", expect: FB2R_REPORT_IMPORT_NOTE, expectFailure: '[fb2r-report-import-no-note-no-input-event]' },
    // FB-2s M3：只在切到空选项时才提示（具体节点之间切换不提示）：首红 fb2r-report-import-note-shown，且出在「带入后从具体节点切到另一具体节点」场景
    { id: 'fb2s-report-import-note-only-to-empty', file: 'sysbuild-entries.js', from: "if (hasImported) A.notice('上次带入的内容仍在正文里，请自行核对');", to: "if (hasImported && !nodeControl.value) A.notice('上次带入的内容仍在正文里，请自行核对');", expect: FB2R_REPORT_IMPORT_NOTE, expectFailure: '[fb2r-report-import-note-shown] 带入后从具体节点切到另一具体节点：切换之后没有出现提示' },
    // FB-2v LOW-7：提示只在正文非空时才出（把 hasImported 偷换成「正文现在有没有内容」）：首红 fb2r-report-import-note-shown，且出在场景 ⑥「带入后手动清空正文再切换节点」
    { id: 'fb2v-report-import-note-needs-body', file: 'sysbuild-entries.js', from: "if (hasImported) A.notice('上次带入的内容仍在正文里，请自行核对');", to: "if (hasImported && doneControl.value !== '') A.notice('上次带入的内容仍在正文里，请自行核对');", expect: FB2R_REPORT_IMPORT_NOTE, expectFailure: '[fb2r-report-import-note-shown] 带入后手动清空正文再切换节点：切换之后没有出现提示' },
    // ── FB-2f T27 / T19②：旧地址兜底 ──
    { id: 'fb2f-legacy-route-old-slash-regex', file: 'sysbuild-ui.js', from: "if ((legacySlash || params.has('todo') || params.has('help')) && !hasRouteParam) {", to: "if (/^#\\/.*\\b(todo|help)\\b/.test(location.hash) || ((params.has('todo') || params.has('help')) && !hasRouteParam)) {", expect: FB2_ROUTE, expectFailure: '[fb2f-legacy-route-keeps-current]' },
    { id: 'fb2f-legacy-route-help-param-dropped', file: 'sysbuild-ui.js', from: "|| params.has('todo') || params.has('help')) && !hasRouteParam) {", to: "|| params.has('todo')) && !hasRouteParam) {", expect: FB2_ROUTE, expectFailure: '[fb2f-legacy-routes-all]' },
    // ── FB-2f T30：意见类入口与任务结果的 409 处理（sysbuild-work.js，from 都带上相邻的请求行或字段使其在文件内唯一）──
    { id: 'fb2f-assess-409-unhandled', file: 'sysbuild-work.js', from: "expected_mode: opinion.actions.assess_mode } }, cc); } catch (err) {\n                if (err && err.status === 409 && A.valid(cc))", to: "expected_mode: opinion.actions.assess_mode } }, cc); } catch (err) {\n                if (err && err.status === 0 && A.valid(cc))", expect: FB2F_OPINION_409, expectFailure: '[fb2f-assess-409]' },
    { id: 'fb2f-assess-drops-expected-mode', file: 'sysbuild-work.js', from: 'attachment_ids, expected_mode: opinion.actions.assess_mode }', to: 'attachment_ids }', expect: FB2F_OPINION_409, expectFailure: '[fb2f-assess-409]' },
    // 初判：去掉「分类冲突不关表单」的排除条件 → 分类冲突也关弹窗、重绘，判红落在前一种（分类冲突）的标签上
    { id: 'fb2f-triage-category-409-closes-form', file: 'sysbuild-work.js', from: "err.status === 409 && !(err.body && err.body.field === 'category') && A.valid(cc)", to: 'err.status === 409 && A.valid(cc)', expect: FB2F_OPINION_409, expectFailure: '[fb2f-triage-category-409]' },
    // 初判：意见状态已变的 409 不特殊处理（弹窗留着、错误在表单里）
    { id: 'fb2f-triage-state-409-unhandled', file: 'sysbuild-work.js', from: "if (err && err.status === 409 && !(err.body && err.body.field === 'category')", to: "if (err && err.status === 0 && !(err.body && err.body.field === 'category')", expect: FB2F_OPINION_409, expectFailure: '[fb2f-triage-state-409]' },
    { id: 'fb2f-task-result-409-unhandled', file: 'sysbuild-work.js', from: "body: { status, text: v.text, attachment_ids, expected_review_event_id } }, cc); } catch (err) {\n                if (err && err.status === 409", to: "body: { status, text: v.text, attachment_ids, expected_review_event_id } }, cc); } catch (err) {\n                if (err && err.status === 0", expect: FB2F_OPINION_409, expectFailure: '[fb2f-task-result-409]' },
    { id: 'fb2f-cut-decide-409-unhandled', file: 'sysbuild-work.js', from: "if (proxy) body.expected_delegation_id = row.proxy_for.delegation_id;\n            try { await A.request(actionPath(opinion.id), { method: 'POST', body }, cc); } catch (err) {\n                if (err && err.status === 409", to: "if (proxy) body.expected_delegation_id = row.proxy_for.delegation_id;\n            try { await A.request(actionPath(opinion.id), { method: 'POST', body }, cc); } catch (err) {\n                if (err && err.status === 0", expect: FB2F_CUT_409, expectFailure: '[fb2f-cut-self-409]' },
    { id: 'fb2f-cut-proxy-drops-delegation', file: 'sysbuild-work.js', from: 'if (proxy) body.expected_delegation_id = row.proxy_for.delegation_id;', to: 'void 0;', expect: FB2F_CUT_409, expectFailure: '[fb2f-cut-proxy-409]' },
    // ── FB-2g 零、测试补遗（Z2 / Z3）──
    // Z2：任务按钮「按角色而不是按标志判断」。派单给的 complete 变异 to（`&& task.actions?.submit_review !== true`）实测在 PM 页就把「直接标为完成」藏掉（PM 页 submit_review 也为真），
    //   红在 [fb2f-task-complete-visible]、被判「变异异常」而不是命中目标 [fb2f-task-complete-flag-true]，所以 complete 与 review 都改用同一种 to：办理人看自己的任务时藏起来（assignee_user_id 等于当前登录人）——
    //   办理人页打了 actions.complete=true / actions.review=true 的替身仍被藏起来，PM 页不受影响，先过 visible 再红在 flag-true。
    //   review：to 取「办理人自己看自己的任务就藏起来」（task.assignee_user_id 等于当前登录人）——办理人页打了 actions.review=true 的替身仍被藏起来，PM 页不受影响，所以先过 visible 再红在 flag-true
    { id: 'fb2g-task-complete-by-role-not-flag', file: 'sysbuild-work.js', from: 'if (task.actions?.complete === true) {', to: 'if (task.actions?.complete === true && Number(task.assignee_user_id) !== Number(A.state.userId)) {', expect: FB2F_TASK_ACTIONS, expectFailure: '[fb2f-task-complete-flag-true]' },
    { id: 'fb2g-task-review-by-role-not-flag', file: 'sysbuild-work.js', from: "if (task.actions?.review === true) {\n            buttons.appendChild(A.command('✓ 确认已到位（完成）'", to: "if (task.actions?.review === true && Number(task.assignee_user_id) !== Number(A.state.userId)) {\n            buttons.appendChild(A.command('✓ 确认已到位（完成）'", expect: FB2F_TASK_ACTIONS, expectFailure: '[fb2f-task-review-flag-true]' },
    // Z3：代办表态在点击时现读代办对象（读最新意见里该部门的授权编号再带）——请求体带的就不是打开弹窗时所见的授权编号
    { id: 'fb2g-cut-proxy-reads-delegation-at-click', file: 'sysbuild-work.js', from: 'if (proxy) body.expected_delegation_id = row.proxy_for.delegation_id;', to: "if (proxy) { const freshOpinion = await A.request('/opinions/' + opinion.id, null, cc); body.expected_delegation_id = freshOpinion.opinion.approvals.find((x) => x.party_id === row.party_id).proxy_for.delegation_id; }", expect: FB2F_CUT_409, expectFailure: '[fb2f-cut-proxy-409]' },
    // ── FB-2g 第一节（立项通知链）──
    // G1：自动发起请求绑定来源——不带编号 / 不带修订 / 点击时现读 / 说明行缺失 / 说明不分来源 / 状态键不含来源
    { id: 'fb2g-source-omits-version', file: 'sysbuild-content.js', from: 'body.expected_source_version_id = autoSrc ? autoSrc.version_id : null;', to: 'void autoSrc;', expect: FB2G_SOURCE, expectFailure: '[fb2g-source-first-body]' },
    { id: 'fb2g-source-omits-revision', file: 'sysbuild-content.js', from: 'if (autoSrc) body.expected_source_revision = autoSrc.revision;', to: 'void 0;', expect: FB2G_SOURCE, expectFailure: '[fb2g-source-first-body]' },
    { id: 'fb2g-source-reads-at-click', file: 'sysbuild-content.js', from: 'const autoSrc = curState.auto_source || null;', to: "const autoSrc = (await A.request('/projects/' + detail.project.id + '/initiation/notifications', null, cc)).auto_source || null;", expect: FB2G_SOURCE, expectFailure: '[fb2g-source-first-body]' },
    { id: 'fb2g-source-line-missing', file: 'sysbuild-content.js', from: 'if (autoSrc) {\n                    const isDraftSrc', to: 'if (false) {\n                    const isDraftSrc', expect: FB2G_SOURCE, expectFailure: '[fb2g-source-line-draft]' },
    { id: 'fb2g-source-line-always-draft-wording', file: 'sysbuild-content.js', from: "const isDraftSrc = autoSrc.status === 'draft';", to: 'const isDraftSrc = true;', expect: FB2G_SOURCE, expectFailure: '[fb2g-source-line-previous]' },
    { id: 'fb2g-source-not-in-state-key', file: 'sysbuild-content.js', from: "autoSrc ? [autoSrc.version_id ?? null, autoSrc.revision ?? null, autoSrc.status === 'draft' ? 'draft' : 'previous'] : null]);", to: 'null]);', expect: FB2G_SOURCE, expectFailure: '[fb2g-source-key-drift]' },
    // G2：初始一致性比对不看状态
    { id: 'fb2g-reads-disagree-ignores-status', file: 'sysbuild-content.js', from: '|| (!!activeVer && (Number(activeVer.id) !== Number(stateVersion.id) || activeVer.status !== stateVersion.status));', to: '|| (!!activeVer && Number(activeVer.id) !== Number(stateVersion.id));', expect: FB2G_STATUS, expectFailure: '[fb2g-reads-disagree-status]' },
    // G3：renderRoster 画发送 / 查已读按钮时不看在途标记；操作开始时不置位 / 不重画；不挂忙标记；结束后不放开
    { id: 'fb2g-roster-send-ignores-busy', file: 'sysbuild-content.js', from: 'if (rosterBusy > 0) sendBtn.disabled = true;', to: 'void 0;', expect: FB2G_BUSY, expectFailure: '[fb2g-busy-locks-other-buttons]' },
    { id: 'fb2g-roster-query-ignores-busy', file: 'sysbuild-content.js', from: 'if (rosterBusy > 0) queryBtn.disabled = true;', to: 'void 0;', expect: FB2G_BUSY, expectFailure: '[fb2g-busy-locks-other-buttons]' },
    { id: 'fb2g-roster-busy-not-set-at-start', file: 'sysbuild-content.js', from: "rosterBusy += 1;\n                rosterWrap.dataset.submitting = 'true';\n                try { renderRoster(); await work(cc); }", to: "rosterWrap.dataset.submitting = 'true';\n                try { await work(cc); }", expect: FB2G_BUSY, expectFailure: '[fb2g-busy-locks-other-buttons]' },
    { id: 'fb2g-roster-busy-no-nav-marker', file: 'sysbuild-content.js', from: "rosterWrap.dataset.submitting = 'true';", to: 'void 0;', expect: FB2G_BUSY, expectFailure: '[fb2g-busy-nav-lock]' },
    { id: 'fb2g-roster-busy-not-released', file: 'sysbuild-content.js', from: 'if (A.valid(c) && rosterWrap.isConnected) renderRoster();', to: 'void 0;', expect: FB2G_BUSY, expectFailure: '[fb2g-busy-released]' },
    // G4：错误语气不补「页面刷新失败」后缀（还原成原判据）；漂移后缀还原成「页面已刷新」
    { id: 'fb2g-redraw-failed-error-no-suffix', file: 'sysbuild-ui.js', from: "notice(shown.text + '（页面刷新失败，请手动刷新）' + (redraw.errorText ? '\\n' + redraw.errorText : ''), shown.tone);", to: "notice(shown.text + (shown.tone === true ? '' : '（页面刷新失败，请手动刷新）') + (redraw.errorText ? '\\n' + redraw.errorText : ''), shown.tone);", expect: FB2E_REDRAW_FAIL, expectFailure: '[fb2g-redraw-failed-error-suffix]' },
    { id: 'fb2g-state-changed-suffix-claims-refreshed', file: 'sysbuild-content.js', from: "const STATE_CHANGED_SUFFIX = '立项状态已变化，请核对刷新后的页面再继续。';", to: "const STATE_CHANGED_SUFFIX = '立项状态已变化，页面已刷新，请核对后再继续。';", expect: FB2_NOTIFY_DRIFT, expectFailure: '[fb2-notify-state-drift]' },
    // G5：「立项确认已发起」只在通用的「未发出」分支追加（失败 / 已发送过两类主句不追加）
    { id: 'fb2g-started-tail-only-generic-unsent', file: 'sysbuild-content.js', from: "if (!s.sent && resp.submitted === true) message[0] += '（立项确认已发起）';", to: "if (!s.sent && !s.failed && !s.already_sent && resp.submitted === true) message[0] += '（立项确认已发起）';", expect: FB2E_NOTIFY_RESULT, expectFailure: '[fb2g-notify-failed-started]' },
    // ═══ FB-2g 第二节（314 号 G7–G17）═══
    // G7：草稿期望值不记建草稿回包的初始修订（退回到「建后首次读取到什么就是什么」）
    { id: 'fb2g-created-revision-not-recorded', file: 'sysbuild-packages.js', from: 'created(id, revision) {\n                own = { id, revision: revision || null };', to: 'created(id, revision) {\n                own = { id, revision: null };', expect: FB2G_CREATE_REV, expectFailure: '[fb2g-created-revision-differs]' },
    // G8：上传缓存键丢掉补充说明 / 丢掉内容摘要
    { id: 'fb2g-upload-key-ignores-note', file: 'sysbuild-packages.js', from: "+ '#' + note : null);", to: ": null);", expect: FB2G_UPLOAD_KEY, expectFailure: '[fb2g-upload-note-new-version]' },
    { id: 'fb2g-upload-key-ignores-content', file: 'sysbuild-packages.js', from: "staged.map((s) => [s.sha256, s.name || ''])", to: "staged.map((s) => ['same', s.name || ''])", expect: FB2G_UPLOAD_KEY, expectFailure: '[fb2g-upload-new-content-new-version]' },
    // G9：发起请求不带关键排期摘要 / 打开弹窗不重读材料 / 版本页直接发起不带摘要
    { id: 'fb2g-quick-overall-omits-digest', file: 'sysbuild-packages.js', from: 'expectation.saved, openedPlanDigest);', to: 'expectation.saved);', expect: FB2G_DIGEST, expectFailure: '[fb2g-digest-sent-409]' },
    { id: 'fb2g-quick-overall-no-reread-on-open', file: 'sysbuild-packages.js', from: "materials = await A.request('/projects/' + detail.project.id + '/materials', null, lease);", to: 'void 0;', expect: FB2G_DIGEST, expectFailure: '[fb2g-open-rereads-materials]' },
    // FB-2i P2（322 M2）：两个发起入口取不到页面所见修订时不再「省略修订照发」
    { id: 'fb2i-top-submit-without-revision-guard', file: 'sysbuild-packages.js', from: 'const openRevision = requireRevision(data.version.revision); await guardRevision', to: 'const openRevision = data.version.revision; await guardRevision', expect: FB2G_DIGEST, expectFailure: '[fb2i-version-page-no-revision-top-no-request]' },
    { id: 'fb2i-combined-save-without-revision-guard', file: 'sysbuild-packages.js', from: 'const openRevision = requireRevision(vData.version.revision); // FB-2i P2', to: 'const openRevision = vData.version.revision; // FB-2i P2', expect: FB2G_DIGEST, expectFailure: '[fb2i-version-page-no-revision-combined-no-request]' },
    // FB-2i D1：三个只保存入口 + 快捷弹窗「打开时没有修订」各一条
    { id: 'fb2i-initiation-save-without-revision-guard', file: 'sysbuild-packages.js', from: 'const openRevision = requireRevision(v.version.revision); // FB-2i D1：只保存的入口', to: 'const openRevision = v.version.revision; // FB-2i D1：只保存的入口', expect: FB2E_SELECT_LATEST, expectFailure: '[fb2i-initiation-save-no-revision-no-request]' },
    { id: 'fb2i-select-latest-without-revision-guard', file: 'sysbuild-packages.js', from: 'const openRevision = requireRevision(v.version.revision); // FB-2i D1：同上', to: 'const openRevision = v.version.revision; // FB-2i D1：同上', expect: FB2E_SELECT_LATEST, expectFailure: '[fb2i-select-latest-no-revision-no-request]' },
    { id: 'fb2i-version-save-only-without-revision-guard', file: 'sysbuild-packages.js', from: 'const openRevision = requireRevision(data.version.revision); // FB-2i D1：同上', to: 'const openRevision = data.version.revision; // FB-2i D1：同上', expect: FB2G_DIGEST, expectFailure: '[fb2i-version-page-no-revision-save-only-no-request]' },
    { id: 'fb2i-quick-open-without-revision-continues', file: 'sysbuild-packages.js', from: 'if (b === open && !open.revision) await staleDraft(c, PAGE_INCOMPLETE);', to: 'if (b === open && !open.revision) void 0;', expect: FB2I_QUICK_OPEN_NO_REV, expectFailure: '[fb2i-quick-open-without-revision-stops]' },
    // FB-2j 327 H2 的证据是下面 fb2j-quick-open-revision-from-detail-reread（提交时重读草稿详情、拿重读到的修订顶替「打开时所见」），不是本条。
    //   本条（拿列表行的修订顶替）改的是列表接口的修订，替身不碰列表：修复前的测试结构（每次详情读取都删修订）下它同样判红，所以只是一条补充变异、不证明 H2 的修复生效（FB-2j 预筛 H-1）。
    { id: 'fb2j-quick-open-revision-from-reread', file: 'sysbuild-packages.js', from: 'if (b === open && !open.revision) await staleDraft(c, PAGE_INCOMPLETE);', to: 'if (b === open && !open.revision) open.revision = listedDraft ? listedDraft.revision : null;', expect: FB2I_QUICK_OPEN_NO_REV, expectFailure: '[fb2i-quick-open-without-revision-stops]' },
    // FB-2j 预筛 H-1（327 H2 的单点变异）：提交时重读草稿详情，拿重读到的修订顶替「打开时所见」；重读不到才停。
    //   修复前的结构（每次详情读取都删修订）下重读同样没有修订，仍停在 PAGE_INCOMPLETE 而存活；新结构只改写打开时那一次，重读是真实修订，顶替后一路放行（暂存 / 建材料版本 / 写草稿），首红在 fb2i-quick-open-without-revision-stops。
    { id: 'fb2j-quick-open-revision-from-detail-reread', file: 'sysbuild-packages.js', from: 'if (b === open && !open.revision) await staleDraft(c, PAGE_INCOMPLETE);', to: "if (b === open && !open.revision) { open.revision = ((await A.request('/package-versions/' + open.id, null, c)).version || {}).revision || null; if (!open.revision) await staleDraft(c, PAGE_INCOMPLETE); }", expect: FB2I_QUICK_OPEN_NO_REV, expectFailure: '[fb2i-quick-open-without-revision-stops]' },
    // FB-2i P5（322 L1）：发起阶段的修订冲突不再说明「保存已成功」
    { id: 'fb2i-combined-submit-conflict-generic-text', file: 'sysbuild-packages.js', from: "(afterSaved ? '本次保存已成功，之后草稿又发生变化，确认未发起' : '草稿已被他人修改，请刷新后重试')", to: "'草稿已被他人修改，请刷新后重试'", expect: FB2G_DIGEST, expectFailure: '[fb2i-combined-submit-conflict-after-save]' },
    { id: 'fb2i-first-save-conflict-claims-saved', file: 'sysbuild-packages.js', from: "(afterSaved ? '本次保存已成功，之后草稿又发生变化，确认未发起' : '草稿已被他人修改，请刷新后重试')", to: "'本次保存已成功，之后草稿又发生变化，确认未发起'", expect: FB2G_DIGEST, expectFailure: '[fb2i-combined-first-save-conflict-keeps-text]' },
    // FB-2i P4（322 M4）：来源「查看」链接与版本页的修订核对
    { id: 'fb2i-source-link-drops-revision', file: 'sysbuild-content.js', from: '? { seen_revision: autoSrc.revision } : {}', to: '? {} : {}', expect: FB2G_SOURCE, expectFailure: '[fb2i-source-link-carries-revision]' },
    // FB-2j 326 M3：版本页横幅拆成三种（状态已变化 / 无法核对 / 另一份修订）后，下面几条的锚点随之改写到对应的分支行
    { id: 'fb2i-version-page-never-warns', file: 'sysbuild-packages.js', from: "else if (data.version.revision !== seenRevision) seenBanner('mismatch',", to: "else if (false) seenBanner('mismatch',", expect: FB2G_SOURCE, expectFailure: '[fb2i-source-view-mismatch-notice]' },
    { id: 'fb2i-version-page-always-warns', file: 'sysbuild-packages.js', from: "else if (data.version.revision !== seenRevision) seenBanner('mismatch',", to: "else if (true) seenBanner('mismatch',", expect: FB2G_SOURCE, expectFailure: '[fb2i-source-view-mismatch-notice]' },
    // 缺修订的分支去掉：读回包没有修订时落到「另一份修订」比较（undefined !== 抽屉所见），出现的是错误的横幅，「无法核对」横幅等不到
    { id: 'fb2j-version-page-unverifiable-dropped', file: 'sysbuild-packages.js', from: "else if (typeof data.version.revision !== 'string' || !data.version.revision) seenBanner('unverifiable',", to: "else if (false) seenBanner('unverifiable',", expect: FB2G_SOURCE, expectFailure: '[fb2j-source-view-unverifiable-notice]' },
    // 「无法核对」横幅无条件出现（有修订也报）：首红在第一个目标——抽屉里旧链接对比当前修订时本该出「另一份修订」，却成了「无法核对」
    { id: 'fb2j-version-page-unverifiable-always', file: 'sysbuild-packages.js', from: "else if (typeof data.version.revision !== 'string' || !data.version.revision) seenBanner('unverifiable',", to: "else if (true) seenBanner('unverifiable',", expect: FB2G_SOURCE, expectFailure: '[fb2i-source-view-mismatch-notice]' },
    // 「状态已变化」分支去掉（非草稿的版本页对带修订的链接不提示）：首红在重试发送成功之后的状态变化目标
    { id: 'fb2j-version-page-state-changed-dropped', file: 'sysbuild-packages.js', from: "if (data.version.status !== 'draft') seenBanner('state-changed',", to: "if (false) seenBanner('state-changed',", expect: FB2G_SOURCE, expectFailure: '[fb2j-source-view-state-changed-notice]' },
    // FB-2j 预筛 H-2（327 H1 的单点变异）：只让「第 2 次渲染（409 之后的重绘）」吃到第 1 次渲染读到的旧状态（一次性标记，之后的渲染都用新读到的）。
    //   新结构里原抽屉在同一页上被 409 重绘后原地点重试，重试请求体仍带打开时的旧修订，首红在 fb2g-source-retry-body；
    //   修复前的结构在重试之前还会重新访问并重新打开抽屉（第 3 次以后的渲染读新状态），旧状态只存在于被丢掉的那次渲染，所以存活。
    { id: 'fb2j-source-redraw-gets-stale-state', file: 'sysbuild-content.js', from: 'let curState = initStateInitial;', to: 'let curState = (window.fb2jPrev && !window.fb2jUsed) ? (window.fb2jUsed = true, window.fb2jPrev) : initStateInitial; window.fb2jPrev = window.fb2jPrev || initStateInitial;', expect: FB2G_SOURCE, expectFailure: '[fb2g-source-retry-body]' },
    // 下一条（把首次渲染读到的来源缓存在 window 上、之后一直用它）只是补充：修复前的结构里 page.goto 只改 hash、同文档导航不重置 window，缓存会一直活着，旧结构同样判红，不证明 H1（预筛 H-2）
    { id: 'fb2j-source-handler-keeps-open-revision', file: 'sysbuild-content.js', from: 'const autoSrc = curState.auto_source || null;', to: 'window.fb2jFirstSource = window.fb2jFirstSource || curState.auto_source;\n                                const autoSrc = window.fb2jFirstSource || null;', expect: FB2G_SOURCE, expectFailure: '[fb2g-source-retry-body]' },
    // FB-2i 预筛 M1：来源是上一版时链接也带 seen_revision（去掉 isDraftSrc 判断）；版本页对非草稿也比较（去掉 status 判断，留着地址里的 seen_revision 比较）
    { id: 'fb2i-source-link-carries-revision-for-previous', file: 'sysbuild-content.js', from: 'isDraftSrc && typeof autoSrc.revision', to: 'typeof autoSrc.revision', expect: FB2G_SOURCE, expectFailure: '[fb2i-source-previous-no-banner]' },
    // FB-2j：旧的 fb2i-version-page-warns-for-non-draft（去掉草稿判断、非草稿也比较修订）改成它的反面：草稿也报「状态已变化」——草稿版本页的另一份修订横幅被盖掉，首红在 mismatch 目标
    { id: 'fb2j-version-page-state-changed-always', file: 'sysbuild-packages.js', from: "if (data.version.status !== 'draft') seenBanner('state-changed',", to: "if (true) seenBanner('state-changed',", expect: FB2G_SOURCE, expectFailure: '[fb2i-source-view-mismatch-notice]' },
    // FB-2j 预筛 M-2：mismatch 分支之后加兜底 else 误报「无法核对」——修订一致时也出现横幅，「没有任何修订横幅」的断言判红（首红在 mismatch 目标）
    { id: 'fb2j-version-page-fallthrough-unverifiable', file: 'sysbuild-packages.js', from: "else if (data.version.revision !== seenRevision) seenBanner('mismatch', '你在通知抽屉看到的是另一份修订，请回到抽屉重新核对后再发送');", to: "else if (data.version.revision !== seenRevision) seenBanner('mismatch', '你在通知抽屉看到的是另一份修订，请回到抽屉重新核对后再发送');\n            else seenBanner('unverifiable', '无法核对与抽屉所见是否一致，请返回重新核对');", expect: FB2G_SOURCE, expectFailure: '[fb2i-source-view-mismatch-notice]' },
    // FB-2j 预筛 LOW⑥：去掉「状态缺失 / 非已知状态归无法核对」这一支，缺状态的读回包被当成「状态已变化」
    { id: 'fb2j-version-page-bad-status-as-state-changed', file: 'sysbuild-packages.js', from: "if (!['draft', 'pending', 'effective', 'superseded', 'withdrawn'].includes(data.version.status)) seenBanner('unverifiable',", to: "if (false) seenBanner('unverifiable',", expect: FB2G_SOURCE, expectFailure: '[fb2j-source-view-bad-status-unverifiable]' },
    { id: 'fb2g-version-page-omits-digest', file: 'sysbuild-packages.js', from: "body: submitBody(openRevision, requirePlanDigest()) }", to: 'body: submitBody(openRevision, (requirePlanDigest(), undefined)) }', expect: FB2G_DIGEST, expectFailure: '[fb2g-version-page-digest]' },
    // G10 / G12：直接完成不带复核事件编号；提交复核首次不带（null 退回成省略）
    { id: 'fb2g-task-result-omits-review-event', file: 'sysbuild-work.js', from: 'const expected_review_event_id = task.review?.latest_review_event_id ?? null;', to: 'const expected_review_event_id = undefined;', expect: FB2G_TASK_RESULT, expectFailure: '[fb2g-result-bound-review-round]' },
    // FB-2h T3：页面所见的复核事件取成「最近一次提交事件」——没有退回时两者重合（原用例看不出），提交后被退回的任务上编号不同
    { id: 'fb2h-task-result-uses-submission-event', file: 'sysbuild-work.js', from: 'const expected_review_event_id = task.review?.latest_review_event_id ?? null;', to: 'const expected_review_event_id = task.review?.latest_submission?.event_id ?? task.review?.latest_review_event_id ?? null;', expect: FB2G_TASK_RESULT, expectFailure: '[fb2h-result-bound-reject-event]' },
    { id: 'fb2g-submit-review-omits-null-event', file: 'sysbuild-work.js', from: 'const body = { text: v.text, attachment_ids, expected_review_event_id: task.review?.latest_review_event_id ?? null };', to: 'const body = { text: v.text, attachment_ids, ...(task.review?.latest_review_event_id ? { expected_review_event_id: task.review.latest_review_event_id } : {}) };', expect: FB2G_SUBMIT_REVIEW_NULL, expectFailure: '[fb2g-submit-review-null-bound]' },
    // G11：上线 / 撤销遇 409 不关表单；撤销不带页面所见的上线事件
    { id: 'fb2g-golive-409-not-handled', file: 'sysbuild-plan.js', from: "expected_golive_event_id: seenGoliveId, ...stageEvents } }, cc); } catch (err) {\n                        if (err && err.status === 409 && A.valid(cc))", to: "expected_golive_event_id: seenGoliveId, ...stageEvents } }, cc); } catch (err) {\n                        if (err && err.status === 0 && A.valid(cc))", expect: FB2G_GOLIVE_409, expectFailure: '[fb2g-golive-409-closes]' },
    // FB-2h H7 / H1 / T4（上线与撤销）
    { id: 'fb2h-golive-omits-seen-event', file: 'sysbuild-plan.js', from: "expected_golive_event_id: seenGoliveId, ...stageEvents } }, cc); } catch (err) {", to: "...stageEvents } }, cc); } catch (err) {", expect: FB2G_GOLIVE_409, expectFailure: '[fb2g-golive-409-closes]' },
    { id: 'fb2h-golive-seen-null-dropped', file: 'sysbuild-plan.js', from: 'const seenGoliveId = seenGoliveEventId(data.batch);', to: 'const seenGoliveId = seenGoliveEventId(data.batch) ?? undefined;', expect: FB2G_GOLIVE_409, expectFailure: '[fb2g-golive-409-closes]' },
    { id: 'fb2h-golive-seen-ignores-revoke-event', file: 'sysbuild-plan.js', from: 'const seenGoliveId = seenGoliveEventId(data.batch);', to: "const seenGoliveId = data.batch.last_golive_event && data.batch.last_golive_event.kind === 'golive' ? data.batch.last_golive_event.id : null;", expect: FB2G_GOLIVE_409, expectFailure: '[fb2h-golive-sends-seen-revoke-event]' },
    { id: 'fb2h-revoke-incomplete-sends', file: 'sysbuild-plan.js', from: 'if (seenEventId === null) throw new Error(A.PAGE_INCOMPLETE);', to: '', expect: FB2G_GOLIVE_409, expectFailure: '[fb2h-revoke-incomplete-no-request]' },
    // FB-2i P3（322 M3）：事件字段缺失 / 缺 id / id 非正整数不再判不完整（退回旧写法：有对象就取它的 id，其余当 null）——上线表单照开、请求照发，红灯落在新标签上
    { id: 'fb2i-golive-event-validation-loosened', file: 'sysbuild-plan.js', from: "if (event && typeof event === 'object' && Number.isSafeInteger(event.id) && event.id > 0) return event.id;\n        throw new Error(A.PAGE_INCOMPLETE);", to: 'return event ? event.id : null;', expect: FB2G_GOLIVE_409, expectFailure: '[fb2j-golive-event-undefined-no-form]' },
    // FB-2j 327 风险段：上线事件校验的四种坏数据各有一条变异，首红落在各自的目标标签（锚点都是 seenGoliveEventId 里的单处）
    { id: 'fb2j-golive-event-undefined-accepted', file: 'sysbuild-plan.js', from: 'if (event === null) return null;', to: 'if (event === null || event === undefined) return null;', expect: FB2G_GOLIVE_409, expectFailure: '[fb2j-golive-event-undefined-no-form]' },
    { id: 'fb2j-golive-event-no-id-accepted', file: 'sysbuild-plan.js', from: 'Number.isSafeInteger(event.id) && event.id > 0) return event.id;', to: '(event.id === undefined || (Number.isSafeInteger(event.id) && event.id > 0))) return event.id;', expect: FB2G_GOLIVE_409, expectFailure: '[fb2j-golive-event-no-id-no-form]' },
    { id: 'fb2j-golive-event-bad-id-accepted', file: 'sysbuild-plan.js', from: 'Number.isSafeInteger(event.id) && event.id > 0) return event.id;', to: 'event.id !== undefined) return event.id;', expect: FB2G_GOLIVE_409, expectFailure: '[fb2j-golive-event-bad-id-no-form]' },
    { id: 'fb2j-revoke-event-no-id-accepted', file: 'sysbuild-plan.js', from: 'const seenEventId = seenGoliveEventId(data.batch);', to: 'const seenEventId = data.batch.last_golive_event ? data.batch.last_golive_event.id : null;', expect: FB2G_GOLIVE_409, expectFailure: '[fb2j-revoke-event-no-id-no-form]' },
    { id: 'fb2h-golive-409-no-redraw', file: 'sysbuild-plan.js', from: "if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }\n                        throw err;\n                    }\n                    await A.render();\n                }, '记录正式上线');", to: "if (err && err.status === 409 && A.valid(cc)) { A.notice(A.errorText(err), true); return; }\n                        throw err;\n                    }\n                    await A.render();\n                }, '记录正式上线');", expect: FB2G_GOLIVE_409, expectFailure: '[fb2g-golive-409-closes]' },
    { id: 'fb2g-revoke-omits-seen-event', file: 'sysbuild-plan.js', from: ', attachment_ids, expected_golive_event_id: seenEventId };', to: ', attachment_ids };', expect: FB2G_GOLIVE_409, expectFailure: '[fb2g-revoke-sends-seen-event]' },
    { id: 'fb2g-revoke-409-not-handled', file: 'sysbuild-plan.js', from: "'/revoke-golive', { method: 'POST', body }, cc); } catch (err) {\n                        if (err && err.status === 409 && A.valid(cc))", to: "'/revoke-golive', { method: 'POST', body }, cc); } catch (err) {\n                        if (err && err.status === 0 && A.valid(cc))", expect: FB2G_GOLIVE_409, expectFailure: '[fb2g-revoke-409-closes]' },
    // G14：先重绘后核对调用方上下文；403 / 404 面板丢掉写入结果；读取失败原因不显示
    { id: 'fb2g-redraw-ctx-checked-after-render', file: 'sysbuild-ui.js', from: 'if (!valid(c)) return;\n        const redraw = await render();', to: 'const redraw = await render();', expect: FB2G_REDRAW, expectFailure: '[fb2g-redraw-ctx-first]' },
    // FB-2g 第三节 X1：只去掉「重绘上下文仍有效」那一道检查（账号 / 地址守卫与调用方上下文先核都保留），旧重绘被第二次重绘取代后仍打出旧提示
    { id: 'fb2g-redraw-stale-view-notice', file: 'sysbuild-ui.js', from: 'if (!valid(redraw.ctx)) return;', to: 'void redraw;', expect: FB2G_SUPERSEDED, expectFailure: '[fb2g-redraw-superseded]' },
    // FB-2g 第三节 X3：各入口去掉自己那一处草稿身份检查（一入口一条）。立项入口的快捷弹窗 quickInitiation 已于 S3d 删除，所以立项这一条不配变异（见报告 X3）
    { id: 'fb2g-quick-overall-identity-removed', file: 'sysbuild-packages.js', from: "const expectation = draftExpectation(existingDraft); // F13 / M-2：打开时所见草稿 + 本弹窗自己的写入\n        const form = A.dialog('一键发起需求与计划确认'", to: "const expectation = { created() {}, saved() {}, async assertIdentity() {}, async check() {} }; // 变异：身份检查与保存前的编号兜底（check）同时放开\n        const form = A.dialog('一键发起需求与计划确认'", expect: FB2G_QUICK_REPLACED, expectFailure: '[fb2g-quick-draft-replaced]' },
    { id: 'fb2g-quick-accept-pre-upload-identity-removed', file: 'sysbuild-packages.js', from: "await expectation.assertIdentity(prePkg?.versions?.find((ver) => ver.status === 'draft') || null, cc);\n            let accVersionId", to: "void prePkg;\n            let accVersionId", expect: FB2G_QUICK_ACCEPT_GONE, expectFailure: '[fb2g-quick-accept-no-upload]' },
    // FB-2g 第三节 X4：只在「确认重发」路径（force_resend）上漏带提交事件编号——首次提醒仍带，既有的 omits-binding 变异（两条路径都不带）抓不到只漏重发的写法
    { id: 'fb2g-review-resend-omits-round', file: 'sysbuild-work.js', from: 'if (reviewNotify === true && expectedSubmissionEventId) body.expected_submission_event_id = expectedSubmissionEventId;', to: 'if (reviewNotify === true && expectedSubmissionEventId && !forceResend) body.expected_submission_event_id = expectedSubmissionEventId;', expect: FB2E_REVIEW_REMIND, expectFailure: '[fb2e-review-resend-binding]' },
    // FB-2g 第三节 Y1：改发点击时现读最新修订再提交（请求体不再是打开表单时所见的那一版），服务端会照收
    { id: 'fb2g-reissue-reads-fresh-revision', file: 'sysbuild-confirm.js', from: "try {\n                    await A.request('/confirm-tasks/' + tid + '/reissue', { method: 'POST', body: { reason: v.reason, revision_id: data.revision.id } }, cc);", to: "try {\n                    const latestRevisionId = (await A.request('/confirm-tasks/' + tid, null, cc)).revision.id;\n                    await A.request('/confirm-tasks/' + tid + '/reissue', { method: 'POST', body: { reason: v.reason, revision_id: latestRevisionId } }, cc);", expect: FB2E_REISSUE_409, expectFailure: '[fb2e-reissue-request-revision]' },
    // FB-2g 第三节 Y2：重读到的名单不写入页面状态（发送 / 查已读之后名单停在旧状态）；注意 `if (rr.applied) renderRoster()` 不是有效变异点——面板操作收尾的 finally 无条件重画一次名单，真正决定名单内容的是 curState
    { id: 'fb2f-read-skips-roster-update', file: 'sysbuild-content.js', from: 'curState = next;\n                return { applied: true,', to: 'void next;\n                return { applied: true,', expect: FB2F_READ_NO_DRIFT, expectFailure: '[fb2f-read-roster-applied]' },
    // FB-2g 第三节 Y3：去掉「未提交」段 / 提示之后不重绘（只弹提示、关弹窗）
    { id: 'fb2g-plan-partial-drops-unsubmitted', file: 'sysbuild-content.js', from: "                        + '；未提交：' + (notSubmitted.map((x) => x.name).join('、') || '无')\n", to: '', expect: FB2F_PLAN_PARTIAL, expectFailure: '[fb2f-plan-partial-segments]' },
    { id: 'fb2g-plan-partial-no-redraw', file: 'sysbuild-content.js', from: "await A.renderThenNotice(cc, detailText, true);\n                    return;", to: "A.notice(detailText, true);\n                    return;", expect: FB2F_PLAN_PARTIAL, expectFailure: '[fb2f-plan-partial-page]' }, // FB-2h T14：落在页面断言（不再靠 visit 导航兜底）上
    // FB-2g 第三节 Y4：代办表态遇 409 之后只关弹窗、提示服务端原因，不重绘（页面停在旧负责人的入口上）
    { id: 'fb2g-cut-proxy-409-no-redraw', file: 'sysbuild-work.js', from: "            const body = { action: 'cut_decide', party_id: row.party_id, ...v };\n            if (proxy) body.expected_delegation_id = row.proxy_for.delegation_id;\n            try { await A.request(actionPath(opinion.id), { method: 'POST', body }, cc); } catch (err) {\n                if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }", to: "            const body = { action: 'cut_decide', party_id: row.party_id, ...v };\n            if (proxy) body.expected_delegation_id = row.proxy_for.delegation_id;\n            try { await A.request(actionPath(opinion.id), { method: 'POST', body }, cc); } catch (err) {\n                if (err && err.status === 409 && A.valid(cc)) { if (proxy) A.notice(A.errorText(err), true); else await A.renderThenNotice(cc, A.errorText(err), true); return; }", expect: FB2F_CUT_409, expectFailure: '[fb2f-cut-proxy-redraw]' },
    // FB-2g 第三节 Y8：复用路径（待确认 / 已生效）的依据区改成显示最新上传的一版依据正文（旧缺陷：展示与发送所绑定的冻结依据对不上）
    { id: 'fb2g-notify-basis-shows-latest', file: 'sysbuild-content.js', from: "                        A.el('div', 'sbui-ug-prose-label', '立项说明'),\n                        A.el('div', '', activeVer.text_preview),\n                    ]));\n                }\n                if (docs.length) {", to: "                        A.el('div', 'sbui-ug-prose-label', '立项说明'),\n                        A.el('div', '', (versionsDesc.length > 1 && latestMat && latestMat.body) || activeVer.text_preview),\n                    ]));\n                }\n                if (docs.length) {", expect: FB2_NOTIFY_NARROW, expectFailure: '[fb2-notify-narrow-text]' },
    { id: 'fb2g-redraw-panel-drops-result', file: 'sysbuild-ui.js', from: "redraw.panel.appendChild(hint(shown.tone ? shown.text : '刚才的操作已完成：' + shown.text));", to: 'void 0;', expect: FB2G_REDRAW, expectFailure: '[fb2g-redraw-unavailable-keeps-result]' },
    { id: 'fb2g-redraw-drops-read-error-text', file: 'sysbuild-ui.js', from: "+ (redraw.errorText ? '\\n' + redraw.errorText : ''), shown.tone);", to: ', shown.tone);', expect: FB2G_REDRAW, expectFailure: '[fb2g-redraw-read-error-with-result]' },
    // G15：「选入最新立项依据」不占忙锁 / 不置灰其余按钮；组合发起不锁输入 / 结束不恢复
    { id: 'fb2g-select-latest-no-form-lock', file: 'sysbuild-packages.js', from: "form.dataset.submitting = 'true';\n                for (const b of others) b.disabled = true;", to: 'for (const b of others) b.disabled = true;', expect: FB2G_LOCK, expectFailure: '[fb2g-select-latest-busy]' },
    { id: 'fb2g-select-latest-buttons-not-disabled', file: 'sysbuild-packages.js', from: 'for (const b of others) b.disabled = true;', to: 'void others;', expect: FB2G_LOCK, expectFailure: '[fb2g-select-latest-busy]' },
    // FB-2h H1：建草稿回包没有修订时不拦
    { id: 'fb2h-created-without-revision-continues', file: 'sysbuild-packages.js', from: 'own = { id, revision: revision || null };\n                if (!revision) throw new Error(PAGE_INCOMPLETE);', to: 'own = { id, revision: revision || null };', expect: FB2G_CREATE_REV, expectFailure: '[fb2h-created-without-revision-stops]' },
    // FB-2h H10（主会话裁定的改法）：去掉来源说明里的修订摘要显示
    { id: 'fb2h-source-revision-not-shown', file: 'sysbuild-content.js', from: "if (typeof autoSrc.revision === 'string' && autoSrc.revision) {", to: 'if (false) {', expect: FB2G_SOURCE, expectFailure: '[fb2h-source-revision-shown]' },
    // FB-2h H10 / H11 / H12
    { id: 'fb2h-source-409-no-hint', file: 'sysbuild-content.js', from: "(sourceChanged ? '来源已变更，请先重新查看来源再发送\\n' : '') + A.errorText(err)", to: 'A.errorText(err)', expect: FB2G_SOURCE, expectFailure: '[fb2g-source-409-redraw]' },
    { id: 'fb2h-reissue-not-locked', file: 'sysbuild-content.js', from: 'if (rosterBusy > 0) reBtn.disabled = true;', to: 'void reBtn;', expect: FB2H_REISSUE_BUSY, expectFailure: '[fb2h-reissue-locked-while-busy]' },
    { id: 'fb2h-reissue2-not-locked', file: 'sysbuild-content.js', from: 'if (rosterBusy > 0) reBtn2.disabled = true;', to: 'void reBtn2;', expect: FB2H_REISSUE_CHANGED, expectFailure: '[fb2h-reissue2-locked-while-busy]' },
    { id: 'fb2h-source-kind-not-in-state-key', file: 'sysbuild-content.js', from: "autoSrc.revision ?? null, autoSrc.status === 'draft' ? 'draft' : 'previous'] : null]);", to: 'autoSrc.revision ?? null] : null]);', expect: FB2H_SOURCE_KIND, expectFailure: '[fb2h-source-kind-drift]' },
    // FB-2h H8（更换 PM）与 H7（阶段收口）
    { id: 'fb2h-pm-omits-seen-pm', file: 'sysbuild-page.js', from: ', reason: v.reason, expected_pm_user_id: seenPm } }, cc); } catch (err) {', to: ', reason: v.reason } }, cc); } catch (err) {', expect: FB2H_PM, expectFailure: '[fb2h-pm-sends-seen-pm]' },
    { id: 'fb2h-pm-409-not-closed', file: 'sysbuild-page.js', from: "err.body.message.startsWith('项目 PM 已变更') && A.valid(cc)", to: 'false && A.valid(cc)', expect: FB2H_PM, expectFailure: '[fb2h-pm-409-closes-and-redraws]' },
    { id: 'fb2h-close-omits-seen-event', file: 'sysbuild-plan.js', from: 'body: { complete_node_ids: completeIds, expected_node_event_id: seenCloseEventId, ...stageEvents } }', to: 'body: { complete_node_ids: completeIds, ...stageEvents } }', expect: FB2H_NODE_CLOSE, expectFailure: '[fb2h-close-sends-null-event]' },
    { id: 'fb2h-close-null-dropped', file: 'sysbuild-plan.js', from: 'const seenCloseEventId = fresh.last_close_event_id;', to: 'const seenCloseEventId = fresh.last_close_event_id || undefined;', expect: FB2H_NODE_CLOSE, expectFailure: '[fb2h-close-sends-null-event]' },
    { id: 'fb2h-close-409-not-redrawn', file: 'sysbuild-plan.js', from: "err.body && err.body.code === 'SYSBUILD_STATE' && A.valid(cc)", to: 'false && A.valid(cc)', expect: FB2H_NODE_CLOSE, expectFailure: '[fb2h-close-sends-null-event]' },
    { id: 'fb2h-close-incomplete-sends', file: 'sysbuild-plan.js', from: 'if (fresh.last_close_event_id === undefined) throw new Error(A.PAGE_INCOMPLETE);', to: '', expect: FB2H_NODE_CLOSE, expectFailure: '[fb2h-close-incomplete-no-request]' },
    // FB-2z-s4b（s4a 预筛 MED-1）：一并完成的阶段事件绑定（expected_stage_events）——上线与结项两处请求体各删一次、取值函数恒返回空、取值函数放过缺字段候选
    { id: 'fb2z-golive-drops-stage-events', file: 'sysbuild-plan.js', from: 'expected_golive_event_id: seenGoliveId, ...stageEvents } }, cc); } catch (err) {', to: 'expected_golive_event_id: seenGoliveId } }, cc); } catch (err) {', expect: FB2Z_STAGE_EVENTS, expectFailure: '[fb2z-golive-stage-events-body]' },
    { id: 'fb2z-close-drops-stage-events', file: 'sysbuild-plan.js', from: 'expected_node_event_id: seenCloseEventId, ...stageEvents } }', to: 'expected_node_event_id: seenCloseEventId } }', expect: FB2Z_STAGE_EVENTS, expectFailure: '[fb2z-close-stage-events-body]' },
    { id: 'fb2z-stage-events-body-always-empty', file: 'sysbuild-plan.js', from: 'if (!selectedIds.length) return {};', to: 'return {};', expect: FB2Z_STAGE_EVENTS, expectFailure: '[fb2z-golive-stage-events-body]' },
    { id: 'fb2z-stage-events-incomplete-sends', file: 'sysbuild-plan.js', from: 'if (!cand || cand.last_close_event_id === undefined) throw new Error(A.PAGE_INCOMPLETE);', to: 'if (!cand) throw new Error(A.PAGE_INCOMPLETE);', expect: FB2Z_STAGE_EVENTS, expectFailure: '[fb2z-golive-stage-incomplete-no-request]' },
    // FB-2h H1：版本页缺摘要时不拦（取不到就省略字段照发）
    { id: 'fb2h-version-page-incomplete-sends', file: 'sysbuild-packages.js', from: "if (data.package.type === 'overall' && !digest) throw new Error(PAGE_INCOMPLETE);", to: '', expect: FB2G_DIGEST, expectFailure: '[fb2h-version-page-incomplete-no-request]' },
    // FB-2h H6：组合入口的摘要不符提示丢掉「草稿已保存，发起未成功：」前缀
    { id: 'fb2h-digest-409-plain-message', file: 'sysbuild-packages.js', from: "(afterSaved ? '草稿已保存，发起未成功：' : '') + err.body.message", to: 'err.body.message', expect: FB2G_DIGEST, expectFailure: '[fb2g-digest-sent-409]' },
    // FB-2h H5：函数型提示在核对视图归属之前就求值（旧回调被调用）
    { id: 'fb2h-notice-fn-evaluated-early', file: 'sysbuild-ui.js', from: 'if (!valid(redraw.ctx)) return;\n        const shown = evaluate();', to: 'const shownEarly = evaluate();\n        if (!valid(redraw.ctx)) return;\n        const shown = shownEarly;', expect: FB2G_REDRAW, expectFailure: '[fb2h-notice-fn-not-evaluated-when-superseded]' },
    // FB-2h H3 / T6
    { id: 'fb2h-select-latest-inputs-unlocked', file: 'sysbuild-packages.js', from: 'for (const b of others) b.disabled = true;\n                for (const x of lockedInputs) x.disabled = true;', to: 'for (const b of others) b.disabled = true;\n                void lockedInputs;', expect: FB2G_LOCK, expectFailure: '[fb2h-select-latest-inputs-locked]' },
    { id: 'fb2h-combo-unlocks-after-save', file: 'sysbuild-packages.js', from: '                    savedOk = true;\n', to: '                    savedOk = true;\n                    for (const x of lockedInputs) x.disabled = false;\n', expect: FB2G_LOCK, expectFailure: '[fb2h-combo-inputs-locked-during-submit]' },
    { id: 'fb2h-staged-key-no-name', file: 'sysbuild-packages.js', from: 'staged.map((s) => [s.sha256, s.name || \'\'])', to: 'staged.map((s) => [s.sha256])', expect: FB2G_UPLOAD_KEY, expectFailure: '[fb2h-upload-rename-new-version]' },
    { id: 'fb2g-combo-inputs-not-locked', file: 'sysbuild-packages.js', from: 'for (const x of lockedInputs) x.disabled = true;\n                let savedOk = false;', to: 'void lockedInputs;\n                let savedOk = false;', expect: FB2G_LOCK, expectFailure: '[fb2g-combo-inputs-locked]' },
    { id: 'fb2g-combo-inputs-not-restored', file: 'sysbuild-packages.js', from: 'if (form.isConnected) for (const x of lockedInputs) x.disabled = false;', to: 'void 0;', expect: FB2G_LOCK, expectFailure: '[fb2g-combo-inputs-restored]' },
    // G16：身份检查只比编号不比修订；登记更正 / 作废遇 409 不关表单
    { id: 'fb2g-assert-identity-skips-revision', file: 'sysbuild-packages.js', from: 'if (b.revision && listedDraft.revision !== b.revision) await staleDraft(c);', to: 'void 0;', expect: FB2G_STALE_UPLOAD, expectFailure: '[fb2g-assert-identity-revision]' },
    { id: 'fb2g-entry-act-409-not-handled', file: 'sysbuild-entries.js', from: "'/actions', { method: 'POST', body }, cc); } catch (err) {\n                if (err && err.status === 409 && A.valid(cc))", to: "'/actions', { method: 'POST', body }, cc); } catch (err) {\n                if (err && err.status === 0 && A.valid(cc))", expect: FB2G_ENTRY_409, expectFailure: '[fb2g-entry-act-409-closes]' },
    // G17：弹窗不显示「另有材料」提示行 / 没有另有材料时也显示
    { id: 'fb2g-other-materials-line-missing', file: 'sysbuild-packages.js', from: 'if (accNote) form.prepend(accNote);', to: 'void accNote;', expect: FB2G_OTHER_MATERIALS, expectFailure: '[fb2g-other-materials-line]' },
    // FB-2i B6（323）：弹窗保存时丢掉本次新建的验收记录材料版本（只留原来的材料）——红灯落在「草稿快照同时含新建版本与原材料」的断言所在标签上
    { id: 'fb2i-accept-new-material-dropped', file: 'sysbuild-packages.js', from: 'if (accVersionId) keptIds.push(accVersionId);', to: 'void accVersionId;', expect: FB2G_OTHER_MATERIALS, expectFailure: '[fb2h-other-materials-kept-after-save]' },
    { id: 'fb2g-other-materials-line-always', file: 'sysbuild-packages.js', from: 'if (!others.length) return null;', to: 'if (!draftView.version) return null;', expect: FB2G_OTHER_MATERIALS, expectFailure: '[fb2g-other-materials-absent]' },
    // FB-2v MED-1：忙锁探针两条负向分支的产品变异（只变异 sysbuild-ui.js 弹窗表单这一处；「保存并发起确认」走 sysbuild-packages.js:666 / :688 的同构写法，这两条变异不覆盖它，
    //   那条路径的探针只由首次保存冲突用例的正向通过证明，负向分支靠 b3 自检的合成表单覆盖——这是登记的边界）。
    //   ① 置忙推迟到下一个任务：点击派发窗口内没有置忙，探针必须报「点击派发期间表单没有置忙」；② 复位改为删属性：探针必须报「忙锁没有明确写回 false」（属性被移除不算完成）。
    //   FB-2w LOW-8：expectFailure 带探针标签（label + '：…'，label = 'fb2g-quick-accept'，见 waitBusyDone 的两条断言文字），不只写后半句。
    { id: 'fb2v-busy-set-deferred-after-click', file: 'sysbuild-ui.js', from: "f.dataset.submitting = 'true';", to: "setTimeout(() => { f.dataset.submitting = 'true'; }, 0);", expect: FB2G_QUICK_ACCEPT_GONE, expectFailure: 'fb2g-quick-accept：点击派发期间表单没有置忙' },
    { id: 'fb2v-busy-reset-removes-attribute', file: 'sysbuild-ui.js', from: "f.dataset.submitting = 'false';", to: 'delete f.dataset.submitting;', expect: FB2G_QUICK_ACCEPT_GONE, expectFailure: 'fb2g-quick-accept：忙锁没有明确写回 false' },
    // T31：独立确认页改发遇 409 的提示丢掉服务端给的原因
    { id: 'fb2f-reissue-409-drops-server-reason', file: 'sysbuild-confirm.js', from: "A.notice('改发未提交。任务已变化，请返回后重新打开这条确认' + (err.body && (err.body.message || err.body.error) ? '\\n' + A.errorText(err) : ''), true);", to: "A.notice('改发未提交。任务已变化，请返回后重新打开这条确认', true);", expect: FB2E_REISSUE_409, expectFailure: '[fb2e-reissue-409-expired]' },
];

// FB-2v MED-1：_test 只供 tmp/fb2/b3-selfcheck.js 的合成表单自检用（page.setContent 造表单，验证「点击时表单已忙」等负向分支），套件本身不读它
module.exports = { defineCases, MUTATIONS, _test: { armBusyProbe, waitBusyDone } };
