import { state } from './store.js';
import { builtinVoicesFor } from './presets.js';
import {
  audioValues, cloneProtocol, controlsFor, effectiveProfile, needsTone, playbackVolume,
  remoteSovits, sharedModel, sourceKey, usesText, voiceUsers,
} from './models.js';

// IDs only have meaning within a connection. A recording, in contrast, has one
// identity across all services. Never infer a cloud link by comparing names.
export const toneKey = (source, id) => JSON.stringify([source, id]);
export const recordingKey = id => toneKey('', id);
export const serviceRef = entry => entry.model
  ? { active_custom_tts_id: entry.model.id }
  : { tts_provider_id: entry.host.id };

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

export function cloneTarget(ref) {
  const model = controlsFor(ref);
  if (!model || model.api_key) return;
  return ref.active_custom_tts_id ? state.cloneTargets?.[model.id] : model.clone_target;
}

function sameTarget(item, ref) {
  return item.source === sourceKey(ref) && item.clone_protocol === controlsFor(ref)?.protocol &&
    item.clone_model === sharedModel(ref) && !!item.clone_target && item.clone_target === cloneTarget(ref);
}

export function linkedPreset(recording, ref) {
  return state.library.find(t => t.recording_id === recording && sameTarget(t, ref));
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
  if (type === 'cloud') {
    const preset = linkedPreset(clip.id, service.ref);
    return preset
      ? { kind: 'linked', label: '已关联', tone: { voice_id: preset.voice } }
      : { kind: 'cloud', label: '需云端创建' };
  }
  return { kind: 'unsupported', label: service ? '不支持克隆' : '未配置服务' };
}

export function recordingFor(v) {
  if (remoteSovits(controlsFor(v))) return '';
  return v.sample_id || (v.voice_id && state.library.find(t => t.recording_id &&
    t.voice === v.voice_id && sameTarget(t, v))?.recording_id);
}

function metadata(item) {
  if (!item?.builtin) return { languages: [], gender: '' };
  const meta = [item.tag, item.meta].join(' ');
  const languages = [...new Set(meta.match(/粤语|中文|英语|日语|韩语|多语种/g) || [])];
  const gender = meta.match(/[男女]声/g) || [];
  return { languages, gender: new Set(gender).size === 1 ? gender[0] : '' };
}

// Do not retain connection objects with credentials in the searchable index.
// Remote results belong to the explicit search and live only in this tab.
export function buildCatalog(services, remote) {
  const byKey = new Map();
  const recordings = state.library.filter(t => t.mime).map(clip => ({
    key: recordingKey(clip.id), clip, name: clip.name, family: [], bindings: [],
  }));
  for (const tone of recordings) {
    tone.bindings = services.map(service => ({ service, ...cloneChoice(tone.clip, service) }));
    byKey.set(tone.key, tone);
  }
  const groups = services.map(service => {
    const { key: source, protocol, model, base } = service;
    const online = remote.get(source) || [];
    const onlineById = new Map(online.map(item => [item.voice, item]));
    const saved = state.library.filter(t => t.source === source && t.voice);
    const linked = new Set(saved.filter(t => t.recording_id && sameTarget(t, service.ref) &&
      byKey.has(recordingKey(t.recording_id))).map(t => t.voice));
    const builtin = builtinVoicesFor(protocol, model, base);
    const official = new Map(builtin.map(item => [item.voice, item]));
    const referenced = state.voices.filter(v => sourceKey(v) === source && v.voice_id)
      .map(v => ({ voice: v.voice_id }));
    const items = [];
    for (const item of [...saved, ...builtin, ...online, ...referenced]) {
      const id = item.voice;
      const key = toneKey(source, id);
      if (!id || linked.has(id) || byKey.has(key)) continue;
      const preset = official.get(id);
      const hit = onlineById.get(id);
      const name = item.builtin ? item.name.split(' · ')[0] : item.name || id;
      const tone = {
        key, name, id, service, preset: item.source === source ? item : null, family: [], preview: hit?.preview_url,
        info: [preset?.name, preset?.tag, preset?.meta, hit?.desc].filter(Boolean).join(' '),
        ...metadata(preset),
      };
      byKey.set(key, tone);
      items.push(tone);
    }
    return items;
  });

  // Interleave providers so a large built-in catalog doesn't bury smaller ones.
  const tones = [];
  for (let i = 0; groups.some(group => i < group.length); i++)
    for (const group of groups) if (group[i]) tones.push(group[i]);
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
  return { tones, recordings, voices };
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

export function extraDisabled(spec, profile, model, format) {
  const id = model.trim().toLowerCase();
  return !!((spec.non_qwen3 && profile.qwen_multimodal) ||
    (spec.only_models && !spec.only_models.includes(id)) ||
    (spec.only_prefixes && !spec.only_prefixes.some(prefix => id.startsWith(prefix))) ||
    spec.exclude_prefixes?.some(prefix => id.startsWith(prefix)) ||
    (spec.only_format && format !== spec.only_format));
}
