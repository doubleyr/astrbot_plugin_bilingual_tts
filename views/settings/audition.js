import { canReplay, example, previewBatch, previewError, singleLine, spoken } from './preview-audio.js';
import { montage } from './montage.js';
import { makeClip, endSample, transport, waveform } from './player.js';
import { esc, icon, message, opt } from './components.js';
import { state, viewState } from './store.js';
import { languages, cloneProtocol, controlsFor, needsTone, serviceLabel, usesText } from './models.js';

function previewAction(voice, rows) {
  const service = controlsFor(voice);
  if (!service || needsTone(voice)) return {
    disabled: true, replay: false, label: '试听',
    hint: service ? '请先选择音色。' : '选择语音服务后即可试听。',
  };
  const many = rows.length > 1;
  const replay = rows.every(row => canReplay(voice, row));
  const host = voice.tts_provider_id;
  const action = replay ? '回放' : host ? '核对并试听' : many ? '试听' : '合成试听';
  const hints = ['按原文朗读，不翻译。'];
  if (replay) hints.push('直接回放，不合成。');
  if (host) hints.push('先核对托管服务，有匹配缓存才回放，否则合成。');
  if (voice.sample_id)
    hints.push('合成会上传参考音频' + (usesText(cloneProtocol(voice)) ? '和原文' : '') + '。');
  if (service.protocol === 'minimax') hints.push('首次克隆可能另收费。');
  if (!replay && service.protocol !== 'edge_tts')
    hints.push(many ? '仅合成改动段，可能计费。' : '可能计费。');
  return { replay, label: many ? action + '全段' : action, hint: hints.join(''), disabled: false };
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
const ids = new WeakMap();
let nextId = 0;
function partId(part) {
  if (!ids.has(part)) ids.set(part, ++nextId);
  return ids.get(part);
}

function remember(takes, parts, rows, audio, draft) {
  const key = JSON.stringify([parts.map(partId), rows.slice(0, -1).map(row => row.pause)]);
  const existing = takes.find(item => item.key === key);
  if (existing) return existing;
  const language = rows.every(row => row.language === rows[0].language) ? rows[0].language : '多语言';
  const clip = makeClip(audio, draft, language);
  const take = {
    key, clip, url: URL.createObjectURL(clip.blob), voice: draft, service: serviceLabel(draft),
    summary: [language, draft.speed && draft.speed + '×', draft.volume && draft.volume + ' dB',
      draft.pitch && '音调 ' + draft.pitch].filter(Boolean).join(' · '),
    text: rows.map(spoken).join(' / '),
  };
  takes.unshift(take);
  let bytes = 0;
  const overflow = takes.findIndex(({ clip }, i) => {
    bytes += clip.blob.size;
    return i >= 20 || (i && bytes > 24 * 1024 * 1024);
  });
  if (overflow > 0) for (const old of takes.splice(overflow)) URL.revokeObjectURL(old.url);
  return take;
}

function historyRows(takes, gallery) {
  return takes.map((take, i) => `<div class="take-card">
    <button type="button" data-replay="${i}" aria-label="回放 ${esc(take.voice.name)}">
      <span class="take-state">${icon('play')}</span>
      <span><span class="cut"><strong>${esc(take.voice.name)}</strong> · ${esc(take.summary)}</span>
      <small class="cut">${esc(take.service)} · ${esc(take.text)}</small></span>
    </button>
    <a class="icon take-download" href="${esc(take.url)}" download="${esc(take.clip.name)}" aria-label="下载试听">${icon('download')}</a>
    ${gallery ? `<button type="button" class="icon" data-reuse="${i}" title="用此参数创建声音" aria-label="用此参数创建声音">${icon('plus')}</button>` : ''}
  </div>`).join('') || `<small class="empty-takes">${icon('headphones')} 还没有试听记录</small>`;
}

function scriptFields() {
  return `<div id="partList" aria-label="选择编辑片段"></div>
    <div id="partTools">
      <button type="button" id="partPlay" class="btn soft">试听本段</button>
      <button type="button" id="moveUp" class="icon" aria-label="上移本段">${icon('up')}</button>
      <button type="button" id="moveDown" class="icon" aria-label="下移本段">${icon('down')}</button>
      <button type="button" id="deletePart" class="icon" aria-label="删除本段">${icon('bin')}</button>
    </div>
    <div id="pauseRow">段后停顿<span class="pause-track"><input type="range" aria-label="段后停顿" id="pauseMs" min="0" max="2000" step="50"></span><output id="pauseLabel"></output></div>`;
}

// One editor for the gallery, the creation form and the plan dialog. Only
// the gallery can detach the single line into a multi-segment script.
export function mountAudition(root, { draft, buildVoice, createFrom, title, subtitle, line }) {
  const gallery = !!createFrom;
  const takes = state.test.takes ??= [];
  const script = gallery ? (state.test.script ??= { index: 0, rows: [singleLine()] })
    : { index: 0, rows: [line || singleLine()] };
  const { rows } = script;
  const get = selector => root.querySelector(selector);
  root.innerHTML = `<div class="listen-body">
    <div class="script-bar"><strong id="${gallery ? 'segmentLabel' : 'dialogLabel'}">${gallery ? '试听台词' : '合成试听'}</strong>
      <small data-count></small>
      ${line ? '<button type="button" class="link" data-reset-line>恢复预设</button>' : ''}
      ${gallery ? `<button type="button" class="link" id="addPart">${icon('plus')}加一段</button>` :
        `<span class="select-wrap"><select id="language" aria-label="示例语言">${languages.map(l => opt(l, l, l === rows[0].language)).join('')}</select>${icon('down')}</span>`}
    </div>
    ${gallery ? scriptFields() + `<div class="sample-languages" role="group" aria-label="示例语言">
      ${languages.slice(1).map(l => `<button type="button" data-language="${l}">${l}</button>`).join('')}</div>` : ''}
    <textarea id="${gallery ? 'scriptText' : 'words'}" aria-label="试听台词" rows="2" maxlength="300"></textarea>
    <small id="${gallery ? 'scriptStatus' : 'playerNote'}" role="status"></small>
  </div>
  <div class="listen-controls">
    ${waveform}
    <div class="listen-actions">
      ${gallery ? `<button type="button" class="listen-title" aria-controls="auditionStage">
        <span><strong class="cut">${esc(title)}</strong><small class="cut"></small></span><canvas aria-hidden="true"></canvas>
      </button>` : ''}
      <small id="${gallery ? 'scriptHint' : 'dialogHint'}"></small>
      <button type="button" class="btn primary" id="${gallery ? 'scriptPlay' : 'play'}"></button>
      ${gallery ? '<button type="button" id="dockToggle" class="icon"></button>' : ''}
    </div>
  </div>
  <div class="listen-options"><a id="${gallery ? 'resultDownload' : 'download'}" hidden download>${icon('download')}下载</a></div>
  ${gallery ? `<section id="takeHistory" aria-label="试听历史">
    <div class="take-heading">${icon('reset')}<strong>试听历史</strong><small></small>
      <button type="button" class="link" id="clearHistory">清空</button></div>
    <div id="takes"></div></section>` : line ?
      '<details class="recent-takes"><summary>最近试听</summary><div data-recent></div></details>' : ''}`;
  const textArea = get('textarea');
  const playBtn = get('.listen-actions .primary');
  const download = get('a[download]');
  const statusEl = get('[role=status]');
  const tray = get('#takes, [data-recent]');
  const partPlay = get('#partPlay');
  const phone = matchMedia('(max-width: 860px)');
  const showRegenerate = bindRegenerate(get('.listen-options'), () => generate(false, true));
  let pending = false;
  let disposed = false;
  const active = () => !disposed && root.isConnected;
  const tell = text => {
    statusEl.textContent = text;
    if (gallery && phone.matches && !viewState.dockExpanded) message(text);
  };
  const audio = transport(root, render, tell);
  function renderHistory() {
    if (!tray) return;
    tray.innerHTML = historyRows(gallery ? takes : takes.slice(0, 5), gallery);
    if (!gallery) return;
    get('#clearHistory').hidden = !takes.length;
    get('.take-heading small').textContent = takes.length || '';
  }
  function render() {
    if (!active()) return;
    const voice = draft();
    const action = previewAction(voice, rows);
    const many = rows.length > 1;
    const row = rows[script.index];
    get('[data-count]').textContent = Array.from(spoken(row)).length + ' 字';
    get('.listen-actions > small').textContent = action.hint;
    playBtn.dataset.replay = String(action.replay);
    playBtn.disabled = pending || (!audio.take && action.disabled);
    const actionLabel = audio.playing ? '暂停' : audio.paused ? '继续' : action.label;
    playBtn.innerHTML = pending ? '准备中…' : icon(audio.playing ? 'pause' : 'play') + actionLabel;
    showRegenerate(!pending && !many && (action.replay || (voice?.tts_provider_id && audio.take)));
    if (tray) for (const button of tray.querySelectorAll('[data-replay]')) {
      const playing = audio.playing && takes[button.dataset.replay] === audio.take;
      button.setAttribute('aria-pressed', String(playing));
      button.firstElementChild.innerHTML = icon(playing ? 'pause' : 'play');
    }
    if (!gallery) return;
    const warning = !action.replay && voice.sample_id ? '上传录音' +
      (usesText(cloneProtocol(voice)) ? '和原文' : '') : '';
    const previous = audio.playing || audio.paused ? audio.take : null;
    get('.listen-title strong').textContent = previous?.voice.name || title;
    get('.listen-title small').textContent = previous ? previous.service :
      [action.hint.includes('计费') && '可能计费', subtitle, warning].filter(Boolean).join(' · ');
    root.classList.toggle('sends-recording', !!warning && !previous);
    get('.listen-title').title = action.hint;
    for (const button of root.querySelectorAll('[data-language]'))
      button.setAttribute('aria-pressed', String(button.dataset.language === row.language));
    partPlay.dataset.replay = String(canReplay(voice, row));
    partPlay.textContent = partPlay.dataset.replay === 'true' ? '回放本段' : '试听本段';
    partPlay.disabled = pending || action.disabled;
    renderParts();
  }
  function refreshDraft() {
    endSample();
    download.hidden = true;
    download.removeAttribute('href');
    statusEl.textContent = '';
    textArea.placeholder = example(rows[script.index]);
    render();
  }
  function loadPart(index) {
    script.index = index;
    textArea.value = rows[index].text;
    refreshDraft();
  }
  function selectLanguage(language) {
    const row = rows[script.index];
    row.languageChosen = true;
    row.language = language;
    refreshDraft();
  }
  const list = get('#partList');
  const pause = get('#pauseMs');
  const tools = get('#partTools');
  const label = i => String(i + 1).padStart(2, '0');
  function renderParts() {
    const i = script.index;
    const many = rows.length > 1;
    root.querySelector('#segmentLabel').textContent = many ? '第 ' + (i + 1) + ' / ' + rows.length + ' 段' : '试听台词';
    textArea.placeholder = example(rows[i]);
    root.querySelector('#addPart').disabled = rows.length >= 4 || pending;
    list.hidden = tools.hidden = !many;
    list.innerHTML = many ? rows.map((row, j) => `<button type="button" data-part="${j}" aria-pressed="${i === j}" ${pending ? 'disabled' : ''}>
      <b>${label(j)}</b><span class="cut">${esc(spoken(row))}</span>
      <small>${esc(row.language)}${j + 1 < rows.length ? ' · ' + row.pause / 1000 + 's' : ''}</small></button>`).join('') : '';
    root.querySelector('#moveUp').disabled = pending || !i;
    root.querySelector('#moveDown').disabled = pending || i === rows.length - 1;
    root.querySelector('#deletePart').disabled = pending;
    root.querySelector('#pauseRow').hidden = i === rows.length - 1;
    pause.value = rows[i].pause;
    root.querySelector('#pauseLabel').textContent = (rows[i].pause / 1000).toFixed(2) + ' 秒';
  }
  if (gallery) {
    const fresh = language => ({ language, text: '', pause: 300 });
    list.onclick = event => {
      const btn = event.target.closest('[data-part]');
      if (btn && !pending) loadPart(Number(btn.dataset.part));
    };
    root.querySelector('#addPart').onclick = () => {
      if (rows.length >= 4 || pending) return;
      if (rows.length === 1) rows[0] = { ...rows[0] };
      rows.splice(script.index + 1, 0, fresh(rows[script.index].language));
      loadPart(script.index + 1);
      textArea.blur();
    };
    function move(offset) {
      const next = script.index + offset;
      if (!rows[next] || pending) return;
      rows.splice(next, 0, rows.splice(script.index, 1)[0]);
      loadPart(next);
    }
    root.querySelector('#moveUp').onclick = () => move(-1);
    root.querySelector('#moveDown').onclick = () => move(1);
    root.querySelector('#deletePart').onclick = () => {
      if (rows.length <= 1 || pending) return;
      const index = script.index;
      rows.splice(index, 1);
      if (rows.length === 1) state.test.single = rows[0];
      loadPart(Math.min(index, rows.length - 1));
    };
    pause.oninput = () => {
      rows[script.index].pause = Number(pause.value);
      refreshDraft();
    };

    get('.sample-languages').onclick = e => {
      if (e.target.dataset.language) selectLanguage(e.target.dataset.language);
    };
    partPlay.onclick = () => generate(true);
    tray.onclick = e => {
      const button = e.target.closest('button');
      if (!button || pending) return;
      if (button.hasAttribute('data-reuse')) {
        const { voice } = takes[button.dataset.reuse];
        if (voice.sample_id && !state.library.some(item => item.mime && item.id === voice.sample_id))
          return tell('原录音已删除，请重新选择录音。');
        return createFrom(voice);
      }
      play(takes[button.dataset.replay]);
    };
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
      toggle.setAttribute('aria-label', open ? '收起试听面板' : '展开试听面板');
      toggle.innerHTML = icon(open ? 'down' : 'up');
    }
    toggle.onclick = get('.listen-title').onclick = () => expand(!viewState.dockExpanded);
    expand(viewState.dockExpanded);
    renderHistory();
  } else {
    get('#language').onchange = e => selectLanguage(e.target.value);
    if (line) {
      get('[data-reset-line]').onclick = () => {
        line.text = '';
        loadPart(0);
      };
      tray.onclick = event => {
        const target = event.target.closest('[data-replay]');
        if (target && !pending) play(takes[target.dataset.replay]);
      };
      renderHistory();
    }
  }

  textArea.oninput = () => {
    rows[script.index].text = textArea.value;
    refreshDraft();
  };
  function play(take) {
    download.href = take.url;
    download.download = take.clip.name;
    download.hidden = false;
    audio.play(take);
  }
  async function generate(single, force = false) {
    if (!active() || pending) return;
    if (!single && !force && (audio.playing || audio.paused)) return play(audio.take);
    const voice = buildVoice();
    if (!voice) return tell(document.querySelector('#error')?.textContent || '请先选好语音服务和音色。');
    const batch = single ? [rows[script.index]] : rows.slice();
    const replayOnly = !force && (single ? partPlay : playBtn).dataset.replay === 'true';
    endSample();
    const generation = viewState.generation;
    const valid = () => active() && generation === viewState.generation;
    pending = true;
    render();
    let step = '';
    try {
      const result = await previewBatch(voice, batch, {
        valid, force, replayOnly,
        onPart(row) {
          step = rows.length > 1 ? '第 ' + (rows.indexOf(row) + 1) + ' 段' : '';
          statusEl.textContent = replayOnly ? '' : '正在准备' + step + '…';
        },
      });
      if (!result || !valid()) return;
      const { parts } = result;
      step = '拼接';
      const data = parts.length === 1 ? parts[0] : await montage(parts, batch);
      if (!valid()) return;
      if (line) state.test.editorPreview = line;
      const next = remember(takes, parts, batch, data, voice);
      renderHistory();
      statusEl.textContent = '';
      play(next);
    } catch (err) {
      if (valid()) {
        let reason = previewError(err);
        if (step === '拼接' && /decode|AudioContext/i.test(reason)) reason = '浏览器无法解码，请换用 WAV 或 MP3。';
        tell(step + '试听失败 · ' + reason.slice(0, 180));
      }
    } finally {
      if (active()) {
        if (!valid() && !audio.take) statusEl.textContent = '参数已改变，已停止本次试听。';
        pending = false;
        render();
      }
    }
  }
  playBtn.onclick = () => generate(false);
  loadPart(script.index);
  return {
    refreshDraft,
    dispose() {
      disposed = true;
      audio.dispose();
    },
  };
}
