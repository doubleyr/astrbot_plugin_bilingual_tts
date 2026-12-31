import { bounded, bridge } from './bridge.js';
import { audioValues, effectiveProfile, modelFor, playbackVolume, providerFor, serviceProfile } from './models.js';
import { state } from './store.js';

// The plan and the one-line studio share a script. Once a
// second segment is added the studio works on a detached script instead.
export const singleLine = () => state.test.single ??= { text: '', language: state.test.language, pause: 300 };
export const example = row => state.samples[row.language] || state.samples.中文 || '';
export const spoken = row => row.text.trim() || example(row);

// Resolve once per batch. A host can change models or rotate credentials
// without a plugin save, so even an existing take must check its owner.
export async function hostedPreviewVoice(voice) {
  const provider = providerFor(voice);
  const previous = effectiveProfile(voice);
  const { tts_providers } = await bounded(bridge.apiGet('config', { providers_only: '1' }));
  const live = tts_providers?.find(p => p.id === voice.tts_provider_id);
  if (!live || live.protocol !== provider?.protocol) throw Error('托管服务已停用或协议已变更，请刷新设置页');
  if (voice.onlineVersion != null && (!live.revision || provider.revision !== live.revision))
    throw Error('托管服务已变更，请重新选择在线音色');
  const model_id = state.hostModels.get(live.id) || live.model;
  const result = { ...voice, model_id, host_revision: live.revision };
  const profile = serviceProfile(live.protocol, model_id);
  const saved = state.voices.find(v => v.id === voice.id && v.tts_provider_id === live.id);
  const displayed = saved && audioValues(previous, saved);
  const unchanged = displayed && displayed.format === voice.format && displayed.sample_rate === voice.sample_rate;
  Object.assign(result, audioValues(profile, unchanged ? saved : voice));
  for (const key of ['speed', 'volume', 'pitch']) {
    if (!profile?.[key]) delete result[key];
    else if (!previous?.[key] && saved?.[key] != null) result[key] = saved[key];
  }
  if (result.volume != null) result.volume = playbackVolume(profile, result.volume);
  return result;
}

// Both preview surfaces send only the service and fixed voice settings.
export function previewPayload(v, text) {
  const model = modelFor(v);
  const profile = model?.protocol && serviceProfile(model.protocol, model.model);
  const options = {
    format: v.format,
    sample_rate: v.sample_rate,
    voice_id: v.voice_id?.trim(),
    sample_id: v.sample_id || undefined,
    sample_text: (v.sample_id && v.sample_text) || undefined,
    speed: v.speed != null && v.speed !== '' ? Number(v.speed) : undefined,
    volume: v.volume != null && v.volume !== '' ? playbackVolume(profile, v.volume) : undefined,
    pitch: Number(v.pitch || 0),
    extra: v.extra || {},
  };
  if (model) return { text, custom_tts_model: model, voice_options: options };
  return {
    text, tts_provider_id: v.tts_provider_id,
    voice_options: { model_id: v.model_id, host_revision: v.host_revision, ...options },
  };
}

// Both editors check a hosted connection once per play, then use the same
// cache and cancellation checks. Never submit the next row after an edit.
export async function previewBatch(draft, rows, { valid, force, replayOnly, onPart }) {
  const voice = draft.tts_provider_id ? await hostedPreviewVoice(draft) : draft;
  const parts = [];
  for (const row of rows) {
    if (!valid()) return;
    onPart?.(row);
    const body = previewPayload(voice, spoken(row));
    parts.push(await previewAudio(row, body, { force, replayOnly }));
  }
  if (valid()) return { voice, parts };
}

export function previewError(err) {
  const reason = String(err?.response?.data?.message || err?.message || err?.error?.message ||
    err?.error || err || '未收到有效结果');
  if (/bearer |api[_-]?key|https?:|data:audio|sk-[a-z0-9]{8}/i.test(reason))
    return '连接请求失败，请核对语音服务地址和密钥。';
  if (/timeout|timed out|超时|\b(?:408|504)\b/i.test(reason))
    return '请求超时，请检查网络和语音服务响应速度。';
  if (/(unsupported|not support).*?(clone|cloning|reference)|(clone|cloning|reference).*?(unsupported|not support)/i.test(reason))
    return '当前模型或接口不支持参考音频克隆，请更换模型或使用音色 ID。';
  return reason.replace(/^试听(合成)?失败[：:]?\s*/, '').slice(0, 220) || '请检查模型和音色。';
}

// The voice dialog and up to four script rows can reuse matching audio.
// Keeping only live owners bounds this cache without a separate eviction list.
const previews = new WeakMap();
// Suspended per-service drafts are weakly held. A key rotation must also
// invalidate entries which were not mounted when the connection changed.
const versions = new Map();
function activeLines() {
  const test = state?.test;
  return [test, test?.single, test?.editorPreview, ...(test?.script?.rows || [])].map(row => previews.get(row)).filter(Boolean);
}
export function invalidateServicePreviews(id) {
  versions.set(id, (versions.get(id) || 0) + 1);
  for (const { sounds } of activeLines())
    for (const [key, entry] of sounds)
      if (entry.service === id) {
        entry.invalidated = true;
        sounds.delete(key);
      }
}
function requestKey(body) {
  const service = body.custom_tts_model || providerFor(body);
  const profile = service?.protocol && serviceProfile(service.protocol, body.voice_options?.model_id || service.model);
  // Replacing credentials explicitly invalidates this service. Never keep a
  // plaintext key here or miss the cache when the server acknowledges it.
  const version = versions.get(body.custom_tts_model?.id) || 0;
  return version + ':' + JSON.stringify(body, (field, value) => {
    if (field === 'custom_tts_model' && value)
      return { ...value, name: undefined, api_key: undefined, has_api_key: undefined, proxy: value.proxy || undefined };
    // Keep dB in the request. Only the cache compares the service's discrete gain levels.
    if (field === 'voice_options' && profile?.volume && profile.volume_scale) {
      const db = playbackVolume(profile, value.volume);
      return { ...value, volume: Math.round(profile.volume_scale * 10 ** (db / 20)) };
    }
    return value;
  });
}
function lookup(row, key) {
  return previews.get(row)?.sounds.get(key) ||
    activeLines().find(c => c.sounds.has(key))?.sounds.get(key);
}
// Displaying a replay button must not start a request. A host must be resolved
// explicitly at play time because its model or credentials can change elsewhere.
export function canReplay(voice, row) {
  if (!modelFor(voice)) return false;
  return !!lookup(row, requestKey(previewPayload(voice, spoken(row))))?.ready;
}
export async function previewAudio(row, body, { force = false, replayOnly = false } = {}) {
  // The example language selects placeholder text. It does not change how a
  // custom line is spoken and must not incur another charge for that line.
  const line = body.text;
  let cache = previews.get(row);
  if (cache?.line !== line) {
    cache = { line, sounds: new Map() };
    previews.set(row, cache);
  }
  const key = requestKey(body);
  const { sounds } = cache;
  // Borrow matching requests while bounding the cache independently of history.
  // Without a host revision we cannot verify that credentials are unchanged.
  const cacheable = !body.tts_provider_id || !!body.voice_options?.host_revision;
  const cached = cacheable && lookup(row, key);
  if (replayOnly && !cached?.ready) throw Error('参数已更改，请确认后再合成。');
  const entry = cached && !(force && cached.ready) ? cached : {
    service: body.custom_tts_model?.id, version: versions.get(body.custom_tts_model?.id),
    request: bounded(bridge.apiPost('tts/preview', body), 69000),
  };
  sounds.delete(key);
  sounds.set(key, entry);
  if (sounds.size > 2) sounds.delete(sounds.keys().next().value);
  try {
    const result = await entry.request;
    if (entry.invalidated || entry.version !== versions.get(entry.service)) throw Error('语音服务已更改，请重新试听。');
    if (!result?.audio_base64)
      throw Error(result?.error?.message || result?.message || result?.error || '未收到音频，请检查服务响应。');
    entry.ready = true;
    if (!cacheable && sounds.get(key) === entry) sounds.delete(key);
    if (force && cached?.ready) {
      // Replace the cached reading for every borrower. Local history owns its
      // previous recording and can still replay it independently.
      for (const line of activeLines())
        if (line.sounds.get(key) === cached) line.sounds.set(key, entry);
    }
    return result;
  } catch (err) {
    if (sounds.get(key) === entry) {
      if (force && cached?.ready && !entry.invalidated) sounds.set(key, cached);
      else sounds.delete(key);
    }
    throw err;
  }
}
