import { $, dialog, esc, icon, opt, studio, wave } from './components.js';
import { state, viewState } from './store.js';
import { drawWave, endSample, player, sampleUrl, setSample, soundArt, startWaveLoop } from './player.js';
import {
  cloneProtocol,
  controlsFor,
  languages,
  modelFor,
  needsTone,
  sharedModel,
  usesText,
} from './models.js';
import { bounded, bridge } from './bridge.js';
function guardVoice(next) {
  if (!viewState.desk?.changed) return next();
  const leave = $('#leaveVoice');
  if (leave.open) return;
  endSample();
  leave.showModal();
  // Autofocus is blocked by sandboxed dashboards. Set the safe default on user action.
  leave.querySelector('[value="save"]').focus({ preventScroll: true });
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
    } else if (choice !== 'discard') return;
    viewState.desk = null;
    next();
  };
}
function setupStudio() {
  studio.innerHTML = `<div class="studio-wrap">
   <div class="heading" id="studioHead">
    <div class="gather"><h2>声音库</h2><span class="count" id="voiceCount"></span></div>
    <button class="btn primary" id="another" data-a="another">${icon('plus')}新建声音</button>
   </div>
   <div id="firstPlan" class="notice" hidden><div>声音已就绪。选择人格或会话，决定在哪里使用这个声音。</div><button class="btn" data-a="useVoice">用此声音新建方案</button></div>
   <section id="auditionStage" class="audition-hero"></section>
   <div id="voiceShelf" class="voice-shelf"></div>
   <div id="previewSlot"></div>
  </div>`;
  displayVoice();
}
function voiceChip(v, i) {
  const c = controlsFor(v),
    sel = !viewState.studioAdding && state.test.voice === i;
  const meta = needsTone(v)
    ? '需选音色'
    : c
      ? [
          esc(v.speed ?? 1) + '×',
          ...(['fish_audio', 'minimax'].includes(c.protocol)
            ? [(Number(v.volume ?? 0) > 0 ? '+' : '') + esc(v.volume ?? 0) + ' dB']
            : []),
        ].join(' · ')
      : '需选供应商';
  return `<button type="button" class="v-chip ${sel ? 'selected' : ''} ${c && !needsTone(v) ? '' : 'warn'}" data-voice="${i}" aria-pressed="${sel}">
  ${wave(i)}
  <span class="v-chip-copy"><strong class="cut">${esc(v.name)}</strong><small class="cut">${meta}</small></span>
 </button>`;
}
function renderShelf() {
  const shelf = $('#voiceShelf');
  const items = state.voices.map(voiceChip);
  if (viewState.studioAdding) {
    items.unshift(`<button type="button" class="v-chip temp selected" aria-pressed="true">
   <span class="wave" style="--accent:#8c83ff">${icon('spark')}</span>
   <span class="v-chip-copy"><strong class="cut">临时新声音</strong><small class="cut">未保存</small></span>
  </button>`);
  }
  shelf.hidden = !items.length;
  shelf.innerHTML = items.join('');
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
    <p>点击「新建声音」快速创建一个临时声音，在这里调参并试听，满意后再点保存。</p>
    <button type="button" class="btn primary" data-a="another">${icon('plus')}新建声音</button>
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
   <a id="download" class="btn soft" hidden download>${icon('download')}下载</a></div>
  <small id="playerNote" role="status">试听可能产生费用。切换语言会替换示例文本。</small>
 </section>`;
}
function bindStudio(read, draft) {
  const t = state.test,
    words = $('#words'),
    note = $('#playerNote');
  words.value = t.words;
  const previewHint = () => {
    const v = draft();
    if (needsTone(v)) return '参考音频不可用，请先重新选择音色。';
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
  scope.oninput = (e) => {
    if (words.isConnected) t.words = words.value;
    if (e.target.id !== 'voice-name') reset();
  };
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
                  voice_id: v.voice_id,
                  sample_id: v.sample_id,
                  sample_text: v.sample_text,
                  speed: v.speed,
                  volume: v.volume,
                }
              : null,
            voice_options: {
              model_id: sharedModel(v),
              voice_id: v.voice_id,
              sample_id: v.sample_id,
              sample_text: v.sample_text,
              speed: v.speed,
              volume: v.volume,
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
            fail('连接请求失败，请核对供应商地址和密钥。');
            return;
          }
          if (/timeout|timed out|超时|\b(?:408|504)\b/i.test(reason))
            fail('请求超时，请检查网络和供应商响应速度。');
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
export function setVoiceEditor(callback) {
  editVoice = callback;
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
