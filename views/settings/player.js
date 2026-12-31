import { viewState } from './store.js';

// The gallery and its editor share one transport. Every owner change also
// invalidates pending requests from the previous selection.
let current;
const player = new Audio();
player.preload = 'metadata';

// Retain the seek position even when the user has paused the shared player.
export const playbackActive = () => !!current && !player.ended && !player.error;

export function endSample() {
  viewState.generation++;
  const previous = current;
  current = null;
  player.pause();
  if (player.hasAttribute('src')) {
    player.removeAttribute('src');
    player.load();
  }
  previous?.reset();
}

window.addEventListener('pagehide', endSample);

export function time(seconds) {
  const value = Number.isFinite(seconds) ? Math.floor(seconds) : 0;
  return Math.floor(value / 60) + ':' + String(value % 60).padStart(2, '0');
}

export function makeClip(res, voice, language) {
  const mime = (res.mime || 'audio/wav').split(';')[0].toLowerCase();
  const ext =
    {
      'audio/mpeg': 'mp3',
      'audio/mp3': 'mp3',
      'audio/aac': 'aac',
      'audio/flac': 'flac',
      'audio/mp4': 'm4a',
      'audio/ogg': 'ogg',
      'audio/opus': 'opus',
      'audio/webm': 'webm',
    }[mime] || 'wav';
  const binary = atob(res.audio_base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const name =
      (voice.name || '试听').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60) +
      '-' +
      language +
      '.' +
      ext;
  return { blob: new Blob([bytes], { type: mime }), name };
}

async function peaksFor(clip) {
  const context = new OfflineAudioContext(1, 1, 16000);
  const buffer = await context.decodeAudioData(await clip.blob.arrayBuffer());
  const values = new Float32Array(400);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < data.length; i++) {
      const k = Math.floor(i * values.length / data.length);
      values[k] = Math.max(values[k], Math.abs(data[i]));
    }
  }
  const max = Math.max(.001, ...values);
  return values.map(value => Math.pow(value / max, .75));
}

// The v4.7 placeholder is just a graphic. Only real audio enables seeking
// and supplies the duration and decoded amplitudes.
const idleBars = [
  0, 3, 80, 89, 73, 58, 29, 32, 62, 88, 91, 82, 65, 75, 72, 73, 78, 71, 51, 23, 3,
  1, 0, 0, 0, 0, 0, 7, 40, 95, 99, 75, 41, 38, 79, 79, 82, 80, 59, 15, 94, 97,
  75, 78, 100, 88, 66, 57, 49, 67, 85, 87, 64, 34, 39, 46, 79, 59, 14, 15, 56, 87, 81,
  30, 17, 39, 78, 81, 56, 33, 37, 39, 39, 71, 86, 41, 6, 1, 0, 0, 0, 0, 0,
].map(value => value / 100);

function draw(canvas, peaks, progress) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const color = getComputedStyle(canvas).color;
  const levels = peaks || idleBars;
  const count = Math.max(1, Math.min(idleBars.length, Math.floor(w / 2.4)));
  const gap = w / count;
  const gradient = ctx.createLinearGradient(0, 0, w, 0);
  gradient.addColorStop(0, 'hsl(256 90% 69%)');
  gradient.addColorStop(1, 'hsl(216 90% 69%)');
  ctx.lineWidth = Math.max(1, Math.min(4, gap * .64));
  ctx.lineCap = 'round';
  ctx.globalAlpha = .83;
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    // Preserve short peaks when the compact dock reduces the bar count.
    const from = Math.floor(i * levels.length / count);
    const to = Math.floor((i + 1) * levels.length / count);
    let value = levels[from];
    for (let j = from + 1; j < to; j++) value = Math.max(value, levels[j]);
    const bar = Math.max(.25, value * h - ctx.lineWidth);
    ctx.moveTo((i + .5) * gap, (h - bar) / 2);
    ctx.lineTo((i + .5) * gap, (h + bar) / 2);
  }
  ctx.strokeStyle = gradient;
  ctx.stroke();
  if (progress > 0) {
    ctx.globalAlpha = 1;
    ctx.fillStyle = ctx.strokeStyle = color;
    ctx.fillRect(progress * w - 1, 0, 2, h);
    const played = new Path2D();
    played.rect(0, 0, progress * w, h);
    ctx.clip(played);
    ctx.stroke();
  }
}

export const waveform = `<div class="preview-wave"><small data-elapsed>0:00</small>
  <div><canvas aria-hidden="true"></canvas><input aria-label="试听进度" type="range" min="0" max="1000" value="0" disabled></div>
  <small data-duration>--:--</small></div>`;

export function transport(root, update, fail) {
  const canvases = root.querySelectorAll('canvas');
  const seek = root.querySelector('.preview-wave input');
  const start = root.querySelector('[data-elapsed]');
  const finish = root.querySelector('[data-duration]');
  let frame, take;
  const active = () => current === api;
  const playable = () => active() && Number.isFinite(player.duration) && player.duration > 0;
  function paint() {
    const duration = playable() ? player.duration : 0;
    const elapsed = duration ? player.currentTime : 0;
    const ratio = duration ? elapsed / duration : 0;
    seek.disabled = !duration;
    seek.value = Math.round(1000 * ratio);
    const label = time(elapsed), total = duration ? time(duration) : '--:--';
    if (start.textContent !== label) start.textContent = label;
    if (finish.textContent !== total) finish.textContent = total;
    const position = label + ' / ' + total;
    if (seek.getAttribute('aria-valuetext') !== position) seek.setAttribute('aria-valuetext', position);
    for (const canvas of canvases) draw(canvas, take?.peaks, ratio);
  }
  function tick() {
    cancelAnimationFrame(frame);
    paint();
    if (active() && !player.paused) frame = requestAnimationFrame(tick);
  }
  const observer = new ResizeObserver(paint);
  for (const canvas of canvases) observer.observe(canvas);
  seek.oninput = () => {
    if (playable()) player.currentTime = player.duration * seek.valueAsNumber / 1000;
    paint();
  };
  const api = {
    get take() { return take; },
    get playing() { return active() && !player.paused; },
    get failed() { return active() && !!player.error; },
    get paused() { return playable() && player.paused && !player.ended && !player.error; },
    async play(next) {
      if (take !== next) {
        endSample();
        current = api;
        take = next;
        player.src = next.url;
        if (!next.peaks) peaksFor(next.clip).then(peaks => {
          next.peaks = peaks;
          if (take === next) paint();
        }).catch(() => {}); // Playback and download still work without Web Audio.
      } else if (!player.paused) {
        player.pause();
        return;
      } else if (player.ended) player.currentTime = 0;
      try {
        await player.play();
      } catch (error) {
        if (error.name === 'AbortError' && player.paused && !player.error) return;
        if (active() && take === next) fail('浏览器无法播放，可下载音频或改用 MP3。');
      }
    },
    changed() {
      tick();
      update();
    },
    reset() {
      take = null;
      cancelAnimationFrame(frame);
      if (root.isConnected) api.changed();
    },
    dispose() {
      observer.disconnect();
      if (active()) endSample();
    },
  };
  return api;
}

for (const event of ['loadedmetadata', 'playing', 'pause', 'ended', 'seeked'])
  player.addEventListener(event, () => current?.changed());
