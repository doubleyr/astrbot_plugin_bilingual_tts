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
  if (tab === 'recordings' && filters.status === 'linked') filters.status = '';
  return { filters, selection: '', reveal: null, query: '', scroll: 0 };
}

export function resetFilters(tab, view) {
  Object.assign(view.filters, initial());
  persist(tab, view.filters);
}

function persist(tab, filters) {
  // Only filter controls survive a reload. No search text, audio or connection details.
  try { localStorage.setItem(preference(tab), JSON.stringify(filters)); } catch {}
}

export function cloneOptions(row, f) {
  return row.bindings.filter(({ service, kind }) => {
    if (f.source && service.key !== f.source) return false;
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
  if (f.source === 'orphan') return row.orphan;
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
  const haystack = [row.name, row.id, row.info, row.service?.name, row.voice?.voice_id,
    row.tone?.name, row.tone?.info, row.users?.map(p => p.name), row.family?.map(v => v.name)].join(' ').toLowerCase();
  return view.query.toLowerCase().trim().split(/\s+/).every(part => haystack.includes(part));
}

export function filterLabel(filters) {
  const count = Object.values(filters).filter(Boolean).length;
  return icon('filter') + '筛选' + (count ? `<b>${count}</b>` : '');
}

export function openFilters(tab, view, services, trigger, refresh) {
  const f = view.filters;
  const box = document.createElement('dialog');
  box.id = 'toneFilters';
  const label = tab === 'voices' ? '筛选声音' : tab === 'recordings' ? '筛选克隆音色' : '筛选音色';
  box.setAttribute('aria-label', label);
  const group = (key, title, items) => `<fieldset><legend>${title}</legend><div>
    ${[['', '全部'], ...items].map(([value, name]) =>
      `<button type="button" data-filter="${key}" value="${esc(value)}">${esc(name)}</button>`).join('')}</div></fieldset>`;
  const labels = values => values.map(value => [value, value]);
  const fields = tab === 'voices'
    ? group('status', '使用状态', [['busy', '使用中'], ['free', '未使用'], ['setup', '待配置']])
    : tab === 'recordings'
      ? group('status', '克隆状态', [['ready', '可直接使用'], ['setup', '需要配置']])
      : group('language', '语言', labels(['中文', '日语', '英语', '韩语', '粤语', '多语种'])) +
        group('gender', '性别', labels(['男声', '女声'])) +
        '<div class="filter-checks"><label><input type="checkbox" name="audio">有样音</label><label><input type="checkbox" name="used">已创建声音</label></div>';
  box.innerHTML = `<div class="dialog-title"><h3>${label}</h3>
    <button type="button" class="icon" data-close aria-label="关闭筛选">${icon('x')}</button></div>
    <div class="dialog-body">${group('source', '语音服务', services.map(s => [s.key, s.name]))}${fields}</div>
    <div class="action"><button type="button" class="link" data-reset>${icon('reset')}重置</button>
    <button type="button" class="btn primary" data-close aria-live="polite"></button></div>`;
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
  }
  box.onchange = e => {
    f[e.target.name] = e.target.checked;
    update(true);
  };
  box.onclick = e => {
    if (e.target === box) {
      const r = box.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) box.close();
    }
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.hasAttribute('data-close')) return box.close();
    if (btn.hasAttribute('data-reset')) Object.assign(f, initial());
    else f[btn.dataset.filter] = btn.value;
    update(true);
  };
  function position() {
    if (innerWidth <= 620) return box.removeAttribute('style');
    const rect = trigger.getBoundingClientRect();
    box.style.left = Math.max(12, rect.right - box.offsetWidth) + 'px';
    box.style.top = Math.max(12, Math.min(rect.bottom + 8, innerHeight - box.offsetHeight - 12)) + 'px';
  }
  box.onclose = () => {
    window.removeEventListener('resize', position);
    box.remove();
  };
  document.body.append(box);
  update(false);
  box.showModal();
  position();
  window.addEventListener('resize', position);
}
