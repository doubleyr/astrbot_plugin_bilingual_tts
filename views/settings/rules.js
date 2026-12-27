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
  toggle,
  warn,
} from './components.js';
import { state, syncState, viewState } from './store.js';
import { ruleUsers, uid } from './models.js';
import { refresh } from './plans.js';
import { flushChanges } from './sync.js';
const ruleBadge = (r) =>
  `<span class="tile ${r.id === 'default' ? '' : 'hosted'}">${icon(r.id === 'default' ? 'shield' : 'rule')}</span>`;
function ruleSummary(r) {
  const features = [];
  if (r.enable_custom_judge) features.push('自定义判断');
  if (r.enable_text_clean) features.push('文本清洗');
  if (r.skip_code_and_url) features.push('跳过代码和链接');
  if (r.skip_regex_rules) features.push('额外跳过条件');
  if (r.custom_prompt_template) features.push('提示词');
  return features.join(' · ') || '不清洗或跳过文本';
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
    ${action('inspect', 'pen', '编辑规则')}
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
          },
          back || (() => dialog.close())
        );
  });
}
function chooseRule(p) {
  popup(
    '选择语音规则',
    ruleRows(p) || '<small class="empty-library">还没有规则，新建后即可选用。</small>',
    `<button class="btn primary" id="createRule">${icon('plus')}新建规则</button>`
  );
  $('#createRule').onclick = () => editRule(null, p, () => chooseRule(p));
  bindRules(dialog, p);
}
function editRule(existing, p, back, copy, local = false) {
  const r = existing || copy || state.template;
  const users = existing ? ruleUsers(existing) : [];
  const name = local && copy ? numbered(p.name.slice(0, 235) + ' · 规则', state.rules)
    : existing ? r.name : copy ? r.name.slice(0, 250) + ' 副本' : '';
  const section = (symbol, title, hint, body, key = '') => `<section class="rule-part" data-switch="${key}">
  <div class="control"><div class="gather">${icon(symbol)}<strong>${title}</strong></div>
  ${key ? toggle('ruleSwitch', r[key], title) : ''}</div>
  <small>${hint}</small>${body}</section>`;
  const area = (label, key, placeholder) => `<label class="rule-input">${label}
  <textarea maxlength="5000" rows="3" data-field="${key}" placeholder="${esc(placeholder)}">${esc(r[key])}</textarea></label>`;
  const optional = (label, key, body) =>
    `<details ${String(r[key] || '').trim() ? 'open' : ''}><summary>${label}</summary>${body}</details>`;
  const summary = local
    ? '<small class="builtin-note">' + (copy ? '保存时另存为当前方案的规则，原规则保持不变。' : '修改只对当前方案生效。') + '</small>'
    : users.length
    ? `<div class="rule-users"><small>确认后同步更新以下 ${users.length} 个方案</small><div class="tags">${users.map((plan) => `<span class="cut" title="${esc(plan.name)}">${esc(plan.name)}</span>`).join('')}</div></div>`
    : '';
  const info =
    field('规则名称', 'rule-name', name, 255) +
    (existing?.id === 'default' ? '<small class="builtin-note">新建方案会选用这条规则。</small>' : '');
  const custom = area('判断条件', 'custom_judge_rules', '触发语音的条件');
  const clean = area('替换或删除文本', 'custom_clean_rules', 'TTS => 语音合成');
  const skip = area('每行一个关键词或正则表达式', 'skip_regex_rules', '只略过匹配片段');
  const prompt = area(
    '台词要求',
    'custom_prompt_template',
    '台词的内容、长度或语气'
  );
  popup(
    local ? '编辑当前方案的规则' : existing ? '编辑语音规则' : copy ? '复制语音规则' : '新建语音规则',
    `<div class="rule-editor">${info}${summary}<div class="rule-grid">
  ${section('chat', '自定义判断', '智能判断开启时，模型会参考这些条件给发声场景打分。', custom, 'enable_custom_judge')}
  ${section('spark', '文本清洗', '朗读前自动去掉网址、格式符号和动作描写；自定义替换每行一条（原词 => 替换词，只写原词则删除）。', optional('自定义替换', 'custom_clean_rules', clean), 'enable_text_clean')}
  ${section('shield', '跳过代码和链接', '只略过台词中的代码和链接，其他部分照常朗读。额外条件单独生效。', optional('额外跳过条件', 'skip_regex_rules', skip), 'skip_code_and_url')}
  ${section('rule', '双语提示词', '两种模式共用，指定语音语言后生效；{lang} 代表目标语种，格式标签由插件自动处理。', optional('自定义台词要求', 'custom_prompt_template', prompt))}
  </div>${errorBox}</div>`,
    ok(local ? '保存规则' : p ? '创建并选用' : existing ? '确定' : '创建规则'),
    back
  );
  $('#rule-name').placeholder = '留空使用' + numbered('规则', state.rules, existing);
  const values = { ...r };
  dialog.querySelectorAll('[data-a=ruleSwitch]').forEach((btn) => {
    const key = btn.closest('.rule-part').dataset.switch;
    const input = btn.closest('.rule-part').querySelector('details,.rule-input');
    function update() {
      btn.setAttribute('aria-checked', String(values[key]));
      const hasText = !!input.querySelector('textarea')?.value.trim();
      if (key !== 'skip_code_and_url') input.hidden = !values[key] && !hasText;
      if (hasText && input.tagName === 'DETAILS') input.open = true;
      input.classList.toggle('inactive-rule', key !== 'skip_code_and_url' && !values[key] && hasText);
    }
    btn.onclick = () => {
      values[key] = !values[key];
      update();
    };
    update();
  });
  finish(() => {
    const title = $('#rule-name').value.trim() || numbered('规则', state.rules, existing);
    if (state.rules.some((item) => item !== existing && item.name === title) && title !== existing?.name)
      return warn('已有同名规则，请换一个名称');
    dialog
      .querySelectorAll('textarea[data-field]')
      .forEach((t) => (values[t.dataset.field] = t.value.trim()));
    values.id = existing?.id || uid();
    values.name = title;
    if (existing) Object.assign(existing, values);
    else state.rules.push(values);
    if (p) {
      p.ruleId = values.id;
      if (!users.includes(p)) users.push(p);
    }
    // 先结束输入和模态交互，再更新引用卡片。保存失败允许修订后重试。
    viewState.dialogBack = null;
    dialog.close();
    for (const plan of users) refresh(plan);
    if (syncState.failed && !syncState.conflict && !syncState.retrySettings) {
      syncState.failed = false;
      $('#failure').hidden = true;
      $('#sync').textContent = '';
      $('#sync').dataset.state = '';
    }
    flushChanges();
    return false;
  });
}

export { chooseRule, editRule };
