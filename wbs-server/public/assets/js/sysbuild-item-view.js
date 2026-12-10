/* 项目管理事项列表、详情与 PM 定性表单。请求与导航由使用页面传入。 */
(function () {
    'use strict';
    const A = window.SysBuildUI;
    const states = {unassigned:'待指派',todo:'待办理',returned:'已交回',in_review:'待验收',rework:'退回重改',done:'已完成',closed:'已关闭',na:'无需办理'};
    const classification = {unclassified:'待定性',classified:'已定性',pending:'待需求部门确认',agreed:'已确认',declined:'未获同意，待重新定性',recorded:'范围确认前记录'};
    const kinds = {bug:'BUG',feature:'新功能',improvement:'优化',config:'配置变更'};
    const impacts = {in_scope:'范围内',increase:'范围增加',decrease:'范围缩减'};
    const directions = {now:'本期做',next:'留到下一期',no:'不做',answered:'无需开发（已答复）'};
    const priorities = ['unassigned','returned','rework','in_review','todo','na','done','closed'];
    const tone = {in_review:'blue',rework:'amber',returned:'amber',done:'green'};

    function shortTime(value, year) {
        if (!value) return '—';
        const stamp = String(value).replace('T',' ');
        return stamp.slice(0,4) === String(year) ? stamp.slice(5,16) : stamp.slice(0,16);
    }
    function impactNote(t) {
        if (t.close_kind === 'withdrawn') return '';
        if (t.close_kind === 'disposition') return directions[t.disposition] || '';
        const note = [];
        if (['pending','declined','recorded','unclassified'].includes(t.classification_state)) note.push(classification[t.classification_state]);
        if (t.classification_state === 'agreed' && (t.delay_days || t.scope_impact === 'decrease')) note.push(classification.agreed);
        if (['increase','decrease'].includes(t.scope_impact)) note.push(impacts[t.scope_impact]);
        if (t.disposition === 'now' && t.scope_impact === 'increase' && t.work_hours == null) note.push('未报工时');
        if (t.delay_days) note.push('顺延 ' + t.delay_days + ' 天');
        return note.join(' · ');
    }
    function handleLabel(task) {
        if (task.close_kind === 'withdrawn') return '已撤销';
        if (task.close_kind === 'scope_removed') return '本期移出范围';
        return states[task.handle_status] || '—';
    }
    function labelButton(label, fn, cls) {
        const button = A.el('button', cls, label);
        button.type = 'button';
        button.addEventListener('click',fn);
        return button;
    }
    function list(tasks, options) {
        const host = A.el('div','sbui-item-list');
        const year = options.year || new Date().getFullYear();
        const table = subset => {
            const rendered = A.table(['任务','负责人','创建时间','计划完成','办理状态'],subset.map(t => {
            const title = options.href ? A.el('a','sbui-item-title sbui-task-title',t.title) : labelButton(t.title,()=>options.open(t),'sbui-item-title');
            if (options.href) title.href='#'+new URLSearchParams(options.href(t)).toString();
            const note = impactNote(t);
            const subject = A.append(A.el('div','sbui-item-subject'),[title,note ? A.el('small','sbui-item-note',note) : null]);
            return [subject,t.assignee_name || '—',A.el('time','sbui-item-time',shortTime(t.created_at, year)),
                A.el('time','sbui-item-time',t.planned_on || '待排'),A.badge(handleLabel(t),tone[t.handle_status])];
            }));
            if (options.href) rendered.querySelectorAll('tbody tr').forEach((row,index) => {
                row.classList.add('sbui-row-link');
                row.addEventListener('click', e => {
                    if (e.target.closest('a,button,input,select,textarea,summary') || String(window.getSelection?.() || '')) return;
                    options.open(subset[index]);
                });
            });
            return rendered;
        };
        if (options.variant === 'grouped' && tasks.length) {
            for (const status of priorities) {
                const rows = tasks.filter(t=>t.handle_status===status);
                if (rows.length) A.append(host,[A.el('h3','sbui-item-group',states[status]+' · '+rows.length),table(rows)]);
            }
        } else host.appendChild(table(tasks));
        return host;
    }
    function detail(task, options) {
        const host = A.el('article','sbui-item-detail');
        const meta = [task.creator_name || '未知发起人','创建于 '+String(task.created_at || '—').slice(0,16)];
        const subject = A.append(A.el('header','sbui-item-header'),[
            A.el('div','sbui-item-note','任务 #'+task.id),A.el('h2','',task.title),A.el('small','sbui-item-note',meta.join(' · '))
        ]);
        const next = A.append(A.el('div','sbui-item-next'),[
            A.el('strong','',options.waiting || states[task.handle_status]),
            options.mainAction?.element || (options.mainAction ? A.button(options.mainAction.label,options.mainAction.run,'primary') : null),
        ]);
        const section = (title,children) => A.append(A.el('section','sbui-item-section'),[A.el('h3','',title),...children]);
        const handling = section('办理进度',[
            A.facts([['办理状态',handleLabel(task)],['负责人',task.assignee_name||(task.handle_status==='unassigned'?'待指派':'—')],['计划完成',task.planned_on||'待排']]),
            task.body ? A.el('p','sbui-item-prose',task.body) : null,
            task.result_text ? A.el('p','sbui-item-prose',task.result_text) : null,
            ...(options.handling || []),
        ]);
        const withdrawnBeforeClassification=task.close_kind === 'withdrawn' && !task.disposition;
        const assessment = section('定性与确认',[
            ...(withdrawnBeforeClassification ? [
                A.el('p','sbui-item-prose','撤销前未定性'),
            ] : [
                A.facts([['去向',directions[task.disposition]||'待定'],['类型',kinds[task.kind]||'待定'],['范围影响',impacts[task.scope_impact]||'待定']]),
                A.el('p','sbui-item-prose',[
                    task.close_kind === 'withdrawn' ? '撤销前的定性' : classification[task.classification_state],
                    task.delay_days ? '顺延 '+task.delay_days+' 天' : null,
                    task.work_hours != null ? '工时 '+task.work_hours+' 小时' : null,
                ].filter(Boolean).join(' · ')),
            ]),
            ...(options.assessment || []),
        ]);
        handling.dataset.section='handling';
        assessment.dataset.section='assessment';
        A.append(host,[subject,options.hideNext ? null : next]);
        // 补充方案 4.1：每一步的引导提示条，照系统迭代 .si-gate-hint
        if (options.gateHint) host.appendChild(A.el('div','sbui-gate-hint',options.gateHint));
        if (options.variant === 'tabs') {
            const bar = A.el('div','sbui-item-switch');
            const activate = key => {
                handling.hidden = key !== 'handling';
                assessment.hidden = key !== 'assessment';
                for (const b of bar.children) b.setAttribute('aria-pressed', String(b.dataset.section === key));
            };
            for (const [key,text] of [['handling','办理进度'],['assessment','定性与确认']]) {
                const b = labelButton(text,()=>activate(key),'sbui-item-switch-btn');
                b.dataset.section = key; bar.appendChild(b);
            }
            A.append(host,[bar,handling,assessment]);
            activate(options.section === 'assessment' ? 'assessment' : 'handling');
        } else A.append(host,[handling,assessment]);
        // 补充方案 4.1：通知区常驻展开（调用方给的是整段 u-detail-section）
        if (options.notifications) host.appendChild(options.notifications);
        if (options.history) host.appendChild(A.disclosure('操作历史',options.history));
        return host;
    }

    function classifyForm(task, options) {
        const form = A.el('form','sbui-item-form');
        const grid = A.el('div','sbui-item-fields');
        const makeField = (label, control) => A.append(A.el('label','sbui-item-field'),[A.el('span','sbui-label',label),control]);
        const select = (name,items,current) => {
            const field = A.el('select'); field.name=name;
            for (const [value,label] of Object.entries(items)) field.appendChild(new Option(label,value));
            field.value=current; return field;
        };
        const kind = select('kind',{'':'请选择',...kinds},task.kind||'');
        const scope = select('scope_impact',{'':'请选择',...impacts},task.scope_impact||'');
        const direction = select('disposition',directions,task.disposition||'now');
        const done = task.handle_status === 'done';
        if (done) {
            direction.value='now';
            for (const choice of direction.options) choice.disabled=choice.value!=='now';
            for (const choice of scope.options) choice.disabled=choice.value==='decrease';
        }
        const reason = A.el('textarea'); reason.name='disposition_text'; reason.value=task.disposition_text||'';
        reason.rows=2; reason.maxLength=500;
        const reasonField=makeField('去向说明',reason);
        const choices = A.el('div','sbui-item-choices');
        function sync() {
            const answered = direction.value==='answered';
            kind.required=!answered; scope.required=!answered;
            reason.required=answered||direction.value==='no';
            reasonField.firstChild.textContent=answered?'答复内容':direction.value==='no'?'不做原因':'去向说明（选填）';
            for (const b of choices.children) b.setAttribute('aria-pressed', String(b.dataset.value===direction.value));
        }
        kind.addEventListener('change',()=>{
            if (!options.scopeLocked) scope.value=({bug:'in_scope',config:'in_scope',feature:'increase'})[kind.value]||'';
        });
        direction.addEventListener('change',sync);
        scope.disabled=!!options.scopeLocked;
        if (options.variant === 'direction') {
            direction.hidden=true; form.appendChild(direction);
            for (const [value,label] of Object.entries(directions)) {
                const b=labelButton(label,()=>{ direction.value=value; sync(); },'sbui-item-choice');
                b.dataset.value=value; b.disabled=done && value!=='now'; choices.appendChild(b);
            }
            A.append(form,[A.el('span','sbui-label','去向'),choices]);
        } else grid.appendChild(makeField('去向',direction));
        A.append(grid,[makeField('类型',kind),makeField('范围影响',scope)]);
        const save = A.el('button','sbui-btn u-btn-primary primary','保存定性'); save.type='submit';
        const footer = A.append(A.el('div','sbui-item-footer'),[save]);
        A.append(form,[grid,options.scopeLocked ? A.hint('需求部门已确认，范围影响已锁定。') : null,reasonField,footer]); sync();
        form.addEventListener('submit',async e=>{
            e.preventDefault();
            if (!form.reportValidity() || save.disabled) return;
            save.disabled=true; form.dataset.submitting='true';
            try {
                await options.save({ expected_rev:task.rev,kind:kind.value||null,scope_impact:scope.value||null,
                    disposition:direction.value,disposition_text:reason.value.trim()||null });
            } catch (err) {
                if (options.error) options.error(err); else A.fail(err);
            } finally { save.disabled=false; delete form.dataset.submitting; }
        });
        return form;
    }
    window.SysBuildItemView = { list, detail, classifyForm, states, classification, kinds, impacts, directions };
})();
