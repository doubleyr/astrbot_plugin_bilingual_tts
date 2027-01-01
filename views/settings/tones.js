import { state } from './store.js';
import { builtinVoicesFor } from './presets.js';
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

export function toneServices(entries) {
  return entries.map(entry => {
    const ref = serviceRef(entry);
    const profile = effectiveProfile(ref);
    return {
      key: entry.key, name: entry.name, ref, profile,
      protocol: controlsFor(ref)?.protocol, model: sharedModel(ref),
      base: entry.model?.base_url || '',
    };
  }).filter(s => s.profile);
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
const referencedTones = source => state.voices.filter(v => sourceKey(v) === source && v.voice_id)
  .map(v => ({ voice: v.voice_id }));

// Keep just the sample links for local tones displaced by a new search.
// The service directory owns them, so a connection reset drops them too.
export function retainSamples(source, previous, items) {
  if (!previous) return;
  const local = new Set([...savedTones(source), ...referencedTones(source)].map(t => t.voice));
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
    const { key: source, protocol, model, base } = service;
    const { items: online = [], current, samples, origin } = remote.get(source) || {};
    const onlineById = new Map(online.map(item => [item.voice, item]));
    const saved = savedTones(source);
    const builtin = builtinVoicesFor(protocol, model, base);
    const official = new Map(builtin.map(item => [item.voice, item]));
    const referenced = referencedTones(source);
    const stars = new Set(saved.filter(t => t.favorite).map(t => t.voice));
    const rows = [...saved.filter(t => t.id || !t.favorite), ...builtin, ...online, ...saved.filter(t => !t.id && t.favorite), ...referenced];
    // The active tone can still be auditioned without appearing in unrelated results.
    const retained = current && !onlineById.has(current.voice) ? current : null;
    if (retained) {
      onlineById.set(retained.voice, retained);
      rows.push(retained);
    }
    const items = [];
    for (const item of rows) {
      const id = item.voice;
      const key = toneKey(source, id);
      if (!id || byKey.has(key)) continue;
      const local = item.source === source && (item.id || !item.favorite);
      const preset = official.get(id);
      const hit = onlineById.get(id);
      // A new search can confirm a star on this connection. Keep that
      // check even if a later query no longer includes the same ID.
      const favorite = stars.has(id);
      if (favorite && hit && origin) (origin.favorites ??= new Set()).add(id);
      const onlineTone = hit || (favorite && origin?.favorites?.has(id));
      const name = item.builtin ? item.name.split(' · ')[0] : item.name || hit?.name || id;
      const { languages, gender } = toneMetadata(protocol, preset, hit);
      // Keep model/region restrictions visible even when the user has renamed a preset.
      // Descriptive text is searchable but never used to infer filter labels.
      const note = (preset?.note || preset?.name.split(' · ').slice(1).join(' · ') || '')
        .replace(/\*\*|`/g, '');
      const tone = {
        key, name, id, service,
        favorite, featured: !!preset?.featured, builtin: !!preset, tag: preset?.tag,
        kind: local ? '自定义' : preset ? '预设音色' : onlineTone ? '在线音色' : '音色 ID',
        preset: local ? item : null, family: [],
        onlineOrigin: onlineTone && !preset && !local ? origin : undefined,
        preview: hit ? hit.preview_url : samples?.get(id),
        info: [preset?.name, preset?.tag, preset?.meta, note, hit?.desc, ...languages, gender].filter(Boolean).join(' '),
        languages, gender, note,
      };
      byKey.set(key, tone);
      if (item !== retained) items.push(tone);
    }
    return items;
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
    if (preset) {
      preset.family.push(row);
      // A saved voice is an independent local source for this ID.
      preset.onlineOrigin = undefined;
    }
    recording?.family.push(row);
    return row;
  }).reverse();
  // Same-name items need a visible identifier even where the ID column is hidden.
  const names = new Map();
  for (const row of byKey.values()) {
    if (row.favorite && row.service && !localSource(row) && !row.onlineOrigin) {
      row.staleFavorite = true;
      row.missing = true;
    }
    const key = toneKey(row.service?.key || row.preset?.source || '', row.name);
    const previous = names.get(key);
    if (previous) previous.duplicate = row.duplicate = true;
    else names.set(key, row);
  }
  const all = [...tones, ...recordings];
  const custom = [...recordings, ...tones.filter(t => t.preset || (t.family.length && !t.featured && (!t.builtin || t.service?.discoverable)))];
  // Providers without a directory need a place for their remaining built-ins.
  // Keep the curated choices first without promoting manual or remote IDs.
  const featured = tones.filter(t => t.featured);
  for (const tone of tones)
    if (tone.builtin && !tone.featured && tone.service.discoverable === false) featured.push(tone);
  return {
    tones: all, custom, featured, voices, byKey,
    favorites: all.filter(t => t.favorite),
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
