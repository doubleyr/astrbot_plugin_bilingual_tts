import { bounded, bridge } from './bridge.js';

// One script row owns its last two sound settings for A/B playback in this tab.
// Moving a row or changing a pause affects the montage only.
const previews = new WeakMap();
export async function previewAudio(row, language, body) {
  const line = JSON.stringify([language, body.text]);
  let cache = previews.get(row);
  if (cache?.line !== line) {
    cache = { line, sounds: new Map() };
    previews.set(row, cache);
  }
  const key = JSON.stringify(body, (field, value) =>
    value && (field === 'voice_draft' || field === 'custom_tts_model') ? { ...value, name: undefined } : value);
  const { sounds } = cache;
  const request = sounds.get(key) || bounded(bridge.apiPost('tts/preview', body), 69000);
  sounds.delete(key);
  sounds.set(key, request);
  if (sounds.size > 2) sounds.delete(sounds.keys().next().value);
  try {
    const result = await request;
    if (!result?.audio_base64)
      throw Error(result?.error?.message || result?.message || result?.error || '未收到音频，请检查服务响应。');
    return result;
  } catch (err) {
    if (sounds.get(key) === request) sounds.delete(key);
    throw err;
  }
}
