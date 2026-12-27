import { mountServices } from './services.js';
import { updateFirstPlan } from './sync.js';
import { editVoice } from './editor.js';
import { addFromSource, deleteVoice } from './voices.js';
import { matchesVoice, toneName, voiceSearch } from './voice-search.js';
import { $, dialog, esc, icon, opt, reduce, studio, wave } from './components.js';
import { state, viewState } from './store.js';
import { drawWave, endSample, player, sampleUrl, setSample, soundArt, startWaveLoop, waveMedia } from './player.js';
import {
  cloneProtocol,
  controlsFor,
  effectiveProfile,
  languages,
  needsTone,
  protocols,
  usesText,
} from './models.js';
import { bounded } from './bridge.js';
import { bindRegenerate, mountInlineAudition } from './audition.js';
import { canReplay, example, hostedPreviewVoice, previewAudio, previewPayload, singleLine, spoken } from './preview-audio.js';
const compact = matchMedia('(max-width: 860px)');
compact.addEventListener('change', () => {
  $('#studioPicker[open]')?.close();
  viewState.syncDock?.();
  requestAnimationFrame(drawWave);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && compact.matches && viewState.dockExpanded &&
      viewState.page === 'studio' && !document.querySelector('dialog[open]') && !e.isComposing)
    $('#dockToggle')?.click();
});

function voiceDetail(v, compactLabel = false) {
  const c = controlsFor(v);
  if (!c) return '待选语音服务';
  const tone = toneName(v) || '';
  const parts = tone.split(' · ');
  if (parts.length > 1 && parts[0].toLowerCase() === parts.at(-1).toLowerCase()) parts.pop();
  return [protocols[c.protocol] || c.protocol, compactLabel ? parts[0] : parts.join(' · ')].filter(Boolean).join(' · ');
}

// A single modal keeps focus in the list. Close before opening the unsaved-draft dialog.
function showVoicePicker(content, voiceAt) {
  const sheet = $('#studioPicker');
  sheet.innerHTML = `<div class="dialog-title">
    <h3 id="studioPickerTitle">切换声音</h3>
    <button type="button" class="icon" aria-label="关闭">${icon('x')}</button>
  </div>
  <div class="voice-tools">${voiceSearch}
    ${viewState.studioAdding ? '' : '<button type="button" class="btn primary" data-new-voice>' + icon('plus') + '添加声音</button>'}
  </div>
  <div class="dialog-body">${content}</div>`;
  const close = sheet.querySelector('.icon');
  const search = sheet.querySelector('input');
  search.oninput = () => {
    const term = search.value.trim().toLowerCase();
    const rows = [...sheet.querySelectorAll('[data-pick]')];
    rows.forEach(row => { row.parentElement.hidden = !matchesVoice(voiceAt(Number(row.dataset.pick)), term); });
    sheet.querySelector('.empty-library').hidden = rows.some(row => !row.parentElement.hidden);
  };
  sheet.onclick = (e) => {
    if (close.contains(e.target)) return sheet.close();
    if (e.target === sheet) {
      const box = sheet.getBoundingClientRect();
      if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
        sheet.close();
      return;
    }
    const remove = e.target.closest('[data-remove-voice]');
    if (remove || e.target.closest('[data-new-voice]')) {
      sheet.close();
      if (!remove) return $('#another').click();
      const index = Number(remove.dataset.removeVoice);
      if (index < 0) return discardDraft();
      return requestVoiceRemoval(index);
    }
    const item = e.target.closest('[data-pick]');
    if (!item) return;
    sheet.close();
    switchVoice(Number(item.dataset.pick));
  };
  sheet.showModal();
  const active = sheet.querySelector('[aria-pressed="true"]');
  if (active) {
    active.focus({ preventScroll: true });
    active.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }
}

function usageCounts() {
  const counts = new Map();
  for (const p of state.plans) counts.set(p.voice, 1 + (counts.get(p.voice) || 0));
  return counts;
}

function showVoices(current, draft) {
  const counts = usageCounts();
  const row = (v, i) => {
    const chosen = current === i;
    const used = i < 0 ? 0 : counts.get(i);
    const detail = esc(voiceDetail(v));
    const tag = i < 0 ? '未保存' : used ? used + ' 方案' : '';
    return `<div class="v-item${chosen ? ' selected' : ''}${!controlsFor(v) || needsTone(v) ? ' warn' : ''}"
        ><button type="button" class="v-item-main" data-pick="${i}" aria-pressed="${chosen}">
      ${i < 0 ? '<span class="wave">' + icon('spark') + '</span>' : wave(i)}
      <span class="v-item-copy">
        <span class="v-item-top"><strong class="cut">${esc(v.name || (i < 0 ? '新建声音' : '未命名声音'))}</strong>
          ${tag ? '<span class="v-item-used">' + tag + '</span>' : ''}</span>
        <small class="cut" title="${detail}">${detail}</small>
      </span>
    </button>
    <button type="button" class="icon v-item-del" data-remove-voice="${i}"
      aria-label="${i < 0 ? '放弃新建声音' : '删除声音 ' + esc(v.name)}">${icon(i < 0 ? 'x' : 'bin')}</button>
    </div>`;
  };
  const list = state.voices.map((v, i) => row(i === current ? draft : v, i));
  if (current < 0) list.unshift(row(draft, -1));
  showVoicePicker(`<div class="voice-options">${list.join('')}</div>
    <small class="empty-library" hidden>没有匹配的声音</small>`,
    i => i === current ? draft : state.voices[i]);
}

function switchVoice(index) {
  if (!state.voices[index] || (!viewState.studioAdding && viewState.desk?.i === index)) return;
  guardVoice(() => {
    viewState.studioAdding = false;
    state.test.voice = index;
    displayVoice();
  });
}

function guardVoice(next, editor = viewState.desk) {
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
    } else if (choice === 'discard') {
      viewState.studioAdding = false;
    } else return;
    viewState.desk = null;
    next();
  };
}
// Remove inactive readers and phone controls. A service dialog must never
// accidentally resume a hidden voice editor.
export function closeStudio() {
  viewState.audition?.dispose();
  viewState.audition = null;
  viewState.syncDock = null;
  viewState.refreshServices = null;
  viewState.desk = null;
  viewState.studioAdding = false;
  viewState.dockExpanded = false;
  studio.oninput = studio.onchange = null;
  studio.replaceChildren();
  endSample();
}
function studioTabs(services) {
  return `<div class="segments studio-tabs" role="group" aria-label="声音库视图">
    <button id="myVoices" class="${services ? '' : 'on'}" aria-pressed="${!services}">我的声音</button>
    <button id="myServices" class="${services ? 'on' : ''}" aria-pressed="${services}">语音服务</button>
  </div>`;
}
function showServices() {
  closeStudio();
  studio.innerHTML = `<div class="studio-wrap">
    <div class="heading" id="studioHead">
      ${studioTabs(true)}
      <button class="btn primary" id="newService">${icon('plus')}添加服务</button>
    </div>
    <div id="serviceDesk"></div>
  </div>`;
  $('#myVoices').onclick = () => {
    closeStudio();
    displayVoice();
    updateFirstPlan();
    $('#myVoices').focus({ preventScroll: true });
  };
  viewState.refreshServices = mountServices;
  mountServices();
  $('#myServices').focus({ preventScroll: true });
}
function setupStudio() {
  studio.innerHTML = `<div class="studio-wrap">
   <div class="heading" id="studioHead">
    ${studioTabs(false)}
    <div class="gather">
    <button class="btn primary" id="another" data-a="another">${icon('plus')}新建声音</button></div>
   </div>
   <div id="firstPlan" class="notice" hidden><div>声音已就绪，去建一个语音方案绑定它吧。</div><button class="btn" data-a="useVoice">用此声音新建方案</button></div>
   <section id="voiceShelf" class="voice-roster" aria-label="已保存的声音" hidden></section>
   <div class="studio-split">
    <section id="auditionStage" class="audition-hero"></section>
    <div id="previewSlot"></div>
   </div>
  </div>`;
  $('#myServices').onclick = () => guardVoice(showServices);
  $('#quickSave').onclick = () => $('#saveVoice')?.click();
}
function voiceCard(v, i, used) {
  const c = controlsFor(v),
    prof = effectiveProfile(v),
    sel = !viewState.studioAdding && state.test.voice === i;
  const protoLabel = c ? protocols[c.protocol] || c.protocol : '';
  const warn = !c || needsTone(v);
  const meta = !c
    ? '需选语音服务'
    : warn
      ? [protoLabel, '需选音色'].filter(Boolean).join(' · ')
      : [
          protoLabel,
          ...(prof?.speed ? [esc(v.speed ?? 1) + '×'] : [esc((v.format || prof?.formats?.[0] || 'wav').toUpperCase())]),
          ...(prof?.volume ? [(Number(v.volume ?? 0) > 0 ? '+' : '') + esc(v.volume ?? 0) + ' dB'] : []),
        ]
          .filter(Boolean)
          .join(' · ');
  return `<div class="v-item ${sel ? 'selected' : ''} ${warn ? 'warn' : ''}">
  <button type="button" class="v-item-main" data-voice="${i}" aria-pressed="${sel}">
   ${wave(i)}
   <span class="v-item-copy">
    <span class="v-item-top"><strong class="cut">${esc(v.name)}</strong>${used ? `<span class="v-item-used">${used} 方案</span>` : ''}</span>
    <small class="cut">${meta}</small>
   </span>
  </button>
  <button type="button" class="icon v-item-del" data-del-voice="${i}" aria-label="删除声音 ${esc(v.name)}" title="删除声音">${icon('bin')}</button>
 </div>`;
}
function requestVoiceRemoval(i) {
  if (!state.voices[i]) return;
  guardVoice(() => deleteVoice(i, () => dialog.close()));
}
function renderShelf() {
  if (viewState.page !== 'studio') return;
  const shelf = $('#voiceShelf');
  if (!shelf) return;
  const total = state.voices.length;
  const hasAny = total > 0 || viewState.studioAdding;
  shelf.hidden = !hasAny;
  if (!hasAny) {
    shelf.replaceChildren();
    return;
  }
  const limit = 6;
  const collapsible = total > limit;
  const expanded = !collapsible || viewState.rosterExpanded;
  let visibleIndices = state.voices.map((_, i) => i);
  if (!expanded) {
    visibleIndices = visibleIndices.slice(0, limit);
    if (!viewState.studioAdding && state.test.voice >= limit && state.voices[state.test.voice]) {
      visibleIndices[limit - 1] = state.test.voice;
    }
  }
  const counts = usageCounts();
  const temporary = viewState.studioAdding ? `<div class="v-item temp selected">
    <button type="button" class="v-item-main" aria-pressed="true">
      <span class="wave" style="--accent:#8c83ff">${icon('spark')}</span>
      <span class="v-item-copy">
        <span class="v-item-top"><strong class="cut">临时新声音</strong><span class="v-item-used">未保存</span></span>
      </span>
    </button>
    <button type="button" class="icon v-item-del" data-discard-temp aria-label="放弃临时新声音" title="放弃临时新声音">${icon('x')}</button>
  </div>` : '';
  const hiddenCount = total - visibleIndices.length;
  shelf.innerHTML = `<div class="roster-head">
   <div class="gather"><strong>全部声音</strong><span class="count">${total}</span></div>
   ${voiceSearch}
   ${collapsible ? `<button type="button" class="link" id="toggleRoster">${expanded ? '收起列表' : `展开全部 ${total} 个（还有 ${hiddenCount} 个）`}</button>` : ''}
  </div>
  <div class="roster-grid"></div>
  <small class="empty-library" hidden>没有匹配的声音</small>`;
  const search = shelf.querySelector('.voice-search');
  const grid = shelf.querySelector('.roster-grid');
  const toggle = shelf.querySelector('#toggleRoster');
  function filter() {
    const term = search.value.trim().toLowerCase();
    if (toggle) toggle.hidden = !!term;
    const indices = term
      ? state.voices.flatMap((v, i) => matchesVoice(v, term) ? [i] : [])
      : visibleIndices;
    grid.innerHTML = (term ? '' : temporary) +
      indices.map(i => voiceCard(state.voices[i], i, counts.get(i))).join('');
    shelf.querySelector('.empty-library').hidden = !term || indices.length > 0;
  }
  search.oninput = filter;
  filter();
  if (toggle) toggle.onclick = () => {
    viewState.rosterExpanded = !viewState.rosterExpanded;
    renderShelf();
  };
  grid.onclick = e => {
    const button = e.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-voice')) switchVoice(Number(button.dataset.voice));
    if (button.hasAttribute('data-del-voice')) requestVoiceRemoval(Number(button.dataset.delVoice));
    if (button.hasAttribute('data-discard-temp')) discardDraft();
  };
}

function discardDraft() {
  guardVoice(() => {
    viewState.studioAdding = false;
    viewState.desk = null;
    displayVoice();
  });
}
function displayVoice() {
  if (state.voices.length && !state.voices[state.test.voice]) state.test.voice = 0;
  if (!state.voices.length) state.test.voice = -1;
  if (viewState.page !== 'studio' || $('#serviceDesk')) return;
  if (!$('#previewSlot')) setupStudio();
  $('#another').hidden = viewState.studioAdding;
  renderShelf();
  inlineStudio();
}
function inlineStudio() {
  if (viewState.page !== 'studio' || dialog.open || $('#serviceDesk')) return;
  const slot = $('#previewSlot'),
    stage = $('#auditionStage');
  if (!state.voices.length && !viewState.studioAdding) {
    viewState.audition?.dispose();
    viewState.audition = null;
    viewState.syncDock = null;
    viewState.desk = null;
    slot.hidden = true;
    slot.replaceChildren();
    stage.className = 'audition-hero is-empty';
    stage.innerHTML = `<div class="monitor"><div class="ribbon" aria-hidden="true">${soundArt()}</div></div>
   <div class="stage-empty">
    <h3>还没有配置声音</h3>
    <p>点「新建声音」，选好语音服务和音色，再点「保存声音」。</p>
    <div class="stage-empty-actions">
     <button type="button" class="btn primary" data-a="another">${icon('plus')}新建声音</button>
     
    </div>
   </div>`;
    return;
  }
  slot.hidden = false;
  stage.className = 'audition-hero';
  editVoice(
    null,
    viewState.studioAdding ? undefined : state.voices[state.test.voice] ? state.test.voice : undefined
  );
}
function studioPanel(hero = false, voiceInfo = null) {
  if (hero) {
    const voiceTitle = esc(voiceInfo?.name || (voiceInfo?.isNew ? '临时新声音' : '未命名声音'));
    const badge = voiceInfo?.isNew
      ? '<span class="stage-badge temp" id="stageBadge">临时 · 未保存</span>'
      : '<span class="stage-badge" id="stageBadge" hidden>未保存</span>';
    return `<div class="dock-progress-track" aria-hidden="true"><div class="dock-progress-bar" id="dockProgressBar"></div></div>
   <div class="dock-mini">
    <button type="button" class="icon" id="dockToggle" aria-controls="dockDetails" aria-label="展开试听面板" aria-expanded="false">${icon('up')}</button>
    <button type="button" id="quickVoice" aria-haspopup="dialog" aria-controls="studioPicker">
      ${voiceInfo?.isNew ? '<span class="wave">' + icon('spark') + '</span>' : wave(state.test.voice)}
      <span class="v-item-copy"><strong class="cut"></strong><small class="cut"></small></span>${icon('down')}
    </button>
    <button type="button" id="dockMiniPlay" class="btn primary" aria-label="立即试听">${icon('play')}试听</button>
   </div>
   <dialog id="studioPicker" aria-labelledby="studioPickerTitle"></dialog>
   <div id="dockDetails" hidden></div>
   <div class="aud-head">
    <div class="aud-head-row">
     <div class="stage-who">
      <strong class="cut" id="stageVoiceName">${voiceTitle}</strong>
      ${badge}
     </div>
     <small>试听台</small>
    </div>
   </div>
   <div class="aud-body"></div>
   <div class="aud-actions">
    <button type="button" class="btn primary" id="scriptPlay">${icon('play')}播放试听</button>
   </div>`;
  }
  const line = singleLine();
  return `<section class="audition">
  <div class="monitor"><div class="ribbon" aria-hidden="true">${soundArt()}</div></div>
  <div class="script-title"><label for="words" class="lab">试听台词</label>
   <div class="select-wrap"><select id="language" aria-label="示例语言">${languages.map((l) => opt(l, l, l === line.language)).join('')}</select>${icon('down')}</div></div>
  <textarea id="words" rows="4" placeholder="${esc(example(line))}" maxlength="300"></textarea>
  <div class="playback"><button id="play" class="btn primary">${icon('play')}播放试听</button>
   <a id="download" class="btn soft" hidden download>${icon('download')}下载</a>
   </div>
  <small id="dialogHint"></small>
  <small id="playerNote" role="status"></small>
 </section>`;
}
function previewAction(voice, rows) {
  const service = controlsFor(voice);
  if (!service || needsTone(voice)) return {
    disabled: true, replay: false, label: '试听',
    hint: service ? '请先选择音色。' : '选择语音服务后即可试听。',
  };
  const many = rows.length > 1;
  const replay = rows.every(row => canReplay(voice, row));
  const host = voice.tts_provider_id;
  const action = replay ? '回放' : host ? '核对并试听' : many ? '试听' : '生成试听';
  const hints = ['留空读示例，输入的台词按原文朗读，不翻译。'];
  if (replay) hints.push('回放无需合成。');
  if (host) hints.push('先核对托管服务，参数相同时优先回放。');
  if (voice.sample_id)
    hints.push('合成会将参考音频' + (usesText(cloneProtocol(voice)) ? '和原文' : '') + '发给当前服务。');
  if (service.protocol === 'minimax') hints.push('首次使用克隆音色可能收取克隆费。');
  if (!replay && service.protocol !== 'edge_tts')
    hints.push(many ? '只合成有变化的段落，可能逐段计费。' : '合成可能计费。');
  return { replay, label: many ? action + '全段' : action, hint: hints.join(''), disabled: false };
}
function bindStudio(read, draft) {
  if (viewState.page === 'studio' && !dialog.open) bindInlineStudio(read, draft);
  else bindDialogPreview(read, draft);
}

function bindInlineStudio(read, draft) {
  const editor = $('#voice-name');
  const t = state.test;
  const stage = $('#auditionStage');
  const body = stage.querySelector('.aud-body');
  const actions = stage.querySelector('.aud-actions');
  const play = stage.querySelector('#scriptPlay');
  const phone = $('#phonePreview');
  const dock = $('#dockDetails');
  const syncLayout = () => {
    if (!stage.isConnected || !editor.isConnected) return;
    // Keep the script with the controls and the comparison player in the mobile dock.
    const mobile = compact.matches;
    if (mobile && phone) {
      if (body.parentNode !== phone) phone.append(body);
    } else if (body.parentNode !== stage) stage.insertBefore(body, actions);
    const history = $('#takeHistory');
    const slot = mobile ? dock : body;
    if (history && history.parentNode !== slot) slot.append(history);
    if (!mobile) {
      dock.hidden = true;
      return;
    }
    const available = history && !history.hidden;
    $('#dockToggle').disabled = !available;
    const open = viewState.dockExpanded && available;
    dock.hidden = !open;
    $('#dockToggle').setAttribute('aria-expanded', String(open));
    $('#dockToggle').setAttribute('aria-label', open ? '收起试听面板' : '展开试听面板');
    const name = $('#stageVoiceName').textContent;
    const picker = $('#quickVoice');
    picker.querySelector('strong').textContent = name;
    const { rows, index } = t.script;
    const detail = [rows.length > 1 ? '第 ' + (index + 1) + ' 段' : '', rows[index].language, voiceDetail(draft(), true)]
      .filter(Boolean).join(' · ');
    picker.querySelector('small').textContent = detail;
    picker.setAttribute('aria-label', '切换声音，' + name + '，' + detail);
  };
  const syncDock = () => {
    if (!stage.isConnected || !editor.isConnected) return;
    syncLayout();
    const playing = viewState.audition?.isPlaying();
    const miniPlay = $('#dockMiniPlay');
    const pending = viewState.audition?.isPending();
    const text = pending ? '准备中' : playing ? '停止'
      : play.dataset.replay === 'true' ? '回放' : t.script.rows.length > 1 ? '试听全段' : '试听';
    miniPlay.innerHTML = icon(playing ? 'stop' : 'logo') + text;
    miniPlay.disabled = !playing && play.disabled;
    miniPlay.setAttribute('aria-label', playing ? '停止试听' : text);
    const save = $('#quickSave');
    save.disabled = !!$('#saveVoice')?.disabled;
    save.textContent = save.disabled && !viewState.studioAdding ? '已存' : '保存';
    save.classList.toggle('soft', save.disabled);
    save.classList.toggle('primary', !save.disabled);
  };

  const picker = $('#quickVoice');
  const current = viewState.studioAdding ? -1 : t.voice;
  picker.value = String(current);
  picker.onclick = () => showVoices(current, draft());
  const toggle = $('#dockToggle');
  const expand = (open) => {
    if (toggle.disabled) return;
    viewState.dockExpanded = open;
    if (open) viewState.audition?.expandComparison(true);
    syncLayout();
    if (!open) toggle.focus({ preventScroll: true });
  };
  const mini = stage.querySelector('.dock-mini');
  let startY = null, swiped = false;
  mini.onpointerdown = (e) => {
    swiped = false;
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.target.closest('#quickVoice,#dockMiniPlay'))) return;
    startY = e.clientY;
    // Touch already captures the original target. Keep short taps native.
    if (e.pointerType === 'mouse') (e.target.closest('button') || mini).setPointerCapture(e.pointerId);
  };
  mini.onpointerup = (e) => {
    if (startY == null) return;
    const delta = e.clientY - startY;
    startY = null;
    swiped = Math.abs(delta) >= 20;
    if (swiped) expand(delta < 0);
  };
  mini.onpointercancel = () => { startY = null; };
  mini.addEventListener('click', (e) => {
    if (!swiped || !e.detail) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  mini.onclick = (e) => {
    if (e.target.closest('#quickVoice,#dockMiniPlay')) return;
    expand(!viewState.dockExpanded);
  };
  viewState.syncDock = syncDock;
  viewState.audition = mountInlineAudition(stage, draft, {
    buildVoice: read, previewAction, onStateChange: syncDock,
  });
  $('#dockMiniPlay').onclick = () => {
    if (viewState.audition.isPlaying()) viewState.audition.stopTakes();
    else play.click();
  };
  studio.oninput = studio.onchange = (e) => {
    if (e.target === editor || !e.target.closest('#previewSlot') || e.target.closest('#phonePreview')) return;
    viewState.audition.refreshDraft();
  };
  syncDock();
}

function bindDialogPreview(read, draft) {
  const row = singleLine();
  const words = $('#words');
  const note = $('#playerNote');
  const button = $('#play');
  const showRegenerate = bindRegenerate(dialog.querySelector('.audition'), () => start(true));
  words.value = row.text;
  const render = () => {
    const action = previewAction(draft(), [row]);
    $('#dialogHint').textContent = action.hint;
    button.disabled = action.disabled;
    button.dataset.replay = String(action.replay);
    button.dataset.idle = action.label;
    button.innerHTML = icon('play') + action.label;
    showRegenerate(action.replay || sampleUrl);
  };
  render();
  const reset = () => {
    endSample();
    note.classList.remove('preview-failed');
    note.textContent = '';
    showRegenerate(false);
    render();
  };
  const fail = (reason) => {
    if (!note.isConnected) return;
    note.textContent = '试听失败 · ' + reason;
    note.classList.add('preview-failed');
    note.scrollIntoView({ block: 'nearest' });
  };
  const scope = dialog.querySelector('.studio-page');
  const waveCanvas = scope.querySelector('.wave-canvas');
  drawWave();
  waveCanvas.onclick = (e) => {
    if (!sampleUrl || !Number.isFinite(waveMedia.duration) || waveMedia.duration <= 0) return;
    const box = waveCanvas.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - box.left - 14) / Math.max(10, box.width - 28)));
    waveMedia.currentTime = ratio * waveMedia.duration;
    drawWave();
  };
  scope.oninput = scope.onchange = (e) => {
    if (e.target === words) row.text = words.value;
    if (e.target.id !== 'voice-name') reset();
  };
  $('#language').onchange = (e) => {
    row.languageChosen = true;
    row.language = e.target.value;
    words.placeholder = example(row);
  };
  words.onkeydown = (e) => {
    if (!compact.matches && e.key === 'Enter' && !e.isComposing && !e.shiftKey) {
      e.preventDefault();
      $('#play').click();
    }
  };
  let loaded;
  button.onclick = () => start(false);
  async function start(force) {
    if (viewState.speaking && !force) {
      endSample(false);
      note.textContent = '已停止';
      render();
      return;
    }
    note.classList.remove('preview-failed');
    let v = read();
    if (!v) return fail($('#error')?.textContent || '请检查声音参数。');
    if (force) endSample(false);
    const gen = ++viewState.generation;
    viewState.speaking = 'pending';
    const replayOnly = !force && button.dataset.replay === 'true';
    showRegenerate(false);
    button.innerHTML = icon('stop') + '停止等待';
    note.textContent = replayOnly ? '正在回放…' : v.tts_provider_id ? '正在核对托管服务…' : '正在生成试听音频…';
    startWaveLoop();
    try {
      if (v.tts_provider_id) {
        v = await hostedPreviewVoice(v);
        if (gen !== viewState.generation || !words.isConnected) return;
      }
      const res = await previewAudio(row, row.language, previewPayload(v, spoken(row)), { force, replayOnly });
      if (gen !== viewState.generation || !words.isConnected) return;
      if (loaded !== res || !sampleUrl) setSample(res, v, player, row.language);
      loaded = res;
      render();
      note.textContent = '';
    } catch (e) {
      if (gen === viewState.generation) {
        endSample();
        render();
        const reason = String(
          e?.response?.data?.message || e?.message || e?.error?.message || e?.error || e || '未收到有效结果'
        );
        if (/bearer |api[_-]?key|https?:|data:audio|sk-[a-z0-9]{8}/i.test(reason)) {
          fail('连接请求失败，请核对语音服务地址和密钥。');
          return;
        }
        if (/timeout|timed out|超时|\b(?:408|504)\b/i.test(reason))
          fail('请求超时，请检查网络和语音服务响应速度。');
        else if (
          /(unsupported|not support).*?(clone|cloning|reference)|(clone|cloning|reference).*?(unsupported|not support)/i.test(
            reason
          )
        )
          fail('当前模型或接口不支持参考音频克隆，请更换模型或使用音色 ID。');
        else fail(reason.replace(/^试听(合成)?失败[：:]?\s*/, '').slice(0, 220) || '请检查模型和音色。');
      }
      return;
    }
    try {
      player.currentTime = 0;
      await bounded(player.play(), 8000);
    } catch {
      if (gen === viewState.generation) {
        endSample(false);
        fail('浏览器无法播放，请检查格式或下载当前。');
      }
    }
  }
}
function addVoice() {
  guardVoice(() => {
    viewState.studioAdding = true;
    const seed = state.voices[state.test.voice];
    if (seed) {
      renderShelf();
      addFromSource(null, seed);
    } else displayVoice();
    $('#previewSlot').scrollIntoView({ block: 'nearest', behavior: reduce.matches ? 'instant' : 'smooth' });
  });
}

export { chooseSound } from './voices.js';
export { editVoice, addVoice, drawWave, endSample, guardVoice, displayVoice, inlineStudio, renderShelf, studioPanel, bindStudio };
