import { bounded, bridge } from './bridge.js';
import { audioValues, effectiveProfile, modelFor, providerFor, sharedModel } from './models.js';
import { state } from './store.js';

// Resolve once per batch. A host can change models or rotate credentials
// without a plugin save, so even an existing take must check its owner.
export async function hostedPreviewVoice(voice) {
  const provider = providerFor(voice);
  const previous = effectiveProfile(voice);
  const { tts_providers } = await bounded(bridge.apiGet('config', { providers_only: '1' }));
  const live = tts_providers?.find(p => p.id === voice.tts_provider_id);
  if (!live || live.protocol !== provider?.protocol) throw Error('托管服务已停用或协议已变更，请刷新设置页');
  const model_id = state.hostModels.get(live.id) || voice.model_id || live.model;
  const result = { ...voice, model_id, host_revision: live.revision };
  const profile = effectiveProfile(result);
  const saved = state.voices.find(v => v.id === voice.id && v.tts_provider_id === live.id);
  const displayed = saved && audioValues(previous, saved);
  const unchanged = displayed && displayed.format === voice.format && displayed.sample_rate === voice.sample_rate;
  Object.assign(result, audioValues(profile, unchanged ? saved : voice));
  for (const key of ['speed', 'volume', 'pitch']) {
    if (!profile?.[key]) delete result[key];
    else if (!previous?.[key] && saved?.[key] != null) result[key] = saved[key];
  }
  return result;
}

// Both preview surfaces send only the service and fixed voice settings.
export function previewPayload(v, text) {
  const model = modelFor(v);
  const options = {
    format: v.format,
    sample_rate: v.sample_rate,
    voice_id: v.voice_id,
    sample_id: v.sample_id,
    sample_text: v.sample_text,
    speed: v.speed,
    volume: v.volume,
    extra: v.extra || {},
  };
  return {
    text,
    voice_language: '跟随正文',
    advanced: {},
    enable_advanced_tts: !!model,
    ...(model ? {
      custom_tts_id: model.id,
      custom_tts_model: { ...model, ...options },
    } : {
      tts_provider_id: v.tts_provider_id,
      voice_options: { model_id: sharedModel(v), host_revision: v.host_revision, ...options },
    }),
    emotion: v.emotion || '',
    pitch: v.pitch ?? 0,
  };
}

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
    return value;
  });
  const { sounds } = cache;
  // Borrow a matching request while keeping two independent A/B slots per row.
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
