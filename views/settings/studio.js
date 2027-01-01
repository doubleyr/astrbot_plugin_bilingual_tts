import { mountServices } from './services.js';
import { flushChanges, showConflict } from './sync.js';
import { editVoice } from './editor.js';
import { deleteVoice } from './voices.js';
import { button, cloneSelector, detailHeader, mountSample, related, renderRow, status, tuning } from './tone-details.js';
import { $, dialog, errorBox, esc, field, icon, message, ok, openSet, opt, popup, studio } from './components.js';
import { isStudio, pages, state, syncState, viewState } from './store.js';
import { endSample, playbackActive } from './player.js';
import { needsTone, sourceKey, uid } from './models.js';
import { bounded, bridge } from './bridge.js';
import { mountAudition } from './audition.js';
import { auditionTuning, mountTuning, setLibraryTuning } from './tuning.js';
import { serviceEntries } from './connections.js';
import { onlineControls, openDirectory, pageLength, sharedVoice, supportsDiscovery } from './online-tones.js';
import { editTone, toneAction } from './tone-action.js';
import { importRecording, editTranscript, createClone } from './recordings.js';
import {
  buildCatalog, expiredOnlineTone, localSource, onlineOriginFor, previewVoice, recordingKey, rememberOnlineOrigin, restoredOptions,
  toneKey, toneServices,
} from './tones.js';
import { cloneOptions, filterLabel, matchesRow, openFilters, resetFilters, revealRow, tabState } from './tone-filters.js';
import { controlPlan, refresh } from './plans.js';
import { directories, discardOnlineDirectory } from './voice-directory.js';
import { bindLibraryRefresh, favoriteRequest, libraryWritten, unbindLibraryRefresh } from './library-refresh.js';

export { chooseSound } from './voices.js';
export { editVoice, endSample };

const compact = matchMedia('(max-width: 855px)');
const categories = {
  favorites: ['star', '收藏'], custom: ['mic', '自定义'], featured: ['spark', '精选'], online: ['globe', '在线搜索'],
};
const tabs = Object.fromEntries([...Object.keys(categories), 'voices'].map(name => [name, tabState(name)]));
let online, searchTimer;
let libraryTab = 'favorites';
let tab = 'voices';
let services, catalog, matches, selected, audition;
const view = () => tabs[tab];
const mine = () => tab === 'voices';
let sample;

function releasePlayer(keepRecordingId) {
  audition?.dispose();
  audition = null;
  if (keepRecordingId && keepRecordingId === sample?.id) return;
  sample?.dispose();
  sample = null;
  endSample();
}

function pauseSearch() {
  clearTimeout(searchTimer);
  online?.pause();
}

export function closeStudio() {
  pauseSearch();
  setLibraryTuning();
  unbindLibraryRefresh();
  viewState.checkLibraryConnection = null;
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
    <div class="gather"><h2>${pages[viewState.page]}</h2>${mine() ? `<span class="count">${state.voices.length}</span>` : ''}</div>
    <div class="gather">
      <button type="button" class="link" id="myServices">${icon('server')}语音服务</button>
      ${mine() ? button('create', 'plus', '添加声音', 'btn primary') : ''}
    </div>
  </div>`;
}

function setCategory(next) {
  if (tab === 'online' && next !== tab) pauseSearch();
  tab = libraryTab = next;
}

export function openStudio() {
  tab = viewState.page === 'studio' ? 'voices' : tabs[libraryTab].reveal ? libraryTab : 'favorites';
  displayVoice();
}

function switchTab(next) {
  if (next === tab) return;
  // Changing a category is also a list operation. A running audition
  // keeps its target, even when the new list doesn't contain that row.
  const keep = playbackActive() || $('#scriptPlay[aria-busy=true], .sample-player button:disabled');
  const old = view();
  setCategory(next);
  if (keep && selected) {
    view().selection = selected.key;
    if (selected.clip) view().cloneService = old.cloneService;
  } else if (next !== 'online' && view().selection && !catalog[next].some(r => r.key === view().selection)) {
    view().selection = '';
  }
  displayPicker();
}

function showServices() {
  closeStudio();
  studio.innerHTML = `<div class="studio-wrap">
    <div class="gather service-heading" id="studioHead">
      <button type="button" class="btn" id="returnStudio">${icon('back')}返回${pages[viewState.page]}</button>
      <button type="button" class="btn primary" id="newService">${icon('plus')}添加服务</button>
    </div><div id="serviceDesk"></div></div>`;
  $('#returnStudio').onclick = () => {
    closeStudio();
    openStudio();
  };
  viewState.refreshServices = mountServices;
  mountServices();
  $('#newService').focus({ preventScroll: true });
}

export function selectSavedVoice(id) {
  tabs.voices.reveal = { key: id };
  if (viewState.page === 'library') location.hash = '/studio';
}

function binding(row, options = row.bindings) {
  return options.find(b => b.service.key === view().cloneService) ||
    options.find(b => b.kind === 'instant') ||
    options.find(b => b.kind !== 'unsupported') || options[0];
}

function draftFor(row, changes) {
  if (row.voice) return { ...row.voice, ...changes };
  const choice = row.clip && binding(row);
  const service = row.service || choice?.service;
  const tone = row.historyTone || (row.clip ? choice?.tone : { voice_id: row.id });
  return { ...service?.ref, name: row.name, ...tone, ...changes, ...auditionTuning(service?.profile) };
}

function createVoice(draft, options) {
  if (expiredOnlineTone(draft, catalog, directories))
    return message('该在线音色已失效，请重新选择音色。');
  // A history entry can already have been paged out of the editor's suggestions.
  const origin = onlineOriginFor(draft);
  if (origin && origin === directories.get(sourceKey(draft))?.origin)
    options = { ...options, origins: new Map([[toneKey(sourceKey(draft), draft.voice_id), origin]]) };
  const ref = services.find(s => s.key === view().filters.source) || (services.length === 1 && services[0]);
  editVoice(null, undefined, {
    name: '', voice_id: '', ...(draft || ref?.ref), id: uid(),
  }, undefined, options);
}

function openEditor(row) {
  if (row.voice) return editVoice(null, row.index);
  if (!validTuning()) return;
  createVoice(rememberOnlineOrigin(draftFor(row, audition?.options), row.onlineOrigin));
}

// The filtered row may offer a different clone service than the one in the player.
function rowState(row) {
  const options = row.clip && cloneOptions(row, view().filters);
  const choice = row.clip && binding(row, options);
  const current = row === selected && (!row.clip || choice === binding(row));
  return { options, choice, current };
}

function emptyContent() {
  if (tab === 'online') {
    if (!services.some(s => s.discoverable)) return '<strong>当前没有可联网搜索的服务</strong>' + button('services', 'plus', '添加语音服务');
    if (online.loading) return '<strong>正在查询音色…</strong>';
    if (online.stale) return '<strong>服务连接已变更</strong>' + button('search', 'search', '重新搜索');
    if (online.interrupted || online.errors.length) return '<strong>查询未完成</strong>' + button('search', 'search', '重新搜索');
    if (online.hasMore) return '<strong>这批音色没有匹配项</strong><small>可继续加载或调整筛选条件</small>';
    return '<strong>没有匹配的在线音色</strong>' + button('reset', 'reset', '清除筛选');
  }
  if (view().query || Object.values(view().filters).some(Boolean))
    return '<strong>没有匹配的结果</strong>' + button('reset', 'reset', '清除筛选');
  if (tab === 'favorites') return '<strong>还没有收藏音色</strong><small>点音色旁的星标，就能在这里找到它</small>' +
    (catalog.featured.length ? button('explore', 'spark', '浏览精选音色', 'btn soft') :
      services.some(s => s.discoverable) ? button('explore', 'globe', '在线搜索音色', 'btn soft') : button('services', 'plus', '添加语音服务'));
  if (tab === 'custom') return '<strong>还没有自定义音色</strong><small>手动添加音色 ID 或导入录音</small>';
  if (tab === 'featured' && services.length) return '<strong>当前服务暂无精选音色</strong>';
  if (mine()) return '<strong>还没有添加声音</strong><a class="link" href="#/library">去音色库找音色' + icon('right') + '</a>';
  if (!services.length) return '先添加语音服务，就能浏览音色。' + button('services', 'plus', '添加语音服务');
  return '当前服务没有内置音色。' + button('custom', 'plus', '添加自定义音色');
}

function renderList(restore) {
  const v = view();
  const previous = selected;
  if (tab === 'online') {
    const rows = online.rows;
    v.page = Math.min(v.page, Math.max(0, Math.ceil(rows.length / pageLength) - 1));
    matches = rows.slice(v.page * pageLength, (v.page + 1) * pageLength)
      .map(key => catalog.byKey.get(key)).filter(Boolean);
    renderPager(rows.length);
  } else matches = catalog[tab].filter(row => matchesRow(row, v));
  selected = restore?.row || (mine() ? catalog.voices.find(row => row.key === v.selection) : catalog.byKey.get(v.selection));
  // A historical tone can be outside the current directory or no longer
  // have a saved voice. Keep it in the player only while its source is valid.
  if (!selected && previous?.historyTone && previous.key === v.selection && services.includes(previous.service) &&
      (!previous.onlineOrigin || previous.onlineOrigin === directories.get(previous.service.key)?.origin))
    selected = previous;
  // An invalidated online selection stays empty until the user chooses a tone.
  if (previous?.onlineOrigin && previous.key === v.selection &&
      previous.onlineOrigin !== selected?.onlineOrigin && !localSource(selected)) {
    selected = undefined;
    v.selection = null;
  }
  if (!selected && v.selection !== null && matches.length) {
    selected = matches[0];
    v.selection = selected.key;
    if (selected.clip && (v.filters.source || v.filters.status))
      v.cloneService = rowState(selected).choice?.service.key;
  }
  $('#filterTones').innerHTML = filterLabel(v.filters);
  const count = Object.values(v.filters).filter(Boolean).length;
  $('#filterTones').setAttribute('aria-label', count ? '筛选，已选 ' + count + ' 项' : '筛选');
  if (tab === 'custom') {
    const service = services.find(s => s.key === v.filters.source);
    const warning = $('#cloneWarning');
    warning.hidden = !service || ['instant', 'cloud'].includes(service.profile.cloning);
    if (!warning.hidden) warning.querySelector('span').textContent = service.name + ' 不支持克隆，可播放原声或';
  }
  $('#toneStats').textContent = tab === 'online' ? '' : matches.length + (mine() ? ' 个声音' : ' 个音色');
  const list = $('#toneRows');
  const scroll = v.scroll;
  list.innerHTML = matches.length ? matches.map((row, i) => renderRow(row, i, rowState(row))).join('') :
    `<div class="catalog-empty">${icon(tab === 'favorites' && !count && !v.query ? 'star' : 'search')}${emptyContent()}</div>`;
  list.scrollTop = scroll;
  if (restore || previous !== selected || !$('#toneDetail').firstElementChild) renderDetail(restore?.voice);
  else sample?.syncButtons();
  return matches.length;
}

function validTuning() {
  const invalid = $('#auditionStage .audition-tuning input:invalid');
  if (!invalid) return true;
  if (compact.matches && !viewState.dockExpanded) $('#dockToggle').click();
  invalid.reportValidity();
  return false;
}

// The name or tone alone is not enough to identify a saved voice. The
// original ID may also have been reassigned to a different service or tone.
function restoreTake(take) {
  const { voice } = take;
  const source = sourceKey(voice);
  const service = services.find(s => s.key === source);
  if (expiredOnlineTone(voice, catalog, directories))
    return message('该在线音色已失效，请重新选择音色。');
  if (!service || needsTone(voice))
    return message('原服务、音色或录音不可用，仍可回放或下载。');

  const key = voice.sample_id ? recordingKey(voice.sample_id) : toneKey(source, voice.voice_id);
  const saved = mine() && catalog.voices.find(r => r.key === voice.id && !r.missing &&
    r.service.key === source && (r.voice.voice_id || '') === (voice.voice_id || '') &&
    (r.voice.sample_id || '') === (voice.sample_id || '') && !!r.voice.use_default_tone === !!voice.use_default_tone);
  const origin = onlineOriginFor(voice);
  const current = catalog.byKey.get(key);
  if (!mine() && origin && origin === directories.get(source)?.origin && !localSource(current) && !current?.onlineOrigin) {
    // A new search may have paged out a private tone. Restore only that
    // selection with its original guard, never insert it into search results.
    directories.get(source).current = { voice: voice.voice_id, name: voice.name };
    catalog = buildCatalog(services, directories);
  }
  const tone = !mine() && catalog.byKey.get(key);
  const row = saved || tone || {
    key, service, name: voice.name, id: voice.voice_id, kind: '试听历史', family: [], languages: [],
    onlineOrigin: !localSource(current) ? origin : undefined,
    historyTone: { voice_id: voice.voice_id, sample_id: voice.sample_id, use_default_tone: voice.use_default_tone },
  };
  // A history selection is explicit. Reveal the original item without
  // starting a search, writing a preset or changing unrelated filters.
  const historyScroll = $('#takes').scrollTop;
  const originalTab = tab;
  if (tone && !catalog[tab]?.includes(tone) && !(tab === 'online' && online.rows.includes(key))) {
    const local = ['favorites', 'custom', 'featured'].find(t => catalog[t].includes(tone));
    if (local) setCategory(local);
  }
  const v = view();
  v.selection = row.key;
  if (row.clip) v.cloneService = source;
  if (tab === 'online') {
    const index = online.rows.indexOf(key);
    if (index >= 0) v.page = Math.floor(index / pageLength);
  } else if (catalog[tab].includes(row)) {
    revealRow(tab, v, row, source);
    $('#findTone').value = v.query;
  }
  Object.assign(state.test, { text: take.script ?? take.text, language: take.language, languageChosen: true });
  if (!saved) setLibraryTuning(service.profile, voice);
  if (compact.matches) viewState.dockExpanded = true;
  if (tab !== originalTab) displayPicker({ row, voice });
  else renderList({ row, voice });
  centerSelection();
  audition?.revealTake(take, historyScroll);
}

function centerSelection() {
  audition?.measureDock();
  const list = $('#toneRows');
  const active = list.querySelector('[aria-current=true]');
  if (active) list.scrollTop = active.offsetTop - (list.clientHeight - active.offsetHeight) / 2;
}

function renderDetail(restored) {
  releasePlayer(selected?.clip?.id);
  const root = $('#toneDetail');
  root.scrollTop = 0;
  function historyPlayer() {
    if (!state.test.takes?.length) return;
    let stage = $('#auditionStage');
    if (!stage) {
      stage = document.createElement('div');
      stage.id = 'auditionStage';
      stage.className = 'listen';
      root.append(stage);
    }
    stage.hidden = false;
    audition = mountAudition(stage, { restoreTake });
  }
  if (!selected) {
    root.onclick = null;
    root.innerHTML = `<div class="tone-paper catalog-empty">${icon('wave')}选择一个${mine() ? '声音' : '音色'}查看详情</div>`;
    return historyPlayer();
  }
  const row = selected;
  // Each take keeps the name and directory it was made with, even if a
  // later search updates the display name of the same tone.
  const changes = restored ? restoredOptions(row.voice, restored) : {};
  if (restored && row.voice) Object.assign(changes, auditionTuning(row.service.profile, changes));
  const draft = () => rememberOnlineOrigin(previewVoice(draftFor(selected, changes)), selected.onlineOrigin);
  const choice = row.clip && binding(row);
  const playable = !row.missing && !needsTone(draft()) && (!row.clip || !!choice?.tone);
  root.innerHTML = `<div class="tone-preview">${detailHeader(row, choice, playable)}
    <div class="listen" id="auditionStage" ${playable ? '' : 'hidden'}></div></div>${related(row)}`;
  if (row.voice) state.test.voice = row.index;
  if (playable) {
    audition = mountAudition($('#auditionStage'), {
      draft, buildVoice: () => validTuning() && draft(),
      subtitle: row.service?.name || choice?.service.name, restoreTake,
      serviceSelect: row.clip ? cloneSelector(row, choice) : '',
    });
    audition.options = changes;
    const body = $('#auditionStage .listen-body');
    mountTuning(body, (row.service || choice.service).profile, audition.refreshDraft, row.voice && {
      row, changes,
      save() {
        const voice = rememberOnlineOrigin(draftFor(row, changes), onlineOriginFor(row.voice));
        row.voice = state.voices[row.index] = voice;
        row.users.forEach(refresh);
        syncState.pendingVoiceSave = voice;
        flushChanges();
        renderList();
        refreshToneHeader();
      },
    });
    if (!row.voice) $('#auditionStage #dockToggle').insertAdjacentHTML('beforebegin',
      button('edit', 'plus', '添加<span>到我的声音</span>', 'btn soft dock-edit'));
  } else historyPlayer();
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
    node.querySelector('.tone-pick').setAttribute('aria-pressed', String(chosen));
  }
  renderDetail();
}

function showDetail(row, options) {
  if (viewState.dockExpanded) $('#dockToggle')?.click();
  popup(row.voice ? '声音详情' : '音色详情',
    `<div class="tone-sheet"${row.voice ? ' data-keep-player' : ''}>${detailHeader(row, row.clip && binding(row))}${related(row)}</div>`, '', null, options);
  bindDetail($('.tone-sheet'), row);
}

function returnToPanel(sheet) {
  if (sample?.id) sheet.dataset.keepRecording = '';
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
  tabs[next].reveal = { key: target.key, source, details: compact.matches };
  const page = next === 'voices' ? 'studio' : 'library';
  if (next !== 'voices') setCategory(next);
  const wasOpen = dialog.open;
  if (wasOpen) dialog.close();
  if (page !== viewState.page) location.hash = '/' + page;
  else if (!wasOpen) displayVoice();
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
      case 'parent': {
        const target = row.tone;
        const next = target.favorite ? 'favorites' : catalog.featured.includes(target) ? 'featured' : 'custom';
        return followTone(next, target, row.service?.key);
      }
      case 'join': return joinAccount(row);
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

async function toggleFavorite(row, button) {
  const favorite = !row.favorite;
  const source = row.service?.key || row.source;
  if (favorite && row.onlineOrigin && directories.get(source)?.origin !== row.onlineOrigin)
    return message('在线音色已失效，请重新搜索。');
  const item = row.clip || { source, voice: row.id, name: row.name };
  const body = favoriteRequest(item, favorite, row.onlineOrigin);
  button.disabled = true;
  const before = state.library;
  try {
    const result = await bounded(bridge.apiPost('library', body));
    if (result?.conflict || result?.target_changed) {
      if (row.onlineOrigin) discardOnlineDirectory(row.service.ref, row.onlineOrigin);
      if (result.conflict) showConflict();
      return message('语音服务已变更，请重新搜索音色。');
    }
    if (!result?.items || result.error) throw Error(result?.error || '未收到收藏结果');
    // A second star or a recording write may already have updated the index.
    // In that case, merge only this marker, never restore older entries.
    if (state.library === before) libraryWritten(result.items);
    else {
      const match = item => row.clip ? item.id === row.clip.id : item.source === source && item.voice === row.id;
      const items = state.library.filter(item => item.id || !match(item));
      const local = items.find(match);
      if (local) local.favorite = favorite;
      else if (favorite && !row.clip) {
        const star = result.items.find(match);
        if (star && !star.id) items.push(star);
      }
      libraryWritten(items);
    }
    if (viewState.page === 'library' && $('#toneRows')) refreshLibrary({ preservePlayback: false });
  } catch (err) {
    message(err.message || '收藏更新失败，请重试。');
  } finally {
    button.disabled = false;
  }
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
    if (existing()) return followTone('custom', catalog.byKey.get(toneKey(source, voice)));
    const name = label.value.trim() || Array.from(voice).slice(0, 80).join('');
    save.disabled = service.disabled = id.disabled = label.disabled = true;
    try {
      const data = await bounded(bridge.apiPost('library', { action: 'preset', source, voice, name }));
      if (!data?.items) throw Error();
      libraryWritten(data.items);
      if (!save.isConnected || !dialog.open) return displayVoice();
      tabs.custom.reveal = { key: toneKey(source, voice) };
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
  releasePlayer();
  if (dialog.open) dialog.close();
}

function chooseTone(key, id) {
  setCategory('custom');
  tabs.custom.reveal = { key: toneKey(key, id) };
}

function uploadRecording(file) {
  startAction();
  const service = services.find(s => s.key === view().filters.source) ||
    services.find(s => s.profile.cloning === 'instant') || services.find(s => s.profile.cloning === 'cloud');
  importRecording({
    services, source: service?.key, file,
    uploaded(source, id) {
      tabs.custom.reveal = { key: recordingKey(id), source };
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
      if (compact.matches && selected?.clip && selected.key === row.key) showDetail(selected, { keepRecording: true });
      return;
    }
    if (!compact.matches) return returnToPanel(sheet);
    // The mobile detail sheet stays under the editor. Rebind it to the saved
    // transcript, or leave the sheet when a new cloud tone is selected.
    const updated = !tabs.custom.reveal && buildCatalog(services, directories).byKey.get(row.key);
    if (!updated) return dialog.close();
    updateRecordingSheet(sheet, updated, cloud ? '[data-op=clone]' : '[data-op=transcript]');
  }, { once: true });
}

// Joining a provider account is always explicit and independent of stars.
function joinAccount(row) {
  const item = sharedVoice(row);
  const { key, ref } = row.service;
  const origin = directories.get(key)?.origin;
  if (!item || !origin) return message('该在线音色已失效，请重新搜索。');
  const invalidate = () => discardOnlineDirectory(ref, origin);
  const { box, submit, request, msg } = toneAction({
    title: '加入 ElevenLabs 账号', confirm: '加入账号', conflict: invalidate,
    content: `<p>将「${esc(row.name)}」加入当前服务的账号，并在插件内保存返回的音色 ID。</p>`,
  });
  submit.onclick = () => {
    if (directories.get(key)?.origin !== origin) return box.close();
    const body = { action: 'add_shared', source: key, voice: item.voice, name: item.name, public_owner_id: item.public_owner_id };
    if (key.startsWith('p:')) body.host_revision = origin.hostRevision;
    request(body, result => {
      if (!result.voice) throw Error('未返回音色 ID');
      submit.disabled = true;
      if (result.target_changed || directories.get(key)?.origin !== origin) {
        invalidate();
        msg.textContent = '连接已变更，请核对原服务返回的音色 ID。';
      } else {
        (origin.joined ??= new Set()).add(JSON.stringify([item.public_owner_id, item.voice]));
        if (!result.unsaved) {
          chooseTone(key, result.voice);
          if (dialog.open) dialog.close();
          return box.close();
        }
        msg.textContent = '已加入 ElevenLabs 账号，本地保存失败。';
      }
      const copy = document.createElement('input');
      copy.readOnly = true;
      copy.value = result.voice;
      copy.onclick = () => copy.select();
      msg.append(copy);
    });
  };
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
  const sameTone = row && !row.clip && row.onlineOrigin === selected.onlineOrigin &&
    row.preset?.id === selected.preset?.id;
  const sameRecording = row?.clip && row.name === selected.name && row.clip.transcript === selected.clip.transcript;
  // A changed transcript also changes the next synthesis. Never attach new
  // metadata to controls that are still bound to the previous recording.
  if (preservePlayback && selected && !sameTone && !sameRecording) {
    message(row ? '当前音色有变化，请在播放结束后更新。' : '当前音色已被移除，请切换音色后再更新列表。');
    return false;
  }
  catalog = next;
  if (connectionChanged && selected && !row && view().selection === selected.key) view().selection = null;
  const previous = selected;
  if (sameTone || sameRecording) selected = row;
  if (sameTone && $('#toneDetail .tone-info') && (row.preview !== previous.preview || row.name !== previous.name ||
      row.kind !== previous.kind || row.info !== previous.info || row.duplicate !== previous.duplicate)) {
    if (sample && !connectionChanged) sample.whenIdle(refreshToneHeader);
    else refreshToneHeader();
    if (row.name !== previous.name) audition?.render();
  }
  renderList();
}

function startSearch() {
  clearTimeout(searchTimer);
  const v = tabs.online;
  online?.stop();
  v.query = $('#findTone').value.trim();
  v.page = v.scroll = 0;
  const available = services.filter(s => s.discoverable);
  $('#onlineControls').innerHTML = onlineControls(available, v);
  online = openDirectory(available, v, () => {
    if (viewState.page !== 'library' || !$('#toneRows') || dialog.open || $('#toneAction')) return;
    if (tab === 'online' || online.stale) refreshLibrary({ connectionChanged: online.stale });
  });
  online.more();
  if (!online.loading) renderList();
}

function changePage(direction) {
  const v = tabs.online;
  const target = Math.max(0, v.page + direction);
  if (target * pageLength < online.rows.length) {
    v.page = target;
    v.scroll = 0;
    renderList();
  } else if (online.hasMore && !online.loading) {
    const current = online;
    // A sparse batch may still need to fill the current page. Don't skip
    // those new matches when a retry brings back more than one page.
    const full = current.rows.length === target * pageLength;
    current.more().then(completed => {
      if (completed && full && current === online && tab === 'online' && v.page === target - 1 &&
          $('#findTone')?.value.trim() === v.query &&
          target * pageLength < current.rows.length && $('#toneRows')) changePage(1);
    });
  }
}

function renderPager(total) {
  const pager = $('#tonePager');
  const page = view().page;
  const more = (page + 1) * pageLength < total;
  const pending = online.loading;
  $('#toneRows').setAttribute('aria-busy', String(pending));
  const errors = online.errors;
  const status = $('#onlineStatus');
  status.hidden = !errors.length;
  status.textContent = errors.join(' / ');
  status.title = status.textContent;
  pager.hidden = !total && (!online.hasMore || online.interrupted);
  pager.querySelector('[data-op=prev]').disabled = !page;
  pager.querySelector('span').textContent = '第 ' + (page + 1) + ' 页';
  const next = pager.querySelector('[data-op=next]');
  next.disabled = !more && (!online.hasMore || pending || online.stale);
  const partial = total < (page + 1) * pageLength;
  next.textContent = !more && pending ? '加载中…' : partial && online.hasMore ? '继续加载' : '下一页';
}

export function displayVoice() {
  if (!isStudio(viewState.page) || $('#serviceDesk') || dialog.open || $('#toneAction')) return;
  // A modal close can run before hashchange. Only the destination page
  // should consume a pending selection or reopen its mobile detail sheet.
  if (viewState.page !== location.hash.replace(/^#\/?/, '')) return;
  releasePlayer(selected?.clip && tab && view().selection === selected.key && selected.clip.id);
  services = toneServices(serviceEntries());
  for (const service of services) service.discoverable = supportsDiscovery(service.protocol);
  catalog = buildCatalog(services, directories);
  const v = view();
  const target = v.reveal;
  v.reveal = null;
  const reveal = target && catalog[tab]?.find(row => row.key === target.key);
  if (reveal) revealRow(tab, v, reveal, target.source);
  if (mine() && !v.selection) v.selection = state.voices[state.test.voice]?.id;
  studio.innerHTML = `${header()}<div class="catalog${mine() ? '' : ' library'}">
    <section class="tone-picker tone-paper" aria-label="${pages[viewState.page]}"></section>
    <aside id="toneDetail" aria-label="详情与试听"></aside>
  </div>`;
  $('#myServices').onclick = showServices;
  viewState.refreshServices = displayVoice;
  viewState.checkLibraryConnection = changed => {
    if (changed && !mine() && !dialog.open && !$('#toneAction')) refreshLibrary({ connectionChanged: true });
  };
  displayPicker();
  if (reveal) {
    centerSelection();
    if (target.details && compact.matches) showDetail(reveal);
  }
}

function displayPicker(restore) {
  clearTimeout(searchTimer);
  const v = view();
  const remote = tab === 'online';
  const available = remote ? services.filter(s => s.discoverable) : services;
  if (!available.some(s => s.key === v.filters.source)) v.filters.source = '';
  const searchLabel = mine() ? '搜索声音、音色或方案' : remote ? '搜索在线音色或 ID' : '搜索音色或 ID';
  const upload = `<div class="custom-actions">
      ${button('manual', 'hash', '添加音色 ID', 'link')}
      ${button('upload', 'upload', '导入录音', 'link recording-upload')}
    </div>
    <div class="tone-warning" id="cloneWarning" hidden><span></span>
      <button type="button" class="link" data-op="allServices">切换到全部服务</button></div>`;
  const filter = '<button type="button" id="filterTones" class="btn" aria-haspopup="dialog" aria-expanded="false" data-op="filter"></button>';
  $('.tone-picker').innerHTML = `<div class="tone-search">
      <div class="tone-query">
        ${icon('search')}<input type="search" id="findTone" autocomplete="off" maxlength="200" value="${esc(v.query)}"
          aria-label="${searchLabel}" placeholder="${searchLabel}">
        <small id="toneStats" aria-live="polite"></small>
      </div>
      ${!mine() ? `<button type="button" class="icon" data-op="hear" id="pauseSample" hidden
        title="暂停样音或原声" aria-label="暂停样音或原声">${icon('pause')}</button>` : ''}
      ${filter}
    </div>
    ${mine() ? '' : `<div class="catalog-tools">
      <div class="tone-tabs" role="group" aria-label="音色分类">
        ${Object.entries(categories).map(([key, [symbol, name]]) =>
          `<button type="button" data-op="${key}" aria-pressed="${tab === key}">${icon(symbol)}${name}</button>`).join('')}
      </div>
    </div>`}
    <button type="button" id="libraryUpdate" class="link" hidden></button>
    ${tab === 'custom' ? upload : ''}
    ${remote ? `<div id="onlineControls">${onlineControls(available, v)}</div>
      <small id="onlineStatus" role="status" hidden></small>` : ''}
    <div id="toneRows" role="group" tabindex="0" aria-label="${mine() ? '已保存的声音' : '音色'}"></div>
    ${remote ? `<div id="tonePager" hidden>
      ${button('prev', 'back', '上一页', 'link')}<span aria-live="polite"></span>${button('next', '', '下一页', 'link')}
    </div>` : ''}`;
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
    dropZone.title = '选择或拖入 MP3 / WAV 录音，最大 4 MiB';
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
  const find = $('#findTone');
  if (remote) {
    // The input is a draft until submitted. Keep the cached query and page
    // together when the user switches categories before the delay expires.
    let composing = false;
    function queueSearch(event) {
      clearTimeout(searchTimer);
      if (composing || event.isComposing || find.value.trim() === v.query) return;
      const stale = online.stale;
      searchTimer = setTimeout(() => {
        if (!find.isConnected || dialog.open || $('#toneAction')) return;
        // Never send a pending keyword to a replacement connection.
        if (!stale && online.stale) {
          find.value = v.query;
          return;
        }
        startSearch();
      }, 500);
    }
    find.addEventListener('compositionstart', () => { composing = true; clearTimeout(searchTimer); });
    find.addEventListener('compositionend', e => { composing = false; queueSearch(e); });
    find.oninput = queueSearch;
    find.onkeydown = e => {
      if (e.key !== 'Enter' || e.isComposing || composing || e.keyCode === 229) return;
      e.preventDefault();
      if (e.repeat || (online.loading && !online.stale && find.value.trim() === v.query)) return;
      startSearch();
    };
    $('#onlineControls').onchange = e => {
      if (e.target.id === 'onlineScope') v.scope = e.target.value;
      else v.sort = e.target.value;
      startSearch();
    };
  } else find.oninput = e => {
    v.query = e.target.value;
    v.scroll = 0;
    renderList();
  };
  studio.onclick = e => {
    const btn = e.target.closest('[data-op]');
    if (!btn || !studio.contains(btn) || btn.closest('#toneAction')) return;
    const idx = btn.closest('[data-index]')?.dataset.index;
    if (btn.dataset.op === 'favorite') return toggleFavorite(matches[idx], btn);
    if (idx !== undefined) selectRow(matches[idx]);
    switch (btn.dataset.op) {
      case 'explore': return switchTab(catalog.featured.length ? 'featured' : 'online');
      case 'online':
      case 'custom':
      case 'featured':
      case 'favorites': return switchTab(btn.dataset.op);
      case 'create': return createVoice();
      case 'edit': return openEditor(selected);
      case 'hear': return sample?.node.querySelector('[data-op=sample]').click();
      case 'details': return showDetail(selected);
      case 'bindings':
        if (compact.matches) showDetail(selected);
        return showBindings(compact.matches ? dialog : $('#toneDetail'));
      case 'clone': return recordingAction(selected, true);
      case 'transcript': return recordingAction(selected, false);
      case 'upload': return uploadRecording();
      case 'search': return startSearch();
      case 'next':
      case 'prev':
        clearTimeout(searchTimer);
        find.value = v.query;
        return changePage(btn.dataset.op === 'next' ? 1 : -1);
      case 'manual': return manualTone();
      case 'services': return showServices();
      case 'filter':
        clearTimeout(searchTimer);
        openFilters(tab, v, available, btn, changed => {
          if (!changed) return matches.length;
          if (remote) return startSearch();
          return renderList();
        });
        // Confirmation submits the keyword and filters in one request.
        // Dismissal restores the query that produced the visible results.
        if (remote) $('#toneFilters').addEventListener('close', () => { find.value = v.query; }, { once: true });
        return;
      case 'allServices':
        resetFilters(tab, v, 'source');
        return renderList();
      case 'reset':
        resetFilters(tab, v);
        find.value = v.query = '';
        return remote ? startSearch() : renderList();
    }
  };
  const added = remote && online && !online.stale &&
    available.some(s => (!v.filters.source || v.filters.source === s.key) && !online.hasSource(s.key));
  if (remote && (!online || added)) startSearch();
  else if (remote) refreshLibrary({ connectionChanged: online.stale });
  else renderList(restore);
  bindLibraryRefresh({ refresh: refreshLibrary });
}

compact.addEventListener('change', () => {
  const sheet = dialog.querySelector('.tone-sheet');
  if (!compact.matches && dialog.open && sheet && !$('#toneAction')) returnToPanel(sheet);
  if (viewState.dockExpanded) $('#dockToggle')?.click();
});

document.addEventListener('pointerdown', e => {
  if (compact.matches && viewState.dockExpanded && !document.querySelector('dialog:modal') &&
      !e.target.closest('#auditionStage, .tone-row, #tonePager, #pauseSample')) $('#dockToggle')?.click();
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
