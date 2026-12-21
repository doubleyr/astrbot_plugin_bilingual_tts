import { $, dialog, esc, icon, opt, studio, wave } from './components.js';
import { state, viewState } from './store.js';
import { drawWave, endSample, player, sampleUrl, setSample, soundArt, startWaveLoop } from './player.js';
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
  voiceUsers,
} from './models.js';
import { bounded, bridge } from './bridge.js';
function guardVoice(next) {
  if (!viewState.desk?.changed) return next();
  const leave = $('#leaveVoice');
  if (leave.open) return;
  const isNew = !!viewState.desk?.isNew;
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
      if (viewState.desk.commit() === false) return;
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
    <div class="gather"><button class="btn" id="manageTones" data-a="manageTones">音色管理</button>
    <button class="btn primary" id="another" data-a="another">${icon('plus')}新建声音</button></div>
   </div>
   <div id="firstPlan" class="notice" hidden><div>声音已就绪。选择人格、会话或 QQ 号，决定在哪里使用这个声音。</div><button class="btn" data-a="useVoice">用此声音新建方案</button></div>
   <section id="voiceShelf" class="voice-roster" aria-label="已保存的声音" hidden></section>
   <section id="auditionStage" class="audition-hero"></section>
   <div id="previewSlot"></div>
  </div>`;
  displayVoice();
}
function voiceCard(v, i) {
  const c = controlsFor(v),
    prof = effectiveProfile(v),
    sel = !viewState.studioAdding && state.test.voice === i,
    used = voiceUsers(i).length;
  const protoLabel = c ? protocols[c.protocol] || c.protocol : '';
  const warn = !c || needsTone(v);
  const meta = !c
    ? '需选语音服务'
    : needsTone(v)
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
function renderShelf() {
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
  const cards = visibleIndices.map((i) => voiceCard(state.voices[i], i));
  if (viewState.studioAdding) {
    cards.unshift(`<div class="v-item temp selected">
   <button type="button" class="v-item-main" aria-pressed="true">
    <span class="wave" style="--accent:#8c83ff">${icon('spark')}</span>
    <span class="v-item-copy">
     <span class="v-item-top"><strong class="cut">临时新声音</strong><span class="v-item-used">未保存</span></span>
     <small class="cut">在下方选好服务和音色后保存</small>
    </span>
   </button>
   <button type="button" class="icon v-item-del" data-discard-temp aria-label="放弃临时新声音" title="放弃临时新声音">${icon('x')}</button>
  </div>`);
  }
  const hiddenCount = total - visibleIndices.length;
  shelf.innerHTML = `<div class="roster-head">
   <div class="gather"><strong>全部声音</strong><small>点选切换调音，右侧可直接删除</small></div>
   ${collapsible ? `<button type="button" class="link" id="toggleRoster">${expanded ? '收起列表' : `展开全部 ${total} 个（还有 ${hiddenCount} 个）`}</button>` : ''}
  </div>
  <div class="roster-grid">${cards.join('')}</div>`;
  if ($('#toggleRoster')) {
    $('#toggleRoster').onclick = () => {
      viewState.rosterExpanded = !viewState.rosterExpanded;
      renderShelf();
    };
  }
  shelf.querySelectorAll('[data-voice]').forEach((btn) => {
    const i = Number(btn.dataset.voice);
    btn.onclick = () => {
      if (!viewState.studioAdding && viewState.desk?.i === i) return;
      guardVoice(() => {
        viewState.studioAdding = false;
        state.test.voice = i;
        displayVoice();
      });
    };
  });
  shelf.querySelectorAll('[data-del-voice]').forEach((btn) => {
    const i = Number(btn.dataset.delVoice);
    btn.onclick = (e) => {
      e.stopPropagation();
      if (!deleteVoiceAction) return;
      const run = () => deleteVoiceAction(i, () => dialog.close());
      if (!viewState.studioAdding && viewState.desk?.i === i) run();
      else guardVoice(run);
    };
  });
  const discardBtn = shelf.querySelector('[data-discard-temp]');
  if (discardBtn) {
    discardBtn.onclick = (e) => {
      e.stopPropagation();
      guardVoice(() => {
        viewState.studioAdding = false;
        viewState.desk = null;
        displayVoice();
      });
    };
  }
}
function displayVoice() {
  if (state.voices.length && !state.voices[state.test.voice]) state.test.voice = 0;
  if (!state.voices.length) state.test.voice = -1;
  $('#voiceCount').textContent = state.voices.length;
  $('#another').hidden = viewState.studioAdding;
  renderShelf();
  inlineStudio();
}
function inlineStudio() {
  if (viewState.page !== 'studio' || dialog.open) return;
  const slot = $('#previewSlot'),
    stage = $('#auditionStage');
  if (!state.voices.length && !viewState.studioAdding) {
    viewState.desk = null;
    slot.hidden = true;
    slot.replaceChildren();
    stage.innerHTML = `<div class="monitor"><div class="ribbon" aria-hidden="true">${soundArt()}</div></div>
   <div class="stage-empty">
    <h3>还没有配置声音</h3>
    <p>点「新建声音」，选好语音服务和音色，再点「保存声音」。</p>
    <div class="stage-empty-actions">
     <button type="button" class="btn primary" data-a="another">${icon('plus')}新建声音</button>
     <button type="button" class="btn soft" data-jump-about="about-no-api">没有 API？查看免费方案</button>
    </div>
   </div>`;
    return;
  }
  slot.hidden = false;
  editVoice(
    null,
    viewState.studioAdding ? undefined : state.voices[state.test.voice] ? state.test.voice : undefined
  );
}
function studioPanel(hero = false, voiceInfo = null) {
  if (hero) {
    const badge = voiceInfo?.isNew
      ? '<span class="stage-badge temp" id="stageBadge">临时 · 未保存</span>'
      : '<span class="stage-badge" id="stageBadge" hidden>未保存</span>';
    return `<div class="monitor"><div class="ribbon" aria-hidden="true">${soundArt()}</div></div>
   <div class="stage-bar">
    <div class="stage-who">
     <strong class="cut" id="stageVoiceName">${esc(voiceInfo?.name || (voiceInfo?.isNew ? '临时新声音' : '未命名声音'))}</strong>
     ${badge}
    </div>
    <div class="stage-right">
     <div class="select-wrap"><select id="language" aria-label="试听语言">${languages.map((l) => opt(l, l, l === state.test.language)).join('')}</select>${icon('down')}</div>
    </div>
   </div>
   <div class="stage-script">
    <textarea id="words" rows="2" placeholder="输入台词，留空使用示例文本" maxlength="300"></textarea>
    <div class="playback">
     <button type="button" id="play" class="btn primary">${icon('play')}播放试听</button>
     <a id="download" class="btn soft" hidden download>${icon('download')}下载</a>
     <button type="button" class="btn soft no-api-btn" data-jump-about="about-no-api">没有 API？</button>
    </div>
    <small id="playerNote" role="status">试听直接读取下方当前参数，可能产生费用。</small>
   </div>`;
  }
  return `<section class="audition">
  <div class="monitor"><div class="ribbon" aria-hidden="true">${soundArt()}</div></div>
  <div class="script-title"><label for="words" class="lab">试听文本</label>
   <div class="select-wrap"><select id="language" aria-label="试听语言">${languages.map((l) => opt(l, l, l === state.test.language)).join('')}</select>${icon('down')}</div></div>
  <textarea id="words" rows="4" placeholder="输入台词，留空使用示例文本" maxlength="300"></textarea>
  <div class="playback"><button id="play" class="btn primary">${icon('play')}播放试听</button>
   <a id="download" class="btn soft" hidden download>${icon('download')}下载</a>
   <button type="button" class="btn soft no-api-btn" data-jump-about="about-no-api">没有 API？</button></div>
  <small id="playerNote" role="status">切换语言会替换示例文本。</small>
 </section>`;
}
function bindStudio(read, draft) {
  const t = state.test,
    words = $('#words'),
    note = $('#playerNote');
  words.value = t.words;
  const previewHint = () => {
    if (viewState.page !== 'studio') return '切换语言会替换示例文本。';
    const v = draft();
    if (needsTone(v)) return '尚未选择有效音色。';
    if (controlsFor(v)?.protocol === 'minimax')
      return '试听调用正式合成接口。首次使用克隆音色可能收取克隆费。';
    if (v.sample_id)
      return (
        '试听会把参考音频' + (usesText(cloneProtocol(v)) ? '和原文' : '') + '发给当前接口，可能产生费用。'
      );
    return '试听直接读取当前参数，可能产生费用。';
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
    note.scrollIntoView({ block: 'nearest' });
  };
  const scope = dialog.querySelector('.studio-page') || studio;
  const waveCanvas = scope.querySelector('.wave-canvas');
  if (waveCanvas) {
    drawWave();
    waveCanvas.onclick = (e) => {
      if (!sampleUrl || !Number.isFinite(player.duration) || player.duration <= 0) return;
      const box = waveCanvas.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - box.left - 14) / Math.max(10, box.width - 28)));
      player.currentTime = ratio * player.duration;
      drawWave();
    };
  }
  const onEdit = (e) => {
    if (words.isConnected) t.words = words.value;
    if (e.target.id !== 'voice-name') reset();
  };
  scope.oninput = scope.onchange = onEdit;
  $('#language').onchange = (e) => {
    reset();
    t.language = e.target.value;
    words.value = t.words = state.samples[t.language] || '';
  };
  words.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing && !e.shiftKey) {
      e.preventDefault();
      $('#play').click();
    }
  };
  $('#play').onclick = async () => {
    if (viewState.speaking) {
      endSample(false);
      note.textContent = '已停止';
      return;
    }
    note.classList.remove('preview-failed');
    const v = read();
    if (!v) return fail($('#error')?.textContent || '请检查声音参数。');
    const m = modelFor(v),
      gen = ++viewState.generation;
    viewState.speaking = 'pending';
    if (!sampleUrl) {
      $('#play').innerHTML = icon('stop') + '停止等待';
      note.textContent = '正在生成试听音频…';
      startWaveLoop();
      try {
        const res = await bounded(
          bridge.apiPost('tts/preview', {
            text: words.value.trim(),
            voice_language: t.language,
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
          }),
          39000
        );
        if (gen !== viewState.generation || !words.isConnected) return;
        if (!res?.audio_base64)
          throw Error(
            res?.error?.message || res?.message || res?.error || '没有收到音频，请检查模型和音色。'
          );
        setSample(res, v);
        note.textContent = '修改参数后可重新试听。';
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
        fail('浏览器无法播放，请检查格式或下载音频。');
      }
    }
  };
}
let editVoice;
let deleteVoiceAction;
export function setVoiceEditor(callback) {
  editVoice = callback;
}
export function setVoiceDeleter(callback) {
  deleteVoiceAction = callback;
}

export {
  setupStudio,
  guardVoice,
  displayVoice,
  inlineStudio,
  renderShelf,
  editVoice,
  studioPanel,
  bindStudio,
};
