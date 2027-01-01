import {
  canReplay, clearPreviewHistory, example, maxPreviewTakes, previewError, requestPreview, spoken,
} from './preview-audio.js';
import { makeClip, endSample, transport, waveform } from './player.js';
import { esc, icon, message } from './components.js';
import { state, viewState } from './store.js';
import { onlineOriginFor } from './tones.js';
import { discardOnlineDirectory, OnlineToneExpired } from './voice-directory.js';
import { languages, cloneProtocol, controlsFor, needsTone, serviceLabel, usesText } from './models.js';

function previewAction(voice, line, gallery) {
  const service = controlsFor(voice);
  if (!service || needsTone(voice)) return {
    disabled: true, replay: false, label: '试听',
    hint: service ? '请先选择音色。' : '选择语音服务后即可试听。',
  };
  if (canReplay(voice, line)) return {
    disabled: false, replay: true, label: '回放', hint: '直接播放上次合成的音频，不会重新合成。',
  };
  const hints = gallery && voice.sample_id ? [] : ['按原文朗读，不翻译。'];
  if (voice.sample_id)
    hints.push('合成会上传参考音频' + (usesText(cloneProtocol(voice)) ? '和原文' : '') + '。');
  if (service.protocol === 'minimax') hints.push('首次克隆可能另收费。');
  if (service.protocol !== 'edge_tts') hints.push('可能计费。');
  return { replay: false, label: '合成试听', hint: hints.join(''), disabled: false };
}

// Do not replace or dismiss an open plan editor to confirm a paid rerun.
export function bindRegenerate(container, start) {
  const details = document.createElement('details');
  details.className = 'preview-regenerate';
  details.hidden = true;
  details.innerHTML = `<summary>重新合成</summary><div>
    <small>将按当前设置重新请求合成，可能产生费用。</small>
    <button type="button" class="btn soft">确认重新合成</button>
  </div>`;
  container.append(details);
  details.querySelector('button').onclick = () => {
    details.open = false;
    start();
  };
  return show => {
    if (!show) details.open = false;
    details.hidden = !show;
  };
}

function makeTake(audio, line, draft) {
  const { language } = line;
  const clip = makeClip(audio, draft, language);
  return {
    clip, url: URL.createObjectURL(clip.blob), voice: draft, service: serviceLabel(draft), language,
    summary: [language, draft.speed && draft.speed + '×', draft.volume && draft.volume + ' dB',
      draft.pitch && '音调 ' + draft.pitch].filter(Boolean).join(' · '),
    text: spoken(line), script: line.text,
  };
}

function historyRows(takes, canRestore) {
  return takes.map((take, i) => {
    const name = esc(take.voice.name);
    const summary = `<span class="take-copy"><span class="cut"><strong>${name}</strong><small> · ${esc(take.summary)}</small></span>
      <small class="cut">${esc(take.service)} · ${esc(take.text)}</small></span>`;
    // In the voice editor the entire row is replay-only. Never replace an open draft.
    return `<div class="take-card">
      <button type="button" data-replay="${i}" aria-label="回放 ${name}" title="${esc(take.text)}">
        <span class="take-state">${icon('play')}</span>${canRestore ? '' : summary}
      </button>
      ${canRestore ? `<button type="button" data-restore="${i}" aria-label="恢复试听 · ${name} · ${esc(take.text)}"
        title="恢复音色、台词和调音参数">${summary}</button>` : ''}
      <a class="icon take-download" href="${esc(take.url)}" download="${esc(take.clip.name)}"
        aria-label="下载试听 · ${name}" title="下载试听">${icon('download')}</a>
    </div>`;
  }).join('');
}

// The gallery and both voice editors share one in-memory preview text.
export function mountAudition(root, { draft, buildVoice, restoreTake, subtitle, serviceSelect = '', onExpired }) {
  const gallery = !!restoreTake;
  // A deleted last voice or an empty category must not strand prior takes.
  const historyOnly = !draft;
  root.classList.toggle('history-only', historyOnly);
  const line = state.test;
  const takes = line.takes ??= [];
  // 跟随正文 is a plan setting with the same sample as 中文. Keep it when inherited.
  const examples = line.language === languages[0] ? languages : languages.slice(1);
  const get = selector => root.querySelector(selector);
  root.innerHTML = `${historyOnly ? '<small role="status"></small>' : `<div class="listen-body">
    <div class="script-bar"><strong>${gallery ? '试听台词' : '合成试听 <small>可选</small>'}</strong>
      ${gallery ? serviceSelect : `<button type="button" class="link" id="recentTakes" aria-expanded="false"
        aria-controls="editorTakes" ${takes.length ? '' : 'hidden'}>${icon('history')}最近试听</button>`}
    </div>
    ${gallery ? '' : '<div id="editorTakes" class="take-list" hidden></div>'}
    <div class="sample-languages" role="group" aria-label="示例语言">
      ${examples.map(l => `<button type="button" data-language="${l}">${l}</button>`).join('')}
    </div>
    <textarea id="${gallery ? 'scriptText' : 'words'}" aria-label="试听台词" rows="2" maxlength="300"></textarea>
    <div class="script-meta">
      <small data-count class="cut"></small>
      <button type="button" class="link restore-line" hidden>恢复预设</button>
    </div>
    <small id="${gallery ? 'scriptStatus' : 'playerNote'}" role="status"></small>
  </div>`}
  ${gallery ? `<section id="takeHistory" aria-label="试听历史" hidden>
    <div class="take-heading"><strong>试听历史</strong><small></small><small>点记录恢复设置</small>
      <button type="button" class="link" id="clearHistory">清空</button></div>
    <div id="takes" class="take-list"></div></section>` : ''}
  <div class="listen-controls">
    ${historyOnly ? '<strong class="history-label">试听历史</strong>' : ''}
    ${gallery && !historyOnly ? `<div class="listen-title">
      <button type="button" class="listen-picked" aria-controls="auditionStage">
        <strong class="cut"></strong><small class="cut"></small>
      </button>
      <button type="button" class="listen-snippet" aria-label="编辑试听台词"><span class="cut"></span>${icon('pen')}</button>
      ${waveform}
    </div>` : waveform}
    <div class="listen-actions">
      ${historyOnly ? '' : `<small id="${gallery ? 'scriptHint' : 'dialogHint'}"></small>`}
      ${historyOnly ? '' : `<button type="button" class="btn ${gallery ? 'primary' : 'soft'}" id="${gallery ? 'scriptPlay' : 'play'}"
        aria-describedby="${gallery ? 'scriptHint' : 'dialogHint'}"></button>`}
      ${gallery ? '<button type="button" id="dockToggle" class="icon" aria-controls="auditionStage"></button>' : ''}
    </div>
  </div>
  ${gallery ? '' : `<div class="listen-options"><a id="download" hidden download>${icon('download')}下载</a></div>`}`;
  const textArea = get('textarea');
  const playBtn = get('.listen-actions .btn');
  const download = get('#download');
  const statusEl = get('[role=status]');
  const tray = get('.take-list');
  const historyPanel = get('#takeHistory');
  const restore = get('.restore-line');
  const phone = matchMedia('(max-width: 855px)');
  const studio = root.closest('#studio');
  let dockObserver;
  const showRegenerate = !historyOnly && bindRegenerate(get(gallery ? '.take-heading' : '.listen-options'), () => generate(true));
  let pending = false;
  let disposed = false;
  const active = () => !disposed && root.isConnected;
  const tell = text => {
    statusEl.textContent = text;
    if (gallery && phone.matches && !viewState.dockExpanded) message(text);
  };
  const audio = transport(root, render, tell);
  function renderHistory() {
    tray.innerHTML = tray.hidden ? '' : historyRows(takes, gallery);
    if (!gallery) {
      get('#recentTakes').hidden = !takes.length;
      return;
    }
    historyPanel.hidden = !takes.length;
    get('.take-heading small').textContent = takes.length ? takes.length + ' / ' + maxPreviewTakes : '';
  }
  // Keep the chosen recording in view without scrolling the surrounding player.
  function revealTake(take, scroll = tray.scrollTop) {
    if (!gallery || !tray.clientHeight) return;
    const card = tray.children[takes.indexOf(take)];
    if (!card) return;
    const top = card.getBoundingClientRect().top - tray.getBoundingClientRect().top + tray.scrollTop;
    tray.scrollTop = Math.min(top, Math.max(scroll, top + card.offsetHeight - tray.clientHeight));
  }
  function render() {
    if (!active()) return;
    for (const button of tray.querySelectorAll('[data-replay]')) {
      const take = takes[button.dataset.replay];
      if (!take) continue;
      const current = take === audio.take;
      const playing = current && audio.playing;
      button.disabled = pending;
      button.setAttribute('aria-current', String(current));
      button.setAttribute('aria-pressed', String(playing));
      button.setAttribute('aria-label', (playing ? '暂停 ' : '回放 ') + take.voice.name);
      button.firstElementChild.innerHTML = icon(playing ? 'pause' : 'play');
    }
    if (historyOnly) return;
    const voice = draft();
    const action = previewAction(voice, line, gallery);
    const previous = audio.playing || audio.paused ? audio.take : null;
    const count = Array.from(spoken(line)).length + ' 字';
    get('[data-count]').textContent = gallery ? count : count + ' · ' + serviceLabel(voice);
    get('.listen-actions > small').textContent = previous ?
      (audio.paused ? '已暂停' : '正在播放') + ' · ' + previous.voice.name + ' · ' + previous.summary : action.hint;
    restore.hidden = !line.text;
    playBtn.dataset.replay = String(action.replay);
    playBtn.disabled = pending || (!previous && action.disabled);
    playBtn.setAttribute('aria-busy', String(pending));
    const actionLabel = audio.playing ? '暂停' : audio.paused ? '继续' : action.label;
    const synth = !gallery && !previous && !action.replay;
    playBtn.classList.toggle('synthesize', synth);
    playBtn.innerHTML = pending ? '准备中…' : icon(synth ? 'spark' : audio.playing ? 'pause' : 'play') + actionLabel;
    showRegenerate(!pending && action.replay);
    for (const button of root.querySelectorAll('[data-language]'))
      button.setAttribute('aria-pressed', String(button.dataset.language === line.language));
    if (!gallery) return;
    for (const button of tray.querySelectorAll('[data-restore]')) button.disabled = pending;
    const sendsRecording = !previous && !action.replay && !!voice.sample_id;
    const fee = action.hint.includes('计费') && '可能计费';
    // Replaying a take never changes the source used by the adjacent Add button.
    get('.listen-picked strong').textContent = voice.name;
    const meta = get('.listen-picked small');
    if (sendsRecording) {
      meta.textContent = subtitle;
    } else if (previous && previous.voice.name !== voice.name) {
      meta.textContent = '回放 · ' + previous.voice.name;
    } else if (fee && !previous && subtitle) {
      // Keep the fee visible even when a long service name has to be truncated.
      meta.innerHTML = `<span class="cut">${esc(subtitle)} ·</span><span>${fee}</span>`;
    } else {
      const speed = voice.speed || 1;
      const info = previous ? [previous.service, previous.language] :
        [fee, subtitle, !fee && (speed !== 1 ? speed + '×' : line.language)];
      meta.textContent = info.filter(Boolean).join(' · ');
    }
    root.classList.toggle('sends-recording', sendsRecording);
    get('.listen-picked').title = previous?.text || voice.name + ' · ' + action.hint;
    get('.listen-snippet span').textContent = previous?.text || spoken(line);
  }
  function refreshDraft() {
    if (audio.take || pending) endSample();
    if (download) {
      download.hidden = true;
      download.removeAttribute('href');
    }
    statusEl.textContent = '';
    if (textArea) textArea.placeholder = example(line);
    render();
  }
  // Measure synchronously on selection too. The restored controls may
  // leave less room for the voice list above the dock.
  function measureDock() {
    if (!active()) return;
    if (phone.matches) studio.style.setProperty('--dock-height', root.offsetHeight + 'px');
    else studio.style.removeProperty('--dock-height');
  }
  if (gallery) {
    dockObserver = new ResizeObserver(measureDock);
    dockObserver.observe(root);
    get('#clearHistory').onclick = () => {
      clearPreviewHistory(line);
      if (historyOnly) {
        expand(false);
        root.hidden = true;
      }
      renderHistory();
      refreshDraft();
    };
    const toggle = get('#dockToggle');
    function expand(open) {
      viewState.dockExpanded = open;
      root.classList.toggle('expanded', open);
      if (open && audio.take) revealTake(audio.take);
      toggle.setAttribute('aria-expanded', String(open));
      get('.listen-picked')?.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? '收起试听面板' : historyOnly ? '展开试听历史' : '展开调音与试听');
      toggle.innerHTML = icon(open ? 'down' : 'up');
    }
    toggle.onclick = () => expand(!viewState.dockExpanded);
    if (!historyOnly) get('.listen-picked').onclick = toggle.onclick;
    if (!historyOnly) get('.listen-snippet').onclick = () => {
      expand(true);
      textArea.focus();
    };
    expand(viewState.dockExpanded);
    renderHistory();
  } else {
    get('#recentTakes').onclick = e => {
      tray.hidden = !tray.hidden;
      e.currentTarget.setAttribute('aria-expanded', String(!tray.hidden));
      renderHistory();
      render();
    };
  }

  tray.onclick = e => {
    const button = e.target.closest('button');
    if (!button || pending) return;
    if (button.hasAttribute('data-restore')) return restoreTake(takes[button.dataset.restore]);
    play(takes[button.dataset.replay]);
  };
  function play(take) {
    statusEl.textContent = '';
    if (download) {
      download.href = take.url;
      download.download = take.clip.name;
      download.hidden = false;
    }
    audio.play(take);
    render();
  }
  async function generate(force = false) {
    if (!active() || pending) return;
    if (!force && (audio.playing || audio.paused)) return play(audio.take);
    const voice = buildVoice();
    if (!voice) return tell(document.querySelector('#error')?.textContent || '请先选好语音服务和音色。');
    const replayOnly = !force && playBtn.dataset.replay === 'true';
    endSample();
    const generation = viewState.generation;
    const valid = () => active() && generation === viewState.generation;
    pending = true;
    render();
    try {
      const next = await requestPreview(voice, line, {
        valid, force, replayOnly, makeTake: result => makeTake(result, line, voice),
      });
      if (!next || !valid()) return;
      renderHistory();
      play(next);
      revealTake(next);
    } catch (err) {
      if (!valid()) return;
      if (err instanceof OnlineToneExpired) {
        discardOnlineDirectory(voice, onlineOriginFor(voice));
        if (gallery) message(err.message);
        else onExpired(err.message);
      } else tell('试听失败 · ' + previewError(err).slice(0, 180));
    } finally {
      if (active()) {
        if (!valid() && !audio.take) statusEl.textContent = '参数已改变，已停止本次试听。';
        pending = false;
        render();
      }
    }
  }
  if (!historyOnly) {
    get('.sample-languages').onclick = e => {
      const language = e.target.dataset.language;
      if (!language) return;
      line.languageChosen = true;
      if (line.language === language) return;
      line.language = language;
      refreshDraft();
    };
    restore.onclick = () => {
      textArea.value = line.text = '';
      refreshDraft();
      textArea.focus();
    };
    textArea.oninput = () => {
      line.text = textArea.value;
      refreshDraft();
    };
    playBtn.onclick = () => generate();
    textArea.value = line.text;
  }
  refreshDraft();
  return {
    render,
    refreshDraft,
    measureDock,
    revealTake,
    dispose() {
      disposed = true;
      if (dockObserver) {
        dockObserver.disconnect();
        studio.style.removeProperty('--dock-height');
      }
      audio.dispose();
    },
  };
}
