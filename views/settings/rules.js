import { impact } from './bindings.js';
import {
  $,
  action,
  confirmRemoval,
  dialog,
  errorBox,
  esc,
  field,
  finish,
  icon,
  numbered,
  ok,
  popup,
  warn,
} from './components.js';
import { state, syncState, viewState } from './store.js';
import { ruleUsers, uid } from './models.js';
import { refresh } from './plans.js';
import { flushChanges, retryChanges } from './sync.js';
const ruleBadge = (r) =>
  `<span class="tile ${r.id === 'default' ? '' : 'hosted'}">${icon(r.id === 'default' ? 'shield' : 'rule')}</span>`;
const ruleFields = [
  ['custom_judge_rules', 'chat', '智能判断', '信息说明 1 分，简短问答 2 分，闲聊 3 分，明显情绪 4 分，强烈情绪 5 分。'],
  ['custom_prompt_template', 'rule', '双语提示词', '用自然的{lang}口语，不写动作、链接或代码。'],
  ['custom_clean_rules', 'pen', '文本处理', '@跳过代码\n@跳过链接\n@清理格式和动作\nTTS => 语音合成\n/编号[0-9]+/ =>'],
];
function ruleSummary(r) {
  const custom = ruleFields.filter(([key]) => r[key].trim()).map(([, , title]) => title);
  return custom.length ? '自定义 · ' + custom.join(' · ') : '沿用默认提示词，台词不作处理';
}
function ruleRows(p) {
  return state.rules
    .map((r, i) => {
      const selected = p?.ruleId === r.id;
      const used = ruleUsers(r).length;
      const label =
        (r.id === 'default' ? '默认 · ' : '') + (used ? used + ' 个方案使用 · ' : '') + ruleSummary(r);
      return `<div class="option-row ${selected ? 'selected' : ''}">
   <button class="option-main" data-rule="${i}" aria-pressed="${selected}">
    ${ruleBadge(r)}<span class="option-copy"><strong class="cut">${esc(r.name)}</strong><small class="cut">${esc(label)}</small></span>
   </button>
   <div class="option-tools">
    ${action('inspect', 'pen', '编辑共用规则')}
    ${action('cloneRule', 'copy', '复制规则')}
    ${action('removeItem', 'bin', '删除规则', 'icon trash')}
   </div></div>`;
    })
    .join('');
}
function bindRules(root, p) {
  const back = p ? () => chooseRule(p) : null;
  root.querySelectorAll('[data-rule]').forEach((btn) => {
    const r = state.rules[btn.dataset.rule],
      row = btn.parentElement;
    const inspect = () => editRule(r, null, back);
    btn.onclick = () => {
      p.ruleId = r.id;
      refresh(p);
      flushChanges();
      dialog.close();
    };
    const view = row.querySelector('[data-a=inspect]');
    if (view) view.onclick = inspect;
    const clone = row.querySelector('[data-a=cloneRule]');
    if (clone) clone.onclick = () => editRule(null, p, back, r);
    const remove = row.querySelector('[data-a=removeItem]');
    if (remove)
      remove.onclick = () =>
        confirmRemoval(
          '规则',
          r.name,
          ruleUsers(r),
          () => {
            const users = ruleUsers(r);
            state.rules.splice(state.rules.indexOf(r), 1);
            for (const plan of users) {
              plan.ruleId = '';
              refresh(plan);
            }
            flushChanges();
          },
          back || (() => dialog.close())
        );
  });
}
function chooseRule(p) {
  popup(
    '选择语音规则',
    state.rules.length ? ruleRows(p) : '<small class="empty-library">暂无规则，新建后即可选用。</small>',
    `<button class="btn primary" id="createRule">${icon('plus')}新建规则</button>`
  );
  $('#createRule').onclick = () => editRule(null, p, () => chooseRule(p));
  bindRules(dialog, p);
}
function editRule(existing, p, back, copy) {
  const r = existing || copy || state.template;
  const users = existing ? ruleUsers(existing) : [];
  const name = existing ? r.name : copy ? r.name.slice(0, 250) + ' 副本' : '';
  const fields = ruleFields.map(([key, symbol, title, example]) => `
    <label class="rule-part">
      <span class="gather">${icon(symbol)}<strong>${title}</strong></span>
      <textarea maxlength="5000" rows="${Math.max(3, example.split('\n').length)}" data-field="${key}"
        placeholder="${esc(example)}">${esc(r[key])}</textarea>
    </label>`).join('');
  const info =
    field('规则名称', 'rule-name', name, 255) +
    (existing?.id === 'default' ? '<small class="builtin-note">新建方案默认选用。</small>' : '');
  popup(
    existing ? '编辑共用规则' : copy ? '复制语音规则' : '新建语音规则',
    `<div class="rule-editor">${info}${impact('受影响的方案', users)}
    <small class="builtin-note">留空用默认提示词，不做二次清理。</small>
    <div class="rule-grid">${fields}</div>${errorBox}</div>`,
    ok(existing ? '保存共用规则' : '创建并选用'),
    back
  );
  $('#rule-name').placeholder = '留空使用' + numbered('规则', state.rules, existing);
  finish(() => {
    const title = $('#rule-name').value.trim() || numbered('规则', state.rules, existing);
    if (title !== existing?.name && state.rules.some(item => item.name === title))
      return warn('已有同名规则，请换一个名称');
    const values = { ...r, name: title };
    for (const t of dialog.querySelectorAll('textarea[data-field]')) values[t.dataset.field] = t.value.trim();
    if (existing && Object.keys(values).every(k => values[k] === existing[k])) return;
    if (existing) Object.assign(existing, values);
    else {
      values.id = uid();
      state.rules.push(values);
      p.ruleId = values.id;
    }
    // 先结束输入和模态交互，再更新引用卡片。保存失败允许修订后重试。
    viewState.dialogBack = null;
    dialog.close();
    ruleUsers(values).forEach(refresh);
    if (syncState.failed) retryChanges();
    else flushChanges();
    return false;
  });
}

export { chooseRule, editRule };
