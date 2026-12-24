// Offline decoding resamples each source to a common rate, without playing it.
const rate = 44100;
async function mono(context, base64) {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const audio = await context.decodeAudioData(bytes.buffer);
  if (audio.duration > 120) throw Error('单段音频超过两分钟，请缩短台词。');
  const samples = new Float32Array(audio.length);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const data = audio.getChannelData(channel);
    for (let i = 0; i < data.length; i++) samples[i] += data[i] / audio.numberOfChannels;
  }
  // Keep 35 ms of quiet on either side. Never trim more than 350 ms.
  const limit = Math.min(Math.floor(samples.length / 3), Math.round(rate * .35));
  const edge = step => {
    let n = 0;
    while (n < limit && Math.abs(samples[step > 0 ? n : samples.length - 1 - n]) < .001) n++;
    return Math.max(0, n - Math.round(rate * .035));
  };
  const clip = samples.subarray(edge(1), samples.length - edge(-1));
  const fade = Math.min(Math.floor(clip.length / 2), Math.round(rate * .003));
  for (let i = 0; i < fade; i++) {
    clip[i] *= i / fade;
    clip[clip.length - 1 - i] *= i / fade;
  }
  return clip;
}

export async function montage(parts, rows) {
  const context = new OfflineAudioContext(1, 1, rate);
  const clips = [];
  let frames = 0;
  for (const [i, part] of parts.entries()) {
    const data = await mono(context, part.audio_base64);
    clips.push({ data, offset: frames });
    frames += data.length;
    if (i + 1 < parts.length) frames += Math.round(rate * rows[i].pause / 1000);
    if (frames > rate * 180) throw Error('完整试听最多三分钟，请缩短台词。');
  }
  const bytes = new Uint8Array(44 + 2 * frames);
  const view = new DataView(bytes.buffer);
  const label = (pos, text) => bytes.set(new TextEncoder().encode(text), pos);
  label(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  label(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, 'data');
  view.setUint32(40, frames * 2, true);
  for (const { data, offset } of clips) {
    for (let i = 0; i < data.length; i++)
      view.setInt16(44 + (offset + i) * 2, Math.round(32767 * Math.max(-1, Math.min(1, data[i]))), true);
  }
  // Each block except the last must contain a multiple of three bytes.
  const chunks = [];
  for (let pos = 0; pos < bytes.length; pos += 24576)
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(pos, pos + 24576))));
  return { mime: 'audio/wav', audio_base64: chunks.join('') };
}
