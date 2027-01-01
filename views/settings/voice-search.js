import { state } from './store.js';
import { builtinVoiceName } from './presets.js';
import { connectionName, controlsFor, modelFor, protocols, sharedModel, serviceLabel, sourceKey, needsTone } from './models.js';

export const voiceSearch = '<input class="voice-search" type="search" autocomplete="off" aria-label="搜索声音或音色" placeholder="搜索名称、音色 ID 或服务">';

export function matchesVoice(v, term) {
  if (!term) return true;
  const model = modelFor(v);
  const protocol = controlsFor(v)?.protocol;
  return [v.name, v.voice_id, toneName(v), serviceLabel(v), model && connectionName(model), protocol, protocols[protocol]]
    .some(value => String(value ?? '').toLowerCase().includes(term));
}

export function savedPreset(source, voice) {
  return voice && state.library.find(t => t.id && t.source === source && t.voice === voice);
}

export function toneName(v) {
  if (needsTone(v)) return v.sample_id ? '参考音频不可用' : '待选音色';
  if (v.use_default_tone) return '服务默认音色';
  if (v.sample_id)
    return '克隆 · ' + (state.library.find((t) => t.id === v.sample_id)?.name || '参考音频不可用');
  const preset = savedPreset(sourceKey(v), v.voice_id);
  if (preset) return preset.name + ' · ' + preset.voice;
  const ctrl = controlsFor(v);
  const official = ctrl ? builtinVoiceName(ctrl.protocol, sharedModel(v), v.voice_id, ctrl.base_url || '') : '';
  return official ? official + ' · ' + v.voice_id : v.voice_id;
}
