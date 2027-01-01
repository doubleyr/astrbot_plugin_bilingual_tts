import { state } from './store.js';
import { builtinIndex } from './presets.js';
import { toneMetadata } from './tone-metadata.js';
import {
  audioValues, cloneProtocol, controlsFor, effectiveProfile, needsTone, playbackVolume,
  remoteSovits, sharedModel, sourceKey, usesText, voiceUsers,
} from './models.js';

// A tone belongs to one service. A recording is a separate library item.
export const toneKey = (source, id) => JSON.stringify([source, id]);
export const recordingKey = id => toneKey('', id);
export const serviceRef = entry => entry.model
  ? { active_custom_tts_id: entry.model.id }
  : { tts_provider_id: entry.host.id };

// Cached audio can outlive a private tone. Track its directory independently
// from the voice payload so neither links nor credentials enter the draft.
const onlineOrigins = new WeakMap();
export function onlineOriginFor(voice) {
  const origin = onlineOrigins.get(voice);
  if (origin || !voice?.voice_id) return origin;
  // Optimistic edits are visible before config/save replies. A new draft or
  // preview of the same ID must keep its guard until the write is confirmed.
  const pending = state.voices?.find(v => onlineOrigins.has(v) &&
    v.voice_id === voice.voice_id && sourceKey(v) === sourceKey(voice));
  return onlineOrigins.get(pending);
}
export function rememberOnlineOrigin(voice, origin) {
  if (origin) onlineOrigins.set(voice, origin);
  return voice;
}
export function forgetOnlineOrigin(voice) {
  onlineOrigins.delete(voice);
}

// A bookmark survives a connection change. It doesn't make the old
// directory entry a locally saved preset or authorize replaying its draft.
export const localSource = tone => !!(tone?.builtin || tone?.preset || tone?.family?.length);

export function expiredOnlineTone(voice, catalog, directories) {
  const origin = onlineOrigins.get(voice);
  const source = sourceKey(voice);
  return origin && origin !== directories.get(source)?.origin &&
    !localSource(catalog.byKey.get(toneKey(source, voice.voice_id)));
}

export function toneService(entry) {
  if (!entry) return;
  const ref = serviceRef(entry);
  const profile = effectiveProfile(ref);
  if (!profile) return;
  return {
    key: entry.key, name: entry.name, ref, profile,
    protocol: controlsFor(ref).protocol, model: sharedModel(ref),
    base: entry.model?.base_url || '',
  };
}

export function cloneChoice(clip, service) {
  if (remoteSovits(controlsFor(service?.ref))) return { kind: 'path', label: '需服务端路径' };
  const type = service?.profile.cloning;
  if (type === 'instant') {
    const protocol = cloneProtocol(service.ref);
    const required = usesText(protocol);
    const text = required || protocol === 'gpt_sovits' ? clip.transcript?.trim() || '' : '';
    return {
      kind: required && !text ? 'transcript' : 'instant',
      label: required && !text ? '待填原文' : '即时克隆',
      tone: { sample_id: clip.id, sample_text: text },
    };
  }
  if (type === 'cloud') return { kind: 'cloud', label: '需云端创建' };
  return { kind: 'unsupported', label: service ? '不支持克隆' : '未配置服务' };
}

export function recordingFor(v) {
  if (remoteSovits(controlsFor(v))) return '';
  return v.sample_id || '';
}

const savedTones = source => state.library.filter(t => t.source === source && t.voice);
const referencedIds = source => state.voices.filter(v => sourceKey(v) === source && v.voice_id).map(v => v.voice_id);

// Keep just the sample links for local tones displaced by a new search.
// The service directory owns them, so a connection reset drops them too.
export function retainSamples(source, previous, items) {
  if (!previous) return;
  const local = new Set([...savedTones(source).map(t => t.voice), ...referencedIds(source)]);
  const samples = new Map(previous.samples);
  for (const id of samples.keys()) if (!local.has(id)) samples.delete(id);
  for (const item of [previous.current, ...previous.items]) {
    if (!item || !local.has(item.voice)) continue;
    samples.delete(item.voice);
    if (item.preview_url) samples.set(item.voice, item.preview_url);
  }
  // A newer result supersedes an older link even if it no longer has a sample.
  for (const item of items) samples.delete(item.voice);
  while (samples.size > 128) samples.delete(samples.keys().next().value);
  return samples;
}

// The editor only needs this service's IDs, names and connection guards.
// Newer manual presets win over older aliases, built-ins and online results.
export function serviceTones(service, { items = [], current, origin, samples } = {}) {
  const { key: source, protocol } = service;
  const manual = new Map(), stars = new Map();
  for (const item of savedTones(source)) {
    if (item.id && !manual.has(item.voice)) manual.set(item.voice, item);
    if (item.favorite) stars.set(item.voice, item);
  }
  const official = builtinIndex(service);
  const online = new Map(items.map(item => [item.voice, item]));
  const referenced = new Set(referencedIds(source));
  const ids = new Set([...manual.keys(), ...official.keys(), ...online.keys(), ...stars.keys(), ...referenced]);
  // A retained selection remains playable without entering the search results.
  if (current) ids.add(current.voice);
  const tones = new Map();
  for (const id of ids) {
    const local = manual.get(id), preset = official.get(id), star = stars.get(id);
    const result = online.get(id);
    const hit = result || (current?.voice === id ? current : null);
    if (star && hit) origin?.favorites.add(star);
    const onlineTone = hit || (star && origin?.favorites.has(star));
    const independent = local || preset || referenced.has(id);
    const onlineOrigin = onlineTone && !independent ? origin : undefined;
    const stale = !!star && !independent && !onlineOrigin;
    const name = local?.name || preset?.name.split(' · ')[0] || (result || star || hit)?.name || id;
    const { languages, gender } = toneMetadata(protocol, preset, hit);
    // Regional restrictions stay visible even on a renamed preset.
    const note = (preset?.note || preset?.name.split(' · ').slice(1).join(' · ') || '').replace(/\*\*|`/g, '');
    tones.set(id, {
      key: toneKey(source, id), name, id, service, preset: local,
      favorite: !!star, featured: !!preset?.featured, builtin: !!preset, tag: preset?.tag,
      kind: local ? '自定义' : preset ? '预设音色' : onlineTone ? '在线音色' : '音色 ID',
      onlineOrigin, staleFavorite: stale, missing: stale, preview: hit ? hit.preview_url : samples?.get(id),
      info: [preset?.name, preset?.tag, preset?.meta, note, hit?.desc, ...languages, gender].filter(Boolean).join(' '),
      languages, gender, note,
    });
  }
  return tones;
}

// Do not retain connection objects with credentials in the searchable index.
// Remote results belong to the explicit search and live only in this tab.
export function buildCatalog(services, remote) {
  const byKey = new Map();
  const recordings = state.library.filter(t => t.mime).map(clip => ({
    key: recordingKey(clip.id), clip, name: clip.name, favorite: !!clip.favorite, family: [], bindings: [],
  }));
  for (const tone of recordings) {
    tone.bindings = services.map(service => ({ service, ...cloneChoice(tone.clip, service) }));
    byKey.set(tone.key, tone);
  }
  const groups = services.map(service => {
    const group = Array.from(serviceTones(service, remote.get(service.key)).values());
    for (const tone of group) {
      tone.family = [];
      byKey.set(tone.key, tone);
    }
    return group;
  });

  // Interleave providers so a large built-in catalog doesn't bury smaller ones.
  const tones = [];
  for (let i = 0; groups.some(group => i < group.length); i++)
    for (const group of groups) if (group[i]) tones.push(group[i]);
  // Presets outlive a removed service. Keep their IDs accessible without
  // ever offering them as suggestions or sending them to another service.
  for (const preset of state.library) {
    if (!preset.voice || preset.mime || services.some(s => s.key === preset.source)) continue;
    const key = toneKey(preset.source, preset.voice);
    if (byKey.has(key)) continue;
    const tone = {
      key, name: preset.name || preset.voice, id: preset.voice, source: preset.source, preset: preset.id ? preset : null,
      kind: preset.id ? '自定义' : '音色 ID', favorite: !!preset.favorite, family: [], languages: [], missing: true,
    };
    byKey.set(key, tone);
    tones.push(tone);
  }
  const voices = state.voices.map((v, index) => {
    const source = sourceKey(v);
    const service = services.find(s => s.key === source);
    const recording = byKey.get(recordingKey(recordingFor(v)));
    const preset = byKey.get(toneKey(source, v.voice_id));
    const row = {
      key: v.id, name: v.name, service, voice: v, index, users: voiceUsers(index),
      missing: !service || needsTone(v), tone: recording || preset,
    };
    preset?.family.push(row);
    recording?.family.push(row);
    return row;
  }).reverse();
  // Same-name items need a visible identifier even where the ID column is hidden.
  const names = new Map();
  for (const row of byKey.values()) {
    const key = toneKey(row.service?.key || row.preset?.source || '', row.name);
    const previous = names.get(key);
    if (previous) previous.duplicate = row.duplicate = true;
    else names.set(key, row);
  }
  const custom = [...recordings, ...tones.filter(t => t.preset || (t.family.length && !t.featured && (!t.builtin || t.service?.discoverable)))];
  // Providers without a directory need a place for their remaining built-ins.
  // Keep the curated choices first without promoting manual or remote IDs.
  const featured = tones.filter(t => t.featured);
  for (const tone of tones)
    if (tone.builtin && !tone.featured && tone.service.discoverable === false) featured.push(tone);
  return {
    custom, featured, voices, byKey,
    favorites: [...tones, ...recordings].filter(t => t.favorite),
  };
}

export function previewVoice(voice) {
  const profile = effectiveProfile(voice);
  if (!profile) return voice;
  const audio = audioValues(profile, voice);
  const schema = state.extraSchemas?.[controlsFor(voice).protocol];
  return {
    ...voice, ...audio, voice_id: voice.voice_id || '',
    speed: profile.speed ? Number(voice.speed || 1) : undefined,
    volume: profile.volume ? playbackVolume(profile, voice.volume) : undefined,
    pitch: profile.pitch ? Number(voice.pitch || 0) : undefined,
    extra: Object.fromEntries(Object.entries(voice.extra || {}).filter(([key]) => {
      const spec = schema?.find(s => s.key === key);
      return spec && !extraDisabled(spec, profile, sharedModel(voice), audio.format);
    })),
  };
}

// Restore effective playback values without overwriting the saved name,
// source or preferences hidden by the current service/model.
export function restoredOptions(saved, take) {
  const voice = previewVoice(take);
  const base = saved && previewVoice(saved);
  const changes = {};
  for (const key of ['format', 'sample_rate', 'sample_text', 'speed', 'volume', 'pitch']) {
    // The library owns the shared sliders. Only copy tone-specific options.
    if (!saved && ['speed', 'volume', 'pitch'].includes(key)) continue;
    if (voice[key] !== base?.[key]) changes[key] = voice[key];
  }
  const extra = { ...saved?.extra };
  const keys = new Set([...Object.keys(base?.extra || {}), ...Object.keys(voice.extra)]);
  for (const key of keys) {
    if (voice.extra[key] === base?.extra[key]) continue;
    if (key in voice.extra) extra[key] = voice.extra[key];
    else delete extra[key];
    changes.extra = extra;
  }
  return changes;
}

export function extraDisabled(spec, profile, model, format) {
  const id = model.trim().toLowerCase();
  return !!((spec.non_qwen3 && profile.qwen_multimodal) ||
    (spec.only_models && !spec.only_models.includes(id)) ||
    (spec.only_prefixes && !spec.only_prefixes.some(prefix => id.startsWith(prefix))) ||
    spec.exclude_prefixes?.some(prefix => id.startsWith(prefix)) ||
    (spec.only_format && format !== spec.only_format));
}
