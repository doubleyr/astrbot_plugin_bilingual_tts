import { mountServices } from './services.js';
import { flushChanges } from './sync.js';
import { editVoice } from './editor.js';
import { deleteVoice } from './voices.js';
import { button, cloneSelector, detailHeader, mountSample, related, renderRow, status, tuning } from './tone-details.js';
import { $, dialog, errorBox, esc, field, icon, message, ok, openSet, opt, popup, studio } from './components.js';
import { state, viewState } from './store.js';
import { endSample } from './player.js';
import { needsTone, sourceKey, uid } from './models.js';
import { bounded, bridge } from './bridge.js';
import { mountAudition } from './audition.js';
import { serviceEntries } from './connections.js';
import { searchOnline, supportsDiscovery } from './online-tones.js';
import { editTone } from './tone-action.js';
import { importRecording, editTranscript, createClone } from './recordings.js';
import {
  buildCatalog, expiredOnlineTone, onlineOriginFor, previewVoice, recordingKey, rememberOnlineOrigin,
  retainSamples, toneKey, toneServices,
} from './tones.js';
import { cloneOptions, filterLabel, matchesRow, openFilters, resetFilters, revealRow, tabState } from './tone-filters.js';
import { controlPlan, refresh } from './plans.js';
import { directories } from './voice-directory.js';
import { bindLibraryRefresh, libraryWritten, unbindLibraryRefresh } from './library-refresh.js';

export { chooseSound } from './voices.js';
export { editVoice, endSample };

const compact = matchMedia('(max-width: 855px)');
const tabs = { tones: tabState('tones'), recordings: tabState('recordings'), voices: tabState('voices') };
let tab = 'tones';
let libraryTab = 'tones';
let services, catalog, matches, selected, audition;
const view = () => tabs[tab];
const mine = () => tab === 'voices';
const clones = () => tab === 'recordings';
let sample;

function releasePlayer(keepRecordingId) {
  audition?.dispose();
  audition = null;
  if (keepRecordingId && keepRecordingId === sample?.id) return;
  sample?.dispose();
  sample = null;
  endSample();
}

export function closeStudio() {
  unbindLibraryRefresh();
  closeOnline();
  releasePlayer();
  $('#toneFilters')?.close();
  viewState.refreshServices = null;
  viewState.desk = null;
  viewState.dockExpanded = false;
  studio.onclick = null;
  studio.replaceChildren();
}

function header() {
  return `<div class="heading" id="studioHead">
    <div class="segments studio-tabs" role="group" aria-label="声音库视图">
      <button type="button" id="toneLibrary" class="${!mine() ? 'on' : ''}" aria-pressed="${!mine()}">${icon('wave')}音色库</button>
      <button type="button" id="myVoices" class="${mine() ? 'on' : ''}" aria-pressed="${mine()}">${icon('bookmark')}我的声音 <small>${state.voices.length}</small></button>
    </div>
    <button type="button" class="btn" id="myServices">${icon('server')}语音服务</button>
  </div>`;
}

function switchTab(next) {
  if (next === tab && !$('#serviceDesk')) return;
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
  studio.innerHTML = `<div class="studio-wrap">
    <div class="gather service-heading" id="studioHead">
      <button type="button" class="btn" id="toneLibrary">${icon('back')}返回声音库</button>
      <button type="button" class="btn primary" id="newService">${icon('plus')}添加服务</button>
    </div><div id="serviceDesk"></div></div>`;
  $('#toneLibrary').onclick = () => switchTab(tab);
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
  if (!row.clip) return { ...row.service?.ref, name: row.name, voice_id: row.id };
  const choice = binding(row);
  return { ...choice?.service.ref, name: row.name, ...choice?.tone };
}

function createVoice(draft, options) {
  if (expiredOnlineTone(draft, catalog, directories))
    return message('该在线音色已失效，请重新选择音色。');
  // A history entry can already have been paged out of the editor's suggestions.
  const origin = onlineOriginFor(draft);
  if (origin && origin === directories.get(sourceKey(draft))?.origin)
    options = { ...options, origins: new Map([[toneKey(sourceKey(draft), draft.voice_id), origin]]) };
  closeOnline();
  const ref = services.find(s => s.key === view().filters.source) || services[0];
  editVoice(null, undefined, {
    name: '', voice_id: '', ...(draft || ref?.ref), id: uid(),
  }, undefined, options);
}

function openEditor(row) {
  if (row.voice) return editVoice(null, row.index);
  createVoice(draftFor(row));
}

// The filtered row may offer a different clone service than the one in the player.
function rowState(row) {
  const options = row.clip && cloneOptions(row, view().filters);
  const choice = row.clip && binding(row, options);
  const current = row === selected && (!row.clip || choice === binding(row));
  return { options, choice, current };
}

function emptyContent() {
  if (view().query || Object.values(view().filters).some(Boolean))
    return '<strong>没有匹配的结果</strong>' + button('reset', 'reset', '清除筛选');
  if (clones()) return '<strong>还没有导入录音</strong>';
  if (mine()) return '<strong>还没有创建声音</strong>' + button('create', 'plus', '创建声音', 'btn tone-action');
  if (!services.length) return '先添加语音服务，就能浏览音色。' + button('services', 'plus', '添加语音服务');
  return '当前服务没有内置音色。可手动添加音色 ID。' + button('manual', 'hash', '手动添加');
}

function renderList() {
  const v = view();
  const previous = selected;
  matches = catalog[tab].filter(row => matchesRow(row, v));
  selected = tab === 'tones' ? catalog.byKey.get(v.selection) : catalog[tab].find(row => row.key === v.selection);
  // An invalidated online selection stays empty until the user chooses a tone.
  if (!selected && previous?.onlineOrigin && previous.key === v.selection) v.selection = null;
  if (!selected && v.selection !== null && matches.length) {
    selected = matches[0];
    v.selection = selected.key;
    if (selected.clip && (v.filters.source || v.filters.status))
      v.cloneService = rowState(selected).choice?.service.key;
  }
  $('#filterTones').innerHTML = filterLabel(v.filters);
  const count = Object.values(v.filters).filter(Boolean).length;
  $('#filterTones').setAttribute('aria-label', count ? '筛选，已选 ' + count + ' 项' : '筛选');
  if (clones()) {
    const service = services.find(s => s.key === v.filters.source);
    const warning = $('#cloneWarning');
    warning.hidden = !service || ['instant', 'cloud'].includes(service.profile.cloning);
    if (!warning.hidden) warning.querySelector('span').textContent = service.name + ' 不支持克隆，可播放原声或';
  }
  $('#toneStats').textContent = matches.length + (mine() ? ' 个声音' : clones() ? ' 个克隆音色' : ' 个音色');
  const list = $('#toneRows');
  const scroll = v.scroll;
  list.innerHTML = matches.length ? matches.map((row, i) => renderRow(row, i, rowState(row))).join('') :
    `<div class="catalog-empty">${icon('search')}${emptyContent()}</div>`;
  list.scrollTop = scroll;
  if (previous !== selected || !selected) renderDetail();
  return matches.length;
}

function renderDetail() {
  releasePlayer(selected?.clip?.id);
  const root = $('#toneDetail');
  root.scrollTop = 0;
  if (!selected) {
    root.onclick = null;
    root.innerHTML = `<div class="tone-paper catalog-empty">${icon('wave')}选择一个${mine() ? '声音' : '音色'}查看详情</div>`;
    return;
  }
  const row = selected;
  // Each take keeps the name and directory it was made with, even if a
  // later search updates the display name of the same tone.
  const draft = () => rememberOnlineOrigin(previewVoice(draftFor(selected)), selected.onlineOrigin);
  const choice = row.clip && binding(row);
  const playable = !row.missing && !needsTone(draft()) && (!row.clip || !!choice?.tone);
  root.innerHTML = `${detailHeader(row, choice, playable)}
    <div class="listen" id="auditionStage" ${playable ? '' : 'hidden'}></div>${related(row)}`;
  if (row.voice) state.test.voice = row.index;
  if (playable) {
    audition = mountAudition($('#auditionStage'), {
      draft, buildVoice: draft,
      subtitle: row.service?.name || choice?.service.name, createFrom: createVoice,
      serviceSelect: row.clip ? cloneSelector(row, choice) : '',
    });
  }
  bindDetail(root, row);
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

function showDetail(row, options) {
  if (viewState.dockExpanded) $('#dockToggle')?.click();
  popup(row.voice ? '声音详情' : '音色详情',
    `<div class="tone-sheet">${detailHeader(row, row.clip && binding(row))}${related(row)}</div>`, '', null, options);
  bindDetail($('.tone-sheet'), row);
}

function returnToPanel(sheet) {
  if (clones() && sample?.id) sheet.dataset.keepRecording = '';
  dialog.close();
}

function updateRecordingSheet(sheet, row, focus) {
  // Reopening the dialog would stop the recording even if only its service changed.
  sheet.innerHTML = detailHeader(row, binding(row)) + related(row);
  bindDetail(sheet, row);
  sheet.querySelector(focus)?.focus({ preventScroll: true });
}

function changeCloneService(row, key) {
  view().cloneService = key;
  if (dialog.open) return updateRecordingSheet(dialog.querySelector('.tone-sheet'), row, '[data-service]');
  renderList();
  renderDetail();
  if (compact.matches && $('#auditionStage').hidden && viewState.dockExpanded) showDetail(row);
  else $('#toneDetail [data-service]')?.focus({ preventScroll: true });
}

function showBindings(root) {
  const links = root.querySelector('.recording-links');
  links.open = true;
  links.querySelector('summary').focus({ preventScroll: true });
  links.scrollIntoView({ block: 'nearest' });
}

// Follow a relation without mutating the plan or changing the selected service.
function followTone(next, target, source) {
  closeOnline();
  tabs[next].reveal = { key: target.key, source, details: compact.matches };
  if (next !== 'voices') libraryTab = next;
  tab = next;
  if (dialog.open) dialog.close(); // The close handler renders the target once.
  else displayVoice();
}

function viewPlan(id) {
  const plan = state.plans.find(p => p.id === Number(id));
  if (!plan) return;
  if (dialog.open) dialog.close();
  window.addEventListener('hashchange', () => {
    if (viewState.page !== 'plans') return;
    if (!openSet.has(plan.id)) controlPlan(plan);
    const node = $('#list [data-id="' + plan.id + '"]');
    node?.querySelector('.fold')?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: 'start' });
  }, { once: true });
  location.hash = '/plans';
}

function bindDetail(root, row) {
  if (row.clip && row.clip.id === sample?.id) {
    root.querySelector('.sample-player').replaceWith(sample.node);
  } else {
    sample?.dispose();
    sample = mountSample(root, row);
  }
  const menu = root.querySelector('.tone-menu');
  if (menu) {
    menu.onfocusout = e => {
      if (!menu.contains(e.relatedTarget)) menu.open = false;
    };
    menu.onkeydown = e => {
      if (e.key !== 'Escape' || !menu.open) return;
      e.preventDefault();
      menu.open = false;
      menu.querySelector('summary').focus();
    };
  }
  const select = root.querySelector('[data-service]');
  if (select) select.onchange = () => changeCloneService(row, select.value);
  root.onclick = event => {
    const btn = event.target.closest('button');
    if (!btn) return;
    if (btn.hasAttribute('data-binding')) return changeCloneService(row, btn.dataset.binding);
    if (btn.hasAttribute('data-plan')) return viewPlan(btn.dataset.plan);
    if (btn.hasAttribute('data-child')) return followTone('voices', row.family[btn.dataset.child]);
    if (btn.hasAttribute('data-tune')) return editVoice(null, Number(btn.dataset.tune));
    if (!btn.dataset.op) return;
    event.stopPropagation();
    switch (btn.dataset.op) {
      case 'edit': return openEditor(row);
      case 'copy': return createVoice({ ...row.voice, name: row.name + ' 副本' }, { copy: true });
      case 'delete': return deleteVoice(row.index, () => dialog.close());
      case 'use': return choosePlan(row);
      case 'bindings': return showBindings(root);
      case 'transcript': return recordingAction(row, false);
      case 'clone': return recordingAction(row, true);
      case 'services': return openServices();
      case 'rename':
      case 'remove':
        startAction();
        return editTone(row.clip || row.preset, btn.dataset.op === 'remove');
      case 'parent': return followTone(row.tone.clip ? 'recordings' : 'tones', row.tone, row.service?.key);
      case 'copyId': return copyId(btn);
    }
  };
}

async function copyId(btn) {
  const span = btn.querySelector('span');
  try {
    await navigator.clipboard.writeText(span.textContent);
    btn.querySelector('svg').outerHTML = icon('check');
    btn.title = '已复制';
  } catch {
    if (!btn.isConnected) return;
    window.getSelection().selectAllChildren(span);
    btn.title = '请手动复制';
    message('已选中音色 ID，请手动复制。');
  }
}

function choosePlan(row) {
  state.test.voice = row.index;
  popup('用于方案', `<div class="plan-picker">
    <div><strong>${esc(row.name)}</strong><small>${esc([row.service.name, tuning(row)].filter(Boolean).join(' · '))}</small></div>
    ${state.plans.map((plan, i) =>
      `<label><input type="radio" name="targetPlan" data-bind="${i}">
        <span class="fill"><strong>${esc(plan.name)}</strong>
          <small>当前声音 · ${esc(state.voices[plan.voice]?.name || '未选声音')}</small></span>
        <small>${status(plan)}</small></label>`).join('')}
    <label><input type="radio" name="targetPlan" data-bind="new">新建语音方案</label>
  </div>`, ok('选择方案'));
  const confirm = dialog.querySelector('.action .primary');
  confirm.disabled = true;
  const picker = dialog.querySelector('.plan-picker');
  picker.onchange = e => {
    const plan = state.plans[e.target.dataset.bind];
    confirm.disabled = false;
    confirm.dataset.a = plan ? 'ok' : 'useVoice';
    confirm.textContent = plan ? (plan.voice === row.index ? '查看方案' : '应用到方案') : '继续新建方案';
    confirm.onclick = plan ? () => {
      if (plan.voice !== row.index) {
        plan.voice = row.index;
        refresh(plan);
        flushChanges();
      }
      viewPlan(plan.id);
    } : null;
  };
  if (!state.plans.length) picker.querySelector('input').click();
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
    ${field('音色 ID', 'manualId')}${field('<span>音色名称 <small>选填</small></span>', 'manualName', '', 80)}
    <small id="manualHint" role="status"></small>${errorBox}`, ok('添加音色'));
  const save = dialog.querySelector('[data-a=ok]');
  const service = $('#manualSource'), id = $('#manualId'), label = $('#manualName');
  id.placeholder = '粘贴服务商提供的音色 ID';
  label.placeholder = '默认使用音色 ID';
  const existing = () => catalog.byKey.get(toneKey(service.value, id.value.trim()))?.preset;
  function update() {
    const match = existing();
    $('#error').textContent = '';
    $('#manualHint').textContent = match ? '该 ID 已属于「' + match.name + '」，可直接基于它创建声音。' :
      '添加后可基于同一音色创建多个声音。';
    save.textContent = match ? '查看已有音色' : '添加音色';
    label.disabled = !!match;
    save.disabled = !id.value.trim();
  }
  id.oninput = service.onchange = update;
  update();
  id.focus();
  save.onclick = async () => {
    const source = service.value;
    const voice = id.value.trim();
    if (existing()) return followTone('tones', catalog.byKey.get(toneKey(source, voice)));
    const name = label.value.trim() || Array.from(voice).slice(0, 80).join('');
    save.disabled = service.disabled = id.disabled = label.disabled = true;
    try {
      const data = await bounded(bridge.apiPost('library', { action: 'preset', source, voice, name }));
      if (!data?.items) throw Error();
      libraryWritten(data.items);
      if (!save.isConnected || !dialog.open) return displayVoice();
      tab = libraryTab = 'tones';
      tabs.tones.reveal = { key: toneKey(source, voice) };
      dialog.close();
    } catch {
      if (save.isConnected) {
        $('#error').textContent = '保存失败，请核对音色库后重试。';
        save.disabled = service.disabled = id.disabled = label.disabled = false;
      }
    }
  };
}

function startAction() {
  closeOnline();
  releasePlayer();
  if (dialog.open) dialog.close();
}

function chooseTone(key, id, online) {
  // A selected sample may be outside the latest page of online results.
  if (online?.voice === id) {
    const entry = directories.get(key);
    const items = entry?.items || [];
    if (!items.some(item => item.voice === id))
      directories.set(key, { ...entry, items: [...items, online] });
  }
  tab = libraryTab = 'tones';
  tabs.tones.reveal = { key: toneKey(key, id) };
}

function uploadRecording(file) {
  startAction();
  const service = services.find(s => s.key === view().filters.source) ||
    services.find(s => s.profile.cloning === 'instant') || services.find(s => s.profile.cloning === 'cloud');
  importRecording({
    services, source: service?.key, file,
    uploaded(source, id) {
      tabs.recordings.reveal = { key: recordingKey(id), source };
    },
  });
}

function recordingAction(row, cloud) {
  const service = binding(row)?.service;
  const source = service?.key;
  // Mobile list actions also need a visible player to return to.
  if (compact.matches && !dialog.open) showDetail(row);
  const box = cloud ? createClone({ row, source, service, choose: chooseTone }) : editTranscript({ row, source });
  if (!box) return;
  // Move the existing controls, keeping the original audio, seek position and
  // pending read. Dispose only the separate synthesized audition.
  releasePlayer(row.clip.id);
  box.querySelector('.dialog-title').after(sample.node);
  const sheet = dialog.querySelector('.tone-sheet');
  box.addEventListener('close', () => {
    // The viewport may have crossed the dock breakpoint while editing.
    if (!sheet) {
      if (compact.matches && clones() && selected?.key === row.key) showDetail(selected, { keepRecording: true });
      return;
    }
    if (!compact.matches) return returnToPanel(sheet);
    // The mobile detail sheet stays under the editor. Rebind it to the saved
    // transcript, or leave the sheet when a new cloud tone is selected.
    const updated = clones() && buildCatalog(services, directories).byKey.get(row.key);
    if (!updated) return dialog.close();
    updateRecordingSheet(sheet, updated, cloud ? '[data-op=clone]' : '[data-op=transcript]');
  }, { once: true });
}

function closeOnline() {
  const box = $('#toneAction.online-search');
  if (!box) return;
  viewState.checkLibraryConnection = null;
  box.close();
  box.remove();
}

// The header owns the supplier sample. The synthesized audition beside it
// keeps its transport, pending request and script while the directory changes.
function refreshToneHeader() {
  const root = $('#toneDetail');
  root.querySelector('.tone-info').outerHTML = detailHeader(selected);
  bindDetail(root, selected);
}

// Rebuild list data without replacing the transport or a focused script.
function refreshLibrary({ preservePlayback, connectionChanged = false }) {
  const next = buildCatalog(services, directories);
  const row = selected && next.byKey.get(selected.key);
  // The key includes the service and tone ID. A new sample URL or label
  // changes the inspector, but neither is an input to synthesis.
  const sameTone = row && tab === 'tones' && row.onlineOrigin === selected.onlineOrigin &&
    row.preset?.id === selected.preset?.id;
  const sameRecording = row?.clip && row.name === selected.name && row.clip.transcript === selected.clip.transcript;
  // A changed transcript also changes the next synthesis. Never attach new
  // metadata to controls that are still bound to the previous recording.
  if (preservePlayback && selected && !sameTone && !sameRecording) {
    message(row ? '当前音色有变化，请在播放结束后更新。' : '当前音色已被移除，请切换音色后再更新列表。');
    return false;
  }
  catalog = next;
  if (connectionChanged && selected && !row) view().selection = null;
  const previous = selected;
  if (sameTone || sameRecording) selected = row;
  if (sameTone && (row.preview !== previous.preview || row.name !== previous.name ||
      row.kind !== previous.kind || row.info !== previous.info || row.duplicate !== previous.duplicate)) {
    if (sample && !connectionChanged) sample.whenIdle(refreshToneHeader);
    else refreshToneHeader();
    if (row.name !== previous.name) audition?.render();
  }
  renderList();
}

function browseOnline(available) {
  const source = $('#onlineSource').value;
  const picker = $('.tone-picker');
  const providers = JSON.stringify(state.providers);
  const box = searchOnline({
    services: available, source, keyword: view().query.trim(), choose: chooseTone,
    // Reconcile immediately: the non-modal inspector can still synthesize,
    // regenerate or open a voice editor before the search panel is closed.
    onInvalidate() {
      refreshLibrary({ connectionChanged: true });
    },
    results(key, items, hostRevision) {
      const previous = directories.get(key);
      const current = previous && [...previous.items, previous.current].find(
        item => item && toneKey(key, item.voice) === tabs.tones.selection
      );
      const samples = retainSamples(key, previous, items);
      // Paging or searching again on this connection keeps previous takes reusable.
      const origin = previous?.origin ?? { hostRevision };
      directories.set(key, { items: items.slice(), current, samples, origin });
    },
  });
  box.addEventListener('close', () => {
    if (!picker.isConnected || tab !== 'tones' || dialog.open || $('#toneAction')) return;
    if (view().reveal || JSON.stringify(state.providers) !== providers) return displayVoice();
    refreshLibrary({ preservePlayback: false });
    $('#findTone').focus({ preventScroll: true });
  }, { once: true });
}

export function displayVoice() {
  if (viewState.page !== 'studio' || $('#serviceDesk') || dialog.open || $('#toneAction')) return;
  releasePlayer(clones() && selected?.clip?.id);
  services = toneServices(serviceEntries());
  catalog = buildCatalog(services, directories);
  const v = view();
  if (v.filters.source && !services.some(s => s.key === v.filters.source)) v.filters.source = '';
  const target = v.reveal;
  v.reveal = null;
  const reveal = target && catalog[tab].find(row => row.key === target.key);
  if (reveal) revealRow(tab, v, reveal, target.source);
  if (mine() && !v.selection) v.selection = state.voices[state.test.voice]?.id;
  const searchLabel = mine() ? '搜索声音、音色或方案' : clones() ? '搜索克隆音色、关联 ID' : '搜索音色、语言或 ID';
  const online = tab === 'tones' ? services.filter(s => supportsDiscovery(s.protocol)) : [];
  const suggestion = online.length ? `<div class="online-suggestion">
    <button type="button" data-op="online">${icon('globe')}<span class="cut"></span>${icon('right')}</button>
    <span class="select-wrap"><select id="onlineSource" aria-label="在线搜索服务">
      ${online.map(s => opt(s.key, s.name, s.key === v.filters.source)).join('')}
    </select>${icon('down')}</span></div>` : '';
  const upload = `<button type="button" class="recording-upload" data-op="upload">
    <span>${icon('upload')}</span><span><strong>导入录音</strong><small>MP3 / WAV · 最大 4 MiB</small></span>
    <span>${icon('plus')}添加音色</span></button>
    <div class="tone-warning" id="cloneWarning" hidden><span></span>
      <button type="button" class="link" data-op="allServices">切换到全部服务</button></div>`;
  studio.innerHTML = `${header()}<div class="catalog">
    <section class="tone-picker tone-paper" aria-label="${mine() ? '我的声音' : '音色库'}">
      <div class="tone-tabs" role="group" aria-label="${mine() ? '已保存的声音' : '获取音色'}">
        ${mine() ? '<strong>已保存的声音</strong>' + button('create', 'plus', '创建声音', 'btn tone-action') :
          `<button type="button" data-op="tones" aria-pressed="${!clones()}">${icon('compass')}探索音色</button>
           <button type="button" data-op="recordings" aria-pressed="${clones()}">${icon('mic')}克隆音色</button>
           ${button('manual', 'hash', '手动添加')}`}
      </div>
      <div class="tone-search">
        <div class="tone-query">
          ${icon('search')}<input type="search" id="findTone" autocomplete="off" value="${esc(v.query)}"
            aria-label="${searchLabel}" placeholder="${searchLabel}">
          <small id="toneStats" aria-live="polite"></small>
        </div>
        <button type="button" id="filterTones" class="btn" aria-haspopup="dialog" aria-expanded="false" data-op="filter"></button>
      </div>
      ${suggestion}
      <button type="button" id="libraryUpdate" class="link" hidden></button>
      ${clones() ? upload : ''}
      <div id="toneRows" role="group" tabindex="0" aria-label="${mine() ? '已保存的声音' : clones() ? '录音' : '音色'}"></div>
    </section>
    <aside id="toneDetail" aria-label="详情与试听"></aside>
  </div>`;
  bindTabs();
  $('#myServices').onclick = showServices;
  const list = $('#toneRows');
  list.onscroll = () => { if (list.isConnected) v.scroll = list.scrollTop; };
  list.onkeydown = event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        !matches.length || !event.target.matches('#toneRows, .tone-pick')) return;
    const index = matches.indexOf(selected);
    let next;
    switch (event.key) {
      case 'ArrowDown': next = Math.min(matches.length - 1, index + 1); break;
      case 'ArrowUp': next = Math.max(0, index - 1); break;
      case 'Home': next = 0; break;
      case 'End': next = matches.length - 1; break;
      default: return;
    }
    event.preventDefault();
    selectRow(matches[next]);
    const target = list.children[next];
    target.querySelector('.tone-pick').focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
  };
  const dropZone = $('.recording-upload');
  if (dropZone) {
    dropZone.ondragover = e => {
      e.preventDefault();
      dropZone.classList.add('over');
    };
    dropZone.ondragleave = () => dropZone.classList.remove('over');
    dropZone.ondrop = e => {
      e.preventDefault();
      dropZone.classList.remove('over');
      const file = e.dataTransfer.files[0];
      if (file) uploadRecording(file);
    };
  }
  const find = $('#findTone'), picker = $('.tone-picker');
  const hint = $('.online-suggestion button span');
  function updateHint() {
    if (!hint) return;
    const term = find.value.trim();
    hint.textContent = term ? '在线搜「' + term + '」' : '浏览在线音色';
  }
  updateHint();
  if (hint) {
    find.onfocus = () => picker.classList.add('searching');
    picker.onfocusout = event => {
      if (!picker.contains(event.relatedTarget)) picker.classList.remove('searching');
    };
  }
  find.oninput = e => {
    v.query = e.target.value;
    v.scroll = 0;
    updateHint();
    renderList();
  };
  studio.onclick = e => {
    const btn = e.target.closest('[data-op]');
    if (!btn || btn.closest('#toneAction')) return;
    const idx = btn.closest('[data-index]')?.dataset.index;
    if (idx !== undefined) selectRow(matches[idx]);
    switch (btn.dataset.op) {
      case 'tones':
      case 'recordings': return switchTab(btn.dataset.op);
      case 'create': return createVoice();
      case 'edit': return openEditor(selected);
      case 'details': return showDetail(selected);
      case 'bindings':
        if (compact.matches) showDetail(selected);
        return showBindings(compact.matches ? dialog : $('#toneDetail'));
      case 'clone': return recordingAction(selected, true);
      case 'transcript': return recordingAction(selected, false);
      case 'upload': return uploadRecording();
      case 'online': return browseOnline(online);
      case 'manual': return manualTone();
      case 'services': return showServices();
      case 'filter': return openFilters(tab, v, services, btn, changed => {
        if (!changed) return matches.length;
        if (online.some(s => s.key === v.filters.source)) $('#onlineSource').value = v.filters.source;
        return renderList();
      }, catalog[tab]);
      case 'allServices':
        resetFilters(tab, v, 'source');
        return renderList();
      case 'reset':
        resetFilters(tab, v);
        find.value = v.query = '';
        updateHint();
        return renderList();
    }
  };
  renderList();
  if (reveal) {
    const active = list.querySelector('[aria-current="true"]');
    if (active) list.scrollTop = active.offsetTop - (list.clientHeight - active.offsetHeight) / 2;
    if (target.details && compact.matches) showDetail(reveal);
  }
  viewState.refreshServices = displayVoice;
  bindLibraryRefresh({ refresh: refreshLibrary });
}

compact.addEventListener('change', () => {
  const sheet = dialog.querySelector('.tone-sheet');
  if (!compact.matches && dialog.open && sheet && !$('#toneAction')) returnToPanel(sheet);
  if (viewState.dockExpanded) $('#dockToggle')?.click();
});

document.addEventListener('pointerdown', e => {
  if (compact.matches && viewState.dockExpanded && !document.querySelector('dialog:modal') &&
      !e.target.closest('#auditionStage, .tone-row')) $('#dockToggle')?.click();
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && compact.matches && viewState.dockExpanded &&
    !document.querySelector('dialog:modal') && !e.isComposing) $('#dockToggle')?.click();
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
  leave.onclose = async () => {
    const choice = leave.returnValue;
    leave.returnValue = '';
    if (choice === 'save') {
      if (await editor.commit() === false) return;
    } else if (choice !== 'discard') return;
    viewState.desk = null;
    next();
  };
}
