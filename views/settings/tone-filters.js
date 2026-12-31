import { esc, icon } from './components.js';

const initial = () => ({ source: '', language: '', gender: '', status: '', audio: false, used: false });
const preference = tab => 'btts.filters.' + tab;

export function tabState(tab) {
  const filters = initial();
  try {
    const stored = JSON.parse(localStorage.getItem(preference(tab)));
    for (const k of Object.keys(filters))
      if (typeof stored?.[k] === typeof filters[k]) filters[k] = stored[k];
  } catch { /* Opaque plugin frames can still remember filters while mounted. */ }
  return { filters, selection: '', reveal: null, query: '', scroll: 0 };
}

export function resetFilters(tab, view, field) {
  if (field) view.filters[field] = initial()[field];
  else Object.assign(view.filters, initial());
  view.scroll = 0;
  persist(tab, view.filters);
}

function persist(tab, filters) {
  // Only filter controls survive a reload. No search text, audio or connection details.
  try { localStorage.setItem(preference(tab), JSON.stringify(filters)); } catch {}
}

export function cloneOptions(row, f) {
  return row.bindings.filter(({ service, kind }) => {
    if (f.source && service.key !== f.source) return false;
    if (f.status === 'linked') return row.family.some(v => v.service?.key === service.key);
    if (f.status === 'ready') return kind === 'instant';
    if (f.status === 'setup') return kind === 'cloud' || kind === 'transcript' || kind === 'path';
    return true;
  });
}

function matchesFilters(row, f) {
  if (row.voice) {
    if (f.status === 'busy' && !row.users.length || f.status === 'free' && row.users.length ||
        f.status === 'setup' && !row.missing) return false;
  } else if (row.clip) {
    if (f.status && !cloneOptions(row, f).length) return false;
  } else {
    if (f.language && !row.languages.includes(f.language) || f.gender && row.gender !== f.gender ||
        f.audio && !row.preview || f.used && !row.family.length) return false;
  }
  return !!row.clip || !f.source || row.service?.key === f.source;
}

// Only explicit choices can relax filters. Keep each condition that still fits.
export function revealRow(tab, view, row, source) {
  view.selection = row.key;
  if (!matchesRow(row, { ...view, filters: initial() })) view.query = '';
  view.scroll = 0;
  // A recording can match a filter on another service. Reveal the one used for this upload.
  const choice = row.bindings?.find(b => b.service.key === source);
  if (choice) view.cloneService = source;
  const matches = f => choice ? cloneOptions(row, f).includes(choice) : matchesFilters(row, f);
  if (matches(view.filters)) return;
  const filters = initial();
  for (const [key, value] of Object.entries(view.filters)) {
    if (value && matches({ ...filters, [key]: value })) filters[key] = value;
  }
  view.filters = filters;
  persist(tab, filters);
}

export function matchesRow(row, view) {
  if (!matchesFilters(row, view.filters)) return false;
  if (!view.query.trim()) return true;
  const plans = row.users?.length === 0 ? '未使用' : row.users?.map(p => p.name);
  const haystack = [row.name, row.id, row.kind, row.info, row.service?.name, row.voice?.voice_id,
    row.tone?.name, row.tone?.info, plans, row.family?.map(v => v.name), row.clip?.id,
    row.bindings?.map(b => b.service.name), row.clip && row.family.map(v => v.voice.voice_id)].join(' ').toLowerCase();
  return view.query.toLowerCase().trim().split(/\s+/).every(part => haystack.includes(part));
}

export function filterLabel(filters) {
  const count = Object.values(filters).filter(Boolean).length;
  return icon('filter') + '筛选' + (count ? `<b>${count}</b>` : '');
}

function languageChips(rows, current) {
  const common = ['中文', '日语', '英语', '韩语', '粤语'];
  const extra = new Set(rows.flatMap(row => row.languages || []));
  if (current) extra.add(current);
  for (const name of common) extra.delete(name);
  const chips = names => [...names].map(name => chip('language', name, name)).join('');
  return chips(common) + (extra.size ? `
    <button type="button" id="moreLanguages" aria-expanded="false" aria-controls="extraLanguages">更多${icon('down')}</button>
    <div id="extraLanguages" hidden>${chips(extra)}</div>` : '');
}

const chip = (key, value, name) =>
  `<button type="button" data-filter="${key}" value="${esc(value)}">${esc(name)}</button>`;
const group = (key, title, options) => `<fieldset data-group="${key}"><legend>${title}</legend><div>
  ${chip(key, '', '全部')}${options}</div></fieldset>`;

function filterFields(tab, rows, current) {
  if (tab === 'voices') return group('status', '使用状态',
    chip('status', 'busy', '使用中') + chip('status', 'free', '未使用') + chip('status', 'setup', '待配置'));
  if (tab === 'recordings') return group('status', '克隆状态',
    chip('status', 'ready', '可直接使用') + chip('status', 'setup', '需要配置') + chip('status', 'linked', '已关联'));
  return group('language', '语言', languageChips(rows, current)) +
    group('gender', '性别', chip('gender', '男声', '男声') + chip('gender', '女声', '女声')) +
    `<div class="filter-checks"><label><input type="checkbox" name="audio">有样音</label>
      <label><input type="checkbox" name="used">已创建声音</label></div>`;
}

export function openFilters(tab, view, services, trigger, refresh, rows = []) {
  const f = view.filters;
  const box = document.createElement('dialog');
  box.id = 'toneFilters';
  const label = tab === 'voices' ? '筛选声音' : tab === 'recordings' ? '筛选克隆音色' : '筛选音色';
  box.setAttribute('aria-label', label);
  const sources = services.map(s => chip('source', s.key, s.name)).join('');
  box.innerHTML = `<div class="dialog-title"><h3>${label}</h3>
    <button type="button" class="icon" data-close aria-label="关闭筛选">${icon('x')}</button></div>
    <div class="dialog-body">${group('source', '语音服务', sources)}${filterFields(tab, rows, f.language)}
      <small id="filterHint"></small></div>
    <div class="action"><button type="button" class="link" data-reset>${icon('reset')}重置</button>
    <button type="button" class="btn primary" data-close aria-live="polite"></button></div>`;
  const more = box.querySelector('#moreLanguages');
  const extra = box.querySelector('#extraLanguages');
  function expand(open) {
    if (!more) return;
    extra.hidden = !open;
    more.setAttribute('aria-expanded', String(open));
    more.innerHTML = (open ? '收起' : '更多') + icon('down');
  }
  function update(changed) {
    for (const btn of box.querySelectorAll('[data-filter]'))
      btn.setAttribute('aria-pressed', String(f[btn.dataset.filter] === btn.value));
    for (const check of box.querySelectorAll('input')) check.checked = f[check.name];
    if (changed) {
      persist(tab, f);
      view.scroll = 0;
    }
    const total = refresh(changed);
    box.querySelector('.primary').textContent = '查看 ' + total + (tab === 'voices' ? ' 个声音' : ' 个音色');
    let hint = '';
    if (!total) hint = view.query ? '当前关键词下没有匹配项，可调整条件或修改搜索。' : '暂无匹配结果，试试减少筛选条件。';
    else if (tab === 'recordings') {
      const selected = services.find(s => s.key === f.source);
      if (f.status === 'linked') hint = '已关联表示有声音通过相应服务使用这段录音。';
      else if (!selected) hint = '同一段录音可以在不同服务下拥有不同状态。';
      else if (!['instant', 'cloud'].includes(selected.profile.cloning)) hint = '该服务不支持克隆，仍可查看和管理原声。';
    }
    box.querySelector('#filterHint').textContent = hint;
    if (box.open) position();
  }
  box.onchange = e => {
    f[e.target.name] = e.target.checked;
    update(true);
  };
  box.onclick = e => {
    if (e.target === box) {
      const r = box.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) box.close();
      return;
    }
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.hasAttribute('data-close')) return box.close();
    if (btn === more) {
      expand(extra.hidden);
      return position();
    }
    if (btn.hasAttribute('data-reset')) {
      Object.assign(f, initial());
      expand(false);
    } else {
      if (f[btn.dataset.filter] === btn.value) return;
      f[btn.dataset.filter] = btn.value;
    }
    update(true);
  };
  function position() {
    if (innerWidth <= 620) return box.removeAttribute('style');
    const rect = trigger.getBoundingClientRect();
    const room = innerHeight - rect.bottom - 23;
    box.style.maxHeight = room >= 305 ? Math.floor(room) + 'px' : '';
    box.style.left = Math.max(12, Math.min(innerWidth - 18, rect.right) - box.offsetWidth) + 'px';
    box.style.top = Math.max(10, Math.min(rect.bottom + 9, innerHeight - box.offsetHeight - 14)) + 'px';
  }
  box.onclose = () => {
    trigger.setAttribute('aria-expanded', 'false');
    window.removeEventListener('resize', position);
    box.remove();
    if (trigger.isConnected) trigger.focus({ preventScroll: true });
  };
  document.body.append(box);
  update(false);
  if (extra?.querySelector('[aria-pressed=true]')) expand(true);
  trigger.setAttribute('aria-expanded', 'true');
  box.showModal();
  position();
  window.addEventListener('resize', position);
}
