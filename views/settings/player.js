import { $, dialog, icon, studio } from './components.js';
import { state, viewState } from './store.js';
// Real audio waveform rendered from decoded PCM samples and live playback position.
const waveState = { peaks: null, buffer: null, raf: 0, decodeGen: 0, ctx: null };
function soundArt() {
  return '<canvas class="wave-canvas" role="img" aria-label="试听音频波形"></canvas>';
}
function activeWaveCanvas() {
  return (dialog.open ? dialog : studio).querySelector('.wave-canvas');
}
function stopWaveLoop() {
  if (waveState.raf) {
    cancelAnimationFrame(waveState.raf);
    waveState.raf = 0;
  }
}
function startWaveLoop() {
  if (waveState.raf) return;
  const step = () => {
    waveState.raf = 0;
    drawWave();
    if (!waveMedia.paused || viewState.speaking === 'pending')
      waveState.raf = requestAnimationFrame(step);
  };
  waveState.raf = requestAnimationFrame(step);
}
function drawWave() {
  const canvas = activeWaveCanvas();
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cw = Math.round(rect.width * dpr),
    ch = Math.round(rect.height * dpr);
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  const w = rect.width,
    h = rect.height,
    mid = h / 2,
    padX = 14,
    usableW = Math.max(10, w - padX * 2);
  ctx.clearRect(0, 0, w, h);
  const grad = ctx.createLinearGradient(padX, 0, w - padX, 0);
  grad.addColorStop(0, '#5bbdff');
  grad.addColorStop(0.32, '#5572ff');
  grad.addColorStop(0.59, '#8453ff');
  grad.addColorStop(0.85, '#bf75fc');
  grad.addColorStop(1, '#f899da');
  // Center hairline
  ctx.strokeStyle = grad;
  ctx.globalAlpha = 0.2;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX, mid);
  ctx.lineTo(w - padX, mid);
  ctx.stroke();
  const peaks = waveState.peaks;
  const dur =
    Number.isFinite(waveMedia.duration) && waveMedia.duration > 0
      ? waveMedia.duration
      : waveState.buffer?.duration || 0;
  const prog = dur > 0 ? Math.max(0, Math.min(1, waveMedia.currentTime / dur)) : 0;
  if (peaks && peaks.length) {
    // Compute real instantaneous energy from decoded PCM around currentTime while playing
    let liveBoost = 0;
    if (!waveMedia.paused && waveState.buffer) {
      const chData = waveState.buffer.getChannelData(0),
        sr = waveState.buffer.sampleRate;
      const center = Math.floor(waveMedia.currentTime * sr),
        win = Math.max(64, Math.floor(sr * 0.03));
      const start = Math.max(0, center - win),
        end = Math.min(chData.length, center + win);
      let sum = 0;
      for (let k = start; k < end; k++) {
        const s = chData[k];
        sum += s * s;
      }
      liveBoost = end > start ? Math.min(1, Math.sqrt(sum / (end - start)) * 2.8) : 0;
    }
    const n = peaks.length,
      step = usableW / n,
      barW = Math.max(2, Math.min(4.5, step * 0.58)),
      maxBarH = h * 0.78;
    const playX = padX + prog * usableW;
    for (let i = 0; i < n; i++) {
      const x = padX + i * step + (step - barW) / 2;
      const ratio = (i + 0.5) / n;
      const played = sampleUrl && (!waveMedia.paused || waveMedia.currentTime > 0) && ratio <= prog;
      let amp = peaks[i];
      if (!waveMedia.paused && Math.abs(ratio - prog) < 0.045) {
        amp = Math.min(1, amp * (0.85 + liveBoost * 0.45));
      }
      const bh = Math.max(3, amp * maxBarH),
        y = mid - bh / 2,
        r = barW / 2;
      ctx.fillStyle = grad;
      ctx.globalAlpha = played ? 0.96 : sampleUrl && waveMedia.currentTime > 0 ? 0.3 : 0.74;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, barW, bh, r);
      else ctx.rect(x, y, barW, bh);
      ctx.fill();
    }
    if (sampleUrl && (!waveMedia.paused || waveMedia.currentTime > 0)) {
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(playX - 1, h * 0.1, 2, h * 0.8);
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = grad;
      ctx.fillRect(playX - 0.75, h * 0.1, 1.5, h * 0.8);
    }
  } else if (viewState.speaking === 'pending') {
    const t = (performance.now() % 1300) / 1300;
    const segW = usableW * 0.28,
      sx = padX + (usableW + segW) * t - segW;
    ctx.save();
    ctx.beginPath();
    ctx.rect(padX, mid - 4, usableW, 8);
    ctx.clip();
    ctx.globalAlpha = 0.75;
    ctx.fillStyle = grad;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(sx, mid - 2, segW, 4, 2);
    else ctx.rect(sx, mid - 2, segW, 4);
    ctx.fill();
    ctx.restore();
  } else if (sampleUrl) {
    // Fallback real progress bar if audio codec cannot be decoded by Web Audio
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = grad;
    ctx.fillRect(padX, mid - 2, usableW * prog, 4);
  } else {
    // Quiet resting meter (no decorative fake waveform)
    const ticks = 48,
      step = usableW / ticks;
    ctx.fillStyle = grad;
    ctx.globalAlpha = 0.22;
    for (let i = 0; i < ticks; i++) {
      const x = padX + i * step + step / 2 - 1;
      ctx.fillRect(x, mid - 2, 2, 4);
    }
  }
  ctx.restore();
}
// Share in-flight decoding between the main monitor and the comparison row.
const decoding = new WeakMap();
export function decodeClip(clip) {
  if (!decoding.has(clip)) {
    const job = (async () => {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!waveState.ctx) waveState.ctx = new Ctx();
      return waveState.ctx.decodeAudioData(await clip.blob.arrayBuffer());
    })().finally(() => decoding.delete(clip));
    decoding.set(clip, job);
  }
  return decoding.get(clip);
}
async function decodeSampleWave(clip) {
  const gen = ++waveState.decodeGen;
  waveState.peaks = null;
  waveState.buffer = null;
  try {
    const decoded = await decodeClip(clip);
    if (gen !== waveState.decodeGen) return;
    const ch = decoded.getChannelData(0),
      bars = 64;
    const block = Math.max(1, Math.floor(ch.length / bars));
    const raw = new Float32Array(bars);
    let maxVal = 0;
    for (let i = 0; i < bars; i++) {
      const s = i * block,
        e = i === bars - 1 ? ch.length : Math.min(ch.length, s + block);
      let sumSq = 0,
        peak = 0;
      for (let j = s; j < e; j++) {
        const a = Math.abs(ch[j]);
        if (a > peak) peak = a;
        sumSq += a * a;
      }
      const rms = e > s ? Math.sqrt(sumSq / (e - s)) : 0;
      const val = rms * 0.65 + peak * 0.35;
      raw[i] = val;
      if (val > maxVal) maxVal = val;
    }
    const scale = maxVal > 1e-4 ? 1 / maxVal : 0;
    waveState.peaks = Array.from(raw, (v) => Math.min(1, Math.pow(v * scale, 0.85)));
    waveState.buffer = decoded;
    drawWave();
  } catch {
    if (gen === waveState.decodeGen) {
      waveState.peaks = null;
      waveState.buffer = null;
      drawWave();
    }
  }
}
const player = new Audio();
let waveMedia = player;
let sampleUrl = '';
function endSample(clear = true) {
  if (viewState.exprController?.isPlaying()) viewState.exprController.stopTakes();
  viewState.generation++;
  viewState.speaking = null;
  waveMedia.pause();
  if (clear) waveMedia = player;
  stopWaveLoop();
  if (clear && sampleUrl) {
    player.removeAttribute('src');
    player.load();
    URL.revokeObjectURL(sampleUrl);
    sampleUrl = '';
    waveState.decodeGen++;
    waveState.peaks = null;
    waveState.buffer = null;
    dialog.classList.remove('has-audio');
    studio.classList.remove('has-audio');
    if ($('#download')) {
      $('#download').hidden = true;
      $('#download').removeAttribute('href');
    }
  } else if (clear) {
    waveState.decodeGen++;
    waveState.peaks = null;
    waveState.buffer = null;
    dialog.classList.remove('has-audio');
    studio.classList.remove('has-audio');
  }
  dialog.classList.remove('playing');
  studio.classList.remove('playing');
  drawWave();
  const bar = $('#dockProgressBar');
  if (bar) bar.style.width = '0%';
  if ($('#play')) {
    $('#play').style.removeProperty('--progress');
    $('#play').innerHTML = icon('play') + (sampleUrl ? '重新播放' : '播放试听');
  }
  viewState.syncDock?.();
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
function setSample(res, voice, media = player, language = state.test.language) {
  const clip = res.clip || makeClip(res, voice, language);
  if (sampleUrl) URL.revokeObjectURL(sampleUrl);
  waveMedia = media;
  sampleUrl = URL.createObjectURL(clip.blob);
  if (media === player) player.src = sampleUrl;
  (dialog.open ? dialog : studio).classList.add('has-audio');
  decodeSampleWave(clip);
  const link = $('#download');
  if (link) {
    link.href = sampleUrl;
    link.download = clip.name;
    link.hidden = false;
  }
}
player.preload = 'none';
player.onplaying = () => {
  if (!sampleUrl || player.paused || !$('#play')) return;
  viewState.speaking = true;
  (dialog.open ? dialog : studio).classList.add('playing');
  $('#play').innerHTML = icon('stop') + '停止';
  viewState.syncDock?.();
  startWaveLoop();
};
player.ontimeupdate = () => {
  if (viewState.speaking === true && Number.isFinite(player.duration) && player.duration > 0) {
    const pct = (100 * player.currentTime) / player.duration;
    $('#play')?.style.setProperty('--progress', pct + '%');
    const bar = $('#dockProgressBar');
    if (bar) bar.style.width = Math.min(100, pct).toFixed(1) + '%';
  }
};
player.onended = () => {
  if (player.ended && viewState.speaking === true) endSample(false);
};
player.onpause = () => {
  if (player.paused && viewState.speaking === true) endSample(false);
};
window.addEventListener('pagehide', () => endSample());

export { endSample, soundArt, startWaveLoop, drawWave, player, waveMedia, sampleUrl, setSample };
