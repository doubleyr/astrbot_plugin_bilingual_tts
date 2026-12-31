import { bounded, bridge } from './bridge.js';
import { audioValues, effectiveProfile, modelFor, playbackVolume, providerFor, serviceProfile } from './models.js';
import { state } from './store.js';

export const example = row => state.samples[row.language] || state.samples.中文 || '';
export const spoken = row => row.text.trim() || example(row);

// Validate the live host only when the user has requested synthesis.
export async function hostedPreviewVoice(voice) {
  const provider = providerFor(voice);
  const previous = effectiveProfile(voice);
  const { tts_providers } = await bounded(bridge.apiGet('config', { providers_only: '1' }));
  const live = tts_providers?.find(p => p.id === voice.tts_provider_id);
  if (!live || live.protocol !== provider?.protocol) throw Error('托管服务已停用或协议已变更，请刷新设置页');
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
    voice_id: v.voice_id?.trim() || '',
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

// Identify what the user sees independently of any later changes on AstrBot.
function localPayload(draft, row) {
  const host = providerFor(draft);
  return previewPayload(host ? {
    ...draft, model_id: state.hostModels.get(host.id) || host.model, host_revision: host.revision,
  } : draft, spoken(row));
}

// A changed input or selection invalidates both the hosted lookup and its result.
export async function requestPreview(draft, line, { valid, force, replayOnly }) {
  if (!valid()) return;
  let body = localPayload(draft, line);
  let localKey;
  if (draft.tts_provider_id && !replayOnly) {
    localKey = requestKey(body);
    const voice = await hostedPreviewVoice(draft);
    if (!valid()) return;
    body = previewPayload(voice, body.text);
  }
  const audio = await previewAudio(line, body, { force, replayOnly, localKey });
  if (valid()) return audio;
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

// Both editors use the same in-memory draft and at most two readings of its text.
const previews = new WeakMap();
export function invalidateServicePreviews(id) {
  const sounds = previews.get(state?.test)?.sounds;
  if (!sounds) return;
  for (const [key, entry] of sounds) {
    if (entry.service !== id) continue;
    entry.invalidated = true;
    sounds.delete(key);
  }
}

function requestKey(body) {
  const service = body.custom_tts_model || providerFor(body);
  const profile = service?.protocol && serviceProfile(service.protocol, body.voice_options?.model_id || service.model);
  // Replacing credentials explicitly invalidates this service. Never keep a
  // plaintext key here or miss the cache when the server acknowledges it.
  return JSON.stringify(body, (field, value) => {
    if (field === 'custom_tts_model' && value)
      return { ...value, name: undefined, api_key: undefined, has_api_key: undefined, proxy: value.proxy || undefined };
    if (field === 'extra' && value) return Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]]));
    // Keep dB in the request. Only the cache compares the service's discrete gain levels.
    if (field === 'voice_options' && profile?.volume && profile.volume_scale) {
      const db = playbackVolume(profile, value.volume);
      return { ...value, volume: Math.round(profile.volume_scale * 10 ** (db / 20)) };
    }
    return value;
  });
}

// The two retained results are ordered by recency. A confirmed retake can
// resolve a newer host revision for the very same on-screen settings.
function localRecording(row, key, touch = false) {
  const sounds = previews.get(row)?.sounds;
  if (!sounds) return;
  let latest;
  for (const [wireKey, entry] of sounds) {
    if (entry.audio && (entry.localKey === key || wireKey === key)) latest = wireKey;
  }
  const recording = sounds.get(latest);
  if (touch && recording) {
    sounds.delete(latest);
    sounds.set(latest, recording);
  }
  return recording?.audio;
}

export function canReplay(voice, row) {
  if (!modelFor(voice) && !providerFor(voice)) return false;
  return !!localRecording(row, requestKey(localPayload(voice, row)));
}
export async function previewAudio(row, body, { force = false, replayOnly = false, localKey } = {}) {
  const key = requestKey(body);
  // A stale replay click must never turn into a billable synthesis.
  if (replayOnly) {
    const audio = localRecording(row, key, true);
    if (!audio) throw Error('回放已失效，请确认后再合成。');
    return audio;
  }
  // The example language selects placeholder text. It does not change how a
  // custom line is spoken and must not incur another charge for that line.
  const line = body.text;
  let cache = previews.get(row);
  if (cache?.line !== line) {
    cache = { line, sounds: new Map() };
    previews.set(row, cache);
  }
  const { sounds } = cache;
  // Only explicit playback can reuse unversioned hosted audio.
  const cacheable = !body.tts_provider_id || !!body.voice_options?.host_revision;
  const cached = sounds.get(key);
  // Keep the prior take if a retake under a different host revision fails.
  if (force && localKey && !cached) localRecording(row, localKey, true);
  const entry = cacheable && cached && !(force && cached.audio) ? cached : {
    service: body.custom_tts_model?.id,
    request: bounded(bridge.apiPost('tts/preview', body), 69000),
  };
  sounds.delete(key);
  sounds.set(key, entry);
  if (sounds.size > 2) sounds.delete(sounds.keys().next().value);
  try {
    const result = await entry.request;
    if (entry.invalidated) throw Error('语音服务已更改，请重新试听。');
    if (!result?.audio_base64)
      throw Error(result?.error?.message || result?.message || result?.error || '未收到音频，请检查服务响应。');
    entry.audio = result;
    entry.localKey = localKey;
    return result;
  } catch (err) {
    if (sounds.get(key) === entry) {
      if (force && cached?.audio && !entry.invalidated) sounds.set(key, cached);
      else sounds.delete(key);
    }
    throw err;
  }
}
