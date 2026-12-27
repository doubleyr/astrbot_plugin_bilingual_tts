import { canReplay, example, hostedPreviewVoice, previewAudio, previewPayload, singleLine, spoken } from './preview-audio.js';
import { montage } from './montage.js';
import { makeClip, decodeClip, endSample } from './player.js';
import { $, esc, icon, message, opt } from './components.js';
import { state } from './store.js';
import { languages } from './models.js';

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '0.0s';
  return sec.toFixed(1) + 's';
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

export function mountInlineAudition(stage, getDraft, { buildVoice, previewAction, onStateChange }) {
  const fresh = language => ({ language, text: '', pause: 300 });
  const script = state.test.script ??= { index: 0, rows: [singleLine()] };
  const { rows } = script;
  let pending = false;
  const phone = matchMedia('(max-width: 860px)');
  const tell = (msg) => {
    statusEl.textContent = msg;
    if (phone.matches) message(msg);
  };
  const takes = [];
  let pinned = null;
  let latest = null;
  let edit = 0;
  let activeAudio = null;

  const root = stage.querySelector('.aud-body');
  root.innerHTML = `
    <div class="script-bar">
      <strong id="segmentLabel"></strong>
      <button type="button" class="link" id="addPart">${icon('plus')}添加下一段</button>
    </div>
    <div id="partList" aria-label="选择编辑片段"></div>
    <div class="script-editor">
      <div id="scriptHeader"><label for="language">示例语言</label>
        <div class="select-wrap"><select id="language" aria-label="试听语言">${languages.map(l => opt(l, l, l === rows[script.index].language)).join('')}</select>${icon('down')}</div>
      </div>
      <textarea id="scriptText" aria-label="试听台词" maxlength="300" rows="2"></textarea>
      <div id="partTools">
        <button type="button" id="partPlay" class="btn soft">${icon('logo')}试听本段</button>
        <button type="button" id="moveUp" class="icon" aria-label="上移本段">${icon('up')}</button>
        <button type="button" id="moveDown" class="icon" aria-label="下移本段">${icon('down')}</button>
        <button type="button" id="deletePart" class="icon" aria-label="删除本段">${icon('bin')}</button>
      </div>
      <div id="pauseRow">段后停顿<span class="pause-track"><input type="range" aria-label="段后停顿" id="pauseMs" min="0" max="2000" step="50"></span><output id="pauseLabel"></output></div>
      <small id="scriptHint"></small>
    </div>
    <div id="scriptStatus" role="status"></div>
    <section id="takeHistory" aria-label="试听结果" hidden>
      <div class="take-heading">
        <button type="button" id="toggleTakes" aria-controls="takeComparison" aria-expanded="false">A/B 对比${icon('down')}</button>
        <a id="resultDownload" class="btn soft" download>${icon('download')}下载</a>
      </div>
      <div id="takeComparison" hidden>
        <small id="takeHint" role="status"></small>
        <div id="takes"></div>
      </div>
    </section>`;

  const history = root.querySelector('#takeHistory');
  const tray = history.querySelector('#takes');
  const compare = history.querySelector('#takeComparison');
  const toggle = history.querySelector('#toggleTakes');
  const download = history.querySelector('#resultDownload');
  const showRegenerate = bindRegenerate(history, () => generate(false, true));
  const expandComparison = open => {
    toggle.setAttribute('aria-expanded', String(open));
    compare.hidden = !open;
  };
  toggle.onclick = () => expandComparison(compare.hidden);
  const textArea = root.querySelector('#scriptText');
  const playBtn = stage.querySelector('#scriptPlay');
  const statusEl = root.querySelector('#scriptStatus');
  const editor = $('#voice-name');
  let disposed = false;
  const active = () => !disposed && root.isConnected && editor.isConnected;
  const list = root.querySelector('#partList');
  const pause = root.querySelector('#pauseMs');
  const partPlay = root.querySelector('#partPlay');
  const label = i => String(i + 1).padStart(2, '0');
  const languageSelect = root.querySelector('#language');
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
      <small>${esc(row.language)}${j + 1 < rows.length ? ' · ' + row.pause / 1000 + 's' : ''}</small></button>`).join('') : '';
    root.querySelector('#moveUp').disabled = pending || !i;
    root.querySelector('#moveDown').disabled = pending || i === rows.length - 1;
    root.querySelector('#deletePart').disabled = pending;
    root.querySelector('#pauseRow').hidden = i === rows.length - 1;
    pause.value = rows[i].pause;
    root.querySelector('#pauseLabel').textContent = (rows[i].pause / 1000).toFixed(2) + ' 秒';
    const voice = getDraft();
    const action = previewAction(voice, rows);
    root.querySelector('#scriptHint').textContent = action.hint;
    if (!pending) {
      playBtn.dataset.replay = String(action.replay);
      playBtn.innerHTML = icon('logo') + action.label;
      partPlay.dataset.replay = String(canReplay(voice, rows[i]));
      partPlay.textContent = partPlay.dataset.replay === 'true' ? '回放本段' : '试听本段';
    }
    playBtn.disabled = partPlay.disabled = pending || action.disabled;
    showRegenerate(!pending && !many && (action.replay || (voice.tts_provider_id && takes.length)));
  }
  function loadPart(index) {
    script.index = index;
    const row = rows[index];
    textArea.value = row.text;
    languageSelect.value = row.language;
    refreshDraft();
  }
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

  function refreshDraft() {
    if (!active()) return;
    edit++;
    if (!pending) statusEl.textContent = '';
    showRegenerate(false);
    if (activeAudio) stopTakes();
    renderScript();
    onStateChange();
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
    if (active()) onStateChange();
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

  // The most recent result remains downloadable without opening comparison.
  function currentTake(idx) {
    const link = tray.children[idx].querySelector('.take-download');
    download.href = link.href;
    download.download = link.download;
    download.innerHTML = icon('download') + '下载 ' + (idx ? 'B' : 'A');
  }

  function renderTakes() {
    history.hidden = false;
    tray.replaceChildren();
    takes.forEach((t, idx) => {
      const label = idx === 0 ? 'A' : 'B';
      const card = document.createElement('div');
      card.className = 'take-card';
      card.innerHTML = `<div class="take-top">
          <div class="take-meta"><span class="take-badge">${label}</span><span class="take-summary cut">${esc(t.summary)}</span></div>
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
        if (active()) onStateChange();
      };
      audio.onpause = () => {
        if (activeAudio === audio) activeAudio = null;
        card.classList.remove('is-playing');
        pBtn.innerHTML = icon('play');
        if (active()) onStateChange();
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
        if (active()) onStateChange();
      };

      pBtn.onclick = () => {
        currentTake(idx);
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

  languageSelect.onchange = () => {
    rows[script.index].languageChosen = true;
    rows[script.index].language = languageSelect.value;
    refreshDraft();
  };
  textArea.oninput = () => {
    rows[script.index].text = textArea.value;
    refreshDraft();
  };
  async function generate(single, force = false) {
    if (pending || !active()) return;
    const many = rows.length > 1;
    const batch = single ? [rows[script.index]] : rows.slice();
    const replayOnly = !force && (single ? partPlay : playBtn).dataset.replay === 'true';
    let v = buildVoice();
    if (!v) return tell($('#error')?.textContent || '请先选好语音服务和音色。');
    stopTakes();
    endSample();
    const language = batch.every(row => row.language === batch[0].language) ? batch[0].language : '多语言';
    const seq = ++edit;
    const valid = () => active() && seq === edit;
    pending = true;
    renderScript();
    playBtn.textContent = v.tts_provider_id ? '核对托管服务…' : replayOnly ? '正在回放…' : '正在合成…';
    onStateChange();
    let step = '';
    try {
      if (v.tts_provider_id) {
        v = await hostedPreviewVoice(v);
        if (!valid()) return;
      }
      const parts = [];
      for (const row of batch) {
        const text = spoken(row);
        step = many ? '第 ' + (rows.indexOf(row) + 1) + ' 段' : '';
        statusEl.textContent = replayOnly ? '' : '正在准备' + step + '…';
        const result = await previewAudio(row, row.language, previewPayload(v, text), { force, replayOnly });
        if (!valid()) return;
        parts.push(result);
      }
      const timing = batch.slice(0, -1).map(row => row.pause).join(',');
      const prior = takes.findIndex(t => t.timing === timing && t.count === batch.length &&
        t.parts.every((part, i) => part === parts[i]));
      if (prior >= 0) {
        const card = tray.children[prior];
        card.querySelector('audio').currentTime = 0;
        card.querySelector('.take-play-btn').click();
        statusEl.textContent = '已回放，无需重新合成。';
        return;
      }
      step = '拼接';
      const audio = parts.length === 1 ? parts[0] : await montage(parts, batch);
      if (!valid()) return;
      const next = {
        parts, timing, count: batch.length,
        summary: [
          batch.map(item => item.language).join(' → '),
          v.speed != null && v.speed + '×',
          v.volume != null && v.volume + ' dB',
          v.pitch != null && '音调 ' + v.pitch,
          v.emotion,
        ].filter(Boolean).join(' · '),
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
        renderScript();
        onStateChange();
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
      stopTakes();
    },
    refreshDraft,
    expandComparison,
    stopTakes,
    isPlaying: () => !!(activeAudio && !activeAudio.paused),
    isPending: () => pending,
  };
}
