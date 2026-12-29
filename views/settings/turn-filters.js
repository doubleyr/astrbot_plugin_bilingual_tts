import { esc, icon } from './components.js';
import { groups } from './turn-report.js';

const fields = {
  bot: 'Bot', chat: '会话', plan: '方案', status: '结果', rating: '发声判断', content: '内容',
};
const ratings = {
  passed: '评分达标', failed: '评分未达标', low: '1～2 分', high: '4～5 分',
  1: '1 分', 2: '2 分', 3: '3 分', 4: '4 分', 5: '5 分',
};
const chanceLabels = {
  'chance-participated': '参与判断', 'chance-selected': '抽中', 'chance-missed': '未抽中',
  'chance-missing': '漏交台词', 'chance-other': '其他未判断',
};
const contents = { yes: '含正文或台词', no: '无正文和台词' };
const quick = {
  returned: '已返回', text: '仅文字', skipped: '跳过', attention: '需关注', error: '错误', progress: '处理中',
};

function participated(chance) {
  return chance?.outcome === 'selected' || chance?.outcome === 'missed';
}

function matchesJudgment({ rating: result, chance }, value) {
  if (value.startsWith('chance-')) {
    if (!chance) return false;
    if (value === 'chance-' + chance.outcome) return true;
    return participated(chance) && (value === 'chance-participated' || value === 'chance-' + chance.value);
  }
  if (!result) return false;
  if (value === 'passed') return result.met;
  if (value === 'failed') return !result.met;
  if (value === 'low') return result.score <= 2;
  if (value === 'high') return result.score >= 4;
  return String(result.score) === value;
}

// The preview count, displayed rows and export all use the same predicate.
export function filterTurns(rows, reports, { bot, chat, plan, status, rating, content }) {
  return rows.filter(row => {
    const report = reports.get(row);
    return (!bot || row.bot === bot) && (!chat || row.chat === chat) && (!plan || row.plan === plan)
      && (!status || status === report.status || status === 'group-' + report.group)
      && (!rating || matchesJudgment(report, rating))
      && (!content || report.hasContent === (content === 'yes'));
  });
}

export function quickFilters(rows, reports, selection) {
  const scope = filterTurns(rows, reports, { ...selection, status: '' });
  const counts = new Map();
  for (const row of scope) {
    const { group } = reports.get(row);
    counts.set(group, (counts.get(group) || 0) + 1);
  }
  const button = (value, name, count) =>
    `<button type="button" data-quick="${value}" aria-pressed="${(selection.status || '') === value}">${name}<b>${count}</b></button>`;
  let html = button('', '全部', scope.length);
  for (const [key, name] of Object.entries(quick)) {
    const value = 'group-' + key;
    if (counts.has(key) || selection.status === value) html += button(value, name, counts.get(key) || 0);
  }
  return html;
}

export function filterControls(root, rows, reports, chatName, label, apply) {
  const dialog = root.querySelector('.logFilters');
  const toggle = root.querySelector('[data-filter-toggle]');
  const summary = root.querySelector('.filter-summary');
  const body = dialog.querySelector('.dialog-body');
  const done = dialog.querySelector('[data-done]');
  function describe(key, value) {
    if (key === 'chat' && chatName(value) !== value) return chatName(value) + ' · ' + value;
    if (key === 'status') return value.startsWith('group-') ? groups[value.slice(6)] : label(value);
    if (key === 'rating') return ratings[value] || (chanceLabels[value]
      ? '概率 · ' + chanceLabels[value] : `设定 ${value.slice(7)}% · 已参与判断`);
    if (key === 'content') return contents[value];
    return value;
  }

  // Bot → conversation → plan. Only explicit edits can clear dependent
  // choices. A rolling-window refresh must never broaden an export.
  function options(key, draft) {
    if (key === 'rating') {
      const scope = filterTurns(rows, reports, { bot: draft.bot, chat: draft.chat, plan: draft.plan });
      const choices = scope.some(row => reports.get(row).rating)
        ? ['passed', 'failed', '1', '2', '3', '4', '5', 'low', 'high'] : [];
      const chances = scope.map(row => reports.get(row).chance).filter(Boolean);
      if (chances.length) {
        const values = [...new Set(chances.filter(participated).map(c => c.value))].sort((a, b) => a - b);
        choices.push(...Object.keys(chanceLabels), ...values.map(v => 'chance-' + v));
      }
      return choices;
    }
    if (key === 'content') return Object.keys(contents);
    const candidates = [];
    if (key === 'status' && draft.status?.startsWith('group-')) candidates.push(draft.status);
    for (const row of rows) {
      if (key !== 'bot' && draft.bot && draft.bot !== row.bot) continue;
      if (['plan', 'status'].includes(key) && draft.chat && draft.chat !== row.chat) continue;
      if (key === 'status' && draft.plan && draft.plan !== row.plan) continue;
      const value = key === 'status' ? reports.get(row).status : row[key];
      if (value) candidates.push(value);
    }
    return [...new Set(candidates)];
  }

  function open(selected, dashboard) {
    let draft = { ...selected };
    const keys = dashboard ? ['bot', 'chat', 'plan'] : Object.keys(fields);
    dialog.querySelector('h3').textContent = dashboard ? '统计范围' : '筛选回复';
    body.innerHTML = keys.map(key => `<label><span>${fields[key]}</span>
      <select aria-label="全部${key === 'bot' ? ' ' : ''}${fields[key]}" data-filter="${key}"></select>${icon('down')}</label>`).join('');
    function update(changed) {
      for (const select of body.querySelectorAll('select')) {
        const key = select.dataset.filter;
        const choices = options(key, draft);
        const dependent = changed === 'bot' && ['chat', 'plan'].includes(key) || changed === 'chat' && key === 'plan';
        if (dependent && !choices.includes(draft[key])) draft[key] = '';
        const value = draft[key];
        const option = (v, text) => `<option value="${esc(v)}">${esc(text)}</option>`;
        const missing = value && !choices.includes(value);
        const group = (title, values, name) => values.length
          ? `<optgroup label="${title}">${values.map(v => option(v, name(v))).join('')}</optgroup>` : '';
        const items = key === 'rating'
          ? group('智能评分', choices.filter(v => ratings[v]), v => ratings[v])
            + group('概率发声', choices.filter(v => chanceLabels[v]), v => chanceLabels[v])
            + group('按设定查看已参与的轮次', choices.filter(v => /^chance-\d+$/.test(v)), v => v.slice(7) + '% 组')
          : choices.map(v => option(v, describe(key, v))).join('');
        select.innerHTML = option('', key === 'rating' ? '全部判断' : select.getAttribute('aria-label'))
          + (missing ? option(value, describe(key, value) + '（无匹配）') : '')
          + items;
        select.value = value || '';
      }
      const count = filterTurns(rows, reports, draft).length;
      done.textContent = dashboard ? `统计 ${count} 轮` : `查看 ${count} 条记录`;
    }
    body.onchange = e => {
      const key = e.target.dataset.filter;
      draft[key] = e.target.value;
      update(key);
    };
    dialog.querySelector('[data-reset]').onclick = () => { draft = {}; update(); };
    done.onclick = () => {
      dialog.close();
      apply(draft);
    };
    update();
    toggle.setAttribute('aria-expanded', 'true');
    dialog.showModal();
  }
  dialog.onclose = () => toggle.setAttribute('aria-expanded', 'false');
  dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
  dialog.onclick = e => {
    if (e.target !== dialog) return;
    const { left, top, right, bottom } = dialog.getBoundingClientRect();
    if (e.clientX < left || e.clientX > right || e.clientY < top || e.clientY > bottom) dialog.close();
  };
  return (selected, dashboard) => {
    const title = dashboard ? '统计范围' : '筛选回复';
    toggle.title = title;
    toggle.setAttribute('aria-label', title);
    toggle.querySelector('span').textContent = dashboard ? '范围' : '筛选';
    toggle.onclick = () => open(selected, dashboard);
    const active = Object.keys(fields).filter(k => selected[k]);
    toggle.classList.toggle('active', active.length > 0);
    summary.innerHTML = active.map(k => {
      if (k === 'status' && selected[k].startsWith('group-')) return '';
      const name = esc(describe(k, selected[k]));
      return `<button type="button" data-remove="${k}" aria-label="取消筛选 ${name}"><span class="cut">${name}</span>${icon('x')}</button>`;
    }).join('');
    summary.onclick = e => {
      const key = e.target.closest('button')?.dataset.remove;
      if (key) apply({ ...selected, [key]: '' });
    };
  };
}
