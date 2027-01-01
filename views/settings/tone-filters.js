import { esc, icon } from './components.js';
import { commonLanguages, matchesMetadata } from './tone-metadata.js';

const initial = tab => tab === 'voices' ? { source: '', status: '' } : { source: '', language: '', gender: '' };
const languages = [...commonLanguages, '其他'];
const genders = { 男声: '男', 女声: '女', 其他: '其他' };
const statuses = { busy: '使用中', free: '未使用', setup: '待配置' };
const preference = tab => 'btts.filters.' + tab;

function tabState(tab) {
  const filters = initial(tab);
  try {
    const stored = JSON.parse(localStorage.getItem(preference(tab)));
    if (typeof stored?.source === 'string') filters.source = stored.source;
    if (tab === 'voices') {
      if (typeof stored?.status === 'string' && Object.hasOwn(statuses, stored.status)) filters.status = stored.status;
    } else {
      if (languages.includes(stored?.language)) filters.language = stored.language;
      if (typeof stored?.gender === 'string' && Object.hasOwn(genders, stored.gender)) filters.gender = stored.gender;
    }
  } catch { /* Opaque plugin frames can still remember filters while mounted. */ }
  return { filters, selection: '', reveal: null, query: '', scroll: 0 };
}

export const categories = {
  favorites: ['star', '收藏'], custom: ['mic', '自定义'], featured: ['spark', '精选'], online: ['globe', '在线搜索'],
};
export const tabs = Object.fromEntries([...Object.keys(categories), 'voices'].map(name => [name, tabState(name)]));

export function resetFilters(tab, view, field) {
  if (field) view.filters[field] = '';
  else Object.assign(view.filters, initial(tab));
  view.scroll = 0;
  persist(tab, view.filters);
}

function persist(tab, filters) {
  // Only filter controls survive a reload. No search text, audio or connection details.
  try { localStorage.setItem(preference(tab), JSON.stringify(filters)); } catch {}
}

export function cloneOptions(row, f) {
  return f.source ? row.bindings.filter(b => b.service.key === f.source) : row.bindings;
}

function matchesFilters(row, f) {
  // Recordings are shared across services, even those that can only play the original.
  if (!row.clip && f.source && row.service?.key !== f.source) return false;
  if (!row.voice) return matchesMetadata(row, f);
  if (f.status === 'busy') return !!row.users.length;
  if (f.status === 'free') return !row.users.length;
  return f.status !== 'setup' || row.missing;
}

// Only explicit choices can relax filters. Keep each condition that still fits.
export function revealRow(tab, view, row, source) {
  view.selection = row.key;
  if (!matchesRow(row, { ...view, filters: initial(tab) })) view.query = '';
  view.scroll = 0;
  // A recording can match a filter on another service. Reveal the one used for this upload.
  const choice = row.bindings?.find(b => b.service.key === source);
  if (choice) view.cloneService = source;
  const matches = f => matchesFilters(row, f) && (!choice || cloneOptions(row, f).includes(choice));
  if (matches(view.filters)) return;
  const filters = initial(tab);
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

const chip = (key, value, name) =>
  `<button type="button" data-filter="${key}" value="${esc(value)}">${esc(name)}</button>`;
const group = (key, title, options) => `<fieldset data-group="${key}"><legend>${title}</legend><div>
  ${chip(key, '', '全部')}${options}</div></fieldset>`;

function filterFields(tab) {
  const options = (key, labels) => Object.entries(labels).map(([id, name]) => chip(key, id, name)).join('');
  if (tab === 'voices') return group('status', '使用状态', options('status', statuses));
  return group('language', '语言', languages.map(name => chip('language', name, name)).join('')) +
    group('gender', '性别', options('gender', genders));
}

export function openFilters(tab, view, services, trigger, refresh) {
  // Local filters apply live. Online filters issue one query only on confirmation.
  const online = tab === 'online';
  const f = online ? { ...view.filters } : view.filters;
  const box = document.createElement('dialog');
  box.id = 'toneFilters';
  const label = tab === 'voices' ? '筛选声音' : '筛选音色';
  box.setAttribute('aria-label', label);
  const sources = services.map(s => chip('source', s.key, s.name)).join('');
  box.innerHTML = `<div class="dialog-title"><h3>${label}</h3>
    <button type="button" class="icon" data-close aria-label="关闭筛选">${icon('x')}</button></div>
    <div class="dialog-body">${group('source', tab === 'voices' ? '语音服务' : '服务商', sources)}${filterFields(tab)}
      <small id="filterHint"></small></div>
    <div class="action"><button type="button" class="link" data-reset>${icon('reset')}重置</button>
    <button type="button" class="btn primary" data-close aria-live="polite"></button></div>`;
  const confirm = box.querySelector('.primary');
  function commit() {
    Object.assign(view.filters, f);
    persist(tab, f);
    view.scroll = 0;
    return refresh(true);
  }
  function update(changed) {
    for (const btn of box.querySelectorAll('[data-filter]'))
      btn.setAttribute('aria-pressed', String(f[btn.dataset.filter] === btn.value));
    if (online) {
      confirm.textContent = '确定';
      return;
    }
    const total = changed ? commit() : refresh(false);
    confirm.textContent = '查看 ' + total + (tab === 'voices' ? ' 个声音' : ' 个音色');
    let hint = '';
    if (!total) hint = view.query ? '当前关键词下没有匹配项，可调整条件或修改搜索。' : '暂无匹配结果，试试减少筛选条件。';
    else if (tab === 'custom') {
      const selected = services.find(s => s.key === f.source);
      if (selected && !['instant', 'cloud'].includes(selected.profile.cloning)) hint = '该服务不支持克隆，仍可查看和管理原声。';
    }
    box.querySelector('#filterHint').textContent = hint;
    if (box.open) position();
  }
  box.onclick = e => {
    if (e.target === box) {
      const r = box.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) box.close();
      return;
    }
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.hasAttribute('data-close')) {
      box.close();
      if (online && btn === confirm) commit();
      return;
    }
    if (btn.hasAttribute('data-reset')) {
      Object.assign(f, initial(tab));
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
  trigger.setAttribute('aria-expanded', 'true');
  box.showModal();
  position();
  window.addEventListener('resize', position);
}
