import { mountServices } from './services.js';
import { flushChanges } from './sync.js';
import { editVoice } from './editor.js';
import { deleteVoice } from './voices.js';
import { toneName } from './voice-search.js';
import { $, dialog, errorBox, esc, field, icon, message, ok, opt, popup, studio } from './components.js';
import { state, viewState } from './store.js';
import { endSample } from './player.js';
import { needsTone, uid } from './models.js';
import { bounded, bridge } from './bridge.js';
import { mountAudition } from './audition.js';
import { serviceEntries } from './connections.js';
import { openLibrary, supportsDiscovery } from './library.js';
import { buildCatalog, previewVoice, recordingKey, toneKey, toneServices } from './tones.js';
import { cloneOptions, filterLabel, matchesRow, openFilters, resetFilters, revealRow, tabState } from './tone-filters.js';
import { refresh } from './plans.js';
import { directories } from './voice-directory.js';

export { chooseSound } from './voices.js';
export { editVoice, endSample };

const compact = matchMedia('(max-width: 860px)');
const tabs = { tones: tabState('tones'), recordings: tabState('recordings'), voices: tabState('voices') };
let tab = 'tones';
let libraryTab = 'tones';
let services, catalog, matches, selected, audition;
const view = () => tabs[tab];
const mine = () => tab === 'voices';
const clones = () => tab === 'recordings';
const lower = values => values.filter(Boolean).join(' · ');
const status = p => ({ draft: '草稿', disabled: '已停用', enabled: '已启用' })[p.status];
const button = (op, symbol, label, style = 'btn') =>
  `<button type="button" class="${style}" data-op="${op}">${symbol ? icon(symbol) : ''}${label}</button>`;

function releasePlayer() {
  audition?.dispose();
  audition = null;
  endSample();
}

export function closeStudio() {
  releasePlayer();
  $('#toneFilters')?.close();
  viewState.refreshServices = null;
  viewState.refreshTones = null;
  viewState.desk = null;
  viewState.dockExpanded = false;
  studio.onclick = null;
  studio.replaceChildren();
}

function header(manager = false) {
  return `<div class="heading" id="studioHead">
    <div class="segments studio-tabs" role="group" aria-label="声音库视图">
      <button type="button" id="toneLibrary" class="${!manager && !mine() ? 'on' : ''}" aria-pressed="${!manager && !mine()}">${icon('wave')}音色库</button>
      <button type="button" id="myVoices" class="${!manager && mine() ? 'on' : ''}" aria-pressed="${!manager && mine()}">${icon('bookmark')}我的声音 <small>${state.voices.length}</small></button>
    </div>
    ${manager ? `<button class="btn primary" id="newService">${icon('plus')}添加服务</button>` :
      `<button type="button" class="btn" id="myServices">${icon('server')}语音服务</button>`}
  </div>`;
}

function switchTab(next) {
  if (next !== 'voices') libraryTab = next;
  tab = next;
  closeStudio();
  displayVoice();
}

function bindTabs() {
  $('#toneLibrary').onclick = () => switchTab(libraryTab);
  $('#myVoices').onclick = () => switchTab('voices');
}

function showServices() {
  closeStudio();
  studio.innerHTML = `<div class="studio-wrap">${header(true)}<div id="serviceDesk"></div></div>`;
  bindTabs();
  viewState.refreshServices = mountServices;
  mountServices();
  $('#newService').focus({ preventScroll: true });
}

export function selectSavedVoice(id) {
  tabs.voices.reveal = { key: id };
  tab = 'voices';
}

function binding(row, options = row.bindings) {
  return options.find(b => b.service.key === view().cloneService) ||
    options.find(b => b.kind === 'instant') ||
    options.find(b => b.kind !== 'unsupported') || options[0];
}

function draftFor(row) {
  if (row.voice) return row.voice;
  if (!row.clip) return { ...row.service.ref, name: row.name, voice_id: row.id };
  const choice = binding(row);
  return { ...choice?.service.ref, name: row.name, ...choice?.tone };
}

function createVoice(draft) {
  const ref = services.find(s => s.key === view().filters.source) || services[0];
  editVoice(null, undefined, {
    name: '', voice_id: '', ...(draft || ref?.ref), id: uid(),
  });
}

function openEditor(row) {
  if (row.voice) return editVoice(null, row.index);
  if (row.clip && !binding(row)?.tone && binding(row)?.kind !== 'path') return manageLibrary(row);
  createVoice(draftFor(row));
}

function action(row, choice) {
  if (row.voice) return button('edit', 'sliders', '调音', 'btn tone-action');
  if (choice?.kind === 'path') return button('edit', 'pen', '填写路径', 'btn tone-action');
  if (row.clip && !choice?.tone)
    return button('manage', '', choice?.kind === 'cloud' ? '云端创建' : '管理录音', 'btn tone-action');
  return button('edit', 'plus', '创建声音', 'btn tone-action');
}

function description(row, options) {
  if (row.voice) return lower([row.tone?.name || toneName(row.voice), row.service?.name, (row.voice.speed || 1) + '×']);
  if (row.clip) {
    if (options && view().filters.source) return lower([options[0]?.service.name, options[0]?.label]);
    return lower([row.clip.mime === 'audio/wav' ? 'WAV' : 'MP3',
      ...new Set((options || row.bindings).filter(b => b.kind !== 'unsupported').map(b => b.label))]);
  }
  return lower([row.service.name, row.languages.join(' / '), row.gender]);
}

// The filtered row may offer a different clone service than the one in the player.
function rowState(row) {
  const options = row.clip && cloneOptions(row, view().filters);
  const choice = row.clip && binding(row, options);
  const current = row === selected && (!row.clip || choice === binding(row));
  return { options, choice, current };
}

function renderRow(row, index) {
  const { options, choice, current } = rowState(row);
  const used = row.voice ? row.missing ? '待配置' : row.users[0]?.name || '未使用'
    : row.family.length ? row.family.length + ' 个声音' : '';
  const id = row.id ? `<span class="row-id"> · ${esc(row.id)}</span>` : '';
  return `<div class="tone-row" data-index="${index}" aria-current="${current}">
    <button type="button" class="tone-pick" data-op="select" aria-pressed="${current}">
      <span><strong class="cut">${esc(row.name)}</strong>${used ? `<small class="cut">${esc(used)}</small>` : ''}</span>
      <small class="cut">${esc(description(row, options))}${id}</small>
    </button>
    ${action(row, choice)}<button type="button" class="btn tone-more" data-op="details">详情${icon('right')}</button>
  </div>`;
}

function emptyContent() {
  if (catalog[tab].length) return '没有匹配结果' + button('reset', 'reset', '清除条件');
  if (clones()) return '还没有克隆音色' + button('upload', 'plus', '上传录音');
  if (mine()) return '还没有保存的声音' + button('create', 'plus', '创建声音');
  if (!services.length) return '先添加语音服务，就能浏览音色。' + button('services', 'plus', '添加语音服务');
  return '当前服务没有内置音色。可手动添加音色 ID。' + button('manual', 'hash', '手动添加');
}

function renderList() {
  const v = view();
  const previous = selected;
  matches = catalog[tab].filter(row => matchesRow(row, v));
  selected = tab === 'tones' ? catalog.byKey.get(v.selection) : catalog[tab].find(row => row.key === v.selection);
  if (!selected && matches.length) {
    selected = matches[0];
    v.selection = selected.key;
    if (selected.clip && (v.filters.source || v.filters.status))
      v.cloneService = rowState(selected).choice?.service.key;
  }
  $('#filterTones').innerHTML = filterLabel(v.filters);
  $('#toneStats').textContent = matches.length + (mine() ? ' 个声音' : ' 个音色');
  const list = $('#toneRows');
  const scroll = v.scroll;
  list.innerHTML = matches.length ? matches.map(renderRow).join('') :
    `<div class="catalog-empty">${emptyContent()}</div>`;
  list.scrollTop = scroll;
  if (previous !== selected || !selected) renderDetail();
  return matches.length;
}

function detailHeader(row) {
  const id = row.voice?.voice_id || row.id;
  const item = row.clip || row.preset;
  const manage = item?.id ? button('rename', 'pen', '改名', 'link') + button('remove', 'bin', '删除', 'link') : '';
  const media = row.clip ? button('sample', 'play', '播放原声', 'btn') :
    row.preview ? button('sample', 'play', '播放样音', 'btn') : '';
  const choice = row.clip && binding(row);
  let options = '';
  if (row.clip) {
    const entries = row.bindings;
    options = `<div class="clone-options">
      ${entries.length ? `<div class="select-wrap"><select aria-label="克隆服务" data-service>
      ${entries.map(({ service, label }) => opt(service.key, service.name + ' · ' + label, service === choice.service)).join('')}
      </select>${icon('down')}</div>` : button('services', 'plus', '添加语音服务')}
      ${choice?.tone ? button('manage', 'pen', choice.kind === 'transcript' ? '补充原文' : '管理录音') : ''}
    </div>`;
  }
  const voiceTools = row.voice ? `<div class="tone-tools">
    ${button('copy', 'copy', '创建副本', 'link') + button('delete', 'bin', '删除声音', 'link')}
    <button class="btn primary" data-op="use" ${row.missing ? 'disabled' : ''}>${icon('layers')}用于方案</button>
  </div>` : '';
  return `<div class="tone-info">
    <div class="tone-heading-row"><div><h3>${esc(row.name)}</h3><small>${esc(description(row))}</small></div>${action(row, choice)}</div>
    ${options}
    ${id ? `<div class="tone-code"><span>${esc(id)}</span><button type="button" class="icon" data-op="copyId" aria-label="复制音色 ID">${icon('copy')}</button></div>` : ''}
    ${manage || media ? `<div class="tone-tools">${media}${manage}</div><audio controls hidden preload="none"></audio>` : ''}
    ${voiceTools}
  </div>`;
}

function related(row) {
  const rows = row.voice ? row.users : row.family;
  return `<div class="tone-family">
    <div class="tone-heading-row"><strong>${row.voice ? '使用此声音的方案' : '基于此音色的声音'}</strong>
      <small>${rows.length || (row.voice ? '未使用' : '尚未创建')}</small></div>
    ${rows.map(item => row.voice
      ? `<div class="relative"><span class="cut">${esc(item.name)}</span><small>${status(item)}</small></div>`
      : `<div class="relative"><span class="cut">${esc(item.name)}</span><small>${esc(item.voice.speed || 1)}×</small>
         <button class="btn tone-action" data-tune="${item.index}">${icon('sliders')}调音</button></div>`).join('')}
  </div>`;
}

function renderDetail() {
  releasePlayer();
  const root = $('#toneDetail');
  root.hidden = !selected;
  root.replaceChildren();
  if (!selected) return;
  const row = selected;
  const voice = previewVoice(draftFor(row));
  const playable = !row.missing && !needsTone(voice) && (!row.clip || !!binding(row)?.tone);
  root.innerHTML = `<div class="tone-paper">${detailHeader(row)}
    <div class="listen" id="auditionStage" ${playable ? '' : 'hidden'}></div></div>${related(row)}`;
  if (row.voice) state.test.voice = row.index;
  bindDetail(root, row);
  if (playable) {
    audition = mountAudition($('#auditionStage'), {
      draft: () => voice, buildVoice: () => voice, title: row.name,
      subtitle: row.service?.name || binding(row)?.service.name, createFrom: createVoice,
    });
  }
}

function selectRow(row) {
  const { choice, current } = rowState(row);
  if (current) return;
  selected = row;
  view().selection = row.key;
  if (choice && choice !== binding(row)) return changeCloneService(row, choice.service.key);
  for (const node of $('#toneRows').querySelectorAll('[data-index]')) {
    const chosen = matches[node.dataset.index] === row;
    node.setAttribute('aria-current', String(chosen));
    node.firstElementChild.setAttribute('aria-pressed', String(chosen));
  }
  renderDetail();
}

function showDetail(row) {
  popup(row.voice ? '声音详情' : '音色详情', `<div class="tone-sheet">${detailHeader(row)}${related(row)}</div>`);
  bindDetail($('.tone-sheet'), row);
}

function changeCloneService(row, key) {
  view().cloneService = key;
  if (dialog.open) return showDetail(row);
  renderList();
  renderDetail();
}

function bindDetail(root, row) {
  const select = root.querySelector('[data-service]');
  if (select) select.onchange = () => changeCloneService(row, select.value);
  root.onclick = event => {
    const btn = event.target.closest('button');
    if (!btn) return;
    if (btn.hasAttribute('data-tune')) return editVoice(null, Number(btn.dataset.tune));
    if (!btn.dataset.op) return;
    event.stopPropagation();
    switch (btn.dataset.op) {
      case 'edit': return openEditor(row);
      case 'copy': return createVoice({ ...row.voice, name: row.name + ' 副本' });
      case 'delete': return deleteVoice(row.index, () => dialog.close());
      case 'use': return choosePlan(row);
      case 'manage': return manageLibrary(row);
      case 'services': return openServices();
      case 'rename':
      case 'remove': return manageLibrary(row, btn.dataset.op === 'remove' ? 'delete' : 'rename');
      case 'sample': return sample(root, btn, row);
      case 'copyId': return copyId(btn);
    }
  };
}

async function copyId(btn) {
  const text = btn.previousElementSibling.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.innerHTML = icon('check');
  } catch {
    window.getSelection().selectAllChildren(btn.previousElementSibling);
    btn.title = '请手动复制';
  }
}

async function sample(root, btn, row) {
  const audio = root.querySelector('audio');
  if (!audio.paused) return audio.pause();
  endSample();
  if (!audio.src) {
    const body = row.clip ? { action: 'read', id: row.clip.id } :
      { action: 'preview_sample', source: row.service.key, url: row.preview };
    const generation = viewState.generation;
    btn.disabled = true;
    try {
      const data = await bounded(bridge.apiPost('library', body), 22000);
      if (!btn.isConnected || generation !== viewState.generation) return;
      if (!data?.audio) throw Error();
      audio.src = 'data:' + (data.mime || 'audio/mpeg') + ';base64,' + data.audio;
      audio.hidden = false;
    } catch {
      btn.textContent = '加载失败，重试';
      return;
    } finally {
      btn.disabled = false;
    }
    const initial = btn.innerHTML;
    audio.onplay = () => {
      endSample(audio);
      btn.textContent = '暂停';
    };
    audio.onpause = () => { btn.innerHTML = initial; };
  }
  audio.play().catch(() => { btn.textContent = '请点击播放器'; });
}

function choosePlan(row) {
  state.test.voice = row.index;
  popup('将「' + row.name + '」用于方案', state.plans.map((plan, i) =>
    `<div class="relative"><div><strong>${esc(plan.name)}</strong>
      <small>${status(plan)} · ${esc(state.voices[plan.voice]?.name || '未选声音')}</small></div>
      <button class="btn" data-bind="${i}" ${plan.voice === row.index ? 'disabled' : ''}>
        ${plan.voice === row.index ? '已使用' : '选用'}</button></div>`).join('') || '<small>还没有方案</small>',
    `<button type="button" class="btn primary" data-a="useVoice">${icon('plus')}用此声音新建方案</button>`);
  for (const btn of dialog.querySelectorAll('[data-bind]')) btn.onclick = () => {
    const plan = state.plans[btn.dataset.bind];
    plan.voice = row.index;
    refresh(plan);
    flushChanges();
    dialog.close();
  };
}

function openServices() {
  dialog.close();
  showServices();
}

function manualTone() {
  if (!services.length) return showServices();
  popup('手动添加音色', `<label class="field">语音服务<span class="select-wrap"><select id="manualSource">
      ${services.map(s => opt(s.key, s.name, (view().filters.source || selected?.service?.key) === s.key)).join('')}
    </select>${icon('down')}</span></label>
    ${field('音色 ID', 'manualId', '', 200)}${field('音色名称（可选）', 'manualName', '', 80)}${errorBox}`, ok('保存音色'));
  const save = dialog.querySelector('[data-a=ok]');
  save.onclick = async () => {
    const source = $('#manualSource').value;
    const voice = $('#manualId').value.trim();
    if (!voice) return $('#error').textContent = '请填写音色 ID';
    if (state.library.some(t => t.source === source && t.voice === voice))
      return $('#error').textContent = '此服务已有这个音色 ID';
    const name = $('#manualName').value.trim() || voice.slice(0, 80);
    save.disabled = true;
    try {
      const data = await bounded(bridge.apiPost('library', { action: 'preset', source, voice, name }));
      if (!data?.items) throw Error();
      state.library = data.items;
      if (!save.isConnected) return displayVoice();
      tabs.tones.reveal = { key: toneKey(source, voice) };
      dialog.close();
    } catch {
      if (save.isConnected) {
        $('#error').textContent = '保存失败，请核对音色库后重试。';
        save.disabled = false;
      }
    }
  };
}

function manageLibrary(row, action, online = false) {
  releasePlayer();
  if (dialog.open) dialog.close();
  const source = row?.clip ? binding(row)?.service.key : row?.service?.key;
  const available = services.filter(s => supportsDiscovery(s.protocol));
  const first = online ? available.find(s => s.key === view().filters.source) || available[0] :
    services.find(s => s.key === view().filters.source) || services.find(s => s.profile.cloning === 'instant');
  openLibrary({
    source: source || first?.key, online, clips: clones(), selected: row?.clip?.id, voice: row?.id,
    manage: action && { id: (row.clip || row.preset).id, action },
    results(key, items, query) {
      // Keep the current online choice separate from the latest search results.
      const previous = directories.get(key);
      const current = previous && [...previous.items, previous.current].find(
        item => item && toneKey(key, item.voice) === tabs.tones.selection
      );
      directories.set(key, { items: items.slice(), query, current });
    },
    uploaded(source, id) {
      tabs.recordings.reveal = { key: recordingKey(id), source };
    },
    choose(key, id, online) {
      const entry = directories.get(key);
      const items = entry?.items || [];
      // An explicit choice can be outside the last page of results.
      const saved = state.library.some(item => item.source === key && item.voice === id);
      const choice = online?.voice === id ? online : null;
      if ((choice || !saved) && !items.some(item => item.voice === id))
        directories.set(key, { ...entry, items: [...items, choice || { voice: id }] });
      tab = libraryTab = 'tones';
      tabs.tones.reveal = { key: toneKey(key, id) };
    },
    close: displayVoice,
  });
}

export function displayVoice() {
  if (viewState.page !== 'studio' || $('#serviceDesk') || dialog.open || $('#cloneManager')) return;
  releasePlayer();
  services = toneServices(serviceEntries());
  catalog = buildCatalog(services, directories);
  const v = view();
  if (v.filters.source && !services.some(s => s.key === v.filters.source)) v.filters.source = '';
  const target = v.reveal;
  v.reveal = null;
  const reveal = target && catalog[tab].find(row => row.key === target.key);
  if (reveal) revealRow(tab, v, reveal, target.source);
  if (mine() && !v.selection) v.selection = state.voices[state.test.voice]?.id;
  const searchLabel = mine() ? '搜索声音、音色或方案' : clones() ? '搜索录音名称' : '搜索音色、语言或 ID';
  const online = !mine() && !clones() && services.some(s => supportsDiscovery(s.protocol));
  const management = clones() ? button('upload', 'plus', '上传录音') : button('manual', 'hash', '手动添加');
  studio.innerHTML = `${header()}<div class="catalog">
    <section class="tone-picker tone-paper" aria-label="${mine() ? '我的声音' : '音色库'}">
      <div class="tone-tabs">
        ${mine() ? '<strong>已保存的声音</strong>' + button('create', 'plus', '创建声音', 'btn tone-action') :
          `<button type="button" data-op="tones" aria-pressed="${!clones()}">${icon('compass')}探索音色</button>
           <button type="button" data-op="recordings" aria-pressed="${clones()}">${icon('mic')}克隆音色</button>
           ${management}`}
      </div>
      <div class="tone-search">
        <label>${icon('search')}<input type="search" id="findTone" autocomplete="off" value="${esc(v.query)}" aria-label="${searchLabel}" placeholder="${searchLabel}"><small id="toneStats" aria-live="polite"></small></label>
        <button type="button" id="filterTones" class="btn" aria-haspopup="dialog" data-op="filter"></button>
      </div>
      <div id="toneRows"></div>
      ${online ? `<div class="online-entry">${button('online', 'search', '在线搜索', 'link')}</div>` : ''}
    </section>
    <aside id="toneDetail" aria-label="详情与试听"></aside>
  </div>`;
  bindTabs();
  $('#myServices').onclick = showServices;
  $('#toneRows').onscroll = e => { v.scroll = e.target.scrollTop; };
  $('#findTone').oninput = e => {
    v.query = e.target.value;
    v.scroll = 0;
    renderList();
  };
  studio.onclick = e => {
    const btn = e.target.closest('[data-op]');
    if (!btn) return;
    const idx = btn.closest('[data-index]')?.dataset.index;
    if (idx !== undefined) selectRow(matches[idx]);
    switch (btn.dataset.op) {
      case 'tones':
      case 'recordings': return switchTab(btn.dataset.op);
      case 'create': return createVoice();
      case 'edit': return openEditor(selected);
      case 'details': return showDetail(selected);
      case 'manage': return manageLibrary(selected);
      case 'upload': return manageLibrary();
      case 'online': return manageLibrary(null, null, true);
      case 'manual': return manualTone();
      case 'services': return showServices();
      case 'filter': return openFilters(tab, v, services, btn, changed => changed ? renderList() : matches.length);
      case 'reset':
        resetFilters(tab, v);
        $('#findTone').value = v.query = '';
        return renderList();
    }
  };
  renderList();
  if (reveal) $('#toneRows [aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  viewState.refreshServices = displayVoice;
  viewState.refreshTones = source => {
    if (tab !== 'tones' || dialog.open || $('#cloneManager')) return;
    catalog = buildCatalog(services, directories);
    // Rebuilding the list must not stop an audition on another service.
    if (selected && selected.service.key !== source)
      selected = catalog.byKey.get(selected.key);
    renderList();
  };
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && compact.matches && viewState.dockExpanded &&
    !document.querySelector('dialog[open]') && !e.isComposing) $('#dockToggle')?.click();
});

export function guardVoice(next) {
  const editor = viewState.desk;
  if (!editor?.changed) return next();
  const leave = $('#leaveVoice');
  if (leave.open) return;
  const isNew = !!editor.isNew;
  const titleEl = leave.querySelector('#leave-title');
  const bodyEl = leave.querySelector('.dialog-body p');
  const discardEl = leave.querySelector('[value="discard"]');
  const saveEl = leave.querySelector('[value="save"]');
  if (titleEl) titleEl.textContent = isNew ? '新建声音尚未保存' : '声音有未保存的修改';
  if (bodyEl) bodyEl.textContent = isNew ? '离开前要先保存这个新声音，还是直接放弃？' : '要先保存这次调音吗？';
  if (discardEl) discardEl.textContent = isNew ? '放弃新建' : '放弃修改';
  if (saveEl) saveEl.textContent = '保存声音';
  endSample();
  leave.showModal();
  // Autofocus is blocked by sandboxed dashboards. Set the safe default on user action.
  saveEl.focus({ preventScroll: true });
  leave.onclick = (e) => {
    if (e.target === leave) {
      const b = leave.getBoundingClientRect();
      if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
        leave.close('');
    }
  };
  leave.onclose = () => {
    const choice = leave.returnValue;
    leave.returnValue = '';
    if (choice === 'save') {
      if (editor.commit() === false) return;
    } else if (choice !== 'discard') return;
    viewState.desk = null;
    next();
  };
}
