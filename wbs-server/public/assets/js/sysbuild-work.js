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
            const choices=stages.filter(node=>!node.is_golive_milestone && ['in_progress','not_started'].includes(node.status));
            const selected=choices.find(node=>String(node.id)===selectedStage) || current;
            const options=choices.map(node=>[node.id,[batches.get(node.batch_id),node.name,stageStatus[node.status]].filter(Boolean).join(' · ')]);
            openNewTask(detail,options,selected.id,lease);
        },c,'primary');
    }
    // 382 C-M2：新任务详情挂上后才打提示（挂上之前的重绘会清掉全局提示）。登录身份变了、或地址已离开这条任务则不打；最多等 10 秒。
    function noticeWhenTaskOpened(taskId,message) {
        const session=A.state.session, userId=A.state.userId, token=A.state.token, started=Date.now();
        const tick=()=>{
            if (session!==A.state.session || userId!==A.state.userId || token!==A.state.token || localStorage.getItem('token')!==token) return;
            if (new URLSearchParams(location.hash.slice(1)).get('work_task')!==String(taskId)) return;
            if (A.state.mountedRoute?.get('work_task')===String(taskId) && A.$('sbuiView').querySelector('.sbui-drawer')) {
                A.notice(message);
                return;
            }
            if (Date.now()-started<10000) setTimeout(tick,50);
        };
        setTimeout(tick,0);
    }
    function noticeRoute(task,kind,roundId) {
        if (kind==='confirm') return '/task-confirm-rounds/'+roundId+'/notify';
        const paths={triage:'notify-pm',assess:'notify-assess',lead_assess:'notify-lead-assess',
            assignee:'notify',review:'notify-review',result:'notify-result'};
        return endpoint(task)+'/'+paths[kind];
    }

    // 用户 2026-12-14 定：去掉「钉钉通知下一位处理人」复选框，提交后不再自动发钉钉，统一在抽屉通知区手动发送。
    //   服务端仍返回 next_notify（下一步有可通知的人），页面据此提示去通知区发送。
    function nextHint(result) {
        return result.next_notify?.length ? '已保存。需要提醒下一位处理人时，请在通知区发送钉钉通知。' : '';
    }

    function openNewTask(detail,options,defaultStage,lease) {
        A.dialog('新增任务',[
            {name:'node_id',label:'所属阶段',options,value:defaultStage,required:true,full:true},
            {name:'title',label:'任务标题',required:true,max:100,full:true},textField('body','任务内容',4000),evidence,
            {name:'planned_on',label:'计划完成日',type:'date'},
        ],async(v,c)=>{
            const attachment_ids=await A.stageFiles(detail.project.id,v.files,c);
            const result=await write('/nodes/'+A.id(v.node_id)+'/tasks',{
                title:v.title,body:v.body || null,attachment_ids,planned_on:v.planned_on || null,
            },c);
            if (!result) return;
            const message=nextHint(result);
            A.assertCurrent(c);
            A.closeDialog();
            A.navigate(taskHref(detail.project.id,result.task.node_id,result.task.id));
            if (message) noticeWhenTaskOpened(result.task.id,message);
        },'新增任务',lease);
    }
    const filters = [
        ['mine','待我处理',t=>t.is_mine],
        ['pm','待 PM 处理与复核',t=>['pm_pending','pm_review'].includes(t.handle_status)],
        ['dev','待开发评估',t=>['dev_review','lead_review'].includes(t.handle_status)],
        ['confirm','待需求方确认',t=>t.handle_status==='confirming'],
        ['work','办理中与重改',t=>['todo','rework'].includes(t.handle_status)],
        ['review','待验收',t=>t.handle_status==='in_review'],
    ];
    const typeNames = V().kinds;
    const developer = t => t.route==='pm' && t.assignee_user_id ? 'PM 本人办理' : t.assignee_name || '—';
    const isTerminal = t => ['done','closed'].includes(t.handle_status);
    function selectFilter(label,options) {
        const input=A.el('select');
        input.setAttribute('aria-label',label);
        for (const [id,name] of [['',label],...options]) {
            const opt=A.el('option','',name);
            opt.value=String(id);
            input.appendChild(opt);
        }
        return input;
    }
    function exportTasks(tasks,all) {
        const rows=[['编号','类型','标题',...(all?['所属阶段']:[]),'状态','当前负责','开发人员','工时','计划完成']];
        for (const task of tasks) rows.push([
            task.id,typeNames[task.kind] || '',task.title,...(all?[task.node_name]:[]),
            task.step.label,task.step.holder_names.join('、'),developer(task),task.work_hours,task.planned_on,
        ]);
        const cell = value => {
            const text=String(value ?? '');
            const safe=/^[\s]*[=+@-]/.test(text) ? "'"+text : text;
            return '"' + safe.replace(/"/g,'""') + '"';
        };
        const data=rows.map(row=>row.map(cell).join(',')).join('\r\n');
        const a=A.el('a');
        a.href=A.objectUrl(new Blob(['\uFEFF',data],{type:'text/csv;charset=utf-8'}));
        a.download='项目任务.csv';
        a.click();
        setTimeout(()=>A.releaseUrl(a.href),1000);
    }

    // 任务表整行可点（用户 12-08 定，7e109c5f 加入，#268 F3 重写任务表时丢失，12-14 用户要求恢复）：
    //   点行内任意处打开任务，行内链接 / 按钮仍各自生效；拖选文字、带修饰键的点击不打开。
    //   不改行的 role、不加 tab 停靠：行仍是表格行（套件按 row 定位），键盘走行内标题链接与「处理 / 查看」链接。
    function taskRows(wrap,targets) {
        wrap.querySelectorAll('tbody tr').forEach((tr,index)=>{
            const params=targets[index];
            if (!params) return;
            tr.classList.add('sbui-row-link');
            tr.addEventListener('click',ev=>{
                if (ev.defaultPrevented || ev.button!==0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
                // 398 M-2：只认本行内的交互元素（已结束任务表嵌在 details 折叠里，沿祖先查会命中表外的 details）。
                const hit=ev.target.closest('a, button, input, select, textarea, summary, details');
                if (hit && tr.contains(hit)) return;
                const selectedText=window.getSelection && window.getSelection().toString();
                if (selectedText && selectedText.trim()) return;
                A.navigate(params);
            });
        });
        return wrap;
    }
    function taskPanel(detail,node,data,c,params=new URLSearchParams()) {
        const scope=data.tasks.filter(t=>!node || t.node_id===node.id);
        const project=detail.project.id;
        const all=!node;
        const host=A.el('section','sbui-task-workspace');
        const stats=A.el('div','sbui-chain-stats');
        const controls=A.el('div','sbui-task-controls');
        const tableHost=A.el('div','sbui-task-results');
        const type=selectFilter('全部类型',[...Object.entries(typeNames),['none','未定类型']]);
        const devs=new Map(scope.filter(t=>t.assignee_user_id).map(t=>[t.assignee_user_id,developer(t)]));
        const personFilter=selectFilter('全部开发人员',[...devs]);
        const search=A.el('input');
        search.type='search';
        search.placeholder='搜索编号或标题';
        search.setAttribute('aria-label',search.placeholder);
        let selected=params.get('filter') || '';
        const visible=()=>scope.filter(task=>{
            const test=filters.find(([key])=>key===selected);
            if (test && !test[2](task)) return false;
            if (type.value && (task.kind || 'none')!==type.value) return false;
            if (personFilter.value && String(task.assignee_user_id)!==personFilter.value) return false;
            return ('#'+task.id+' '+task.title).toLowerCase().includes(search.value.trim().toLowerCase());
        });
        for (const [key,label,match] of filters) {
            const button=A.button('',()=>{
                selected=selected===key?'':key;
                refresh();
            },'sbui-chain-stat');
            button.dataset.filter=key;
            button.append(A.el('strong','',String(scope.filter(match).length)),A.el('span','',label));
            stats.appendChild(button);
        }
        const add=data.actions.create ? newTaskButton(detail,node?String(node.id):'',c) : null;
        A.append(controls,[type,personFilter,search,A.button('导出',()=>exportTasks(visible(),all)),add]);
        const renderRows=tasks=>{
            const headings=['编号','类型','标题',...(all?['所属阶段']:[]),'状态','当前负责','工时','计划完成','操作'];
            const targets=[];
            return taskRows(A.table(headings,tasks.map(task=>{
                const target=all?{project,tab:'plan',task_list:1,work_task:task.id}:taskHref(project,node.id,task.id);
                if (selected) target.filter=selected;
                targets.push(target);
                const title=A.link(task.title,target,'sbui-item-title sbui-chain-title');
                const subject=A.append(A.el('div','sbui-chain-subject'),[
                    title,task.scope_impact==='increase'?A.tag('范围增加'):null,
                    task.scope_impact==='decrease'?A.tag('范围缩减'):null,
                    task.delay_days?A.tag('顺延 '+task.delay_days+' 天'):null,
                ]);
                const label=task.step.label;
                const badge=A.badge(label,task.is_mine?'amber':task.handle_status==='done'?'green':isTerminal(task)?'neutral':'blue');
                const actions=task.actions;
                const canAct=actions.judge || actions.assess || actions.pm_review || actions.decide ||
                    actions.arbitrate || actions.submit_review || actions.review;
                return ['#'+task.id,typeNames[task.kind] || '—',subject,...(all?[task.node_name]:[]),badge,
                    task.step.holder_names.join('、') || '—',task.work_hours==null?'—':task.work_hours+' h',
                    task.planned_on || '—',A.link(canAct?'处理':'查看',target,'sbui-btn-xs')];
            })),targets);
        };
        function refresh() {
            for (const card of stats.children) card.setAttribute('aria-pressed',String(card.dataset.filter===selected));
            const tasks=visible();
            const current=tasks.filter(t=>!isTerminal(t));
            const ended=tasks.filter(isTerminal);
            tableHost.replaceChildren();
            if (current.length) tableHost.appendChild(renderRows(current));
            else tableHost.appendChild(A.hint(ended.length?'所选任务均已结束。':'暂无符合条件的任务。'));
            if (ended.length) {
                const fold=A.disclosure('已结束（'+ended.length+'）',renderRows(ended));
                fold.open=!!search.value.trim() || !current.length;
                tableHost.appendChild(fold);
            }
        }
        type.addEventListener('change',refresh);
        personFilter.addEventListener('change',refresh);
        search.addEventListener('input',refresh);
        refresh();
        return A.append(host,[stats,controls,tableHost]);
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
            const body=kind==='tasks'?{reason:v.reason,expected_rev:obj.rev}:{reason:v.reason,expected_title:obj.title ?? null};
            if (!await write('/'+kind+'/'+obj.id+'/remove',body,cc)) return;
            A.closeDialog(); A.navigate(back);
            A.notice('已移除'+label+'，移除原因保存在项目记录中。');
        },'确认移除',A.reserveDialog(c));
        form.prepend(A.hint('移除后不再显示这条'+label+'，项目记录保留标题、编号和原因。'));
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
        const attById = new Map([...task.attachments,...task.proxy_attachments].map((att) => [Number(att.attachment_id || att.id), att]));
        const tl = A.el('div', 'sbui-dtl-timeline sbui-review-timeline');
        history.forEach((item) => {
            const cls = item.type === 'approved' ? ' is-done' : item.type === 'rejected' ? ' is-err' : '';
            const roundTag = item.round ? '第 ' + item.round + ' 轮 · ' : '';
            const title = item.type === 'submitted'
                ? roundTag + '开发提交自测，待验收'
                : item.type === 'rejected'
                    ? roundTag + '验收不通过，退回修改'
                    : roundTag + '验收通过（任务完成）';
            const matched = [...item.attachment_ids,...(item.proxy_attachment_ids || [])].map((aid) => attById.get(Number(aid))).filter(Boolean);
            const body = A.append(A.el('div', 'sbui-dtl-tl-body'), [
                A.append(A.el('div', 'sbui-dtl-tl-top'), [
                    A.el('span', 'sbui-dtl-tl-title', title),
                    A.el('span', 'sbui-dtl-tl-meta', (item.operator_name || '成员') + ' · ' + fullTime(item.created_at)),
                ]),
                item.by_proxy ? A.hint(item.type==='submitted'?'代报自测':'管理员代验') : null,
                item.work_hours!=null ? A.hint('累计 '+item.work_hours+' 小时') : null,
                item.actual_delay_days!=null ? A.hint('实际顺延 '+item.actual_delay_days+' 天') : null,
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

    const select = (name,label,options,value='') => ({
        name,label,options:[['','请选择'],...options],value:value ?? '',
    });
    const proxyReason = () => textField('proxy_reason','代办理由',500,true);
    const submitLabels = {judge:'提交初判',assess:'提交评估',pm_review:'提交复核',arbitrate:'提交拍板'};
    function decisionForm(data,action,c) {
        const {task,assignees,demand_parties,delay_nodes}=data;
        const judge=action==='judge';
        const assess=action==='assess';
        const review=action==='pm_review';
        const lead=task.handle_status==='lead_review';
        const decisions={
            judge:Object.entries(V().directions),
            assess:[['agree','与初判一致'],['dispute','不一致或需顺延'],
                ...(!lead && task.can_escalate?[['escalate','拿不准，转开发负责人']]:[]),
                ['return',lead?'不归开发方做，交回 PM':'不该由我办，交回 PM']],
            pm_review:[['adopt','采纳开发意见'],['keep','维持原判'],['escalate','呈交需求方拍板'],['drop','改为下一期或不做']],
            arbitrate:Object.entries(V().choices),
        };
        const labels={judge:'处理去向',assess:'评估结论',pm_review:'复核结论',arbitrate:'拍板结论'};
        const branch=judge?'disposition':'decision';
        const defs=[{...select(branch,labels[action],decisions[action]),required:true,full:true}];
        if (review) defs.push(select('drop_to','改为',[['next','下一期'],['no','不做']]));
        if (judge || assess) {
            defs.push(select('kind','任务类型',Object.entries(V().kinds),task.kind),
                select('scope_impact','范围影响',Object.entries(V().impacts),task.scope_impact),
                select('delay_node_id','顺延阶段',delay_nodes.map(n=>[n.id,n.name]),task.delay_node_id || task.node_id),
                {name:'delay_days',type:'number',label:'预计顺延天数（不顺延留空）',min:1,value:task.delay_days});
        }
        if (judge) defs.push(select('route','办理方式',[['dev','开发方办理'],['pm','PM 本人办理']],task.route));
        if (judge || lead) defs.push(select('assignee_user_id','开发人员',people(assignees),task.assignee_user_id || task.prior_assignee_user_id));
        if ((judge || review) && demand_parties.length) defs.push(select('demand_party_id','归属需求部门',people(demand_parties),task.demand_party_id));
        if (judge) defs.push({name:'planned_on',type:'date',label:'计划完成日',value:task.planned_on});
        const note=judge?'disposition_text':action==='arbitrate'?'text':'reason';
        defs.push(textField(note,judge?'说明或答复':assess?'评估理由':review?'复核理由或分歧说明':'拍板意见',500));
        if (review) defs.push({...evidence,label:'复核凭据截图（选填）',accept:'image/*'});
        if (task.by_proxy) defs.push(proxyReason());
        const preview=A.el('p','sbui-destination');
        preview.setAttribute('aria-live','polite');
        let generation=0;
        let approvedPreview=null;
        const form=A.form(defs,async(v,cc)=>{
            const payload=decisionPayload(v);
            if (!approvedPreview || JSON.stringify(payload)!==approvedPreview) throw new Error('请先核对提交后的去向');
            if (judge) payload.disposition_text=v.disposition_text || null;
            else if (action==='arbitrate') payload.text=v.text || null;
            else payload.reason=v.reason || null;
            if (task.by_proxy) payload.proxy_reason=v.proxy_reason;
            if (action==='arbitrate' && task.by_proxy) payload.expected_delegation_id=task.current_round.responsible_delegation_id;
            if (review && ['adopt','keep'].includes(v.decision) && v.files.length) {
                payload.attachment_ids=await A.stageFiles(task.project_id,v.files,cc);
            }
            await transition(task,action.replace('_','-'),payload,cc);
        },submitLabels[action],c);
        form.classList.add('sbui-chain-form');
        const save=form.querySelector('[type=submit]');
        save.before(preview);
        function decisionPayload(values) {
            const choice=values[branch];
            const result=judge ? {disposition:choice} : {decision:choice};
            if ((judge && choice==='now') || (assess && choice==='dispute')) {
                result.kind=values.kind;
                result.scope_impact=values.scope_impact;
                if (values.scope_impact!=='decrease' && values.delay_days) {
                    result.delay_days=Number(values.delay_days);
                    result.delay_node_id=Number(values.delay_node_id);
                }
            }
            if (judge && choice==='now' && values.scope_impact!=='decrease') {
                result.route=values.route;
                if (values.route==='dev') result.assignee_user_id=Number(values.assignee_user_id);
            }
            if (lead && choice!=='return') result.assignee_user_id=Number(values.assignee_user_id);
            if (judge && choice==='now') result.planned_on=values.planned_on || null;
            if (review && choice==='drop') result.drop_to=values.drop_to;
            if ((judge && choice==='now' || review && choice!=='drop') && values.demand_party_id) {
                result.demand_party_id=Number(values.demand_party_id);
            }
            return result;
        }
        function display(name,show,required=false) {
            const control=form.elements.namedItem(name);
            if (!control) return;
            control.closest('label').hidden=!show;
            control.disabled=!show;
            control.required=show && required;
        }
        async function update() {
            if (form.dataset.submitting==='true') return;
            const version=++generation;
            save.disabled=true;
            approvedPreview=null;
            const values=Object.fromEntries(defs.map(d=>[d.name,form.elements.namedItem(d.name).value]));
            const choice=values[branch];
            const now=judge && choice==='now';
            const plan=now || assess && choice==='dispute';
            const delay=plan && values.scope_impact!=='decrease';
            display('kind',plan,true);
            display('scope_impact',plan,true);
            display('delay_node_id',delay,!!values.delay_days);
            display('delay_days',delay);
            display('route',now && delay,true);
            display('assignee_user_id',(now && delay && values.route==='dev') || (lead && !!choice && choice!=='return'),true);
            display('demand_party_id',now || (review && !!choice && choice!=='drop' && !task.demand_party_id),true);
            display('drop_to',choice==='drop',true);
            display('planned_on',now);
            display('files',review && ['adopt','keep'].includes(choice));
            display(note,!!choice,(judge && ['no','answered'].includes(choice)) ||
                (assess && choice!=='agree') || (review && choice!=='adopt'));
            preview.textContent='';
            if (!choice) return;
            const payload=decisionPayload(values);
            if (Array.from(form.elements).some(input=>input.required && !input.disabled && ![note,'proxy_reason'].includes(input.name) && !input.validity.valid)) {
                preview.textContent='请补齐方案选项';
                return;
            }
            preview.textContent='正在核对去向…';
            const body={action,...payload};
            if (action==='arbitrate') body.round_id=task.current_round.id;
            try {
                const result=await A.request(endpoint(task)+'/landing-preview',{method:'POST',body},c);
                if (version!==generation || !A.valid(c)) return;
                if (result.landing==='blocked') {
                    preview.textContent=result.hint;
                    return;
                }
                const suffix=result.round_mode==='arbitration' && result.handle_status==='confirming'?'待需求方拍板':
                    result.handle_status==='confirming'?'待需求方确认':V().states[result.handle_status];
                const prefix=result.landing==='record'?'登记后':result.landing==='arbitration_approved'?'拍板即批准，':'';
                preview.textContent='提交后：'+prefix+suffix+(result.hint?' · '+result.hint:'');
                approvedPreview=JSON.stringify(payload);
                save.disabled=false;
            } catch(err) {
                if (version!==generation || !A.valid(c)) return;
                if (err.status===409) await A.renderThenNotice(c,A.errorText(err),true);
                else preview.textContent=A.errorText(err);
            }
        }
        form.addEventListener('input',event=>{
            if (![note,'proxy_reason','files'].includes(event.target.name)) update();
        });
        update();
        return form;
    }
    // hint=false：撤销任务、提出人编辑、管理员更正这类原先就不带通知的操作，保存后不提示去通知区。
    async function transition(task,action,body,c,hint=true) {
        const url=action==='decide' || action==='arbitrate' || action==='withdraw-round'
            ? '/task-confirm-rounds/'+task.current_round.id+'/'+(action==='withdraw-round'?'withdraw':action)
            : endpoint(task)+'/'+action;
        const saved=await write(url,{...body,expected_rev:task.rev},c);
        if (!saved) return;
        const message=hint ? nextHint(saved) : '';
        if (A.valid(c)) await A.renderThenNotice(c,message || '已保存。');
    }

    function resultForm(task,action,c,dialog=false) {
        const self=action==='submit-review';
        const direct=action==='complete';
        const fields=[];
        if (!self && !direct) {
            fields.push({...select('decision','验收结论',[['approve','验收通过'],['reject','验收不通过，退回重改']]),full:true,required:true});
            if (task.by_proxy) fields.push(proxyReason());
        }
        fields.push(textField('text',self?'自测说明':direct?'完成说明':'验收意见',self?1000:500,self));
        if (self || direct) {
            fields.push({name:'work_hours',label:'实际工时（累计小时）',type:'number',required:task.scope_impact==='increase',min:0,value:task.work_hours},
                {name:'actual_delay_days',label:'实际顺延（累计天数）',type:'number',min:0,value:task.actual_delay_days});
        }
        if (self && task.proxy_submission) fields.push({...evidence,name:'proof',label:'开发方意见截图',required:true,accept:'image/*'});
        fields.push(evidence);
        const title=self?'提交自测':direct?'PM 直接完成':'提交验收结论';
        const submit=async(v,cc)=>{
            const body={text:v.text || null};
            if (self || direct) {
                if (v.work_hours!=='') body.work_hours=Number(v.work_hours);
                if (v.actual_delay_days!=='') body.actual_delay_days=Number(v.actual_delay_days);
            } else {
                body.decision=v.decision;
                if (task.by_proxy) body.proxy_reason=v.proxy_reason;
            }
            if (v.proof) body.proxy_attachment_ids=await A.stageFiles(task.project_id,v.proof,cc);
            body.attachment_ids=await A.stageFiles(task.project_id,v.files,cc);
            await transition(task,action,body,cc);
        };
        const form=dialog ? A.dialog(title,fields,submit,'确认直接完成',A.reserveDialog(c)) : A.form(fields,submit,title,c);
        if (self) form.elements.text.minLength=5;
        if (self || direct) {
            form.elements.work_hours.step='any';
            form.elements.work_hours.max='100000';
        }
        if (direct) form.prepend(A.hint('记录为 PM 直接完成（未经验收）。'));
        if (form.elements.decision) {
            const save=form.querySelector('[type=submit]');
            const preview=A.el('span','sbui-destination');
            save.before(preview);
            const update=()=>{
                const choice=form.elements.decision.value;
                save.disabled=!choice;
                form.elements.text.required=choice==='reject';
                preview.textContent=choice==='approve'?'提交后：已完成':choice==='reject'?'提交后：退回重改，无法办理时交回 PM':'';
            };
            form.elements.decision.addEventListener('change',update);
            update();
        }
        return form;
    }

    function voteForm(task,vote,c) {
        const fields=[
            {...select('decision','表态',[['agree','同意'],['object','不同意']]),required:true,full:true},
            textField('text','意见（不同意时必填）',500),
            ...(vote.by_proxy?[proxyReason()]:[]),
        ];
        const form=A.form(fields,async(v,cc)=>{
            const body={party_id:vote.party_id,decision:v.decision,text:v.text || null};
            if (vote.by_proxy) {
                body.expected_delegation_id=vote.responsible_delegation_id;
                body.proxy_reason=v.proxy_reason;
            }
            await transition(task,'decide',body,cc);
        },vote.by_proxy?'管理员代办此步':'提交表态',c);
        const save=form.querySelector('[type=submit]');
        const preview=A.el('span','sbui-destination');
        save.before(preview);
        function update() {
            const choice=form.elements.decision.value;
            form.elements.text.required=choice==='object';
            save.disabled=!choice;
            const remaining=task.current_round.votes.filter(v=>v.status==='pending').length;
            const after=remaining>1?'等待其他部门确认':task.scope_impact==='decrease'?'关闭并移出范围':'待办理，无法办理时交回 PM';
            preview.textContent=choice?'提交后：'+(choice==='agree'?after:'交回 PM'):'';
        }
        form.elements.decision.addEventListener('change',update);
        update();
        const block=A.panel(vote.party_name,[form]);
        block.dataset.partyId=vote.party_id;
        return block;
    }

    function currentForms(data,c) {
        const {task}=data;
        const actions=task.actions;
        let form;
        if (actions.judge) form=decisionForm(data,'judge',c);
        else if (actions.assess) form=decisionForm(data,'assess',c);
        else if (actions.pm_review) form=decisionForm(data,'pm_review',c);
        else if (actions.arbitrate) form=decisionForm(data,'arbitrate',c);
        else if (actions.decide) return task.current_round.votes.filter(v=>v.can_decide).map(v=>voteForm(task,v,c));
        else if (actions.submit_review) form=resultForm(task,'submit-review',c);
        else if (actions.review) form=resultForm(task,'review',c);
        if (form && (task.by_proxy || task.proxy_submission)) {
            const block=A.disclosure(task.proxy_submission?'PM 代报自测':'管理员代办此步',form);
            block.classList.add('sbui-proxy-form');
            return block;
        }
        return form || null;
    }

    function sideActions(data,back,c) {
        const {task,assignees}=data;
        const actions=task.actions;
        const buttons=[];
        function dialog(label,action,defs,bodyFor,hint=true) {
            buttons.push(cmd(label,()=>{
                const f=A.dialog(label,defs,async(v,cc)=>{
                    await transition(task,action,bodyFor(v),cc,hint);
                },label,A.reserveDialog(c));
                const branch=f.elements.namedItem('reason');
                if (branch?.tagName==='SELECT' || action==='assign') {
                    const save=f.querySelector('[type=submit]');
                    save.disabled=true;
                    const selectInput=action==='assign'?f.elements.assignee_user_id:branch;
                    selectInput.addEventListener('change',()=>{save.disabled=!selectInput.value;});
                }
            },c));
        }
        if (actions.complete) buttons.push(cmd('直接标为完成',()=>resultForm(task,'complete',c,true),c));
        if (actions.assign) dialog('改派开发人员','assign',[
            {...select('assignee_user_id','开发人员',people(assignees.filter(a=>a.id!==task.assignee_user_id))),required:true},
        ],v=>({assignee_user_id:A.id(v.assignee_user_id)}));
        if (actions.return) dialog('交回 PM','return',[
            {...select('reason','交回原因',Object.entries(V().reasonLabels)),required:true},textField('text','交回说明',500,true),
        ],v=>({reason:v.reason,text:v.text}));
        // #278：提出人在任务从未被 PM 处理过之前可改标题和描述（服务端判定，页面只按 actions 显示）
        if (actions.creator_edit) dialog('编辑任务','creator-edit',[
            {name:'title',label:'任务标题',value:task.title,max:100,required:true,full:true},
            {...textField('body','任务内容',4000),value:task.body || ''},
        ],v=>({title:v.title,body:v.body}),false);
        for (const [key,action,title] of [
            ['recall','recall','收回重判'],['withdraw_round','withdraw-round','撤回确认'],['reopen','reopen','重新处理'],['withdraw','withdraw','撤销任务'],
        ]) {
            if (actions[key]) dialog(title,action,[textField('reason','原因',500,true)],v=>({reason:v.reason}),key!=='withdraw');
        }
        if (actions.admin_edit) dialog('管理员更正','admin-edit',[
            {name:'title',label:'任务标题',value:task.title,max:100,required:true,full:true},
            {name:'planned_on',type:'date',label:'计划完成日',value:task.planned_on},textField('reason','更正原因',500,true),
        ],v=>({title:v.title,planned_on:v.planned_on || null,reason:v.reason}),false);
        if (actions.admin_remove) buttons.push(cmd('移除任务',()=>adminRemove('tasks',task,'任务',back,c),c,'danger'));
        return [buttons.length?A.row(...buttons):null,A.hint(actions.admin_remove_block)];
    }
    const notifyLabels={
        sent:'已发送',failed:'发送失败',error:'发送失败',skipped:'无需发送',already_sent:'已通知',in_flight:'发送中',
        conflict:'状态已变化',gone:'记录已失效',confirm_changed:'负责人已变更',pending:'等待发送',
    };
    // 发送结果的判定只此一处：通知区点发送（sendNotice）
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
    function reminders(task,c) {
        const labels={triage:'PM 处理',assess:'开发评估',lead_assess:'开发负责人评估',confirm:'需求方确认',
            assignee:'办理',review:'验收',result:'处理结果'};
        const lines=[];
        let quick=null;
        function row(kind,recipient,summary,canSend,roundId=null) {
            if (!canSend && (!summary || summary.status==='none')) return;
            const label=labels[kind]+(recipient?.name?' · '+recipient.name:'');
            const line=A.append(A.el('div','sbui-notify-item'),[A.text(label),notifyStatus(summary)]);
            if (canSend) {
                const body=kind==='triage'?{kind:'triage'}:{};
                if (kind==='confirm' && recipient?.user_id) body.user_id=recipient.user_id;
                const resend=!!summary?.last_sent_intent_id;
                const send=cc=>sendNotice(task,{body,path:noticeRoute(task,kind,roundId),recipient:recipient?.name,resend},cc);
                line.appendChild(cmd(resend?'重新通知':'发送通知',send,c));
                if (!quick && kind!=='result') {
                    quick=cmd('钉钉催办',cc=>kind==='confirm'
                        ? sendNotice(task,{path:noticeRoute(task,kind,roundId),body:{},resend:false},cc)
                        : send(cc),c);
                }
            }
            if (summary?.last_sent_intent_id) {
                const status=A.el('span');
                const read={kind};
                if (recipient?.user_id) read.user_id=recipient.user_id;
                A.append(line,[cmd('查询已读',cc=>queryRead(task,{label,read},status,cc),c),status]);
            }
            lines.push(line);
        }
        for (const [kind,info] of Object.entries(task.item_notifications)) {
            if (!info.recipients.length) row(kind,null,info.summary,false,info.round_id);
            for (const r of info.recipients) row(kind,r,r.notify_summary,r.may_send,info.round_id);
        }
        const owner=task.holders[0];
        row('assignee',task.assignee_user_id?{user_id:task.assignee_user_id,name:developer(task)}:null,
            task.notify_summary,task.actions.notify);
        const review=task.review;
        row('review',task.handle_status==='in_review'?owner:null,review.notify_summary,
            task.actions.notify_review || task.actions.notify_review_block==='CONFIRM_RESEND');
        const panel=A.panel('钉钉通知',lines.length?lines:[A.hint('暂无通知记录')]);
        panel.dataset.section='notifications';
        panel.classList.add('sbui-item-notify');
        return {panel,quick};
    }

    async function taskView(detail,id,selected,c,back,params) {
        const data=await A.request('/tasks/'+id,null,c);
        A.assertCurrent(c);
        const {task}=data;
        if (task.project_id!==detail.project.id || (selected && selected!==task.node_id)) throw new Error('这条任务不属于当前项目阶段');
        const notices=reminders(task,c);
        const form=currentForms(data,c);
        const view=V().detail(task,{
            c,nodes:data.delay_nodes,developer:developer(task),
            current:[form,!task.is_mine?notices.quick:null],secondary:sideActions(data,back,c),
            review:taskReviewTimeline(task,c),environment:taskTestEnvShortcut(A.state.testEnv?.data),
            notifications:notices.panel,
        });
        if (params.has('section') || params.has('round')) {
            requestAnimationFrame(()=>{
                if (!A.valid(c) || !view.isConnected) return;
                const key=params.get('section')==='notifications'?'notifications':'current';
                const block=view.querySelector('[data-section="'+key+'"]');
                block.tabIndex=-1;
                block.focus({preventScroll:true});
                block.scrollIntoView({block:'nearest'});
            });
        }
        return view;
    }

    A.work={newTaskButton,taskPanel,taskView,itemLink,closingItemLinks,adminRemove};
})();
