import { canReplay, example, previewError, requestPreview, spoken } from './preview-audio.js';
import { makeClip, endSample, transport, waveform } from './player.js';
import { esc, icon, message } from './components.js';
import { state, viewState } from './store.js';
import { languages, cloneProtocol, controlsFor, needsTone, serviceLabel, usesText } from './models.js';

function previewAction(voice, line) {
  const service = controlsFor(voice);
  if (!service || needsTone(voice)) return {
    disabled: true, replay: false, label: '试听',
    hint: service ? '请先选择音色。' : '选择语音服务后即可试听。',
  };
  if (canReplay(voice, line)) return {
    disabled: false, replay: true, label: '回放', hint: '直接播放上次合成的音频，不会重新合成。',
  };
  const hints = ['按原文朗读，不翻译。'];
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

// Keep local takes independent of the synthesis cache. Never persist scripts,
// audio or signed links, and don't retain the service's request or credentials.
const takeUrls = new WeakMap();
function remember(takes, audio, line, draft) {
  const url = takeUrls.get(audio);
  const existing = takes.find(item => item.url === url);
  if (existing) return existing;
  const { language } = line;
  const clip = makeClip(audio, draft, language);
  const take = {
    clip, url: URL.createObjectURL(clip.blob), voice: draft, service: serviceLabel(draft), language,
    summary: [language, draft.speed && draft.speed + '×', draft.volume && draft.volume + ' dB',
      draft.pitch && '音调 ' + draft.pitch].filter(Boolean).join(' · '),
    text: spoken(line),
  };
  takeUrls.set(audio, take.url);
  takes.unshift(take);
  let bytes = 0;
  const overflow = takes.findIndex(({ clip }, i) => {
    bytes += clip.blob.size;
    return i >= 20 || (i && bytes > 24 * 1024 * 1024);
  });
  if (overflow > 0) for (const old of takes.splice(overflow)) URL.revokeObjectURL(old.url);
  return take;
}

function historyRows(takes, allowReuse) {
  return takes.map((take, i) => `<div class="take-card">
    <button type="button" data-replay="${i}" aria-label="回放 ${esc(take.voice.name)}" title="${esc(take.text)}">
      <span class="take-state">${icon('play')}</span>
      <span><span class="cut"><strong>${esc(take.voice.name)}</strong><small> · ${esc(take.summary)}</small></span>
      <small class="cut">${esc(take.service)} · ${esc(take.text)}</small></span>
    </button>
    <a class="icon take-download" href="${esc(take.url)}" download="${esc(take.clip.name)}" aria-label="下载试听">${icon('download')}</a>
    ${allowReuse ? `<button type="button" class="icon" data-reuse="${i}" title="用此参数创建声音" aria-label="用此参数创建声音">${icon('plus')}</button>` : ''}
  </div>`).join('') || `<small class="empty-takes">${icon('headphones')} 还没有试听记录</small>`;
}

// The gallery and both voice editors share one in-memory preview text.
export function mountAudition(root, { draft, buildVoice, createFrom, title, subtitle, serviceSelect = '' }) {
  const gallery = !!createFrom;
  const line = state.test;
  const takes = line.takes ??= [];
  // 跟随正文 is a plan setting with the same sample as 中文. Keep it when inherited.
  const examples = line.language === languages[0] ? languages : languages.slice(1);
  const get = selector => root.querySelector(selector);
  root.innerHTML = `<div class="listen-body">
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
  </div>
  <div class="listen-controls">
    ${gallery ? `<div class="listen-title">
      <button type="button" class="listen-picked" aria-controls="auditionStage">
        <strong class="cut">${esc(title)}</strong><small class="cut"></small>
      </button>
      <button type="button" class="listen-snippet" aria-label="编辑试听台词"><span class="cut"></span>${icon('pen')}</button>
      ${waveform}
    </div>` : waveform}
    <div class="listen-actions">
      <small id="${gallery ? 'scriptHint' : 'dialogHint'}"></small>
      <button type="button" class="btn ${gallery ? 'primary' : 'soft'}" id="${gallery ? 'scriptPlay' : 'play'}"
        aria-describedby="${gallery ? 'scriptHint' : 'dialogHint'}"></button>
      ${gallery ? '<button type="button" id="dockToggle" class="icon" aria-controls="auditionStage"></button>' : ''}
    </div>
  </div>
  <div class="listen-options"><a id="${gallery ? 'resultDownload' : 'download'}" hidden download>${icon('download')}下载</a></div>
  ${gallery ? `<section id="takeHistory" aria-label="试听历史">
    <div class="take-heading">${icon('history')}<strong>试听历史</strong><small></small>
      <button type="button" class="link" id="clearHistory">清空</button></div>
    <div id="takes" class="take-list"></div></section>` : ''}`;
  const textArea = get('textarea');
  const playBtn = get('.listen-actions .btn');
  const download = get('a[download]');
  const statusEl = get('[role=status]');
  const tray = get('.take-list');
  const restore = get('.restore-line');
  const phone = matchMedia('(max-width: 855px)');
  const showRegenerate = bindRegenerate(get('.listen-options'), () => generate(true));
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
    get('#clearHistory').hidden = !takes.length;
    get('.take-heading small').textContent = takes.length || '';
  }
  function render() {
    if (!active()) return;
    const voice = draft();
    const action = previewAction(voice, line);
    const previous = audio.playing || audio.paused ? audio.take : null;
    const count = Array.from(spoken(line)).length + ' 字';
    get('[data-count]').textContent = gallery ? count : count + ' · ' + serviceLabel(voice);
    get('.listen-actions > small').textContent = previous ?
      (audio.paused ? '已暂停' : '正在播放') + ' · ' + previous.voice.name + ' · ' + previous.summary : action.hint;
    restore.hidden = !line.text;
    playBtn.dataset.replay = String(action.replay);
    playBtn.disabled = pending || (!previous && action.disabled);
    const actionLabel = audio.playing ? '暂停' : audio.paused ? '继续' : action.label;
    const synth = !gallery && !previous && !action.replay;
    playBtn.classList.toggle('synthesize', synth);
    playBtn.innerHTML = pending ? '准备中…' : icon(synth ? 'spark' : audio.playing ? 'pause' : 'play') + actionLabel;
    showRegenerate(!pending && action.replay);
    for (const button of root.querySelectorAll('[data-language]'))
      button.setAttribute('aria-pressed', String(button.dataset.language === line.language));
    for (const button of tray.querySelectorAll('[data-replay]')) {
      const playing = audio.playing && takes[button.dataset.replay] === audio.take;
      button.disabled = pending;
      button.setAttribute('aria-pressed', String(playing));
      button.firstElementChild.innerHTML = icon(playing ? 'pause' : 'play');
    }
    if (!gallery) return;
    const warning = !action.replay && voice.sample_id ? '上传录音' +
      (usesText(cloneProtocol(voice)) ? '和原文' : '') : '';
    const fee = action.hint.includes('计费') && '可能计费';
    const picked = warning && subtitle ? subtitle + ' · ' + title : title;
    get('.listen-picked strong').textContent = previous?.voice.name || picked;
    const meta = get('.listen-picked small');
    // Keep the fee visible even when a long service name has to be truncated.
    if (fee && !warning && !previous && subtitle) {
      meta.innerHTML = `<span class="cut">${esc(subtitle)}</span><span>· ${fee}</span>`;
    } else {
      const speed = voice.speed || 1;
      const info = previous ? [previous.service, previous.language] :
        [fee, warning, !warning && subtitle, !fee && line.language, !fee && speed !== 1 && speed + '×'];
      meta.textContent = info.filter(Boolean).join(' · ');
    }
    root.classList.toggle('sends-recording', !!warning && !previous);
    get('.listen-picked').title = previous?.text || picked + ' · ' + action.hint;
    get('.listen-snippet span').textContent = previous?.text || spoken(line);
  }
  function refreshDraft() {
    endSample();
    download.hidden = true;
    download.removeAttribute('href');
    statusEl.textContent = '';
    textArea.placeholder = example(line);
    render();
  }
  if (gallery) {
    get('#clearHistory').onclick = () => {
      refreshDraft();
      for (const take of takes.splice(0)) URL.revokeObjectURL(take.url);
      renderHistory();
    };
    const toggle = get('#dockToggle');
    function expand(open) {
      viewState.dockExpanded = open;
      root.classList.toggle('expanded', open);
      toggle.setAttribute('aria-expanded', String(open));
      get('.listen-picked').setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? '收起试听面板' : '展开试听面板');
      toggle.innerHTML = icon(open ? 'down' : 'up');
    }
    toggle.onclick = get('.listen-picked').onclick = () => expand(!viewState.dockExpanded);
    get('.listen-snippet').onclick = () => {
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
    if (button.hasAttribute('data-reuse')) {
      const take = takes[button.dataset.reuse];
      line.language = take.language;
      line.languageChosen = true;
      textArea.value = line.text = take.text === example(line) ? '' : take.text;
      refreshDraft();
      return createFrom(take.voice);
    }
    play(takes[button.dataset.replay]);
  };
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
  function play(take) {
    statusEl.textContent = '';
    download.href = take.url;
    download.download = take.clip.name;
    download.hidden = false;
    audio.play(take);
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
      const result = await requestPreview(voice, line, { valid, force, replayOnly });
      if (!result || !valid()) return;
      const next = remember(takes, result, line, voice);
      renderHistory();
      play(next);
    } catch (err) {
      if (valid()) tell('试听失败 · ' + previewError(err).slice(0, 180));
    } finally {
      if (active()) {
        if (!valid() && !audio.take) statusEl.textContent = '参数已改变，已停止本次试听。';
        pending = false;
        render();
      }
    }
  }
  playBtn.onclick = () => generate();
  textArea.value = line.text;
  refreshDraft();
  return {
    refreshDraft,
    dispose() {
      disposed = true;
      audio.dispose();
    },
  };
}
