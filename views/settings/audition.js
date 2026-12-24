import { exampleLine } from './lines.js';
import { montage } from './montage.js';
import { makeClip, decodeClip, endSample } from './player.js';
import { $, esc, icon, message, opt } from './components.js';
import { state, viewState } from './store.js';
import { controlsFor, modelFor, needsTone, sharedModel } from './models.js';
import { bounded, bridge } from './bridge.js';

const kinds = {
  instruction: '自然语言指令',
  enum: '枚举情绪',
  legacy: '互斥标签',
  scale: '情绪强度',
  ssml: 'SSML 风格',
  tag: '句首情绪标签',
  none: '无情绪控制',
};

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '0.0s';
  return sec.toFixed(1) + 's';
}

export function mountInlineAudition(container, getDraft, { buildVoice, ordinaryPayload, previewHint, setTuning, onStateChange } = {}) {
  const catalog = state.expressionCatalog;
  if (!container || !catalog?.emotions) return null;
  const { defaults, emotions, styles } = catalog;

  const keys = Object.keys(emotions);
  const original = getDraft().emotion_tuning || {};
  let adjustments = original;
  const tuning = key => adjustments[key] || {};
  const paramsFor = key => ({
    ...defaults, mode: 'fixed', enabled: !!key,
    emotion: key || defaults.emotion, ...tuning(key),
  });
  const fresh = language => ({ language, text: '', selected: '', params: paramsFor(''), pause: 300 });
  const example = row => exampleLine(state.samples, row.language, row.selected);
  const spoken = row => row.text.trim() || example(row);
  const script = state.test.script ??= { index: 0, rows: [fresh(state.test.language)] };
  const { rows } = script;
  for (const row of rows) row.params = paramsFor(row.selected);
  const draft = rows[script.index];
  const cache = new WeakMap();
  let selected = draft.selected;
  let pending = false;
  const phone = matchMedia('(max-width: 860px)');
  const tell = (msg) => {
    statusEl.textContent = msg;
    if (phone.matches) message(msg);
  };
  const takes = [];
  let pinned = null;
  let latest = null;
  let timer = null;
  let revision = 0;
  let edit = 0;
  let activeAudio = null;

  const field = (id, label, labels) => `<label class="field"><span>${label}</span><div class="select-wrap">
    <select id="${id}">${Object.entries(labels).map(([k, v]) => opt(k, v, false)).join('')}</select>${icon('down')}</div></label>`;

  const slider = (id, label, min, max, centerMark = false) => `<div class="aud-slider-row">
    <span>${label}</span>
    <div class="aud-single-wrap">
      <div class="aud-single-rail">
        ${centerMark ? '<span class="dual-center-mark" aria-hidden="true"></span>' : ''}
        <div class="aud-single-fill" id="${id}Fill"></div>
      </div>
      <input type="range" class="aud-single-input" aria-label="调节${label}" min="${min}" max="${max}" id="${id}" step="1">
    </div>
    <span class="numeric"><input id="${id}Out" aria-label="${label}" type="number" inputmode="decimal"
      min="${min / (centerMark ? 100 : 1)}" max="${max / (centerMark ? 100 : 1)}" step="${centerMark ? '.01' : '1'}">
      <small>${centerMark ? '×' : '%'}</small></span>
  </div>`;

  container.innerHTML = `<div id="exAudition" class="aud-expr-wrap">
    <div class="script-bar">
      <strong id="segmentLabel"></strong>
      <button type="button" class="link" id="addPart">${icon('plus')}添加下一段</button>
    </div>
    <div id="partList" aria-label="选择编辑片段"></div>
    <div class="script-editor">
      <div id="scriptHeader">
        <button type="button" id="phoneScene" aria-haspopup="dialog" aria-controls="studioPicker">
          <span class="cut" id="exSceneLabel"></span>${icon('down')}
        </button>
      </div>
      <textarea id="exText" aria-label="试听台词" maxlength="300" rows="2"></textarea>
      <div id="partTools">
        <button type="button" id="partPlay" class="btn soft">${icon('logo')}生成本段</button>
        <button type="button" id="moveUp" class="icon" aria-label="上移本段">${icon('up')}</button>
        <button type="button" id="moveDown" class="icon" aria-label="下移本段">${icon('down')}</button>
        <button type="button" id="deletePart" class="icon" aria-label="删除本段">${icon('bin')}</button>
      </div>
      <div id="pauseRow">段后停顿<span class="pause-track"><input type="range" aria-label="段后停顿" id="pauseMs" min="0" max="2000" step="50"></span><output id="pauseLabel"></output></div>
      <small id="scriptHint"></small>
    </div>
    <details class="ex-allowed" id="exFineTune" ${viewState.exprFineTuneOpen ? 'open' : ''}>
      <summary>
        <span class="ex-drawer-left cut"><span>情绪参数</span><span class="ex-tag-mini cut" id="exFineSummary"></span></span>
        ${icon('down')}
      </summary>
      <div class="ex-drawer-body">
        <div class="tune-header"><strong id="tuneLabel"></strong>
          <button type="button" class="link" id="restoreEmotion">还原此情绪</button>
        </div>
        ${field('exStyle', '表达风格', { '': '默认', ...styles })}
        <div class="aud-sliders">${slider('exIntensity', '情绪强度', 0, 100)}${slider('exSpeed', '语速倍率', 80, 120, true)}</div>
      </div>
    </details>
    <div class="ex-result">
      <div class="ex-result-head"><strong>生效参数</strong><span class="ex-result-kind" id="exKindBadge">检测中</span></div>
      <div id="exEffect" role="status"></div>
    </div>
    <div class="aud-actions">
      <button type="button" class="btn primary" id="exPlay">${icon('play')}播放试听</button>
    </div>
    <div id="exStatus" role="status"></div>
    <section id="takeHistory" aria-label="A/B 对比">
      <div class="take-heading"><strong>A/B 对比</strong><small id="takeHint" role="status">生成试听后可在这里对比</small></div>
      <div id="exTakes"></div>
    </section>
  </div>`;

  const root = container.querySelector('#exAudition');
  const history = root.querySelector('#takeHistory');
  const tray = history.querySelector('#exTakes');
  const textArea = root.querySelector('#exText');
  const playBtn = root.querySelector('#exPlay');
  const effect = root.querySelector('#exEffect');
  const kindBadge = root.querySelector('#exKindBadge');
  const statusEl = root.querySelector('#exStatus');
  const fineTuneEl = root.querySelector('#exFineTune');
  const reset = root.querySelector('#restoreEmotion');

  const editor = $('#voice-name');
  let disposed = false;
  const active = () => !disposed && root.isConnected && editor.isConnected;
  const current = () => ({
    ...defaults,
    enabled: !!selected,
    mode: 'fixed',
    emotion: selected || defaults.emotion,
    style: root.querySelector('#exStyle').value,
    intensity: Number(root.querySelector('#exIntensity').value) / 100,
    speed: Number(root.querySelector('#exSpeed').value) / 100,
  });

  const remember = () => {
    Object.assign(rows[script.index], { selected, params: current(), text: textArea.value });
    renderScript();
  };
  const list = root.querySelector('#partList');
  const pause = root.querySelector('#pauseMs');
  const partPlay = root.querySelector('#partPlay');
  const label = i => String(i + 1).padStart(2, '0');
  const languageControl = $('#language').parentElement;
  root.querySelector('#scriptHeader').prepend(languageControl);
  const tools = root.querySelector('#partTools');
  function renderScript() {
    const i = script.index;
    const many = rows.length > 1;
    root.querySelector('#segmentLabel').textContent = many ? '第 ' + (i + 1) + ' / ' + rows.length + ' 段' : '试听台词';
    textArea.placeholder = example(rows[i]);
    root.querySelector('#addPart').disabled = rows.length >= 4 || pending;
    list.hidden = tools.hidden = !many;
    list.innerHTML = many ? rows.map((row, j) => `<button type="button" data-part="${j}" aria-pressed="${i === j}" ${pending ? 'disabled' : ''}>
      <b>${label(j)}</b><span class="cut">${esc(spoken(row))}</span>
      <small>${esc(row.language)} · ${esc(row.selected ? emotions[row.params.emotion] : '原声')}${j + 1 < rows.length ? ' · ' + row.pause / 1000 + 's' : ''}</small></button>`).join('') : '';
    root.querySelector('#moveUp').disabled = pending || !i;
    root.querySelector('#moveDown').disabled = pending || i === rows.length - 1;
    root.querySelector('#deletePart').disabled = pending;
    root.querySelector('#pauseRow').hidden = i === rows.length - 1;
    pause.value = rows[i].pause;
    root.querySelector('#pauseLabel').textContent = (rows[i].pause / 1000).toFixed(2) + ' 秒';
    root.querySelector('#scriptHint').textContent = previewHint() || (many ? '逐段合成，可能多次计费。' : '');
    if (!pending) playBtn.innerHTML = icon('logo') + (many ? '生成全段试听' : '生成试听');
    partPlay.disabled = pending;
  }
  function loadPart(index) {
    script.index = index;
    const row = rows[index];
    selected = row.selected;
    textArea.value = row.text;
    $('#language').value = state.test.language = row.language;
    restore(paramsFor(selected));
  }
  list.onclick = event => {
    const btn = event.target.closest('[data-part]');
    if (btn && !pending) loadPart(Number(btn.dataset.part));
  };
  root.querySelector('#addPart').onclick = () => {
    if (rows.length >= 4 || pending) return;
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
    loadPart(Math.min(index, rows.length - 1));
  };
  pause.oninput = () => {
    rows[script.index].pause = Number(pause.value);
    invalidateTake();
    renderScript();
  };

  function choices() {
    const choice = (key, title, detail) => `<button type="button" data-pick="${esc(key)}" aria-pressed="${selected === key}">
      <span>${esc(title)}</span>
      ${detail ? '<small>' + esc(detail) + '</small>' : ''}</button>`;
    return `<div class="preset-options">
      ${choice('', '原声', '')}
      ${keys.map(key => {
        const p = paramsFor(key);
        const fields = tuning(key);
        const detail = [styles[fields.style], fields.intensity != null && Math.round(p.intensity * 100) + '%',
          fields.speed != null && p.speed.toFixed(2) + '×'].filter(Boolean).join(' · ');
        return choice(key, emotions[key] + (detail ? '*' : ''), detail);
      }).join('')}
    </div>`;
  }

  function select(key) {
    if (key && !keys.includes(key)) return;
    selected = key;
    restore(paramsFor(key));
  }

  function updateEmotion(fields) {
    if (!selected) return;
    setTuning(selected, fields);
    adjustments = getDraft().emotion_tuning;
    for (const row of rows) {
      if (row.selected === selected) row.params = paramsFor(selected);
    }
    restore(paramsFor(selected));
  }
  reset.onclick = () => updateEmotion({});
  const controlsByField = [['exStyle','style'], ['exIntensity','intensity'], ['exSpeed','speed']];
  for (const [id, key] of controlsByField) {
    const slider = root.querySelector('#' + id);
    slider.oninput = () => {
      const fields = { ...tuning(selected) };
      const value = current()[key];
      if (value === defaults[key] && original[selected]?.[key] !== value) delete fields[key];
      else fields[key] = value;
      updateEmotion(fields);
    };
    if (key === 'style') continue;
    const number = root.querySelector('#' + id + 'Out');
    const scale = key === 'speed' ? 100 : 1;
    number.oninput = () => {
      if (!number.value || !number.validity.valid) return;
      slider.value = String(Math.round(number.valueAsNumber * scale));
      slider.oninput();
    };
    number.onblur = () => {
      if (!number.value && !number.validity.badInput) {
        slider.value = String(Math.round(defaults[key] * 100));
        slider.oninput();
      }
      number.value = (Number(slider.value) / scale).toFixed(scale === 100 ? 2 : 0);
    };
    number.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        number.blur();
      }
    };
  }

  function syncNumbers() {
    for (const id of ['exIntensity', 'exSpeed']) {
      const slider = root.querySelector('#' + id);
      const number = root.querySelector('#' + id + 'Out');
      number.disabled = slider.disabled;
      if (number !== document.activeElement)
        number.value = id === 'exSpeed' ? (Number(slider.value) / 100).toFixed(2) : slider.value;
    }
  }

  function buildPayload(draftExpr, voice = getDraft()) {
    if (!voice) return null;
    // The editor's per-service draft map is local UI state, never bridge data.
    const { drafts, emotion_tuning, ...v } = voice;
    const m = modelFor(v);
    if (!m) v.model_id = sharedModel(v);
    const body = { expression_test: draftExpr, voice_draft: v };
    if (m) body.custom_tts_model = m;
    if (v.id) body.voice_ref = v.id;
    return body;
  }

  function updateSliderFills(r) {
    const intPct = Math.round(r.intensity * 100);
    syncNumbers();
    const intFill = root.querySelector('#exIntensityFill');
    if (intFill) {
      intFill.style.left = '0%';
      intFill.style.width = intPct + '%';
    }

    const spdPos = ((r.speed - 0.8) / 0.4) * 100;
    const spdFill = root.querySelector('#exSpeedFill');
    if (spdFill) {
      spdFill.style.left = Math.min(50, spdPos).toFixed(2) + '%';
      spdFill.style.width = Math.abs(spdPos - 50).toFixed(2) + '%';
    }
    const fineSum = [
      emotions[r.emotion],
      r.style ? styles[r.style] : '',
      intPct + '%',
      r.speed.toFixed(2) + '×',
    ].filter(Boolean).join(' · ');
    const sumEl = root.querySelector('#exFineSummary');
    if (sumEl) sumEl.textContent = fineSum;
  }

  function invalidateTake() {
    edit++;
    if (!pending) statusEl.textContent = '';
    if (activeAudio) stopTakes();
  }

  function paint() {
    if (!active()) return;
    const r = current();
    updateSliderFills(r);

    const emotionButton = root.querySelector('#phoneScene');
    emotionButton.value = selected;
    emotionButton.setAttribute('aria-label', '情绪，' + (emotions[selected] || '原声'));
    root.querySelector('#exSceneLabel').textContent = emotions[selected] || '原声';
    root.querySelector('#tuneLabel').textContent = emotions[selected] || '';
    fineTuneEl.hidden = !selected;
    const edits = tuning(selected);
    reset.disabled = !Object.keys(edits).length;
    fineTuneEl.querySelector('.ex-drawer-left > span').textContent = reset.disabled ? '情绪参数' : '情绪参数*';
    for (const [name, key] of controlsByField) {
      root.querySelector('#' + name).closest('label, .aud-slider-row').classList.toggle('adjusted', key in edits);
    }
    effect.parentNode.hidden = !selected;
    remember();

    if (active()) onStateChange?.();

    invalidateTake();
    clearTimeout(timer);
    const seq = ++revision;
    const v = getDraft?.();
    const controls = v && controlsFor(v);
    if (!controls || needsTone(v)) {
      effect.parentNode.classList.add('is-warning');
      kindBadge.textContent = '待配置';
      effect.innerHTML = `<small>${!controls ? '请先在调音台选择语音服务。' : '请先在调音台选择有效音色。'}</small>`;
      for (const [id] of controlsByField) root.querySelector('#' + id).disabled = true;
      syncNumbers();
      playBtn.disabled = true;
      return;
    }
    playBtn.disabled = pending;
    effect.innerHTML = '<small>核对生效参数中…</small>';
    timer = setTimeout(async () => {
      if (!active()) return;
      const body = buildPayload(r);
      if (!body) return;
      try {
        const res = await bounded(bridge.apiPost('tts/preview', body));
        if (!active() || revision !== seq) return;
        const d = res?.delivery;
        if (!d) throw Error(res?.message || '');
        const constrained = d.locked || d.locked_strength || d.kind === 'none' || !d.can_speed;
        effect.parentNode.classList.toggle('is-warning', !!constrained);
        kindBadge.textContent = kinds[d.kind] || '生效';
        const tags = [
          d.emotion,
          d.can_speed && d.speed.toFixed(2) + '×',
          ...Object.entries(d.strength || {}).map(([k, val]) => k + ' ' + val),
        ].filter(Boolean);
        effect.innerHTML = `<div class="ex-result-tags">${
          tags.length ? tags.map((t) => `<span class="ex-result-tag">${esc(t)}</span>`).join('') : '<span class="ex-result-tag">按默认参数朗读</span>'
        }</div>${d.notes?.length ? `<small>${esc(d.notes.join('。'))}</small>` : ''}`;
        root.querySelector('#exStyle').disabled = d.locked || d.kind !== 'instruction';
        root.querySelector('#exIntensity').disabled = d.locked || d.locked_strength || !['instruction', 'ssml', 'scale'].includes(d.kind);
        root.querySelector('#exSpeed').disabled = !d.can_speed;
        syncNumbers();
        root.querySelector('#exFineSummary').textContent = [
          d.emotion, d.can_speed && '实际 ' + d.speed.toFixed(2) + '×',
        ].filter(Boolean).join(' · ') || '按服务默认参数朗读';
      } catch (err) {
        if (active() && seq === revision) {
          effect.parentNode.classList.add('is-warning');
          for (const [id] of controlsByField) root.querySelector('#' + id).disabled = true;
          syncNumbers();
          kindBadge.textContent = '待检查';
          effect.innerHTML = `<small>${esc(err?.message || '请检查当前声音的服务和音色。')}</small>`;
        }
      }
    }, 150);
  }

  function restore(r) {
    root.querySelector('#exStyle').value = r.style;
    root.querySelector('#exIntensity').value = Math.round(r.intensity * 100);
    root.querySelector('#exSpeed').value = Math.round(r.speed * 100);
    paint();
  }

  function stopTakes() {
    if (activeAudio) {
      activeAudio.pause();
      activeAudio = null;
    }
    const bar = $('#dockProgressBar');
    if (bar) bar.style.width = '0%';
    tray.querySelectorAll('.take-card').forEach((card) => {
      card.classList.remove('is-playing');
      const btn = card.querySelector('.take-play-btn');
      if (btn) btn.innerHTML = icon('play');
    });
    if (active()) onStateChange?.();
  }

  function drawComparison() {
    const longest = Math.max(0, ...takes.map(t => t.wave?.duration || 0));
    if (!longest) return;
    takes.forEach((t, i) => {
      if (!t.wave) return;
      const canvas = tray.children[i]?.querySelector('canvas');
      if (!canvas) return;
      const { peaks, duration } = t.wave;
      canvas.parentElement.style.width = 100 * duration / longest + '%';
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = getComputedStyle(canvas).color;
      // Both rows use full-scale PCM and the same number of seconds per pixel.
      for (let x = 0; x < peaks.length; x++) {
        const h = Math.max(1, Math.round(peaks[x] * 40));
        ctx.fillRect(x, 40 - h, 1, 2 * h);
      }
    });
  }

  async function prepareWave(t) {
    if (t.wave) return;
    try {
      const buffer = await decodeClip(t.clip);
      if (!takes.includes(t) || disposed) return;
      const peaks = new Float32Array(600);
      for (let c = 0; c < buffer.numberOfChannels; c++) {
        const samples = buffer.getChannelData(c);
        for (let j = 0; j < samples.length; j++) {
          const bin = Math.floor(j * peaks.length / samples.length);
          peaks[bin] = Math.max(peaks[bin], Math.abs(samples[j]));
        }
      }
      t.wave = { peaks, duration: buffer.duration };
      drawComparison();
    } catch {
      const card = tray.children[takes.indexOf(t)];
      if (card && !disposed) card.querySelector('.take-wave').textContent = '波形不可用';
    }
  }

  function syncPins() {
    const fixed = takes.indexOf(pinned);
    history.querySelector('#takeHint').textContent = fixed >= 0
      ? (fixed ? '已固定 B，下次更新 A' : '已固定 A，下次更新 B')
      : takes.length === 1 ? '再生成一条即可对比' : '可固定一条作为基准';
    tray.querySelectorAll('.take-pin').forEach((btn, i) => {
      const held = i === fixed;
      const label = i ? 'B' : 'A';
      btn.setAttribute('aria-pressed', String(held));
      btn.setAttribute('aria-label', (held ? '取消固定 ' : '固定 ') + label);
      btn.innerHTML = icon('pin') + (held ? '已固定' : '固定');
    });
  }

  function renderTakes() {
    tray.replaceChildren();
    takes.forEach((t, idx) => {
      const summary = t.count > 1 ? t.sequence : !t.selected ? t.language + ' · 原声' : [t.language, emotions[t.selected], ...t.settings]
        .filter(Boolean)
        .join(' · ');
      const label = idx === 0 ? 'A' : 'B';
      const card = document.createElement('div');
      card.className = 'take-card';
      card.innerHTML = `<div class="take-top">
          <div class="take-meta"><span class="take-badge">${label}</span><span class="take-summary cut">${esc(summary)}</span></div>
          <button type="button" class="btn soft take-pin"></button>
          <a class="btn soft take-download" aria-label="下载 ${label}">${icon('download')}下载</a>
        </div>
        <div class="take-player-row">
          <button class="take-play-btn" type="button" aria-label="播放或暂停 ${label}">${icon('play')}</button>
          <div class="take-track"><div class="take-wave">
            <canvas width="600" height="80" aria-label="${label} 波形"></canvas>
            <div class="take-track-fill"></div>
            <input type="range" min="0" max="1000" value="0" aria-label="${label} 播放进度">
          </div></div>
          <span class="take-time">0.0s</span>
        </div>
        <audio preload="metadata"></audio>`;
      const audio = card.querySelector('audio');
      const pBtn = card.querySelector('.take-play-btn');
      const fill = card.querySelector('.take-track-fill');
      const timeEl = card.querySelector('.take-time');
      const seek = card.querySelector('input');
      card.querySelector('.take-pin').onclick = () => {
        pinned = pinned === t ? null : t;
        syncPins();
      };
      const link = card.querySelector('.take-download');
      t.clip ??= makeClip(t, t.voice, t.language);
      t.url ??= URL.createObjectURL(t.clip.blob);
      audio.src = link.href = t.url;
      link.download = t.clip.name.replace(/\.([^.]+)$/, '-' + label + '.$1');

      const updateTime = () => {
        const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
        const pct = dur > 0 ? Math.min(100, (audio.currentTime / dur) * 100) : 0;
        seek.value = pct * 10;
        fill.style.width = pct.toFixed(1) + '%';
        timeEl.textContent = fmtTime(audio.paused && audio.currentTime === 0 ? dur : audio.currentTime);
        if (activeAudio === audio) {
          const bar = $('#dockProgressBar');
          if (bar) bar.style.width = pct.toFixed(1) + '%';
        }
      };

      audio.onloadedmetadata = updateTime;
      audio.ontimeupdate = updateTime;
      audio.onended = () => {
        if (activeAudio === audio) activeAudio = null;
        card.classList.remove('is-playing');
        pBtn.innerHTML = icon('play');
        fill.style.width = '0%';
        const bar = $('#dockProgressBar');
        if (bar) bar.style.width = '0%';
        if (active()) onStateChange?.();
      };
      audio.onpause = () => {
        if (activeAudio === audio) activeAudio = null;
        card.classList.remove('is-playing');
        pBtn.innerHTML = icon('play');
        if (active()) onStateChange?.();
      };
      audio.onplay = () => {
        if (!card.isConnected || audio.paused) {
          audio.pause();
          return;
        }
        tray.querySelectorAll('audio').forEach((other) => {
          if (other !== audio && !other.paused) other.pause();
        });
        activeAudio = audio;
        card.classList.add('is-playing');
        pBtn.innerHTML = icon('pause');
        if (active()) onStateChange?.();
      };

      pBtn.onclick = () => {
        if (!audio.paused) {
          audio.pause();
        } else {
          audio.currentTime = audio.ended ? 0 : audio.currentTime;
          audio.play().catch(() => {
            tell('音频已生成，浏览器无法播放。可下载音频或改用 MP3。');
          });
        }
      };
      seek.oninput = () => {
        if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
        audio.currentTime = seek.valueAsNumber * audio.duration / 1000;
        updateTime();
      };
      tray.append(card);
      prepareWave(t);
    });
    syncPins();
    drawComparison();
  }

  fineTuneEl.ontoggle = () => {
    viewState.exprFineTuneOpen = fineTuneEl.open;
  };

  function syncLanguage(lang) {
    if (!active()) return;
    invalidateTake();
    rows[script.index].language = lang;
    remember();
  }
  textArea.oninput = () => {
    invalidateTake();
    remember();
    onStateChange?.();
  };
  async function generate(single) {
    if (pending) return;
    const many = rows.length > 1;
    const batch = single ? [rows[script.index]] : rows.slice();
    const v = buildVoice();
    if (!v) return tell($('#error')?.textContent || '请先选好语音服务和音色。');
    stopTakes();
    endSample();
    const language = batch.every(row => row.language === batch[0].language) ? batch[0].language : '多语言';
    const seq = ++edit;
    const valid = () => active() && seq === edit;
    pending = true;
    renderScript();
    playBtn.disabled = true;
    playBtn.innerHTML = icon('stop') + '正在合成…';
    onStateChange?.();
    let step = '';
    try {
      const parts = [];
      for (const row of batch) {
        const text = spoken(row);
        step = many ? '第 ' + (rows.indexOf(row) + 1) + ' 段' : '';
        statusEl.textContent = '正在合成' + step + '…';
        const body = !row.selected ? ordinaryPayload(v, text, '跟随正文') :
          { ...buildPayload(row.params, v), play: true, text };
        const key = JSON.stringify([row.language, body]);
        const saved = cache.get(row);
        let result = saved?.key === key ? saved.result : null;
        if (!result) {
          result = await bounded(bridge.apiPost('tts/preview', body), 39000);
          if (!valid()) return;
          if (!result?.audio_base64) throw Error(result?.message || result?.error?.message || '未收到音频，请检查服务响应。');
          cache.set(row, { key, result });
        }
        parts.push(result);
      }
      const timing = batch.slice(0, -1).map(row => row.pause).join(',');
      const prior = takes.findIndex(t => t.timing === timing && t.count === batch.length &&
        t.parts.every((part, i) => part === parts[i]) && (batch.length > 1 || t.text === batch[0].text));
      if (prior >= 0) {
        const replay = tray.querySelectorAll('.take-play-btn')[prior];
        replay.closest('.take-card').querySelector('audio').currentTime = 0;
        replay.click();
        statusEl.textContent = '';
        return;
      }
      step = '拼接';
      const audio = parts.length === 1 ? parts[0] : await montage(parts, batch);
      if (!valid()) return;
      const row = batch[0];
      const next = {
        sequence: batch.map(item => item.language + (emotions[item.selected] || "原声")).join(" → "),
        parts, timing, count: batch.length, selected: row.selected, text: row.text,
        settings: [
          !root.querySelector('#exStyle').disabled && styles[row.params.style],
          !root.querySelector('#exIntensity').disabled && Math.round(row.params.intensity * 100) + '%',
          !root.querySelector('#exSpeed').disabled && row.params.speed.toFixed(2) + '×',
        ],
        voice: { name: v.name }, language, mime: audio.mime, audio_base64: audio.audio_base64,
      };
      // A pin keeps both the clip and its letter. Otherwise retain the newest previous take.
      const keep = pinned || latest;
      for (const old of takes) if (old !== keep && old.url) URL.revokeObjectURL(old.url);
      const slot = pinned && takes[0] === pinned ? 1 : 0;
      takes.length = 0;
      if (keep) takes[1 - slot] = keep;
      takes[slot] = latest = next;
      renderTakes();
      statusEl.textContent = '';
      tray.children[slot].querySelector('.take-play-btn').click();
    } catch (err) {
      if (valid()) {
        let reason = String(err?.message || err || '未收到有效响应');
        if (/bearer |api[_-]?key|https?:|data:audio|sk-[a-z0-9]{8}/i.test(reason)) reason = '请检查连接设置。';
        if (step === '拼接' && /decode|AudioContext/i.test(reason)) reason = '浏览器无法解码，请换用 WAV 或 MP3。';
        tell(step + '试听失败 · ' + reason.slice(0, 180));
      }
    } finally {
      if (active()) {
        if (!valid()) statusEl.textContent = '参数已改变，已停止本次试听。';
        pending = false;
        playBtn.disabled = !controlsFor(getDraft()) || needsTone(getDraft());
        renderScript();
        onStateChange?.();
      }
    }
  }
  playBtn.onclick = () => generate(false);
  partPlay.onclick = () => generate(true);
  textArea.onkeydown = e => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) {
      e.preventDefault();
      playBtn.click();
    }
  };
  loadPart(script.index);

  return {
    dispose() {
      disposed = true;
      for (const t of takes) if (t.url) URL.revokeObjectURL(t.url);
      clearTimeout(timer);
      stopTakes();
    },
    refreshDraft: () => paint(),
    stopTakes,
    isPlaying: () => !!(activeAudio && !activeAudio.paused),
    isPending: () => pending,
    choices,
    selection: () => selected,
    select,
    syncLanguage,
    triggerQuickPlay() {
      if (playBtn.disabled) return tell('请先检查当前语音服务和音色。');
      playBtn.click();
    },
  };
}

export function auditionExpression() {
  $('#exFineTune')?.scrollIntoView({ block: 'center' });
  viewState.syncDock?.();
}
