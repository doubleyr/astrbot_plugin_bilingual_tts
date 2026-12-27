import { bounded, bridge } from './bridge.js';
import { state } from './store.js';

// The voice dialog and up to four script rows can share the same line.
// Keeping only live owners bounds this cache without a separate eviction list.
const previews = new WeakMap();
function activeLines() {
  const test = state?.test;
  return [test, ...(test?.script?.rows || [])].map(row => previews.get(row)).filter(Boolean);
}
export function invalidateServicePreviews(id) {
  for (const { sounds } of activeLines())
    for (const [key, entry] of sounds)
      if (entry.service === id) sounds.delete(key);
}
export async function previewAudio(row, language, body) {
  const line = JSON.stringify([language, body.text]);
  let cache = previews.get(row);
  if (cache?.line !== line) {
    cache = { line, sounds: new Map() };
    previews.set(row, cache);
  }
  // Replacing credentials explicitly invalidates this service. Never keep a
  // plaintext key here or miss the cache when the server acknowledges it.
  const key = JSON.stringify(body, (field, value) => {
    if (field === 'custom_tts_model' && value)
      return { ...value, name: undefined, api_key: undefined, has_api_key: undefined, proxy: value.proxy || undefined };
    if (field === 'voice_draft' && value) return { ...value, name: undefined };
    return value;
  });
  const { sounds } = cache;
  // Borrow a matching request, not another row's two A/B slots. Repeated
  // lines with different emotions must not evict one another on every play.
  const entry = sounds.get(key) ||
    activeLines().find(c => c.line === line && c.sounds.has(key))?.sounds.get(key) ||
    {
      service: body.custom_tts_model?.id,
      request: bounded(bridge.apiPost('tts/preview', body), 69000),
    };
  sounds.delete(key);
  sounds.set(key, entry);
  if (sounds.size > 2) sounds.delete(sounds.keys().next().value);
  try {
    const result = await entry.request;
    if (!result?.audio_base64)
      throw Error(result?.error?.message || result?.message || result?.error || '未收到音频，请检查服务响应。');
    return result;
  } catch (err) {
    if (sounds.get(key) === entry) sounds.delete(key);
    throw err;
  }
}
