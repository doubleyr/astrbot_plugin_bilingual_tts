import { connectionName, controlsFor, modelFor, protocols, toneName } from './models.js';

export const voiceSearch = '<input class="voice-search" type="search" autocomplete="off" aria-label="搜索声音或音色" placeholder="搜索名称、音色 ID 或服务">';

export function matchesVoice(v, term) {
  if (!term) return true;
  const model = modelFor(v);
  const protocol = controlsFor(v)?.protocol;
  return [v.name, v.voice_id, toneName(v), v.model, model && connectionName(model), protocol, protocols[protocol]]
    .some(value => String(value ?? '').toLowerCase().includes(term));
}
