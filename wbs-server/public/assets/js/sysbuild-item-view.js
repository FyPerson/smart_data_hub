/* 项目任务抽屉：按服务端给出的当前步骤、流转资格和执行依据展示。 */
(function () {
    'use strict';
    const A = window.SysBuildUI;
    const states = {
        pm_pending:'待 PM 处理',dev_review:'待开发评估',lead_review:'待开发负责人评估',pm_review:'待 PM 复核',
        confirming:'待需求方确认',todo:'待办理',in_review:'待验收',rework:'退回重改',done:'已完成',closed:'已关闭',
    };
    const kinds = {bug:'缺陷',feature:'新功能',improvement:'优化',config:'配置变更'};
    const impacts = {in_scope:'范围内',increase:'范围增加',decrease:'范围缩减'};
    const directions = {now:'本期做',next:'留到下一期',no:'不做',answered:'无需开发（直接答复）'};
    const choices = {pm:'按 PM 初判做',dev:'按开发评估做',next:'改为下一期',no:'不做'};
    const reasonLabels = {review_plan:'方案需重看（含顺延）',suggest_no:'建议不做',wrong_assignee:'不该由我办'};
    const eventLabels = {
        work_task_created:'提出任务',task_judged:'PM 初判',task_assessed:'开发评估',task_pm_reviewed:'PM 复核',
        task_arbitrated:'需求方拍板',task_closed:'关闭任务',task_reopened:'重新处理',work_task_recalled:'收回重判',
        work_task_assigned:'改派开发人员',work_task_returned:'交回 PM',work_task_withdrawn:'撤销任务',
        task_round_created:'记录调整轮次',task_round_voided:'作废轮次',task_vote_decided:'部门表态',
        task_round_concluded:'确认结束',work_task_review_submitted:'提交自测',work_task_review_rejected:'退回重改',
        work_task_review_approved:'验收通过',work_task_resolved:'完成任务',work_task_admin_edited:'管理员更正',
        work_task_creator_edited:'提出人编辑',
    };
    const changeLabels = {title:'标题',planned_on:'计划完成日',body:'任务内容',created_by:'提出人'};
    // 改前改后：任务内容可能很长，历史表里只显示前 60 字（完整内容在事件记录里）；其余字段完整显示（codex 397 L1）
    const brief = value => value == null || value === '' ? '空' : String(value).length > 60 ? String(value).slice(0,60)+'…' : String(value);
    const conclusions = {
        agree:'同意',object:'不同意',dispute:'不一致或需顺延',return:'交回 PM',escalate:'提请下一环节',
        adopt:'采纳开发意见',keep:'维持原判',drop:'变更去向',...choices,
    };
    const section = (title,children) => A.append(A.el('section','sbui-item-section'),[A.el('h3','',title),...children]);
    function taskProgress(task) {
        const positions = {pm_pending:1,dev_review:2,lead_review:2,pm_review:3,confirming:4,todo:5,rework:5,in_review:6,done:7,closed:7};
        const current = positions[task.handle_status];
        const names = ['提出','PM 初判','开发评估','PM 复核','需求方','办理','验收',task.handle_status==='closed'?'关闭':'完成'];
        const list=A.el('ol','sbui-taskProgress');
        const passed = new Set([0,...task.history.map(row=>positions[row.details.to])]);
        names.forEach((name,index)=>{
            const item=A.el('li',index===current?'current':passed.has(index)?'visited':'',name);
            if (index===current) item.setAttribute('aria-current','step');
            list.appendChild(item);
        });
        return list;
    }
    function planText(plan, nodes) {
        if (!plan?.kind) return '待确定';
        const node=nodes.find(row=>row.id===plan.delay_node_id);
        return [kinds[plan.kind],impacts[plan.scope_impact],plan.delay_days?(node?.name || '阶段')+'顺延 '+plan.delay_days+' 天':'不顺延'].join(' · ');
    }
    function comparison(task,nodes) {
        const round=task.current_round;
        if (task.handle_status!=='pm_review' && round?.mode!=='arbitration') return null;
        const assessment=task.assessments[0];
        const pm=round?.pm_plan || task;
        const dev=round?.dev_plan || assessment;
        const summary=task.pm_reviews.find(row=>row.id===round?.pm_review_id);
        return A.append(A.el('div','sbui-compare-plans'),[
            A.panel('PM 初判',[planText(pm,nodes),A.hint(summary?.reason || task.disposition_text)]),
            A.panel('开发评估',[planText(dev,nodes),A.hint(assessment?.reason)]),
        ]);
    }
    function roundView(round,nodes) {
        const status={pending:'等待处理',agreed:'已同意',declined:'未同意',voided:'已作废',recorded:'已登记',decided:'已拍板'};
        const name={record:'登记',confirm:'确认',arbitration:'拍板'}[round.mode];
        const title='第 '+round.round_no+' 轮 · '+name+' · '+status[round.status];
        const body=[A.text(planText(round,nodes)),A.hint(round.close_reason)];
        if (round.arbitration_choice) body.push(A.text('需求方拍板：'+choices[round.arbitration_choice]));
        for (const vote of round.votes) {
            const state=vote.status==='pending'?(vote.responsible_user_id?'待表态':'本部门尚无现任负责人'):conclusions[vote.status];
            body.push(A.hint([vote.party_name,state,vote.decided_by_name,vote.by_proxy?'管理员代办':'',vote.decision_text].filter(Boolean).join(' · ')));
        }
        const block=A.disclosure(title,body);
        block.dataset.round=round.id;
        block.open=round.status==='pending';
        return block;
    }
    function historyOf(task) {
        const rows=task.history.map(row=>{
            const d=row.details;
            let action=eventLabels[row.event_type] || row.event_type;
            if (d.by_proxy) action+=row.event_type==='work_task_review_submitted'?'（代报）':'（代办）';
            const reason=reasonLabels[d.reason] || ({scope_changed:'生效范围变更',pm_changed:'更换 PM'})[d.reason] || d.reason;
            const parts=[d.via==='direct'?'PM 直接完成（未经验收）':'',directions[d.disposition],conclusions[d.decision],
                reason,d.text || d.result_text || d.disposition_text,d.proxy_reason];
            if (d.changes) for (const [key,change] of Object.entries(d.changes)) {
                const from=key==='created_by' ? change.from_name || (change.from==null ? null : '#'+change.from) : change.from;
                const to=key==='created_by' ? change.to_name || (change.to==null ? null : '#'+change.to) : change.to;
                const shown=value=>key==='body' ? brief(value) : value == null || value === '' ? '空' : String(value);
                parts.push((changeLabels[key] || key)+' '+shown(from)+' → '+shown(to));
            }
            return [row.created_at,action,row.operator_name || '—',parts.filter(Boolean).join(' · ') || '—'];
        });
        return A.disclosure('操作历史（'+rows.length+'）',A.table(['时间','操作','操作人','说明'],rows));
    }
    function detail(task,options) {
        const {c,nodes,current,secondary,review,environment,notifications}=options;
        const holder=task.step.holder_names.join('、');
        const direct=task.handle_status==='done' && task.history.some(e=>e.details.via==='direct');
        const last=task.confirm_rounds[0];
        const destination=task.close_kind==='vetoed'?'需求方拍板：'+choices[last?.arbitration_choice]
            : task.close_kind==='withdrawn'?'已撤销':task.close_kind==='scope_removed'?'已移出范围':directions[task.disposition];
        const head=A.append(A.el('header','sbui-item-header'),[
            A.el('small','sbui-item-note','#'+task.id+' · '+task.node_name),
            A.el('h2','',task.title),
            A.el('p','sbui-item-note',(task.creator_name || '提出人')+' 提出于 '+task.created_at),
            A.facts([['开发人员',options.developer],['计划完成',task.planned_on],['归属需求部门',task.demand_party_name]]),
        ]);
        const step=A.append(A.el('section','sbui-current-step'),[
            A.row(A.el('h3','',task.step.label),holder?A.text('等 '+holder):null,
                ['done','closed'].includes(task.handle_status)?null:A.badge('已等 '+task.step.waiting_days+' 天','neutral')),
            A.hint(task.step.hint),direct?A.hint('PM 直接完成（未经验收）'):null,
            task.result_text?A.el('p','sbui-item-prose',task.result_text):null,
            comparison(task,nodes),current,secondary,
        ]);
        step.dataset.section='current';
        const facts=section('已定信息',[
            A.facts([['处理去向',destination],['任务类型',kinds[task.kind]],['范围影响',impacts[task.scope_impact]],
                ['计划顺延',task.delay_days?planText(task,nodes).split(' · ').pop():'—'],
                ['累计工时',task.work_hours==null?'—':task.work_hours+' 小时'],
                ['实际顺延',task.actual_delay_days==null?'—':task.actual_delay_days+' 天']]),
            task.disposition_text && task.disposition_text!==task.result_text?A.hint(task.disposition_text):null,
            ...task.confirm_rounds.map(r=>roundView(r,nodes)),
        ]);
        const proof=task.pm_reviews.filter(r=>r.attachments?.length).map(r=>A.disclosure('PM 复核凭据 · '+r.created_at,A.attachmentList(r.attachments,c)));
        const submitted=new Set(task.review.history.flatMap(r=>r.attachment_ids));
        const files=task.attachments.filter(a=>!submitted.has(Number(a.attachment_id || a.id)));
        return A.append(A.el('article','sbui-item-detail'),[
            head,taskProgress(task),step,facts,
            section('说明与附件',[A.el('p','sbui-item-prose',task.body || '暂无补充说明'),
                files.length?A.attachmentList(files,c):null,...proof,environment]),
            review,notifications,historyOf(task),
        ]);
    }
    window.SysBuildItemView={detail,states,kinds,impacts,directions,choices,reasonLabels};
})();
