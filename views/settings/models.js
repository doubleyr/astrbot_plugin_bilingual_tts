import { state, targetIndex } from './store.js';
function sharedModel(v) {
  const host = providerFor(v);
  return (
    modelFor(v)?.model ||
    state.hostModels.get(v.tts_provider_id) ||
    v.model_id ||
    Object.values(CTTS_PRESETS).find((o) => o.protocol === host?.protocol)?.model ||
    ''
  );
}
const outputs = { 文字在前: 'text_then_voice', 语音在前: 'voice_then_text', 仅发语音: 'voice_only' };
const languages = ['跟随正文', '中文', '日语', '英语', '韩语', '粤语'];
const fresh = () => ({
  voice_language: '中文',
  output_mode: 'text_then_voice',
  speak_tendency: 50,
  speak_probability: 50,
  enable_smart_judge: true,
  enable_custom_judge: false,
  custom_judge_rules: '',
  enable_advanced_tts: true,
  single_round_tool: true,
  advanced: {
    max_voice_length: 200,
    group_cooldown: 0,
    enable_text_clean: true,
    custom_clean_rules: '',
    skip_code_and_url: true,
    skip_regex_rules: '',
    custom_prompt_template: '',
  },
});
const targetIcon = (n) => (n < targetIndex.people ? 'user' : 'chat');
const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
const missingFields = (p) =>
  [
    !p.targets.length && '目标',
    !p.muted && !state.voices[p.voice] && '声音',
    !p.muted && state.voices[p.voice] && !controlsFor(state.voices[p.voice]) && '供应商',
    !p.muted && needsTone(state.voices[p.voice]) && '音色',
    !p.muted && !ruleFor(p) && '规则',
  ].filter(Boolean);
const defaultId = () => (state.rules.some((r) => r.id === 'default') ? 'default' : '');
const modelFor = (v) => state.models.find((m) => m.id === v?.active_custom_tts_id);
const providerFor = (v) =>
  v?.tts_provider_id ? state.providers.find((p) => p.id === v.tts_provider_id) : null;
const controlsFor = (v) => modelFor(v) || (providerFor(v)?.protocol ? providerFor(v) : null);
const voiceDefaults = (m) => ({
  voice_id: m.voice_id || '',
  speed: Math.max(m.protocol === 'minimax' ? 0.5 : 0.25, m.speed ?? 1),
  volume: m.volume ?? 0,
});
function syncModels() {
  for (const m of state.models) {
    if (state.voices.some((v) => v.active_custom_tts_id === m.id)) {
      delete m.voice_id;
      delete m.speed;
      delete m.volume;
    }
  }
  for (const v of state.voices)
    v.model = v.active_custom_tts_id
      ? modelFor(v)?.name || '模型已失效'
      : providerFor(v)?.id || '请选择供应商';
}
function normalizeTendency(value) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return 50;
  // Match the server's nearest tier, including ties to the even index.
  const scaled = Math.max(0, Math.min(100, Number(value))) / 25;
  const lower = Math.floor(scaled);
  return 25 * (scaled - lower === 0.5 && lower % 2 === 0 ? lower : Math.round(scaled));
}
function normalizeProb(value, fallback = 50) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return fallback;
  return Math.max(0, Math.min(100, Math.round(Number(value))));
}
function makePlan(row, id) {
  const s = row.settings;
  const targets = [
    ...row.personas.map((k) => targetIndex.keys.indexOf(k)),
    ...row.sessions.map((k) => targetIndex.keys.indexOf(k, targetIndex.people + 1)),
  ];
  if (row.all_sessions) targets.push(targetIndex.people);
  const tendency = normalizeTendency(s.speak_tendency);
  const prob = normalizeProb(s.speak_probability, tendency);
  return {
    id,
    name: row.name,
    ruleId: row.rule_id ?? defaultId(),
    settings: s,
    voice: state.voices.findIndex((v) => v.id === row.preset_id),
    targets,
    enabled: row.enabled,
    muted: row.muted,
    lang: s.voice_language,
    advanced: s.enable_advanced_tts !== false,
    smart: s.enable_smart_judge !== false,
    tendency,
    prob,
    out: Object.keys(outputs).find((k) => outputs[k] === s.output_mode),
    limit: s.advanced.max_voice_length,
    cooldown: s.advanced.group_cooldown,
  };
}
function mergeSessions(rows) {
  for (const row of rows) {
    if (!row.umo) continue;
    const k = row.group_id ? [...row.umo.split(':').slice(0, 2), row.group_id].join(':') : row.umo;
    let i = targetIndex.keys.indexOf(k, targetIndex.people + 1);
    if (i < 0) {
      i = targetIndex.keys.length;
      targetIndex.keys.push(k);
    }
    targetIndex.labels[i] = row.name || k;
    targetIndex.details[i] = targetIndex.labels[i] === k ? '' : k;
  }
}
const protocols = { fish_audio: 'Fish Audio', openai: 'OpenAI 兼容', minimax: 'MiniMax', mimo: 'MiMo' };
const modelInfo = (m) => [protocols[m.protocol], m.model].filter(Boolean).join(' · ');
const voiceUsers = (i) => state.plans.filter((p) => p.voice === i);
const modelUsers = (m) => state.voices.filter((v) => v.active_custom_tts_id === m.id);
function impactedPlans(voices) {
  return state.plans.filter((p) => voices.includes(state.voices[p.voice]));
}
const sourceKey = (v) =>
  v?.active_custom_tts_id
    ? 'm:' + v.active_custom_tts_id
    : v?.tts_provider_id
      ? 'p:' + v.tts_provider_id
      : '';
const CTTS_PRESETS = {
  fish: {
    name: 'Fish Audio 官方',
    protocol: 'fish_audio',
    base_url: 'https://api.fish.audio',
    model: 's1',
    format: 'mp3',
  },
  openai: {
    name: 'OpenAI 官方 TTS',
    protocol: 'openai',
    base_url: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini-tts',
    format: 'mp3',
  },
  siliconflow: {
    name: '硅基流动 CosyVoice2',
    protocol: 'openai',
    base_url: 'https://api.siliconflow.cn/v1',
    model: 'FunAudioLLM/CosyVoice2-0.5B',
    format: 'mp3',
  },
  minimax: {
    name: 'MiniMax T2A v2',
    protocol: 'minimax',
    base_url: 'https://api.minimaxi.com/v1',
    model: 'speech-2.8-hd',
    format: 'mp3',
  },
  mimo: {
    name: '小米 MiMo TTS',
    protocol: 'mimo',
    base_url: 'https://api.xiaomimimo.com/v1',
    model: 'mimo-v2.5-tts',
    format: 'mp3',
  },
  relay: {
    name: '自定义中转兼容',
    protocol: 'fish_audio',
    base_url: 'https://',
    model: 's1',
    format: 'mp3',
  },
};
function connectionName(m) {
  const same = state.models.filter((o) => o.name === m.name);
  return same.length > 1 || state.providers.some((o) => o.id === m.name)
    ? m.name + ' · ' + modelInfo(m) + ' #' + (same.indexOf(m) + 1)
    : m.name;
}
function needsTone(v) {
  return (
    !!v && (v.tone_missing || (!!v.sample_id && !state.library.some((t) => t.mime && t.id === v.sample_id)))
  );
}
function toneName(v) {
  if (needsTone(v)) return '参考音频不可用 · 请选择音色';
  if (v.sample_id)
    return '克隆 · ' + (state.library.find((t) => t.id === v.sample_id)?.name || '参考音频不可用');
  const preset = state.library.find((t) => t.source === sourceKey(v) && t.voice === v.voice_id && t.voice);
  return preset ? preset.name + ' · ' + preset.voice : v.voice_id;
}
const isCosy = (v) =>
  controlsFor(v)?.protocol === 'openai' && sharedModel(v) === CTTS_PRESETS.siliconflow.model;
const cloneProtocol = (d) => (isCosy(d) ? 'cosy' : controlsFor(d)?.protocol);
const usesText = (p) => ['fish_audio', 'cosy'].includes(p);
function clipText(t, d) {
  if (t.transcript != null) return t.transcript;
  if (t.id === d.sample_id && d.sample_text) return d.sample_text;
  const old = new Set(
    state.voices.filter((v) => v.sample_id === t.id && v.sample_text).map((v) => v.sample_text)
  );
  return old.size === 1 ? [...old][0] : '';
}
const ruleFor = (p) => state.rules.find((r) => r.id === p.ruleId);
const ruleUsers = (r) => state.plans.filter((p) => p.ruleId === r.id);

export {
  sharedModel,
  modelFor,
  voiceDefaults,
  syncModels,
  makePlan,
  mergeSessions,
  outputs,
  ruleFor,
  missingFields,
  controlsFor,
  needsTone,
  sourceKey,
  languages,
  targetIcon,
  cloneProtocol,
  usesText,
  modelUsers,
  impactedPlans,
  voiceUsers,
  uid,
  providerFor,
  connectionName,
  toneName,
  clipText,
  protocols,
  CTTS_PRESETS,
  isCosy,
  ruleUsers,
  fresh,
  normalizeProb,
};
