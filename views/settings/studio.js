import { mountServices } from './services.js';
import { flushChanges } from './sync.js';
import { editVoice } from './editor.js';
import { deleteVoice } from './voices.js';
import { toneName } from './voice-search.js';
import { $, dialog, esc, icon, message, opt, popup, studio } from './components.js';
import { state, viewState } from './store.js';
import { endSample, mountSample } from './player.js';
import { needsTone, uid, cloneProtocol } from './models.js';
import { bounded, bridge } from './bridge.js';
import { mountAudition } from './audition.js';
import { serviceEntries } from './connections.js';
import { describeClip } from './analysis.js';
import { mountOnline } from './online-tones.js';
import { importRecording, editAsset, addPreset, createCloudVoice } from './recording-forms.js';
import { buildCatalog, previewVoice, recordingKey, toneKey, toneServices } from './tones.js';
import { cloneOptions, filterLabel, matchesRow, openFilters, resetFilters, revealRow, tabState } from './tone-filters.js';
import { refresh } from './plans.js';
import { directories, directoryVersion, supportsDiscovery } from './voice-directory.js';

export { chooseSound } from './voices.js';
export { editVoice, endSample };

const compact = matchMedia('(max-width: 860px)');
const tabs = { tones: tabState('tones'), recordings: tabState('recordings'), voices: tabState('voices') };
let tab = 'tones';
let libraryTab = 'tones';
let services, catalog, matches, selected, audition, detailSample, sheetSample;
dialog.addEventListener('close', () => {
  sheetSample?.dispose();
  sheetSample = null;
});
const view = () => tabs[tab];
const mine = () => tab === 'voices';
const clones = () => tab === 'recordings';
const lower = values => values.filter(Boolean).join(' · ');
const status = p => ({ draft: '草稿', disabled: '已停用', enabled: '已启用' })[p.status];
const button = (op, symbol, label, style = 'btn') =>
  `<button type="button" class="${style}" data-op="${op}">${symbol ? icon(symbol) : ''}${label}</button>`;

function releasePlayer() {
  detailSample?.dispose();
  detailSample = null;
  audition?.dispose();
  audition = null;
  endSample();
}

export function closeStudio() {
  viewState.onlineBack?.();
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
  if (viewState.libraryBusy) return;
  viewState.onlineBack?.();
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
  if (viewState.libraryBusy) return;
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
  if (!row.clip) {
    const draft = { ...row.service.ref, name: row.name, voice_id: row.id };
    if (row.online && !row.builtin && !row.preset && !row.family.length)
      draft.onlineVersion = directoryVersion(row.service.key);
    return draft;
  }
  const choice = binding(row);
  return { ...choice?.service.ref, name: row.name, ...choice?.tone };
}

function returnToDetail() {
  if (!dialog.open || !$('.tone-sheet')) return;
  const key = selected.key;
  const offset = dialog.querySelector('.dialog-body').scrollTop;
  return () => {
    if (view().reveal) return dialog.close();
    const rows = buildCatalog(toneServices(serviceEntries()), directories)[tab];
    const row = rows.find(item => item.key === key);
    if (!row) return dialog.close();
    showDetail(row);
    dialog.querySelector('.dialog-body').scrollTop = offset;
  };
}

function createVoice(draft) {
  const ref = services.find(s => s.key === view().filters.source) || services[0];
  editVoice(null, undefined, {
    name: '', voice_id: '', ...(draft || ref?.ref), id: uid(),
  }, returnToDetail());
}

function openEditor(row) {
  if (row.voice) return editVoice(null, row.index, undefined, returnToDetail());
  if (row.orphan) return;
  if (row.clip && !binding(row)?.tone && binding(row)?.kind !== 'path') return showDetail(row);
  createVoice(draftFor(row));
}

function action(row, choice) {
  if (row.orphan) return '';
  if (row.voice) return button('edit', 'sliders', '调音', 'btn tone-action');
  if (choice?.kind === 'path') return button('edit', 'pen', '填写路径', 'btn tone-action');
  if (choice?.kind === 'cloud') return button('manage', 'plus', '云端创建', 'btn tone-action');
  if (row.clip && !choice?.tone) return button('rename', 'pen', '编辑名称', 'btn tone-action');
  return button('edit', 'plus', '创建声音', 'btn tone-action');
}

function description(row, options) {
  if (row.voice) return lower([row.tone?.name || toneName(row.voice), row.service?.name, (row.voice.speed || 1) + '×']);
  if (row.clip) {
    if (options && view().filters.source) return lower([options[0]?.service.name, options[0]?.label]);
    return lower([row.clip.mime === 'audio/wav' ? 'WAV' : 'MP3',
      ...new Set((options || row.bindings).filter(b => b.kind !== 'unsupported').map(b => b.label))]);
  }
  return lower([row.service.name, row.orphan && row.service.key, row.languages.join(' / '), row.gender]);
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
  if (clones()) return '还没有录音，可导入已获授权的单人录音。';
  if (mine()) return '还没有保存的声音' + button('create', 'plus', '创建声音');
  if (!services.length) return '先添加语音服务，就能浏览音色。' + button('services', 'plus', '添加语音服务');
  return '当前服务没有内置音色。可手动添加音色 ID。' + button('manual', 'hash', '手动添加');
}

function renderList(preserve = false) {
  const v = view();
  const previous = selected;
  matches = catalog[tab].filter(row => matchesRow(row, v));
  selected = tab === 'tones' ? catalog.byKey.get(v.selection) : catalog[tab].find(row => row.key === v.selection);
  if (!selected && matches.length && !preserve) {
    selected = matches[0];
    v.selection = selected.key;
    if (selected.clip && (v.filters.source || v.filters.status))
      v.cloneService = rowState(selected).choice?.service.key;
  }
  $('#filterTones').innerHTML = filterLabel(v.filters);
  $('#toneStats').textContent = matches.length + (mine() ? ' 个声音' : clones() ? ' 段录音' : ' 个音色');
  const list = $('#toneRows');
  const scroll = v.scroll;
  list.innerHTML = matches.length ? matches.map(renderRow).join('') :
    `<div class="catalog-empty">${emptyContent()}</div>`;
  list.scrollTop = scroll;
  if (preserve && previous && selected?.key === previous.key) {
    // A saved alias or a new directory page can change the detail without changing the player.
    if (detailHeader(previous) !== detailHeader(selected)) refreshDetail();
  } else if (previous !== selected || !selected) renderDetail();
  return matches.length;
}

function assetMenu(item) {
  return `<details class="asset-menu" data-asset="${esc(item.id)}">
    <summary aria-label="更多 · ${esc(item.name)}">更多${icon('down')}</summary>
    <div>${button('rename', 'pen', '编辑名称', 'link')}${button('remove', 'bin', '删除', 'link danger')}</div>
  </details>`;
}

function recordingInfo(row, choice) {
  const { clip, bindings } = row;
  return `<div class="transcript">
    <div class="tone-heading-row"><strong>录音原文</strong>
      ${button('transcript', 'pen', clip.transcript ? '编辑原文' : '补充原文', 'link')}</div>
    ${clip.transcript ? `<p>${esc(clip.transcript)}</p>` : '<small>未填写</small>'}
  </div><div class="clone-options">
    ${bindings.length ? `<span>克隆服务</span><div class="select-wrap">
      <select aria-label="克隆服务" data-service>
        ${bindings.map(({ service, label }) => opt(service.key,
          lower([service.name, service.model, label]), service === choice.service)).join('')}
      </select>${icon('down')}</div>` : button('services', 'plus', '添加语音服务')}
  </div>
  ${choice?.kind === 'unsupported' ? button('services', 'server', '更换或添加服务', 'link') : ''}`;
}

function detailHeader(row) {
  const id = row.voice?.voice_id || row.id;
  const choice = row.clip && binding(row);
  const voiceTools = row.voice ? `<div class="tone-tools">
    ${button('copy', 'copy', '创建副本', 'link') + button('delete', 'bin', '删除声音', 'link')}
    <button class="btn primary" data-op="use" ${row.missing ? 'disabled' : ''}>${icon('layers')}用于方案</button>
  </div>${row.tone ? button('source', 'left', '查看源音色', 'link') : ''}` : '';
  const assets = row.presets?.map(item =>
    `<div class="asset-line"><small>本地预设</small><span class="cut">${esc(item.name)}</span>${assetMenu(item)}</div>`).join('');
  return `<div class="tone-info">
    <div class="tone-heading-row"><div><h3>${esc(row.name)}</h3><small>${esc(description(row))}</small></div>${action(row, choice)}</div>
    ${id ? `<div class="tone-code"><span>${esc(id)}</span><button type="button" class="icon" data-op="copyId" aria-label="复制音色 ID">${icon('copy')}</button></div>` : ''}
    ${assets || ''}
    ${row.orphan ? '<small>原语音服务已失效，仅可管理本地预设。</small>' :
      row.id && !row.preset ? button('preset', 'bookmark', '存为预设', 'link') : ''}
    ${row.clip || row.preview ? '<div data-sample></div>' : ''}
    ${row.clip ? `<div class="asset-line">
      <small>${Math.ceil((row.clip.size || 0) / 1024)} KB</small>
      ${button('check', 'wave', '检查录音', 'link')}${assetMenu(row.clip)}
      </div><small data-analysis role="status"></small>${recordingInfo(row, choice)}` : ''}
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
  const voice = !row.orphan && previewVoice(draftFor(row));
  const playable = !!voice && !row.missing && !needsTone(voice) && (!row.clip || !!binding(row)?.tone);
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
  sheetSample?.dispose();
  popup(row.voice ? '声音详情' : '音色详情', `<div class="tone-sheet">${detailHeader(row)}${related(row)}</div>`);
  bindDetail($('.tone-sheet'), row);
}

function changeCloneService(row, key) {
  view().cloneService = key;
  if (dialog.open) return showDetail(row);
  renderList();
  renderDetail();
}

function refreshDetail() {
  const root = $('#toneDetail');
  const header = root.querySelector('.tone-info');
  const playing = detailSample?.active && root.querySelector('[data-sample]');
  if (!playing) {
    detailSample?.dispose();
    detailSample = null;
  }
  header.outerHTML = detailHeader(selected);
  if (playing) {
    const target = root.querySelector('[data-sample]');
    if (target) target.replaceWith(playing);
    else root.querySelector('.tone-info').append(playing);
  }
  bindDetail(root, selected);
}

function bindDetail(root, row) {
  const media = root.querySelector('[data-sample]');
  if (media && !media.hasChildNodes()) {
    const control = mountSample(media, {
      name: row.name, label: row.clip ? '播放原声' : '播放样音',
      body: row.clip ? { action: 'read', id: row.clip.id } :
        { action: 'preview_sample', source: row.service.key, url: row.preview },
    });
    media.querySelector('button').dataset.op = 'sample';
    if (root.closest('dialog')) sheetSample = control;
    else detailSample = control;
  }
  const select = root.querySelector('[data-service]');
  if (select) select.onchange = () => changeCloneService(row, select.value);
  root.onclick = event => {
    const btn = event.target.closest('button');
    if (!btn) return;
    if (btn.hasAttribute('data-tune')) return editVoice(null, Number(btn.dataset.tune), undefined, returnToDetail());
    if (!btn.dataset.op) return;
    event.stopPropagation();
    switch (btn.dataset.op) {
      case 'edit': return openEditor(row);
      case 'copy': return createVoice({ ...row.voice, name: row.name + ' 副本' });
      case 'delete': return deleteVoice(row.index, returnToDetail(), () => dialog.close());
      case 'use': return choosePlan(row);
      case 'manage': return cloud(row);
      case 'services': return openServices();
      case 'source': return revealSource(row);
      case 'preset': return manualTone(row);
      case 'check': return checkRecording(root, btn, row);
      case 'transcript':
      case 'rename':
      case 'remove': {
        const id = btn.closest('[data-asset]')?.dataset.asset;
        const item = row.clip || row.presets.find(p => p.id === id);
        return changeAsset(item, btn.dataset.op);
      }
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

async function checkRecording(root, btn, row) {
  const result = root.querySelector('[data-analysis]');
  const protocol = cloneProtocol(binding(row)?.service.ref);
  btn.disabled = true;
  result.textContent = '正在检查…';
  try {
    const { audio } = await bounded(bridge.apiPost('library', { action: 'read', id: row.clip.id }));
    if (!result.isConnected) return;
    const bytes = Uint8Array.from(atob(audio), c => c.charCodeAt(0));
    const context = new OfflineAudioContext(1, 1, 16000);
    const buffer = await context.decodeAudioData(bytes.buffer);
    if (result.isConnected) result.textContent = describeClip(buffer, protocol);
  } catch {
    if (result.isConnected) result.textContent = '无法分析录音，可直接播放原声。';
  } finally {
    btn.disabled = false;
  }
}

function choosePlan(row) {
  state.test.voice = row.index;
  popup('将「' + row.name + '」用于方案', state.plans.map((plan, i) =>
    `<div class="relative"><div><strong>${esc(plan.name)}</strong>
      <small>${status(plan)} · ${esc(state.voices[plan.voice]?.name || '未选声音')}</small></div>
      <button class="btn" data-bind="${i}" ${plan.voice === row.index ? 'disabled' : ''}>
        ${plan.voice === row.index ? '已使用' : '选用'}</button></div>`).join('') || '<small>还没有方案</small>',
    `<button type="button" class="btn primary" data-a="useVoice">${icon('plus')}用此声音新建方案</button>`, returnToDetail());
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

function reveal(tabName, key, source) {
  tabs[tabName].reveal = { key, source };
  tab = libraryTab = tabName;
  if (dialog.open) dialog.close();
  else displayVoice();
}

function revealSource(row) {
  reveal(row.tone.clip ? 'recordings' : 'tones', row.tone.key, row.service?.key);
}

function savedPreset(item) {
  reveal('tones', toneKey(item.source, item.voice));
}

function manualTone(row) {
  if (!services.length) return showServices();
  const source = row?.service.key || view().filters.source || selected?.service?.key;
  const version = directoryVersion(source);
  addPreset({
    services: row ? undefined : services, source, voice: row?.id, name: row?.name,
    valid: row?.online ? () => version === directoryVersion(source) : undefined,
    done: savedPreset,
  });
}

function cloud(row) {
  const choice = binding(row);
  if (choice?.kind !== 'cloud') return;
  createCloudVoice({ voice: choice.service.ref, recording: row.clip, done: savedPreset });
}

function changeAsset(item, op) {
  const sheet = dialog.open;
  const key = selected.key;
  editAsset({
    item, action: op === 'remove' ? 'delete' : op,
    done() {
      if (!sheet) return displayVoice();
      catalog = buildCatalog(services, directories);
      const row = catalog.byKey.get(key);
      if (row) showDetail(row);
      else dialog.close();
    },
  });
}

function upload(file) {
  // The filter may be showing another service. Use the active detail target.
  const source = selected && binding(selected)?.service.key || view().filters.source;
  importRecording({
    file, changed: displayVoice,
    done(clip) {
      if (state.library.some(t => t.mime && t.id === clip.id))
        reveal('recordings', recordingKey(clip.id), source);
    },
  });
}

function bindImportZone() {
  const zone = $('.recording-drop');
  zone.ondragover = event => {
    event.preventDefault();
    zone.classList.add('dragging');
  };
  zone.ondragleave = () => zone.classList.remove('dragging');
  zone.ondrop = event => {
    event.preventDefault();
    zone.classList.remove('dragging');
    if (event.dataTransfer.files.length) upload(event.dataTransfer.files[0]);
  };
}

function filterServices() {
  return tab === 'tones' && catalog.tones.some(row => row.orphan)
    ? [...services, { key: 'orphan', name: '失效服务的预设' }] : services;
}

function locate() {
  const target = $('#toneRows [aria-current="true"]');
  target?.scrollIntoView({ block: 'nearest' });
  target?.querySelector('.tone-pick').focus({ preventScroll: true });
}

function searchOnline(trigger) {
  const v = view();
  const list = $('.catalog');
  const top = window.scrollY;
  const root = document.createElement('div');
  root.id = 'onlineCatalog';
  // Keep the current selection, script and transport mounted through every search.
  if (selected?.online) {
    const entry = directories.get(selected.service.key);
    if (entry) entry.current = selected.online;
  }
  list.hidden = true;
  studio.append(root);
  function finish(source, item) {
    root.remove();
    list.hidden = false;
    if (item) {
      const entry = directories.get(source);
      directories.set(source, { ...entry, current: item });
    }
    services = toneServices(serviceEntries());
    $('.online-entry').hidden = !services.some(s => supportsDiscovery(s.protocol));
    catalog = buildCatalog(services, directories);
    const row = item && catalog.byKey.get(toneKey(source, item.voice));
    if (row) {
      revealRow('tones', v, row);
      $('#findTone').value = v.query;
    }
    renderList(true);
    window.scrollTo(0, top);
    if (row) locate();
    else trigger.focus({ preventScroll: true });
  }
  mountOnline(root, {
    services, source: v.filters.source || selected?.service.key,
    choose: finish, cancel: () => finish(),
  });
  $('#toneSearch').focus({ preventScroll: true });
  root.scrollIntoView({ block: 'nearest' });
}

// A save can refresh the host list while another provider is playing.
function refreshServices(previous) {
  if (dialog.open) return;
  if (!previous) return displayVoice();
  const active = selected?.clip ? binding(selected)?.service : selected?.service;
  const host = active?.ref?.tts_provider_id;
  const changed = host && JSON.stringify(previous.find(p => p.id === host)) !==
    JSON.stringify(state.providers.find(p => p.id === host));
  if ($('#onlineCatalog')) {
    if (changed) {
      releasePlayer();
      selected = null;
    }
    return;
  }
  if (!active || changed) return displayVoice();
  if (selected.clip) view().cloneService = active.key;
  services = toneServices(serviceEntries());
  catalog = buildCatalog(services, directories);
  const entry = $('.online-entry');
  if (entry) entry.hidden = !services.some(s => supportsDiscovery(s.protocol));
  if (view().filters.source && !filterServices().some(s => s.key === view().filters.source))
    view().filters.source = '';
  renderList(true);
}

export function displayVoice() {
  if (viewState.page !== 'studio' || $('#serviceDesk') || dialog.open || $('#onlineCatalog')) return;
  releasePlayer();
  services = toneServices(serviceEntries());
  catalog = buildCatalog(services, directories);
  const v = view();
  if (v.filters.source && !filterServices().some(s => s.key === v.filters.source)) v.filters.source = '';
  const target = v.reveal;
  v.reveal = null;
  const reveal = target && catalog[tab].find(row => row.key === target.key);
  if (reveal) revealRow(tab, v, reveal, target.source);
  if (mine() && !v.selection) v.selection = state.voices[state.test.voice]?.id;
  const searchLabel = mine() ? '搜索声音、音色或方案' : clones() ? '搜索录音名称' : '搜索音色、语言或 ID';
  const online = !mine() && !clones() && services.some(s => supportsDiscovery(s.protocol));
  const management = clones() ? '' : button('manual', 'hash', '手动添加');
  studio.innerHTML = `${header()}<div class="catalog">
    <section class="tone-picker tone-paper" aria-label="${mine() ? '我的声音' : '音色库'}">
      <div class="tone-tabs">
        ${mine() ? '<strong>已保存的声音</strong>' + button('create', 'plus', '创建声音', 'btn tone-action') :
          `<button type="button" data-op="tones" aria-pressed="${!clones()}">${icon('compass')}探索音色</button>
           <button type="button" data-op="recordings" aria-pressed="${clones()}">${icon('mic')}克隆音色</button>
           ${management}`}
      </div>
      ${clones() ? `<button type="button" class="recording-drop" data-op="upload">
        ${icon('mic')}<strong>导入录音</strong><small>MP3 / WAV · 最大 4 MiB</small>
      </button>` : ''}
      <div class="tone-search">
        <label>${icon('search')}<input type="search" id="findTone" autocomplete="off" value="${esc(v.query)}" aria-label="${searchLabel}" placeholder="${searchLabel}"><small id="toneStats" aria-live="polite"></small></label>
        <button type="button" id="filterTones" class="btn" aria-haspopup="dialog" data-op="filter"></button>
      </div>
      <div id="toneRows"></div>
      ${tab === 'tones' ? `<div class="online-entry" ${online ? '' : 'hidden'}>${button('online', 'search', '在线搜索', 'link')}</div>` : ''}
    </section>
    <aside id="toneDetail" aria-label="详情与试听"></aside>
  </div>`;
  bindTabs();
  $('#myServices').onclick = showServices;
  if (clones()) bindImportZone();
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
      case 'manage': return cloud(selected);
      case 'rename': return changeAsset(selected.clip, 'rename');
      case 'upload': return upload();
      case 'online': return searchOnline(btn);
      case 'manual': return manualTone();
      case 'services': return showServices();
      case 'filter': return openFilters(tab, v, filterServices(), btn, changed => changed ? renderList() : matches.length);
      case 'reset':
        resetFilters(tab, v);
        $('#findTone').value = v.query = '';
        return renderList();
    }
  };
  renderList();
  if (reveal) locate();
  viewState.refreshServices = refreshServices;
  viewState.refreshTones = source => {
    if (tab !== 'tones' || dialog.open) return;
    if ($('#onlineCatalog')) {
      if (selected?.service.key === source && !directories.has(source)) {
        releasePlayer();
        selected = null;
      }
      return;
    }
    catalog = buildCatalog(services, directories);
    renderList(selected?.service.key !== source || directories.has(source));
  };
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && !e.defaultPrevented && !viewState.onlineBack && compact.matches && viewState.dockExpanded &&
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
    editor.dispose?.();
    viewState.desk = null;
    next();
  };
}
