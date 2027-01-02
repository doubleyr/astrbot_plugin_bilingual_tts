import { bounded, bridge } from './bridge.js';
import {
  audioValues, effectiveProfile, modelFor, playbackVolume, providerFor, serviceLabel, serviceProfile, sourceKey,
} from './models.js';
import { state, syncState } from './store.js';
import { onlineOriginFor, rememberOnlineOrigin } from './tones.js';
import { playbackSpeed, preferredSpeed } from './tuning-scale.js';
import { directories, liveHostedProvider, OnlineToneExpired } from './voice-directory.js';

export const example = row => state.samples[row.language] || state.samples.中文 || '';
export const spoken = row => row.text.trim() || example(row);

export async function hostedPreviewVoice(voice) {
  const previous = effectiveProfile(voice);
  const live = await liveHostedProvider(voice, onlineOriginFor(voice));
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
  if (result.speed != null) {
    const speed = previous?.speed ? preferredSpeed(previous, result.speed, saved?.speed) : result.speed;
    result.speed = playbackSpeed(profile, speed);
  }
  if (result.volume != null) result.volume = playbackVolume(profile, result.volume);
  return result;
}

// Both preview surfaces send only the service and fixed voice settings.
function previewPayload(v, text) {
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

// History and replay share the same decoded clips. Keep request identities
// separate from the voices users can copy out of history.
const identities = new WeakMap();
const pending = new WeakMap();
export const maxPreviewTakes = 10;
const maxBytes = 24 * 1024 * 1024;

function cancelRequests(row, service) {
  const requests = pending.get(row);
  if (!requests) return;
  for (const [key, entry] of requests) {
    if (service !== undefined && entry.service !== service) continue;
    entry.invalidated = true;
    requests.delete(key);
  }
}

function release(take) {
  identities.delete(take);
  URL.revokeObjectURL(take.url);
}

export function clearPreviewHistory(row) {
  cancelRequests(row);
  row.takes?.splice(0).forEach(release);
}

export function invalidateServicePreviews(id) {
  const row = state?.test;
  cancelRequests(row, id);
  // Old recordings are still playable by hand, never a match for new credentials.
  for (const take of row?.takes || [])
    if (identities.get(take)?.service === id) identities.delete(take);
}

function requestKey(body) {
  const service = body.custom_tts_model || providerFor(body);
  const profile = service?.protocol && serviceProfile(service.protocol, body.voice_options?.model_id || service.model);
  // Replacing credentials explicitly invalidates this service. Never keep a
  // plaintext key here or miss the cache when the server acknowledges it.
  return JSON.stringify(body, (field, value) => {
    // Saving an unrelated setting must not turn local replay into a paid request.
    if (field === 'config_revision') return undefined;
    if (field === 'custom_tts_model' && value) {
      const { id, protocol, model, base_url, proxy } = value;
      return { id, protocol, model, base_url, proxy: proxy || undefined };
    }
    if (field === 'extra' && value) return Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]]));
    // Keep dB in the request. Only the cache compares the service's discrete gain levels.
    if (field === 'voice_options' && profile?.volume && profile.volume_scale) {
      const db = playbackVolume(profile, value.volume);
      return { ...value, volume: Math.round(profile.volume_scale * 10 ** (db / 20)) };
    }
    return value;
  });
}

// A retake can resolve a different host revision for the same on-screen
// settings. Prefer the latest synthesis, regardless of the order of playback.
function localRecording(row, key) {
  return row.takes?.find(take => {
    const identity = identities.get(take);
    return identity && (identity.key === key || identity.localKey === key);
  });
}

export function makeClip(res, voice, language) {
  const mime = (res.mime || 'audio/wav').split(';')[0].toLowerCase();
  const ext = {
    'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac',
    'audio/flac': 'flac', 'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/webm': 'webm',
  }[mime] || 'wav';
  const binary = atob(res.audio_base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const stem = (voice.name || '试听').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  return { blob: new Blob([bytes], { type: mime }), name: `${stem}-${language}.${ext}` };
}

function makeTake(audio, line, draft) {
  const { language } = line;
  const clip = makeClip(audio, draft, language);
  if (clip.blob.size > maxBytes) throw Error('音频过大，请缩短试听台词。');
  return {
    clip, url: URL.createObjectURL(clip.blob), voice: draft, service: serviceLabel(draft), language,
    summary: [language, draft.speed && draft.speed + '×', draft.volume && draft.volume + ' dB',
      draft.pitch && '音调 ' + draft.pitch].filter(Boolean).join(' · '),
    text: spoken(line), script: line.text,
  };
}

function retain(takes, take, identity) {
  const previous = takes.findIndex(item => identities.get(item)?.key === identity.key);
  if (previous >= 0) release(takes.splice(previous, 1)[0]);
  identities.set(take, identity);
  takes.unshift(take);
  let bytes = 0;
  const overflow = takes.findIndex((item, i) => {
    bytes += item.clip.blob.size;
    return i >= maxPreviewTakes || bytes > maxBytes;
  });
  if (overflow >= 0) takes.splice(overflow).forEach(release);
}

export function canReplay(voice, row) {
  if (!modelFor(voice) && !providerFor(voice)) return false;
  return !!localRecording(row, requestKey(localPayload(voice, row)));
}

export async function requestPreview(draft, row, { valid, force, replayOnly }) {
  if (!valid()) return;
  let body = localPayload(draft, row);
  // A stale replay click must never turn into a billable synthesis.
  if (replayOnly) {
    const take = localRecording(row, requestKey(body));
    if (!take) throw Error('回放已失效，请确认后再合成。');
    return take;
  }

  // Direct discovery and synthesis share the page's confirmed configuration.
  // Only the host can change independently and needs a separate live lookup.
  let localKey;
  if (draft.tts_provider_id) {
    localKey = requestKey(body);
    const voice = await hostedPreviewVoice(draft);
    if (!valid()) return;
    body = previewPayload(voice, body.text);
    if (voice.speed !== draft.speed)
      draft = rememberOnlineOrigin({ ...draft, speed: voice.speed }, onlineOriginFor(draft));
  } else if (body.custom_tts_model) {
    const origin = onlineOriginFor(draft);
    if (origin) {
      if (origin !== directories.get(sourceKey(draft))?.origin || !syncState.revision?.body)
        throw new OnlineToneExpired('设置已变更');
      body.config_revision = syncState.revision.body;
    }
  }
  const key = requestKey(body);
  const takes = row.takes ??= [];
  // Only explicit playback can reuse unversioned hosted audio.
  const cacheable = !body.tts_provider_id || !!body.voice_options?.host_revision;
  if (!force && cacheable) {
    const cached = takes.find(take => identities.get(take)?.key === key);
    if (cached) return cached;
  }
  let requests = pending.get(row);
  if (!requests) {
    requests = new Map();
    pending.set(row, requests);
  }
  let entry = requests.get(key);
  if (!entry) {
    entry = {
      service: body.custom_tts_model?.id,
      request: bounded(bridge.apiPost('tts/preview', body), 69000),
    };
    requests.set(key, entry);
  }
  try {
    const result = await entry.request;
    if (entry.invalidated) throw Error('语音服务已更改，请重新试听。');
    if (!valid()) return;
    if (entry.take) return entry.take;
    if (result?.conflict) throw new OnlineToneExpired('设置已变更');
    if (!result?.audio_base64)
      throw Error(result?.error?.message || result?.message || result?.error || '未收到音频，请检查服务响应。');
    // Only replace a playable take after the new request and conversion succeed.
    const take = makeTake(result, row, draft);
    retain(takes, take, { key, localKey, service: entry.service });
    entry.take = take;
    return take;
  } finally {
    if (requests.get(key) === entry) requests.delete(key);
  }
}
