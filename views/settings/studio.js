import { editVoice } from './editor.js';
import { addFromSource, deleteVoice } from './voices.js';
import { matchesVoice, toneName, voiceSearch } from './voice-search.js';
import { $, dialog, esc, icon, message, opt, reduce, studio, wave } from './components.js';
import { state, viewState } from './store.js';
import { drawWave, endSample, player, sampleUrl, setSample, soundArt, startWaveLoop, waveMedia } from './player.js';
import {
  cloneProtocol,
  controlsFor,
  effectiveProfile,
  languages,
  modelFor,
  needsTone,
  protocols,
  sharedModel,
  usesText,
} from './models.js';
import { bounded } from './bridge.js';
import { mountInlineAudition } from './audition.js';
import { hostedPreviewVoice, previewAudio } from './preview-audio.js';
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
function showPicker(title, content, choose, voiceAt = null) {
  const sheet = $('#studioPicker');
  sheet.innerHTML = `<div class="dialog-title">
    <h3 id="studioPickerTitle">${title}</h3>
    <button type="button" class="icon" aria-label="关闭">${icon('x')}</button>
  </div>
  ${voiceAt ? `<div class="voice-tools">${voiceSearch}
    ${viewState.studioAdding ? '' : '<button type="button" class="btn primary" data-new-voice>' + icon('plus') + '添加声音</button>'}
  </div>` : ''}
  <div class="dialog-body">${content}</div>`;
  const close = sheet.querySelector('.icon');
  const search = sheet.querySelector('input');
  if (search) search.oninput = () => {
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
    choose(item.dataset.pick);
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
  showPicker('切换声音', `<div class="voice-options">${list.join('')}</div>
    <small class="empty-library" hidden>没有匹配的声音</small>`,
    key => switchVoice(Number(key)), i => i === current ? draft : state.voices[i]);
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
function setupStudio() {
  studio.innerHTML = `<div class="studio-wrap">
   <div class="heading" id="studioHead">
    <div class="gather"><h2>声音库</h2><span class="count" id="voiceCount"></span></div>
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
   <div class="gather"><strong>全部声音</strong></div>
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
  if (viewState.page !== 'studio') return;
  if (!$('#previewSlot')) setupStudio();
  $('#voiceCount').textContent = state.voices.length;
  $('#another').hidden = viewState.studioAdding;
  renderShelf();
  inlineStudio();
}
function inlineStudio() {
  if (viewState.page !== 'studio' || dialog.open) return;
  const slot = $('#previewSlot'),
    stage = $('#auditionStage');
  if (viewState.exprController) {
    viewState.exprController.dispose();
    viewState.exprController = null;
  }
  viewState.syncDock = null;
  if (!state.voices.length && !viewState.studioAdding) {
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
    const hasExpr = !!state.expressionCatalog?.emotions;
    const tab = hasExpr ? 'expr' : 'basic';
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
   <div id="dockDetails" hidden>
    ${hasExpr ? '<div id="dockTakes"></div>' : '<div id="dockWave"></div><div id="dockDownload"></div>'}
   </div>
   <div class="aud-head">
    <div class="aud-head-row">
     <div class="stage-who">
      <strong class="cut" id="stageVoiceName">${voiceTitle}</strong>
      ${badge}
     </div>
     <small>试听台</small>
    </div>
   </div>
   <div class="aud-body">
    <div id="audBasicPane" ${tab === 'expr' ? 'hidden' : ''}>
     ${hasExpr ? '' : `<div class="monitor"><div class="ribbon" aria-hidden="true">${soundArt()}</div></div>`}
     <div class="stage-script">
      <div class="aud-lang-bar">
       <span>试听台词</span>
       <div class="stage-right">
        <div class="select-wrap"><select id="language" aria-label="试听语言">${languages.map((l) => opt(l, l, l === state.test.language)).join('')}</select>${icon('down')}</div>
       </div>
      </div>
      <textarea id="words" aria-label="试听台词" rows="2" placeholder="${esc(state.samples[state.test.language] || '')}" maxlength="300"></textarea>
      <div id="basicParamChips" class="basic-param-chips"></div>
      <div class="playback">
       <button type="button" id="play" class="btn primary">${icon('play')}播放试听</button>
       ${hasExpr ? '' : `<a id="download" class="btn soft" hidden download>${icon('download')}下载</a>`}
       
      </div>
      <small id="playerNote" role="status"></small>
     </div>
    </div>
    ${hasExpr ? `<div id="audExprPane" ${tab === 'basic' ? 'hidden' : ''}></div>` : ''}
   </div>`;
  }
  return `<section class="audition">
  <div class="monitor"><div class="ribbon" aria-hidden="true">${soundArt()}</div></div>
  <div class="script-title"><label for="words" class="lab">试听文本</label>
   <div class="select-wrap"><select id="language" aria-label="试听语言">${languages.map((l) => opt(l, l, l === state.test.language)).join('')}</select>${icon('down')}</div></div>
  <textarea id="words" rows="4" placeholder="${esc(state.samples[state.test.language] || '')}" maxlength="300"></textarea>
  <div class="playback"><button id="play" class="btn primary">${icon('play')}播放试听</button>
   <a id="download" class="btn soft" hidden download>${icon('download')}下载</a>
   </div>
  <small id="playerNote" role="status"></small>
 </section>`;
}
function ordinaryPayload(v, text, language) {
  const m = modelFor(v);
  return {
    text,
    voice_language: language,
    advanced: {},
    tts_provider_id: v.tts_provider_id,
    enable_advanced_tts: !!m,
    custom_tts_id: m?.id || '',
    custom_tts_model: m
      ? {
          ...m,
          format: v.format,
          sample_rate: v.sample_rate,
          voice_id: v.voice_id,
          sample_id: v.sample_id,
          sample_text: v.sample_text,
          speed: v.speed,
          volume: v.volume,
          extra: v.extra || {},
        }
      : null,
    voice_options: {
      model_id: sharedModel(v),
      host_revision: v.host_revision,
      format: v.format,
      sample_rate: v.sample_rate,
      voice_id: v.voice_id,
      sample_id: v.sample_id,
      sample_text: v.sample_text,
      speed: v.speed,
      volume: v.volume,
      extra: v.extra || {},
    },
    emotion: v.emotion || '',
    pitch: v.pitch ?? 0,
  };
}
function bindStudio(read, draft, setTuning) {
  const editor = $('#voice-name');
  const t = state.test,
    words = $('#words'),
    note = $('#playerNote');
  words.value = t.words;
  const isHero = viewState.page === 'studio' && !dialog.open;

  const previewHint = () => {
    const v = draft();
    if (needsTone(v)) return '尚未选择有效音色。';
    if (controlsFor(v)?.protocol === 'minimax')
      return '试听调用正式合成接口。首次使用克隆音色可能收取克隆费。';
    if (v.sample_id)
      return (
        '试听会把参考音频' + (usesText(cloneProtocol(v)) ? '和原文' : '') + '发给当前接口，可能产生费用。'
      );
    return '';
  };
  note.textContent = previewHint();
  const reset = () => {
    endSample();
    note.classList.remove('preview-failed');
    note.textContent = previewHint();
  };
  const fail = (reason) => {
    if (!note.isConnected) return;
    note.textContent = '试听失败 · ' + reason;
    note.classList.add('preview-failed');
    if (isHero && compact.matches) message(note.textContent);
    else note.scrollIntoView({ block: 'nearest' });
  };
  const scope = dialog.querySelector('.studio-page') || studio;
  const waveCanvas = scope.querySelector('.wave-canvas');
  if (waveCanvas) {
    drawWave();
    waveCanvas.onclick = (e) => {
      if (!sampleUrl || !Number.isFinite(waveMedia.duration) || waveMedia.duration <= 0) return;
      const box = waveCanvas.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - box.left - 14) / Math.max(10, box.width - 28)));
      waveMedia.currentTime = ratio * waveMedia.duration;
      drawWave();
    };
  }

  const stage = $('#auditionStage');
  const body = stage?.querySelector('.aud-body');
  const phone = $('#phonePreview');
  const monitor = body?.querySelector('.monitor');
  const download = body?.querySelector('#download');
  const hasScript = !!$('#audExprPane');
  const syncLayout = () => {
    if (!body || !stage.isConnected || !words.isConnected) return;
    // Keep the script in the editor. Only playback controls follow the dock.
    const mobile = compact.matches;
    const target = mobile && phone ? phone : stage;
    if (body.parentElement !== target) target.append(body);
    const waveSlot = mobile ? $('#dockWave') : $('#audBasicPane');
    if (monitor && monitor.parentElement !== waveSlot) {
      waveSlot.prepend(monitor);
      requestAnimationFrame(drawWave);
    }
    const actions = $('.aud-actions');
    const actionSlot = mobile ? $('#exAudition') : stage;
    if (actions && actionSlot && actions.parentNode !== actionSlot) actionSlot.append(actions);
    const linkSlot = mobile ? $('#dockDownload') :
      $('#audBasicPane .playback');
    if (download && linkSlot && download.parentElement !== linkSlot) {
      if (mobile) linkSlot.append(download);
      else $('#play').after(download);
      download.innerHTML = icon('download') + (mobile ? '下载当前' : '下载');
    }
    const history = $('#takeHistory');
    const slot = mobile ? $('#dockTakes') : $('#exAudition');
    if (history && slot && history.parentNode !== slot) slot.append(history);
    if (!mobile) {
      $('#dockDetails').hidden = true;
      return;
    }
    const open = viewState.dockExpanded;
    $('#dockDetails').hidden = !open;
    $('#dockToggle').setAttribute('aria-expanded', String(open));
    $('#dockToggle').setAttribute('aria-label', open ? '收起试听面板' : '展开试听面板');
    const name = $('#stageVoiceName').textContent;
    const row = t.script?.rows[t.script.index];
    const picker = $('#quickVoice');
    picker.querySelector('strong').textContent = name;
    const detail = row ? [t.script.rows.length > 1 ? '第 ' + (t.script.index + 1) + ' 段' : '',
      row.language, state.expressionCatalog.emotions[row.selected] || '原声'].filter(Boolean).join(' · ') : voiceDetail(draft(), true);
    picker.querySelector('small').textContent = detail;
    picker.setAttribute('aria-label', '切换声音，' + name + '，' + detail);
  };
  const syncDock = () => {
    if (!isHero || !words.isConnected || !editor?.isConnected) return;
    const v = draft();
    const prof = effectiveProfile(v);
    const controls = controlsFor(v);
    const chipsEl = $('#basicParamChips');
    if (chipsEl) {
      if (!controls) {
        chipsEl.innerHTML = '<span class="basic-chip">请先选择语音服务</span>';
      } else {
        const items = [];
        if (prof?.speed) items.push(`${Number(v.speed ?? 1).toFixed(2)}× 语速`);
        if (prof?.volume) {
          const vol = Number(v.volume ?? 0);
          items.push(`${vol > 0 ? '+' : ''}${vol.toFixed(1)} dB`);
        }
        if (prof?.pitch) {
          const pt = Number(v.pitch ?? 0);
          items.push(`音调 ${pt > 0 ? '+' + pt : pt}`);
        }
        if (v.emotion?.trim()) items.push('旧版锁定：' + v.emotion.trim());
        chipsEl.innerHTML = items.map((x) => `<span class="basic-chip">${esc(x)}</span>`).join('');
      }
    }
    syncLayout();
    const exprPlaying = !!viewState.exprController?.isPlaying();
    const playingAny = viewState.speaking === true || viewState.speaking === 'pending' || exprPlaying;
    const miniPlay = $('#dockMiniPlay');
    if (miniPlay) {
      const pending = hasScript && viewState.exprController?.isPending();
      const text = pending ? '合成中' : playingAny ? '停止' : hasScript && t.script?.rows.length > 1 ? '试听全段' : '试听';
      miniPlay.innerHTML = icon(playingAny ? 'stop' : hasScript ? 'logo' : 'play') + text;
      miniPlay.disabled = !!pending || (!controls && !playingAny);
      miniPlay.setAttribute('aria-label', playingAny ? '停止试听' : text);
    }
    const save = $('#quickSave');
    save.disabled = !!$('#saveVoice')?.disabled;
    save.textContent = save.disabled && !viewState.studioAdding ? '已存' : '保存';
    save.classList.toggle('soft', save.disabled);
    save.classList.toggle('primary', !save.disabled);
  };

  if (isHero) {
    const picker = $('#quickVoice');
    const current = viewState.studioAdding ? -1 : t.voice;
    picker.value = String(current);
    picker.onclick = () => showVoices(current, draft());
    const toggle = $('#dockToggle');
    const expand = (open) => {
      viewState.dockExpanded = open;
      syncLayout();
      if (open) requestAnimationFrame(drawWave);
      else toggle.focus({ preventScroll: true });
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
    const exprPane = $('#audExprPane');
    if (exprPane && state.expressionCatalog?.emotions) {
      viewState.exprController = mountInlineAudition(exprPane, draft, {
        buildVoice: read, ordinaryPayload, previewHint, setTuning,
        onStateChange: syncDock,
      });
    }

    const scene = $('#phoneScene');
    if (scene) scene.onclick = () => {
      const ctrl = viewState.exprController;
      showPicker('情绪', ctrl.choices(), choice => {
        ctrl.select(choice);
        syncDock();
      });
    };

    $('#dockMiniPlay')?.addEventListener('click', () => {
      if (viewState.speaking === true || viewState.speaking === 'pending') {
        $('#play')?.click();
        return;
      }
      if (viewState.exprController?.isPlaying()) {
        viewState.exprController.stopTakes();
        return;
      }
      if (viewState.exprController) {
        viewState.exprController.triggerQuickPlay();
      } else {
        $('#play')?.click();
      }
    });
  }

  const onEdit = (e) => {
    if (e.target.closest('#takeHistory, #audExprPane, #phonePreview, #quickVoice, #studioPicker') || e.target.id === 'exText') return;
    if (e.target === words) {
      t.words = words.value;
    }
    if (e.target.id !== 'voice-name') reset();
    if (isHero) {
      syncDock();
      if (e.target !== editor && e.target.closest('#previewSlot')) viewState.exprController?.refreshDraft();
    }
  };
  scope.oninput = scope.onchange = onEdit;
  $('#language').onchange = (e) => {
    t.languageChosen = true;
    t.language = e.target.value;
    reset();
    words.placeholder = state.samples[t.language] || '';
    if (isHero) {
      viewState.exprController?.syncLanguage(t.language);
      syncDock();
    }
  };
  words.onkeydown = (e) => {
    if (!compact.matches && e.key === 'Enter' && !e.isComposing && !e.shiftKey) {
      e.preventDefault();
      $('#play').click();
    }
  };
  $('#play').onclick = async () => {
    viewState.exprController?.stopTakes();
    if (viewState.speaking) {
      endSample(false);
      note.textContent = '已停止';
      return;
    }
    note.classList.remove('preview-failed');
    let v = read();
    if (!v) return fail($('#error')?.textContent || '请检查声音参数。');
    const gen = ++viewState.generation;
    viewState.speaking = 'pending';
    syncDock();
    if (!sampleUrl || v.tts_provider_id) {
      $('#play').innerHTML = icon('stop') + '停止等待';
      note.textContent = '正在生成试听音频…';
      startWaveLoop();
      try {
        if (v.tts_provider_id) {
          v = await hostedPreviewVoice(v);
          if (gen !== viewState.generation || !words.isConnected) return;
        }
        const res = await previewAudio(t, t.language, ordinaryPayload(v, words.value.trim() || words.placeholder, '跟随正文'));
        if (gen !== viewState.generation || !words.isConnected) return;
        setSample(res, v);
        note.textContent = '';
      } catch (e) {
        if (gen === viewState.generation) {
          endSample();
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
  };
  if (isHero) syncDock();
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
