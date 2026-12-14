/* 人员指定、有效任职和授权及历史。操作入口使用服务端返回的 actions。 */
(function () {
    'use strict';
    const A = window.SysBuildUI;
    const labels = Object.freeze({ joined: '已加入', removed: '已移出', active: '已生效', ended: '已结束', revoked: '已撤销' });
    const statusText = (status) => labels[status] || String(status || '—');
    const reason = () => ({ name: 'reason', label: '原因', type: 'textarea', required: true, max: 500 });
    const usersOptions = (users) => [['', '请选择平台账号'], ...users.map((user) => [user.id, user.display_name || user.username])];
    const nullableId = (value) => value ? A.id(value) : null;
    const leaderLabel = (side) => side === 'dev' ? '开发方负责人' : '需求方领导';
    const representativeLabel = (side) => side === 'dev' ? '开发方负责人' : '需求方负责人';

    function developerMultiPicker(options, initialIds) {
        const chosen = [];
        const optMap = new Map(options.filter(([v]) => v !== '' && v !== null && v !== undefined).map(([v, label]) => [String(v), label]));
        for (const id of (initialIds || [])) {
            const key = String(id);
            if (optMap.has(key) && !chosen.includes(key)) chosen.push(key);
        }
        const wrap = A.el('div', 'sbui-dev-picker');
        const pickerRow = A.el('div', 'sbui-dev-picker-row');
        const select = A.el('select');
        select.name = 'dev_developer_picker';
        select.setAttribute('aria-label', '选择开发人员');
        const chips = A.el('div', 'sbui-dev-chips');
        let changeListener = null;
        const changed = () => { if (changeListener) changeListener(); };

        function syncSelect() {
            select.replaceChildren();
            const blank = A.el('option', '', chosen.length ? '继续添加开发人员（可多选）' : '选择开发人员（可多选，可选填）');
            blank.value = '';
            select.appendChild(blank);
            for (const [val, caption] of options) {
                if (val === '' || val === null || val === undefined) continue;
                const key = String(val);
                if (chosen.includes(key)) continue;
                const opt = A.el('option', '', caption);
                opt.value = key;
                select.appendChild(opt);
            }
        }
        function renderChips() {
            chips.replaceChildren();
            if (!chosen.length) {
                chips.appendChild(A.el('span', 'sbui-muted', '未添加开发人员（可稍后补充）'));
                return;
            }
            for (const key of chosen) {
                const chip = A.el('span', 'sbui-dev-chip');
                const rm = A.el('button', 'sbui-dev-chip-rm', '×');
                rm.type = 'button';
                rm.setAttribute('aria-label', '移除开发人员 ' + (optMap.get(key) || key));
                rm.addEventListener('click', () => {
                    const idx = chosen.indexOf(key);
                    if (idx >= 0) chosen.splice(idx, 1);
                    syncSelect();
                    renderChips();
                    changed();
                });
                chip.append(A.el('span', '', optMap.get(key) || ('#' + key)), rm);
                chips.appendChild(chip);
            }
        }
        function addSelected() {
            const val = select.value;
            if (!val || chosen.includes(val)) return;
            chosen.push(val);
            syncSelect();
            renderChips();
            changed();
        }
        select.addEventListener('change', addSelected);
        pickerRow.append(select);
        wrap.append(pickerRow, chips);
        syncSelect();
        renderChips();
        return {
            node: wrap,
            readIds: () => chosen.map((v) => A.id(v)),
            hasId: (id) => chosen.includes(String(id)),
            onChange(fn) { changeListener = fn; },
        };
    }
    // F22（303 M2）：同一账号既选作开发方负责人又选作开发人员时只提示，不替用户改选；是否允许由服务端裁定。
    function bindDuplicateHint(responsibleSelect, picker) {
        const note = A.el('p', 'sbui-hint sbui-dup-hint');
        note.hidden = true;
        note.setAttribute('role', 'status');
        const sync = () => {
            const duplicated = !!responsibleSelect.value && picker.hasId(responsibleSelect.value);
            note.hidden = !duplicated;
            note.textContent = duplicated ? '该账号同时选为开发方负责人和开发人员，保存时由服务端判定是否允许；如不需要请移除其中一处。' : '';
        };
        responsibleSelect.addEventListener('change', sync);
        picker.onChange(sync);
        picker.node.appendChild(note);
    }

    async function save(path, values, c, method) {
        await A.request(path, { method: method || 'POST', body: values }, c);
        await A.render();
    }
    function reasonAction(label, path) {
        A.dialog(label, [reason()], (values, c) => save(path, values, c), label);
    }
    function stamp(label, member, side) {
        const body = A.append(A.el('div', 'sbui-stamp-body'), [
            A.el('small', '', label),
            A.row(A.el('strong', '', member ? member.name : '待指定'), member ? A.badge('生效中', 'green') : A.badge('待指定', 'neutral')),
            member ? A.el('small', '', member.effective_at + ' 生效') : null,
        ]);
        return A.append(A.el('div', 'sbui-stamp'), [A.avatar(member ? member.name : '待', side === 'dev' ? 'dev' : ''), body]);
    }
    function pairFields(side, options, leader, representative, requireRepresentative = side === 'demand') {
        return [
            { name: 'leader_user_id', label: leaderLabel(side), required: true, value: leader || '', options },
            { name: 'representative_user_id', label: representativeLabel(side), required: requireRepresentative, value: representative || '', options },
        ];
    }
    const pairValues = (values) => ({
        leader_user_id: nullableId(values.leader_user_id), representative_user_id: nullableId(values.representative_user_id),
    });

    // 建档弹窗里的一行参与方：名称、领导、负责人并排。列标题只在首行显示，其余行的标题留给读屏。
    function partyRow(options, names, captions, required) {
        const row = A.el('div', 'sbui-party-row');
        row.setAttribute('role', 'group');
        const name = A.el('input');
        name.name = names[0]; name.required = required; name.maxLength = 50;
        const leader = A.el('select');
        leader.name = names[1]; leader.required = required;
        const representative = A.el('select');
        representative.name = names[2]; representative.required = required;
        for (const select of [leader, representative]) {
            for (const [value, caption] of options) {
                const option = A.el('option', '', caption);
                option.value = String(value);
                select.appendChild(option);
            }
        }
        const cell = (caption, control) => A.append(A.el('label'), [A.el('span', 'sbui-label', caption), control]);
        A.append(row, [cell(captions[0], name), cell(captions[1], leader), cell(captions[2], representative)]);
        return { row, name, leader, representative };
    }
    function initialDemandField(options) {
        return {
            name: 'demand_parties',
            required: true,
            label: '需求部门',
            render(c) {
                const group = A.el('fieldset', 'sbui-full sbui-party-group');
                group.name = 'demand_parties';
                const rows = A.el('div', 'sbui-party-rows');
                const fields = [];
                const update = () => {
                    fields.forEach(({ row, remove }, index) => {
                        row.setAttribute('aria-label', '需求部门 ' + (index + 1));
                        remove.setAttribute('aria-label', '移除需求部门 ' + (index + 1));
                        remove.hidden = fields.length === 1;
                        row.dataset.index = String(index);
                    });
                };
                const add = () => {
                    A.assertCurrent(c);
                    const item = partyRow(options, ['demand_name', 'demand_leader_user_id', 'demand_representative_user_id'], ['部门名称', '需求方领导', '需求方负责人'], true);
                    item.remove = A.button('移除', () => {
                        A.assertCurrent(c);
                        const index = fields.indexOf(item);
                        if (index < 0 || fields.length === 1) return;
                        fields.splice(index, 1);
                        item.row.remove();
                        update();
                        fields[Math.min(index, fields.length - 1)].name.focus();
                    });
                    item.row.appendChild(item.remove);
                    rows.appendChild(item.row);
                    fields.push(item);
                    update();
                    if (fields.length > 1) item.name.focus();
                };
                A.append(group, [A.el('legend', '', '需求部门（必填）'), rows, A.button('再添加一个需求部门', add)]);
                add();
                return { label: group, control: group, def: this, readValue: () => fields.map(({ name, leader, representative }) => ({
                    name: name.value, leader_user_id: nullableId(leader.value), representative_user_id: nullableId(representative.value),
                })) };
            },
        };
    }
    function initialDevField(options) {
        return {
            name: 'dev_party',
            label: '开发方',
            render() {
                const group = A.el('fieldset', 'sbui-full sbui-party-group');
                group.name = 'dev_party';
                const row = A.el('div', 'sbui-party-row sbui-dev-party-row');
                row.setAttribute('role', 'group');
                const name = A.el('input');
                name.name = 'dev_name';
                name.maxLength = 50;
                name.placeholder = '如：研发中心 / 外部研发团队';
                const responsible = A.el('select');
                responsible.name = 'dev_responsible_user_id';
                for (const [value, caption] of options) {
                    const option = A.el('option', '', caption);
                    option.value = String(value);
                    responsible.appendChild(option);
                }
                const devPicker = developerMultiPicker(options, []);
                bindDuplicateHint(responsible, devPicker);
                const cell = (caption, control) => A.append(A.el('label'), [A.el('span', 'sbui-label', caption), control]);
                const devCell = A.append(A.el('div', 'sbui-dev-picker-cell'), [A.el('span', 'sbui-label', '开发人员（可多选）'), devPicker.node]);
                A.append(row, [cell('开发方名称', name), cell('开发方负责人', responsible), devCell]);
                A.append(group, [
                    A.el('legend', '', '开发方（可选）'),
                    A.hint('开发方可以稍后填写；填写时请指定开发方负责人，开发人员可选择多位。'),
                    A.append(A.el('div', 'sbui-party-rows'), [row]),
                ]);
                return {
                    label: group,
                    control: group,
                    def: this,
                    readValue: () => ({
                        name: name.value,
                        responsible_user_id: responsible.value,
                        developer_user_ids: devPicker.readIds(),
                    }),
                };
            },
        };
    }
    function initialPeopleFields(options) {
        return [initialDemandField(options), initialDevField(options)];
    }
    async function addParty(detail, side, c) {
        const lease = A.reserveDialog(c);
        const users = await A.request('/users/active', { platform: true }, lease);
        const options = usersOptions(users);
        A.assertCurrent(lease);
        const title = side === 'dev' ? '添加开发方' : '添加需求部门';
        if (side === 'dev') {
            let picker = null;
            const defs = [
                { name: 'name', label: '开发方名称', required: true, max: 50, full: true },
                { name: 'responsible_user_id', label: '开发方负责人', required: true, options, full: true },
                {
                    name: 'developer_user_ids',
                    label: '开发人员（可多选）',
                    render() {
                        picker = developerMultiPicker(options, []);
                        const box = A.append(A.el('div', 'sbui-full'), [A.el('span', 'sbui-label', '开发人员（可多选，可选填）'), picker.node]);
                        return { label: box, control: box, def: this, readValue: () => picker.readIds() };
                    },
                },
            ];
            const form = A.dialog(title, defs, (values, cc) => save('/projects/' + detail.project.id + '/parties', {
                side: 'dev',
                name: values.name,
                responsible_user_id: nullableId(values.responsible_user_id),
                developer_user_ids: values.developer_user_ids || [],
            }, cc), title, lease);
            const respSelect = form.querySelector('[name="responsible_user_id"]');
            if (respSelect && picker) bindDuplicateHint(respSelect, picker);
            return;
        }
        A.dialog(title, [
            { name: 'name', label: '需求部门名称', required: true, max: 50 },
            ...pairFields(side, options),
        ], (values, cc) => save('/projects/' + detail.project.id + '/parties', { side, name: values.name, ...pairValues(values) }, cc), title, lease);
    }
    async function assignPeople(party, c) {
        const lease = A.reserveDialog(c);
        const options = usersOptions(await A.request('/users/active', { platform: true }, lease));
        A.assertCurrent(lease);
        if (party.side === 'dev') {
            const currentId = party.delegate?.user_id || party.owner?.user_id || '';
            const title = party.name + ' · 更换开发方负责人';
            const form = A.dialog(title, [
                { name: 'responsible_user_id', label: '开发方负责人', required: true, value: currentId, options, full: true },
                reason(),
            ], (values, cc) => save('/parties/' + party.id + '/people', {
                responsible_user_id: nullableId(values.responsible_user_id),
                reason: values.reason,
                expected_appointment_id: party.owner?.appointment_id ?? null,
                expected_delegation_id: party.delegate?.delegation_id ?? null,
            }, cc, 'PUT'), '保存开发方负责人', lease);
            form.prepend(A.hint('更换开发方负责人后，新负责人自动承接需求与计划确认、开发评估及进度汇报职责。'));
            return;
        }
        const title = party.name + ' · 指定或更换人员';
        const form = A.dialog(title, [
            ...pairFields(party.side, options, party.owner?.user_id, party.delegate?.user_id, true),
            reason(),
        ], (values, cc) => save('/parties/' + party.id + '/people', {
            ...pairValues(values), reason: values.reason,
            expected_appointment_id: party.owner?.appointment_id ?? null,
            expected_delegation_id: party.delegate?.delegation_id ?? null,
        }, cc, 'PUT'), '保存人员', lease);
        form.prepend(A.hint('更换领导后，旧任职和授权会结束。沿用原负责人时，仍需改发该负责人尚待确认的任务。'));
    }
    async function addDeveloper(detail, c, party) {
        const lease = A.reserveDialog(c);
        const users = await A.request('/users/active', { platform: true }, lease);
        A.assertCurrent(lease);
        const current = new Set(detail.members.filter((member) => member.status !== 'removed').map((member) => member.user_id));
        A.dialog('添加开发人员', [{ name: 'user_id', label: '平台账号', required: true, options: usersOptions(users.filter((user) => !current.has(user.id))) }],
            (values, cc) => save('/projects/' + detail.project.id + '/members', { party_id: party.id, user_id: A.id(values.user_id) }, cc), '添加人员', lease);
    }
    function historyCell(row, end, why) {
        return A.append(A.el('div'), [A.text(row.effective_at), row[end] ? A.hint(row[end]) : null, row[why] ? A.hint(row[why]) : null]);
    }
    function historyAction(allowed, label, path, c) {
        return allowed ? A.button(label, () => { try { A.assertCurrent(c); reasonAction(label, path); } catch (err) { A.fail(err, c); } }, 'danger') : '';
    }
    async function members(detail, params, c) {
        const host = A.el('div');
        const controls = A.row();
        for (const side of detail.actions.party_sides || []) {
            const label = side === 'dev' ? '添加开发方' : '添加需求部门';
            controls.appendChild(A.command(label, () => addParty(detail, side, c), '', c));
        }
        host.appendChild(A.panel('项目人员与授权链', [A.hint('需求方由「需求方领导 → 需求方负责人」构成确认资格链；开发方由「开发方负责人 + 开发人员（可多名）」组成。')], controls));
        for (const party of detail.parties) {
            const ops = A.row();
            const act = party.actions || {};
            if (act.rename === true) ops.appendChild(A.button('改名', () => {
                A.assertCurrent(c);
                A.dialog('修改参与方名称', [{ name: 'name', label: '名称', value: party.name, required: true, max: 50 }],
                    (values, cc) => save('/parties/' + party.id, values, cc, 'PATCH'));
            }));
            if (act.assign_people === true) ops.appendChild(A.command(party.side === 'dev' ? '更换开发方负责人' : '指定或更换人员', () => assignPeople(party, c), '', c));
            if (party.side === 'dev' && detail.actions.add_member === true) ops.appendChild(A.command('添加开发人员', () => addDeveloper(detail, c, party), '', c));
            const part = A.panel((party.side === 'demand' ? '需求方 · ' : '开发方 · ') + party.name, null, ops);
            if (party.side === 'dev') {
                const resp = party.delegate || party.owner || null;
                const devMembers = detail.members.filter((m) => m.party_id === party.id && m.status !== 'removed' && (!resp || m.user_id !== resp.user_id));
                const devChips = devMembers.length
                    ? A.append(A.el('div', 'sbui-dev-chips'), devMembers.map((m) => A.append(A.el('span', 'sbui-dev-chip'), [
                        A.el('span', '', m.name),
                        m.actions && m.actions.remove
                            ? (() => {
                                const rm = A.el('button', 'sbui-dev-chip-rm', '×');
                                rm.type = 'button';
                                rm.title = '移出 ' + m.name;
                                // F24：移除开发人员的失败（含视图过期）统一走 A.fail，不留未捕获异常。
                                rm.addEventListener('click', () => {
                                    try { A.assertCurrent(c); reasonAction('移出 ' + m.name, '/members/' + m.id + '/remove'); } catch (err) { A.fail(err, c); }
                                });
                                return rm;
                            })()
                            : null,
                    ])))
                    : A.el('span', 'sbui-muted', '暂无其他开发人员（可点右上角「添加开发人员」）');
                const devBox = A.append(A.el('div', 'sbui-stamp-body'), [
                    A.el('small', '', '开发人员（' + devMembers.length + ' 人）'),
                    devChips,
                ]);
                part.appendChild(A.append(A.el('div', 'sbui-chain'), [
                    stamp('开发方负责人', resp, 'dev'),
                    A.append(A.el('div', 'sbui-stamp'), [devBox]),
                ]));
            } else {
                part.appendChild(A.append(A.el('div', 'sbui-chain'), [
                    stamp(leaderLabel(party.side), party.owner, party.side),
                    A.el('span', 'sbui-chain-arrow', '→'),
                    stamp(representativeLabel(party.side), party.delegate, party.side),
                ]));
            }
            const appointments = detail.appointments.filter((row) => row.party_id === party.id);
            const delegations = detail.delegations.filter((row) => row.party_id === party.id);
            if (party.side === 'dev') {
                // 用户 12-14 定：开发方只设一名负责人，指定时同一人同时建任职与授权（授权挂在该任职下），合成一行显示，
                //   操作只留「结束负责人任职」（服务端结束任职时连带撤销其下授权）。配不上对的授权（早期「任职一人、授权另一人」）仍单独成行、保留撤销按钮。
                const paired = new Set();
                const appointmentRows = appointments.map((row) => {
                    const own = delegations.filter((d) => d.appointment_id === row.id && d.member_id === row.member_id);
                    for (const d of own) paired.add(d.id);
                    const cell = historyCell(row, 'ended_at', 'end_reason');
                    if (row.status === 'active' && own.length && !own.some((d) => d.status === 'active')) cell.appendChild(A.hint('负责人授权已撤销'));
                    return ['开发方负责人 #' + row.id, row.name, statusText(row.status), cell,
                        historyAction(row.actions.end, '结束负责人任职', '/appointments/' + row.id + '/end', c)];
                });
                part.appendChild(A.table(['角色记录', '姓名', '状态', '生效 / 结束时间', '操作'], [
                    ...appointmentRows,
                    ...delegations.filter((row) => !paired.has(row.id)).map((row) => ['开发方负责人授权 #' + row.id, row.name, statusText(row.status), historyCell(row, 'revoked_at', 'revoke_reason'),
                        historyAction(row.actions.revoke, '撤销负责人资格', '/delegations/' + row.id + '/revoke', c)]),
                ]));
            } else {
                part.appendChild(A.table(['任职 / 授权', '姓名', '状态', '生效 / 结束时间', '操作'], [
                    ...appointments.map((row) => ['领导任职 #' + row.id, row.name, statusText(row.status), historyCell(row, 'ended_at', 'end_reason'),
                        historyAction(row.actions.end, '结束领导任职', '/appointments/' + row.id + '/end', c)]),
                    ...delegations.map((row) => ['负责人授权 #' + row.id, row.name, statusText(row.status), historyCell(row, 'revoked_at', 'revoke_reason'),
                        historyAction(row.actions.revoke, '撤销负责人授权', '/delegations/' + row.id + '/revoke', c)]),
                ]));
            }
            host.appendChild(part);
        }
        const partyNames = new Map(detail.parties.map((party) => [party.id, party.name]));
        const memberRows = detail.members.map((member) => [
            member.name, partyNames.get(member.party_id) || '信息技术部内部成员', statusText(member.status),
            A.append(A.el('div'), [A.text(member.joined_at), member.removed_reason ? A.hint('移出原因：' + member.removed_reason) : null]),
            historyAction(member.actions && member.actions.remove, '移出 ' + member.name, '/members/' + member.id + '/remove', c),
        ]);
        const all = A.panel('成员名录');
        all.appendChild(A.table(['姓名', '所属参与方', '加入状态', '时间 / 原因', '操作'], memberRows));
        host.appendChild(all);
        return host;
    }

    A.personOptions = usersOptions;
    A.initialPeopleFields = initialPeopleFields;
    A.membersView = members;
    A.registerTab('members', '成员与授权', members);
}());
