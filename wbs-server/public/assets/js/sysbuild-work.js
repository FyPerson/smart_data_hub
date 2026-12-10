/* 项目管理统一事项：阶段任务与办理抽屉。 */
(function () {
    'use strict';
    const A = window.SysBuildUI;
    const V = () => window.SysBuildItemView;
    const taskHref = (pid,node,id) => ({project:pid,tab:'plan',node,work_task:id});
    const endpoint = task => '/tasks/'+task.id;
    const cmd = (label,fn,c,cls='') => A.command(label,fn,cls,c);
    const fullTime = t => typeof t==='string' ? t.slice(0,16) : '—';
    const evidence = {name:'files',label:'附件',type:'file',multiple:true,full:true};
    const textField = (name,label,max,required=false) => ({name,label,max,required,type:'textarea',full:true});
    const people = list => (list || []).map(p=>[p.id,A.cleanPersonName(p.name)||'#'+p.id]);
    const nodes = () => A.state.plan?.nodes || [];
    const nodeName = id => nodes().find(n=>n.id===id)?.name || (id ? '阶段 #'+id : '—');
    const person = (detail,id) => A.cleanPersonName(detail.members?.find(m=>m.user_id===id)?.name) || (id ? '#'+id : '暂无负责人');
    // 「已结束」的口径只此一处：阶段任务列表的底部折叠与任务页顶部「下一步」条都用它。
    //   办理状态已了结，且没有任何待办的后续（待定性、待需求部门确认、缺工时）
    const needsClassificationOf = task => ['unclassified','declined'].includes(task.classification_state) && !['withdrawn','scope_removed'].includes(task.close_kind);
    const missingHoursOf = task => task.handle_status==='done' && task.scope_impact==='increase' && task.disposition==='now' && task.work_hours==null;
    const settledOf = task => ['done','closed','na'].includes(task.handle_status) && !needsClassificationOf(task) && task.classification_state!=='pending' && !missingHoursOf(task);
    function section(key,children) {
        const block=A.append(A.el('div','sbui-stack'),children);
        block.dataset.section=key;
        return block;
    }
    async function write(path,body,c,message) {
        let result;
        try { result=await A.request(path,{method:'POST',body},c); }
        catch(err) {
            if (err?.status===409 && A.valid(c)) { await A.renderThenNotice(c,A.errorText(err),true); return null; }
            throw err;
        }
        if (message) await A.renderThenNotice(c,message);
        return result;
    }
    function saveTask(task,action,body,c,message) {
        return write(endpoint(task)+'/'+action,{...body,expected_rev:task.rev},c,message);
    }
    const stageStatus = { not_started:'未开始',in_progress:'进行中',closed:'已完成' };
    function newTaskButton(detail,selectedStage,c) {
        if (!detail.actions?.create_task) return null;
        return cmd('新增任务',async cc=>{
            const lease=A.reserveDialog(cc);
            const project='/projects/'+detail.project.id;
            const [data,plan]=await Promise.all([
                A.request(project+'/tasks',null,lease),
                A.request(project+'/plan',null,lease),
            ]);
            A.assertCurrent(lease);
            const byId=new Map(plan.nodes.map(node=>[node.id,node]));
            const batches=new Map(plan.batches.map(batch=>[batch.id,batch.name]));
            const stages=plan.display_stage_ids.map(id=>byId.get(id));
            const current=stages.find(node=>node.id===data.default_node_id && node.status==='in_progress');
            if (!data.actions?.create || !current) return A.renderThenNotice(lease,'阶段状态已变化，请刷新后查看。',true);
            // 所属阶段只列进行中与未开始的；正在查看的阶段已结束或已取消时默认落到进行中阶段
            const choices=stages.filter(node=>['in_progress','not_started'].includes(node.status));
            const selected=choices.find(node=>String(node.id)===selectedStage) || current;
            const options=choices.map(node=>[node.id,[batches.get(node.batch_id),node.name,stageStatus[node.status]].filter(Boolean).join(' · ')]);
            openNewTask(detail,data,options,selected.id,lease);
        },c,'primary');
    }
    // 382 C-M2：新任务详情挂上后才打提示（挂上之前的重绘会清掉全局提示）。登录身份变了、或地址已离开这条任务则不打；最多等 10 秒。
    function noticeWhenTaskOpened(taskId) {
        const session=A.state.session, userId=A.state.userId, token=A.state.token, started=Date.now();
        const tick=()=>{
            if (session!==A.state.session || userId!==A.state.userId || token!==A.state.token || localStorage.getItem('token')!==token) return;
            if (new URLSearchParams(location.hash.slice(1)).get('work_task')!==String(taskId)) return;
            if (A.state.mountedRoute?.get('work_task')===String(taskId) && A.$('sbuiView').querySelector('.sbui-drawer')) {
                A.notice('任务已创建，钉钉通知未确认，请在通知区查看');
                return;
            }
            if (Date.now()-started<10000) setTimeout(tick,50);
        };
        setTimeout(tick,0);
    }
    function openNewTask(detail,data,options,defaultStage,lease) {
        const form=A.dialog('新增任务',[
            {name:'node_id',label:'所属阶段',options,value:defaultStage,required:true,full:true},
            {name:'title',label:'任务标题',required:true,full:true,max:100},textField('body','任务内容',4000),evidence,
            {name:'assignee_user_id',label:'负责人',options:[['','待指派'],...people(data.assignees)]},
            {name:'planned_on',label:'计划完成日',type:'date'},
            // 补充方案 F3：选了负责人且不是本人时显示，默认勾上
            {name:'notify_assignee',type:'checkbox',label:'保存后钉钉通知负责人',value:true,full:true},
        ],async(v,c)=>{
            const nodeId=A.id(v.node_id);
            const attachment_ids=await A.stageFiles(detail.project.id,v.files,c);
            const result=await write('/nodes/'+nodeId+'/tasks',{
                title:v.title,body:v.body || null,attachment_ids,assignee_user_id:v.assignee_user_id ? A.id(v.assignee_user_id) : null,
                planned_on:v.planned_on || null,
            },c);
            if (!result) return;
            const created=result.task;
            let notifyUnconfirmed=false;
            if (v.notify_assignee && created.assignee_user_id && Number(created.assignee_user_id)!==Number(A.state.userId) && created.actions?.notify) {
                // 任务已建好，通知只是附带的一步：任何异常都不再抛回表单（抛回去表单会按「保存失败」处理，留着可重提就会建出重复任务）。
                //   页面 / 登录身份已变化或请求被中止：当前视图已作废，不再做依赖它的跳转，直接结束；
                //   其余异常：照常进入新任务详情，详情挂上后给一条提示（382 C-M2：通知没确认，结果以详情页通知区为准）
                let viewGone=false;
                //   383 C-M5：请求正常返回但发送结果是失败 / 跳过等（与通知区点发送后的判定同一份 deliveryNeedsAttention）时同样提示
                try { notifyUnconfirmed=deliveryNeedsAttention(deliveriesOf(await A.request(endpoint(created)+'/notify',{method:'POST',body:{expected_rev:created.rev}},c))); }
                catch (err) { viewGone=!!(err?.stale || err?.name==='AbortError'); notifyUnconfirmed=!viewGone; }
                if (viewGone) return;
            }
            A.closeDialog();
            A.navigate(taskHref(detail.project.id,created.node_id,created.id));
            if (notifyUnconfirmed) noticeWhenTaskOpened(created.id);
        },'新增任务',lease);
        const assignee=form.elements.assignee_user_id, notify=form.elements.notify_assignee;
        const notifyField=notify.closest('label');
        const syncNotify=()=>{ notifyField.hidden=!assignee.value || Number(assignee.value)===Number(A.state.userId); };
        assignee.addEventListener('change',syncNotify);
        syncNotify();
    }
    function taskPanel(detail,node,data,c) {
        const tasks=data.tasks.filter(t=>t.node_id===node.id);
        if (!tasks.length && (!data.actions?.create || node.status==='cancelled')) return null;
        const href=t=>taskHref(detail.project.id,node.id,t.id);
        // 补充方案 F10：已完成、已关闭、无需办理的收进底部「已结束（N）」，默认收起；
        //   减少范围的事项定性后办理状态为 na，但仍在等需求部门确认或未获同意待重新定性，这两种留在上面；
        //   已完成但还没定性、或缺工时的任务同样留在上面（口径同任务页「下一步」条，见 settledOf）
        const ended=tasks.filter(settledOf);
        const open=tasks.filter(t=>!ended.includes(t));
        const list=subset=>V().list(subset,{href,open:t=>A.navigate(href(t))});
        const body=!tasks.length ? A.hint('本阶段暂无任务。') : open.length ? list(open) : A.hint('本阶段任务都已结束。');
        return A.panel('阶段任务',[body,ended.length ? A.disclosure('已结束（'+ended.length+'）',list(ended)) : null]);
    }
    function itemLink(pid,item) {
        return A.link(item.title,taskHref(pid,item.node_id,item.task_id || item.id));
    }
    function closingItemLinks(pid,items) {
        const unique=new Map(items.map(item=>[item.id,item]));
        return Array.from(unique.values(),item=>itemLink(pid,item));
    }
    function adminRemove(kind,obj,label,back,c) {
        const form=A.dialog('移除'+label,[textField('reason','移除原因',500,true)],async(v,cc)=>{
            const body={reason:v.reason,expected_title:obj.title ?? null};
            if (kind==='tasks') body.expected_rev=obj.rev;
            if (!await write('/'+kind+'/'+obj.id+'/remove',body,cc)) return;
            A.closeDialog(); A.navigate(back);
            A.notice('已移除'+label+'，移除原因保存在项目记录中。');
        },'确认移除',A.reserveDialog(c));
        form.prepend(A.hint('移除后不再显示这条'+label+'，项目记录保留标题、编号和原因。'));
    }
    function adminEditTask(task,assignees,c) {
        const fields=[{name:'title',label:'任务标题',required:true,value:task.title,max:100,full:true}];
        if (task.actions.assign) fields.push({name:'assignee_user_id',label:'负责人',
            options:[...(!task.assignee_user_id ? [['','待指派']] : []),...people(assignees)],value:task.assignee_user_id ?? ''});
        fields.push({name:'planned_on',label:'计划完成日',type:'date',value:task.planned_on||''},textField('reason','修改原因',500,true));
        A.dialog('编辑任务',fields,(v,cc)=>{
            const expected={title:task.title,assignee_user_id:task.assignee_user_id,planned_on:task.planned_on};
            const body={reason:v.reason,expected};
            if (v.title!==task.title) body.title=v.title;
            if ((v.planned_on || null)!==task.planned_on) body.planned_on=v.planned_on || null;
            if (v.assignee_user_id && Number(v.assignee_user_id)!==task.assignee_user_id) body.assignee_user_id=A.id(v.assignee_user_id);
            return saveTask(task,'admin-edit',body,cc,'已保存任务修改。');
        },'保存修改',A.reserveDialog(c));
    }
    function assignTask(task,assignees,c) {
        A.dialog(task.assignee_user_id?'改派任务':'指派负责人',[
            {name:'assignee_user_id',label:'负责人',required:true,options:[['','请选择'],...people(assignees)],value:task.assignee_user_id || ''},
        ],(v,cc)=>saveTask(task,'assign',{assignee_user_id:A.id(v.assignee_user_id)},cc,'已更新任务负责人。'),'保存指派',A.reserveDialog(c));
    }
    const returnReasons={needs_classification:'需要先定性',suggest_no:'建议不做',wrong_assignee:'不归我办'};
    function returnTask(task,c) {
        A.dialog('交回 PM',[{name:'reason',label:'交回原因',required:true,options:[['','请选择'],...Object.entries(returnReasons)]}],
            (v,cc)=>saveTask(task,'return',{reason:v.reason},cc,'任务已交回 PM。'),'确认交回',A.reserveDialog(c));
    }
    function withdrawTask(task,c) {
        const f=A.dialog('撤销任务',[textField('reason','撤销原因',500,true)],
            (v,cc)=>saveTask(task,'withdraw',{reason:v.reason},cc,'已撤销任务。'),'确认撤销',A.reserveDialog(c));
        f.prepend(A.hint('撤销后任务结束；需要重新办理时请新增任务。'));
    }

    function taskTestEnvShortcut(testEnvData) {
        const env = testEnvData?.test_env;
        if (!env || !env.url) return null;
        const bar = A.el('div', 'sbui-task-env-strip');
        bar.appendChild(A.el('span', 'sbui-test-env-lbl', '固定测试环境：'));
        if (A.testEnvBadge) bar.appendChild(A.testEnvBadge(env)); // F23：与阶段页同源的脱敏状态标签（待脱敏 / 已脱敏 / 模拟数据）
        if (/^https?:\/\//i.test(env.url)) {
            const link = A.el('a', 'sbui-test-env-link', env.url);
            link.href = env.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            bar.appendChild(link);
        } else {
            bar.appendChild(A.el('code', '', env.url));
        }
        if (env.account_guide) bar.appendChild(A.el('span', 'sbui-muted', ' · ' + env.account_guide));
        return bar;
    }
    function taskReviewTimeline(task, c) {
        const history = task.review?.history || [];
        if (!history.length) return null;
        const attById = new Map((task.attachments || []).map((att) => [Number(att.attachment_id || att.id), att]));
        const tl = A.el('div', 'sbui-dtl-timeline sbui-review-timeline');
        history.forEach((item) => {
            const cls = item.type === 'approved' ? ' is-done' : item.type === 'rejected' ? ' is-err' : '';
            const roundTag = item.round ? '第 ' + item.round + ' 轮 · ' : '';
            const title = item.type === 'submitted'
                ? roundTag + '开发提交自测，待验收'
                : item.type === 'rejected'
                    ? roundTag + '验收不通过，退回修改'
                    : roundTag + '验收通过（任务完成）';
            const matched = (item.attachment_ids || []).map((aid) => attById.get(Number(aid))).filter(Boolean);
            const body = A.append(A.el('div', 'sbui-dtl-tl-body'), [
                A.append(A.el('div', 'sbui-dtl-tl-top'), [
                    A.el('span', 'sbui-dtl-tl-title', title),
                    A.el('span', 'sbui-dtl-tl-meta', (item.operator_name || '成员') + ' · ' + fullTime(item.created_at)),
                ]),
                item.text ? A.el('div', 'sbui-pre sbui-review-note', item.text) : null,
                matched.length ? A.attachmentList(matched, c) : null,
            ]);
            tl.appendChild(A.append(A.el('div', 'sbui-dtl-tl-item' + cls), [A.el('span', 'sbui-dtl-tl-dot'), body]));
        });
        if (task.handle_status === 'done' || task.handle_status === 'closed') return A.disclosure('提交与验收记录（'+history.length+' 条）',tl);
        const recent=tl.lastElementChild;
        if (!recent) return null;
        const visible=A.el('div','sbui-dtl-timeline sbui-review-timeline');
        visible.appendChild(recent);
        const earlier=tl.childElementCount ? A.disclosure('此前提交与验收（'+tl.childElementCount+' 条）',tl) : null;
        return A.panel(task.handle_status==='in_review' ? '本轮自测说明' : '最近一次验收记录',[visible,earlier]);
    }

    function impactFields(task) {
        const done=task.handle_status==='done';
        const fields=[{name:'work_hours',label:'工时（小时）',type:'number',value:task.work_hours ?? '',min:0,required:done}];
        if (!done) {
            fields.push({name:'delay_node_id',label:'受影响阶段',value:task.delay_node_id || '',options:[
                ['','不影响日期'],...nodes().filter(n=>n.status!=='cancelled' || n.id===task.delay_node_id).map(n=>[n.id,n.name]),
            ]},{name:'delay_days',label:'顺延天数',type:'number',min:1,value:task.delay_days ?? ''});
        }
        if (task.actions.impact_proxy) fields.push({name:'impact_files',label:'开发方评估截图',type:'file',accept:'image/png,image/jpeg,image/gif,image/webp',multiple:true,required:true,full:true});
        return fields;
    }
    function configureImpact(form,optional,proofField) {
        const hours=form.elements.work_hours, date=form.elements.delay_node_id, days=form.elements.delay_days;
        hours.step='any'; hours.max='100000';
        if (days) { days.step='1'; days.max='3650'; }
        const toggle=form.elements.include_impact;
        const show=(control,visible)=>{
            if (!control) return;
            control.disabled=!visible;
            control.closest('label').hidden=!visible;
        };
        function update() {
            const visible=!optional || toggle.checked;
            show(hours,visible); show(date,visible); show(form.elements.impact_files,visible);
            // 附件组件有独立的必填检查。提交复核时仅在勾选一并代报影响后要求评估截图。
            if (proofField) proofField.required=visible;
            const delayed=!!date?.value && visible;
            show(days,delayed);
            if (days) days.required=delayed;
        }
        if (toggle) toggle.addEventListener('change',update);
        if (date) date.addEventListener('change',update);
        update();
    }
    async function impactBody(detail,task,v,c) {
        const body={};
        if (v.work_hours!=='' && v.work_hours!=null) body.work_hours=Number(v.work_hours);
        if (task.handle_status!=='done') {
            body.delay_node_id=v.delay_node_id ? A.id(v.delay_node_id) : null;
            body.delay_days=v.delay_node_id ? Number(v.delay_days) : null;
        }
        if (task.actions.impact_proxy) body.attachment_ids=await A.stageFiles(detail.project.id,v.impact_files,c);
        return body;
    }
    function reportImpact(detail,task,c) {
        const title=task.handle_status==='done' ? '补报工时' : '报工时与日期影响';
        const form=A.dialog(title,impactFields(task),async(v,cc)=>{
            const body=await impactBody(detail,task,v,cc);
            return saveTask(task,'impact',body,cc,'已保存工时与影响。');
        },'保存',A.reserveDialog(c));
        configureImpact(form,false);
    }
    function submitReview(detail,task,c) {
        const title=task.handle_status==='rework' ? '重新提交自测，待验收' : '提交自测，待验收';
        const fields=[textField('text','自测说明',1000,true),{...evidence,label:'附件（选填）'}];
        if (task.actions.impact) fields.push({name:'include_impact',type:'checkbox',label:'同时更新工时或日期影响',full:true},...impactFields(task));
        const form=A.dialog(title,fields,async(v,cc)=>{
            const body={text:v.text,attachment_ids:await A.stageFiles(detail.project.id,v.files,cc),
                expected_review_event_id:task.review?.latest_review_event_id ?? null};
            if (v.include_impact) body.impact=await impactBody(detail,task,v,cc);
            return saveTask(task,'submit-review',body,cc,'已提交自测说明，等待提出人验收。');
        },'提交待验收',A.reserveDialog(c));
        form.elements.text.minLength=5;
        if (task.actions.impact) configureImpact(form,true,fields.find(f=>f.name==='impact_files'));
    }
    function reviewTask(detail,task,decision,c) {
        const approve=decision==='approve';
        const title=approve?'验收通过':'验收不通过，退回';
        A.dialog(title,[textField('text',approve?'验收意见（选填）':'退回原因',500,!approve),evidence],async(v,cc)=>{
            const body={decision,text:v.text || null,attachment_ids:await A.stageFiles(detail.project.id,v.files,cc),
                expected_submission_event_id:task.review.latest_submission.event_id};
            return saveTask(task,'review',body,cc,approve?'已验收通过，任务已完成。':'已退回办理人重改。');
        },approve?'验收通过':'确认退回重改',A.reserveDialog(c));
    }
    function directDone(detail,task,c) {
        A.dialog('直接标为完成',[textField('text','完成说明',500),evidence],async(v,cc)=>{
            return saveTask(task,'result',{status:'done',text:v.text || null,
                attachment_ids:await A.stageFiles(detail.project.id,v.files,cc),
                expected_review_event_id:task.review?.latest_review_event_id ?? null},cc,'任务已完成。');
        },'直接标为完成',A.reserveDialog(c));
    }
    function voteOn(detail,task,round,vote,decision,c) {
        const proxy=Number(vote.responsible_user_id)!==Number(A.state.userId);
        const label=(proxy?'代办':'')+(decision==='agree'?'同意':'不同意');
        const form=A.dialog(label+' · '+vote.party_name,[textField('text','表态说明（选填）',500)],(v,cc)=>{
            const body={expected_rev:task.rev,party_id:vote.party_id,decision,text:v.text || null};
            if (proxy) body.expected_delegation_id=vote.responsible_delegation_id;
            return write('/task-confirm-rounds/'+round.id+'/decide',body,cc,'已记录'+vote.party_name+'的表态。');
        },'确认'+label,A.reserveDialog(c));
        if (proxy) form.prepend(A.hint('代 '+person(detail,vote.responsible_user_id)+' 处理本轮确认，记录将标明管理员代办。'));
    }
    const roundLabels={pending:'待确认',agreed:'已同意',declined:'未获同意',voided:'已作废',recorded:'范围确认前记录'};
    function confirmRound(detail,task,round,c) {
        const content=[];
        const title='第 '+round.round_no+' 轮 · '+(roundLabels[round.status] || round.status);
        const snapshot=[V().impacts[round.scope_impact],round.delay_days ? nodeName(round.delay_node_id)+'顺延 '+round.delay_days+' 天' : '不影响日期'].filter(Boolean);
        content.push(A.el('p','sbui-item-prose',snapshot.join(' · ')));
        if (round.votes.length) {
            const table=A.table(['需求部门','负责人／表态人','表态','操作'],round.votes.map(vote=>{
                const who=vote.decided_by_name
                    ? vote.decided_by_name+(vote.by_proxy?'（管理员代 '+person(detail,vote.responsible_user_id_at_decision)+' 表态）':'')
                    : person(detail,vote.responsible_user_id);
                const status={pending:'待表态',agree:'同意',object:'不同意'}[vote.status];
                const actions=A.row();
                if (vote.can_decide) {
                    const proxy=Number(vote.responsible_user_id)!==Number(A.state.userId);
                    for (const [key,label] of [['agree','同意'],['object','不同意']]) {
                        actions.appendChild(cmd((proxy?'代办':'')+label,cc=>voteOn(detail,task,round,vote,key,cc),c));
                    }
                }
                const explanation=vote.decision_text ? A.append(A.el('div','sbui-stack'),[A.el('span','',status),A.el('small','sbui-item-note',vote.decision_text)]) : status;
                return [vote.party_name,who,explanation,actions.childElementCount ? actions : '—'];
            }));
            table.querySelectorAll('tbody tr').forEach((tr,index)=>{tr.dataset.partyId=round.votes[index].party_id;});
            content.push(table);
        }
        if (round.close_reason) content.push(A.el('small','sbui-item-note',round.close_reason));
        if (round.can_restart) content.push(cmd('重新发起确认',cc=>{
            const form=A.dialog('重新发起确认',[],(_v,lease)=>write('/task-confirm-rounds/'+round.id+'/restart',{expected_rev:task.rev},lease,'已按当前生效范围重新发起确认。'),'重新发起',A.reserveDialog(cc));
            form.prepend(A.hint('本轮将作废，新轮次采用当前生效范围及部门名单。'));
        },c));
        const block=A.disclosure(title,content);
        block.dataset.round=round.id;
        block.open=round.status==='pending';
        return block;
    }

    const notifyLabels={
        sent:'已发送',failed:'发送失败',error:'发送失败',skipped:'无需发送',already_sent:'已通知',in_flight:'发送中',
        conflict:'状态已变化',gone:'记录已失效',confirm_changed:'负责人已变更',pending:'等待发送',
    };
    // 发送结果的判定只此一处：通知区点发送（sendNotice）与建任务后的附带通知（openNewTask）共用
    const deliveriesOf=res=>(res && (res.deliveries || (res.delivery ? [res.delivery] : []))) || [];
    const deliveryNeedsAttention=deliveries=>deliveries.some(d=>['failed','error','skipped','conflict','gone','confirm_changed'].includes(d.outcome));
    // 补充方案 F7：发过的点「重新通知」直接带 force_resend 发送，不再弹确认框（照系统迭代）
    function sendNotice(task,config,c) {
        async function send(force,cc) {
            const body={...config.body,expected_rev:task.rev};
            if (force) body.force_resend=true;
            let res;
            try { res=await A.request(config.path,{method:'POST',body},cc); }
            catch (err) {
                if (err?.status===409 && A.valid(cc)) { await A.renderThenNotice(cc,A.errorText(err),true); return; }
                throw err;
            }
            const deliveries=deliveriesOf(res);
            const intents=res.intents || (res.intent ? [res.intent] : []);
            const lines=deliveries.map(d=>{
                const intent=intents.find(i=>i.id===(d.id || d.intent_id));
                const uid=d.user_id || intent?.recipient_user_id;
                const recipient=config.recipients?.find(r=>r.user_id===uid)?.name || config.recipient || (uid ? '#'+uid : '负责人');
                const reason=intent?.last_error || d.reason || d.message;
                const showReason=reason && ['failed','error','skipped','confirm_changed'].includes(d.outcome);
                return recipient+'：'+(notifyLabels[d.outcome] || '状态已更新')+(showReason?'（'+reason+'）':'');
            });
            const attention=deliveryNeedsAttention(deliveries);
            await A.renderThenNotice(cc,lines.length ? lines.join('；') : '提醒状态已更新。',attention);
        }
        return send(!!config.resend,c);
    }
    // 状态文字照 Sys_Iteration.html siNotifyStatusText
    function notifyStatus(summary) {
        const s=summary || {status:'none'};
        const span=(cls,text,title)=>{ const n=A.el('span',cls,text); if (title) n.title=title; return n; };
        if (s.status==='sent') {
            const at=fullTime(s.last_sent_at);
            if (s.read) return s.read_at ? span('u-nt-ok','📖 已读 · 通知于 '+at+' · 已读于 '+fullTime(s.read_at),s.last_sent_at+' · '+s.read_at)
                : span('u-nt-ok','📖 已读 · 通知于 '+at,s.last_sent_at);
            return span('u-nt-ok','✅ 已于 '+at+' 通知',s.last_sent_at);
        }
        if (s.status==='failed') return span('u-nt-fail','⚠️ 通知失败'+(s.last_error?'（'+s.last_error+'）':'')+'，可重试');
        if (s.status==='pending') return span('u-nt-run','⏳ 发送中…');
        if (s.status==='skipped') return span('u-nt-muted','— 无需发送：'+String(s.last_error || '').replace(/^无需发送：/,''));
        return span('u-nt-muted','— 未发送钉钉通知');
    }
    const readTexts={
        unread:['u-nt-warn','⏳ 尚未读取'], expired:['u-nt-muted','— 超期无法查询'], recipient_unresolved:['u-nt-warn','⚠️ 收件人未解析，无法查询已读'],
    };
    async function queryRead(task,row,box,c) {
        box.replaceChildren(A.el('span','u-nt-idle','查询中…'));
        let r;
        try { r=await A.request(endpoint(task)+'/notify-read-status',{method:'POST',body:row.read},c); }
        catch (err) {
            if (err?.stale || err?.name==='AbortError') throw err;
            box.replaceChildren(A.el('span','u-nt-fail','⚠️ 查询失败（'+A.errorText(err)+'）'));
            return;
        }
        if (!A.valid(c)) return;
        if (r.read) { await A.renderThenNotice(c,row.label+'：📖 已读'+(r.read_at?' · 于 '+fullTime(r.read_at):'')); return; }
        const hit=readTexts[r.read_status] || (r.unqueryable_reason==='expired' ? readTexts.expired : ['u-nt-muted','— 暂时无法查询']);
        box.replaceChildren(A.el('span',hit[0],hit[1]));
    }
    // 补充方案 4.1：通知区照系统迭代 u-notify-row；每行「角色 姓名（用途）」+ 状态 + 发送通知 / 重新通知 / 查询已读。
    //   行顺序：此刻该点的那一行排最前，其余按 办理人、PM、提出人。who = 引导提示条里称呼这一行收件人的写法
    function notifications(task,detail,c) {
        const me=Number(A.state.userId), rows=[];
        const notes=task.item_notifications || {};
        const name=v=>A.cleanPersonName(v) || '';
        const creator=name(task.creator_name), assignee=name(task.assignee_name);
        const pmName=name(detail.project?.pm_name) || name(notes.triage?.recipients?.[0]?.name || notes.impact_ready?.recipients?.[0]?.name || notes.confirm_result?.recipients?.[0]?.name);
        const call=(role,nm)=>role==='PM' ? 'PM '+nm : role+nm;
        const hasSent=s=>!!s && !!s.status && s.status!=='none';
        function add(row) {
            const self=row.userId && Number(row.userId)===me;
            if (self) row.send=null;
            if (!row.send && !hasSent(row.summary) && !row.always) return;
            row.label=row.label+(self?'（本人）':'');
            rows.push(row);
        }
        // 事项通知：收件人为空（环节已切换）但这条通知发过，仍留一行显示状态，不给发送按钮；nameWhenGone = 这时标签里写的姓名
        const itemRow=(key,role,purpose,path,body,nameWhenGone)=>{
            const n=notes[key], r=n?.recipients?.[0];
            if (!n) return;
            if (!r?.user_id) {
                // PM 行常显：项目有现任 PM（nameWhenGone 取到名字）时，定性那一行即使没有当前收件人、也没有发过，也显示「未发送」
                const pmAlways=key==='triage' && !!nameWhenGone;
                if (hasSent(n.summary) || pmAlways) add({key,label:role+(nameWhenGone?' '+nameWhenGone:'')+'（'+purpose+'）',who:call(role,nameWhenGone),userId:null,summary:n.summary,send:null,read:null,always:pmAlways});
                return;
            }
            add({key,label:role+' '+name(r.name)+'（'+purpose+'）',who:call(role,name(r.name)),userId:r.user_id,summary:r.notify_summary || n.summary,
                send:r.may_send ? {path:endpoint(task)+'/'+path,body,recipient:name(r.name),recipients:n.recipients} : null,
                read:{kind:key,user_id:r.user_id},always:key==='triage'});
        };
        // 确认轮次待表态时逐人一行；轮次已结束后没有现任收件人，发过的汇总状态留一行
        const n5=notes.confirm;
        if (n5?.round_id) {
            if (n5.recipients?.length) for (const r of n5.recipients) {
                add({key:'confirm',label:'需求部门 '+(r.party_names?.length?r.party_names.join('、')+' ':'')+(name(r.name) || '暂无负责人'),who:'需求部门负责人'+name(r.name),userId:r.user_id,summary:r.notify_summary,
                    send:r.may_send ? {path:'/task-confirm-rounds/'+n5.round_id+'/notify',body:{user_id:r.user_id},recipient:name(r.name),recipients:n5.recipients} : null,
                    read:r.user_id ? {kind:'confirm',user_id:r.user_id} : null});
            } else if (hasSent(n5.summary)) add({key:'confirm',label:'需求部门（确认请求）',who:'需求部门负责人',userId:null,summary:n5.summary,send:null,read:null});
        }
        if (task.assignee_user_id) add({key:'assignee',label:'办理人 '+assignee,who:'办理人'+assignee,userId:task.assignee_user_id,summary:task.notify_summary,always:true,
            send:task.actions.notify ? {path:endpoint(task)+'/notify',body:{},recipient:assignee} : null,read:{kind:'assignee'}});
        itemRow('impact_request','办理人','报工时与日期影响','notify-impact',{},assignee);
        const returned=task.handle_status==='returned';
        itemRow('triage','PM',returned?'交回处理':'定性与指派','notify-pm',{kind:'triage'},pmName);
        itemRow('confirm_result','PM','确认结果','notify-pm',{kind:'confirm_result'},pmName);
        itemRow('impact_ready','PM','已报影响','notify-pm',{kind:'impact_ready'},pmName);
        const block=task.actions.notify_review_block;
        const reviewSend=task.actions.notify_review || block==='CONFIRM_RESEND';
        const reviewSummary=task.review?.notify_summary;
        if (task.handle_status==='in_review' || hasSent(reviewSummary)) add({key:'review',label:'提出人 '+creator+'（验收）',who:'提出人'+creator,userId:task.created_by,summary:reviewSummary,
            read:{kind:'review'},
            send:reviewSend ? {path:endpoint(task)+'/notify-review',body:{expected_submission_event_id:task.review.latest_submission.event_id},recipient:creator} : null});
        itemRow('result','提出人','处理结果','notify-result',{},creator);
        if (!rows.some(r=>r.key==='review' || r.key==='result') && task.created_by) add({key:'creator',label:'提出人 '+creator,who:'提出人'+creator,userId:task.created_by,summary:null,always:true});
        // 引导提示条：只看此刻这一步该通知谁，不看别的行；impact_request / impact_ready 两行不参与。看的人发不了就不出
        const status=task.handle_status, lead=label=>'请到下方「钉钉通知」区点击「'+label+'」';
        const press=r=>['sent','failed','skipped'].includes(r.summary?.status) ? '重新通知' : '发送通知';
        const stamp=v=>typeof v==='string' ? v.replace('T',' ').slice(0,19) : '';
        const earlier=(a,b)=>!!stamp(a) && !!stamp(b) && stamp(a)<stamp(b);
        const failedText=r=>'⚠️ 通知'+r.who+'失败：请到下方「钉钉通知」区点击「重新通知」重试。';
        const sendable=key=>rows.filter(r=>r.key===key && r.send);
        // 该行还没通知过（或失败）时给提示；text(row) 写没发过时的文案
        const pick=(key,text)=>{
            for (const r of sendable(key)) {
                const s=r.summary?.status || 'none';
                if (s==='failed') return {key,text:failedText(r)};
                if (s==='none') return {key,text:text(r)};
            }
            return null;
        };
        const reworkGate=()=>{
            const r=sendable('assignee')[0];
            if (!r) return null;
            const s=r.summary || {status:'none'}, rejectedAt=task.review?.latest_rejection?.created_at;
            const text='📣 已退回重改：'+lead(press(r))+'，提醒'+r.who+'返工。';
            // 办理人行最近一次送达早于最近一次验收退回：旧的「已通知」不算通知过这次返工
            if (s.status==='none' || (s.status==='failed' && earlier(s.last_attempt_at,rejectedAt)) || (s.status==='sent' && earlier(s.last_sent_at,rejectedAt))) return {key:'assignee',text};
            return s.status==='failed' ? {key:'assignee',text:failedText(r)} : null;
        };
        const todoGate=()=>{
            const r=sendable('assignee')[0];
            if (!r) return pick('triage',t=>'📣 '+(status==='unassigned' ? '任务未指定负责人' : '任务待定性')+'：'+lead('发送通知')+'，提醒'+t.who+(status==='unassigned' ? '指派并定性' : '定性')+'。');
            const s=r.summary?.status || 'none';
            if (s==='sent') {
                const near=r.summary.sent_count<=1 && !!stamp(task.created_at) && !!stamp(r.summary.last_sent_at) && Math.abs(Date.parse(stamp(r.summary.last_sent_at).replace(' ','T'))-Date.parse(stamp(task.created_at).replace(' ','T')))<=120000;
                return {key:'assignee',text:'✅ 已'+(near?'在新增时':'')+'通知'+r.who+'；如需再次提醒，请到下方「钉钉通知」区点击「重新通知」。',info:true};
            }
            return pick('assignee',t=>(task.history||[]).some(e=>e.event_type==='work_task_assigned')
                ? '📣 已指派给'+assignee+'：'+lead('发送通知')+'提醒办理人。'
                : '📣 任务已建好：'+lead('发送通知')+'，提醒'+t.who+'开始办理。');
        };
        const confirmResult=()=>pick('confirm_result',t=>'📣 本轮确认已出结论：'+lead('发送通知')+'，告知'+t.who+'确认结果。');
        const byStatus=()=>{
            if (status==='in_review') return pick('review',t=>'📣 已提交自测：'+lead('发送通知')+'，提醒'+t.who+'验收。');
            if (status==='rework') return reworkGate();
            if (status==='returned') return pick('triage',t=>'📣 已交回 PM：'+lead('发送通知')+'，提醒'+t.who+'处理。');
            if (['done','closed','na'].includes(status)) return pick('result',t=>'📣 '+(status==='done' ? '已确认到位' : task.disposition==='no' ? '已定为不做' : '任务已关闭')+'：'+lead('发送通知')+'，告知'+t.who+'处理结果。');
            return todoGate();
        };
        // 确认轮次待表态时最优先；轮次已出结论、当前用户就是作出该轮结论的人（round.concluded_by，最后表态的部门负责人）且还没告知时，
        //   也优先于办理状态——缩减范围获同意后任务直接是 na，不能被「已结束」那一支盖住。
        //   不是本人（没有代办该轮表态的平台管理员、PM 等；代办出结论那一票的管理员就是结论人）：先按办理状态给提示，没有再退到「告知 PM」（382 P-D1：管理员的行动不该被「告知 PM」盖掉）。
        //   383 P-M1：办理状态给的只是「✅ 已通知」这类纯信息（info）时不算行动提示，仍让「告知 PM」排在前面。
        const lastRound=(task.confirm_rounds || [])[0];
        const concluder=!!lastRound && ['agreed','declined'].includes(lastRound.status) && lastRound.concluded_by!=null && Number(lastRound.concluded_by)===Number(A.state.userId);
        const statusPick=concluder ? null : byStatus();
        const picked=(task.confirm_rounds || []).some(r=>r.status==='pending')
            ? pick('confirm',()=>'📣 需要需求部门确认：请到下方「钉钉通知」区逐个点击「发送通知」，提醒各部门负责人表态。')
            : concluder
                ? confirmResult() || byStatus()
                : (statusPick && !statusPick.info ? statusPick : (confirmResult() || statusPick));
        if (picked) rows.sort((a,b)=>(a.key===picked.key ? 0 : 1)-(b.key===picked.key ? 0 : 1)); // 稳定排序：此刻该点的那一行（组）排最前
        const gate=picked?.text || null;
        const hasFailure=rows.some(r=>r.summary?.status==='failed');
        const section=A.el('section','u-detail-section sbui-item-notify');
        section.dataset.section='notifications';
        section.appendChild(A.el('h3','','钉钉通知（手动触发）'));
        for (const row of rows) {
            const body=A.append(A.el('span','u-nr-body'),[notifyStatus(row.summary)]);
            const sentBefore=row.summary && ['sent','failed','skipped'].includes(row.summary.status);
            if (row.send) body.appendChild(cmd(sentBefore?'重新通知':'发送通知',cc=>sendNotice(task,{...row.send,resend:sentBefore},cc),c,'u-btn-secondary u-nb-btn'));
            // 查询已读只看有没有查看权限，不看能不能发送：本人行、已出结论后没有发送按钮的行同样能查；只读成员能看到任务就能查（383 C-M1，补充方案 F5）。
            //   也不看最近一次尝试是否成功：只要有过送达的那条通知（last_sent_intent_id）且还没读，之后重发失败也照样能查
            if (row.read && row.summary?.last_sent_intent_id && !row.summary.read) {
                const box=A.el('span','u-nr-read-result');
                body.append(cmd('查询已读',cc=>queryRead(task,row,box,cc),c,'u-btn-secondary u-nb-btn'),box);
            }
            const line=A.append(A.el('div','u-notify-row'),[A.el('span','u-nr-label',row.label),body]);
            line.dataset.notify=row.key;
            section.appendChild(line);
        }
        if (block && block!=='CONFIRM_RESEND' && task.handle_status==='in_review') section.appendChild(A.hint(block==='ALL_IN_FLIGHT'?'验收提醒正在发送，请稍后刷新。':block==='SENDER_IS_CREATOR'?'你就是提出人，请直接验收。':'提出人当前无法验收，请由项目经理直接标为完成。'));
        const foot=A.el('div','u-nt-muted sbui-notify-foot');
        // 本模块不直接写 HTML（静态守卫 S10）：加粗与换行用 DOM 节点
        A.append(foot,['本任务通知均',A.el('b','','手动触发'),'——每一步操作后在此点「发送通知」；「查询已读」查询钉钉已读回执。',document.createElement('br'),
            '通知行显示的时间与状态是',A.el('b','','最近一次发送'),'的记录；若期间发生过改派或退回，旧「已通知」不代表已就当前动作重新通知，请按需重发。']);
        section.appendChild(foot);
        return {content:section,hasFailure,gate};
    }
    const eventLabels={
        work_task_created:'新增任务',work_task_assigned:'指派或改派',work_task_returned:'交回 PM',work_task_withdrawn:'撤销任务',
        task_classified:'定性或改判',task_closed:'关闭任务',task_reopened:'重新打开',task_impact_reported:'填报工时与日期影响',
        task_round_created:'发起确认',task_round_voided:'作废确认轮次',task_round_concluded:'确认轮次结束',task_vote_decided:'需求部门表态',
        work_task_review_submitted:'提交自测',work_task_review_approved:'验收通过',work_task_review_rejected:'验收退回',
        work_task_resolved:'完成任务',work_task_admin_edited:'管理员编辑',record_removed:'管理员移除',
    };
    function taskHistory(task) {
        const events=task.history || [];
        return events.length ? A.table(['时间','操作','操作人','说明'],events.map(e=>{
            const details=e.details || {};
            let label=eventLabels[e.event_type] || '任务记录';
            if (e.event_type==='task_vote_decided' && details.by_proxy) label+='（管理员代办）';
            let explanation=details.reason || details.text || details.result_text || details.disposition_text || '';
            if (e.event_type==='work_task_returned') explanation=returnReasons[details.reason] || details.reason || '';
            if (e.event_type==='task_vote_decided') {
                const stance={agree:'同意',object:'不同意'}[details.decision];
                explanation=[stance,explanation].filter(Boolean).join(' · ');
            }
            if (e.event_type==='task_impact_reported') {
                const hours=details.work_hours == null ? '' : '工时 '+details.work_hours+' 小时';
                const delay=details.delay_days == null ? '' : nodeName(details.delay_node_id)+'顺延 '+details.delay_days+' 天';
                explanation=[hours,delay,explanation].filter(Boolean).join(' · ');
            }
            return [fullTime(e.created_at),label,e.operator_name || '—',explanation || '—'];
        })) : null;
    }
    async function taskView(detail,id,selected,c,back,routeParams) {
        const pid=detail.project.id;
        const cached=A.state.testEnv;
        const [{task,assignees},env]=await Promise.all([
            A.request('/tasks/'+id,null,c),
            cached && Number(cached.projectId)===Number(pid) ? Promise.resolve(cached.data) : A.request('/projects/'+pid+'/test-env',null,c).catch(err=>{
                if (err?.stale || err?.name==='AbortError') throw err;
                return null;
            }),
        ]);
        A.assertCurrent(c);
        if (Number(task.project_id)!==Number(pid) || (selected && Number(selected)!==Number(task.node_id))) throw new Error('这条任务不属于当前项目阶段');
        const act=task.actions || {}, rounds=task.confirm_rounds || [], notices=notifications(task,detail,c);
        const query=routeParams || new URLSearchParams(location.hash.slice(1));
        let host;
        const focus=(key,roundId)=>{
            if (!host) return;
            let target=host.querySelector('[data-section="'+key+'"]');
            if (!target && key==='result') target=host.querySelector('[data-section="confirm"]');
            if (!target && ['result','classify','confirm','impact'].includes(key)) target=host.querySelector('[data-section="assessment"]');
            if (key==='confirm' && roundId) {
                const r=Array.from(host.querySelectorAll('[data-round]')).find(el=>Number(el.dataset.round)===Number(roundId));
                if (r) { r.open=true; target=r; }
            }
            if (!target) return;
            if (target.tagName==='DETAILS') target.open=true;
            if (key==='classify') {
                const editor=target.querySelector('.sbui-classify-editor');
                if (editor) editor.open=true;
            }
            target.scrollIntoView({block:'nearest'});
            target.tabIndex=-1; target.focus({preventScroll:true});
        };
        const available=[];
        function action(key,ok,label,run) { if(ok) available.push({key,label,run}); }
        const needVote=rounds.find(r=>r.votes.some(v=>v.can_decide));
        action('confirm',needVote,'查看待确认部门',()=>focus('confirm',needVote?.id));
        action('approve',act.review,'验收通过',cc=>reviewTask(detail,task,'approve',cc));
        action('classifyFocus',act.classify && ['unclassified','declined'].includes(task.classification_state),'填写定性',()=>focus('classify'));
        action('assign',act.assign && ['unassigned','returned'].includes(task.handle_status),'指派负责人',cc=>assignTask(task,assignees,cc));
        action('submit',act.submit_review,task.handle_status==='rework'?'重新提交自测，待验收':'提交自测，待验收',cc=>submitReview(detail,task,cc));
        const missingHours=missingHoursOf(task);
        action('hours',act.impact && missingHours,'补报工时',cc=>reportImpact(detail,task,cc));
        const main=available[0];
        if (act.review) available.push({key:'reject',label:'验收不通过，退回',run:cc=>reviewTask(detail,task,'reject',cc)});
        if (act.assign && !available.some(a=>a.key==='assign')) available.push({key:'assign',label:'改派任务',run:cc=>assignTask(task,assignees,cc)});
        if (act.return) available.push({key:'return',label:'交回 PM',run:cc=>returnTask(task,cc)});
        if (act.complete) available.push({key:'complete',label:'直接标为完成',run:cc=>directDone(detail,task,cc)});
        const lastReturn=task.history?.find(event=>event.event_type==='work_task_returned');
        const returnedReason=returnReasons[lastReturn?.details?.reason];
        const wait={unassigned:'待 PM 指派负责人',todo:'待'+(A.cleanPersonName(task.assignee_name)||'负责人')+'办理',returned:returnedReason ? '已交回，原因：'+returnedReason : '已交回，待 PM 处理',
            in_review:'待提出人'+(A.cleanPersonName(task.creator_name)||'')+'验收',rework:'已退回，待办理人修改',done:'办理已完成',closed:'任务已关闭',na:'本项无需开发办理'};
        const closedLabel=task.close_kind==='withdrawn'?'任务已撤销':task.close_kind==='scope_removed'?'已确认本期移出范围':null;
        const top=[closedLabel || wait[task.handle_status],task.classification_state==='pending'?'待需求部门确认':
            (['unclassified','declined'].includes(task.classification_state) && task.close_kind!=='withdrawn'?'待 PM 定性':null)].filter(Boolean);
        const buttons=available.filter(a=>a!==main && !['classifyFocus','confirm','hours'].includes(a.key)).map(a=>cmd(a.label,a.run,c));
        const shown=new Set((task.review?.history || []).flatMap(h=>h.attachment_ids || []).map(Number));
        const attachments=(task.attachments || []).filter(a=>!shown.has(Number(a.id || a.attachment_id)));
        const handling=[section('review',[
            taskTestEnvShortcut(env),attachments.length ? A.attachmentList(attachments,c) : null,
            taskReviewTimeline(task,c),buttons.length ? A.row(...buttons) : null,
        ])];
        const assessment=[];
        const last=rounds.find(r=>['agreed','declined','recorded'].includes(r.status));
        const needsClassification=needsClassificationOf(task);
        if (act.classify) {
            const form=V().classifyForm(task,{variant:'direction',scopeLocked:last?.status==='agreed',
                save:body=>write(endpoint(task)+'/classify',body,c,'已保存定性。'),error:err=>A.fail(err,c),
            });
            let editor=form;
            if (!needsClassification) {
                editor=A.disclosure('修改定性',form);
                editor.classList.add('sbui-classify-editor');
                editor.open=query.get('section')==='classify';
            }
            assessment.push(section('classify',[editor]));
        }
        if (task.disposition_text && task.disposition_text!==task.result_text) assessment.push(A.el('p','sbui-item-prose',task.disposition_text));
        assessment.push(section('impact',[
            task.delay_node_id ? A.el('small','sbui-item-note','受影响阶段：'+nodeName(task.delay_node_id)) : null,
            task.impact_attachments?.length ? A.attachmentList(task.impact_attachments,c) : null,
            act.impact && main?.key!=='hours' ? cmd(task.handle_status==='done'?'补报工时':'报工时与日期影响',cc=>reportImpact(detail,task,cc),c) : null,
        ]));
        if (rounds.length) assessment.push(section('confirm',rounds.map(r=>confirmRound(detail,task,r,c))));
        const more=[];
        if (act.withdraw) more.push(cmd('撤销任务',cc=>withdrawTask(task,cc),c,'danger'));
        if (act.admin_edit) more.push(cmd('编辑',cc=>adminEditTask(task,assignees,cc),c));
        if (act.admin_remove) more.push(cmd('移除',cc=>adminRemove('tasks',task,'任务',back,cc),c,'danger'));
        if (act.admin_remove_block) more.push(A.hint(act.admin_remove_block));
        if (more.length) handling.push(A.disclosure('更多操作',A.row(...more)));
        if (notices.hasFailure) handling.push(cmd('查看发送失败',()=>focus('notifications'),c));
        const doneWithoutAction=!main && settledOf(task);
        if (missingHours) top.push('待补报工时');
        host=V().detail(task,{waiting:top.join(' · '),hideNext:doneWithoutAction,mainAction:main?{element:cmd(main.label,main.run,c,'primary')}:null,
            handling,assessment,notifications:notices.content,gateHint:notices.gate,history:taskHistory(task)});
        const resultText=host.querySelector('.sbui-item-prose');
        if (task.result_text && resultText) {
            const texts=host.querySelectorAll('[data-section="handling"] > .sbui-item-prose');
            if (texts.length) texts[texts.length-1].dataset.section='result';
        }
        const requested=query.get('section');
        if (['handling','assessment','classify','impact','confirm','review','result','notifications'].includes(requested)) {
            requestAnimationFrame(()=>{ if (A.valid(c) && host.isConnected) focus(requested,query.get('round')); });
        }
        return host;
    }

    A.work = {newTaskButton,taskPanel,taskView,itemLink,closingItemLinks,adminRemove};
})();
