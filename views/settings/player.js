import { viewState } from './store.js';

// The gallery and its editor share one transport. Every owner change also
// invalidates pending requests, including the next segment of a script.
let current;
const player = new Audio();
player.preload = 'metadata';

export function endSample(except) {
  viewState.generation++;
  for (const media of document.querySelectorAll('.tone-info audio'))
    if (media !== except && !media.paused) media.pause();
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

export function makeClip(res, voice, language, suffix = '') {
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
      language + suffix +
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
  const gap = h < 42 ? 3 : 5;
  const count = Math.floor(w / gap);
  for (let i = 0; i < count; i++) {
    const x = i / count;
    // Before audio arrives, show the idle pattern without a duration or seek target.
    const value = peaks ? peaks[Math.floor(x * peaks.length)] :
      (.14 + .86 * Math.abs(Math.sin(i * 17.2))) * (.12 + .88 * Math.sin(x * 10) ** 2);
    const bar = Math.max(3, value * (h - 3));
    ctx.fillStyle = color;
    ctx.globalAlpha = peaks && x <= progress ? 1 : .53;
    ctx.fillRect(i * gap, (h - bar) / 2, gap - 1.6, bar);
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
    start.textContent = time(elapsed);
    finish.textContent = duration ? time(duration) : '--:--';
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
    get paused() { return active() && player.paused && !player.ended && player.currentTime > 0; },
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
      } catch {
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
