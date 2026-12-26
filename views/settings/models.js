import { state, targetIndex } from './store.js';
import { builtinVoiceName } from './presets.js';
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
const outputs = { 语音在前: 'voice_then_text', 文字在前: 'text_then_voice', 正文不等语音: 'text_async_voice', 仅发语音: 'voice_only' };
const languages = ['跟随正文', '中文', '日语', '英语', '韩语', '粤语'];
const fresh = () => ({
  voice_language: '中文',
  output_mode: 'voice_then_text',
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
    !p.targets.length && !p.users.length && '目标',
    !p.muted && !state.voices[p.voice] && '声音',
    !p.muted && state.voices[p.voice] && !controlsFor(state.voices[p.voice]) && '语音服务',
    !p.muted && needsTone(state.voices[p.voice]) && '音色',
    !p.muted && !ruleFor(p) && '规则',
  ].filter(Boolean);
const modelFor = (v) => state.models.find((m) => m.id === v?.active_custom_tts_id);
const providerFor = (v) =>
  v?.tts_provider_id ? state.providers.find((p) => p.id === v.tts_provider_id) : null;
const controlsFor = (v) => modelFor(v) || (providerFor(v)?.protocol ? providerFor(v) : null);

function effectiveProfile(v) {
  const c = controlsFor(v);
  if (!c) return null;
  const proto = c.protocol === 'nimo' ? 'mimo' : c.protocol;
  const base = state.audioProfiles[proto];
  if (!base) return null;
  const prof = { ...base };
  const model = sharedModel(v);
  const low = String(model || '').trim().toLowerCase();
  if (proto === 'openai') {
    if (model === CTTS_PRESETS.siliconflow.model) {
      prof.cloning = 'instant';
    } else if (low.startsWith('tts-1')) {
      prof.emotion = false;
    }
  } else if (proto === 'elevenlabs') {
    if (low.startsWith('eleven_v4')) {
      prof.speed = false;
    } else if (low && !low.startsWith('eleven_v3') && !low.startsWith('eleven_v4')) {
      prof.emotion = false;
    }
  } else if (proto === 'dashscope' && low.startsWith('qwen') && !low.startsWith('qwen-audio')) {
    prof.formats = ['wav'];
    prof.rates = [0];
    prof.format_rates = {};
    prof.fixed = [];
    prof.speed = false;
    prof.volume = false;
    prof.pitch = false;
    prof.emotion = false;
    prof.cloning = 'none';
  }
  return prof;
}

const voiceDefaults = (m) => {
  const base = state.audioProfiles[m?.protocol];
  const min = base?.speed_min ?? 0.25;
  const max = base?.speed_max ?? 2;
  return {
    voice_id: '',
    speed: Math.min(max, Math.max(min, m.speed ?? 1)),
    volume: m.volume ?? 0,
  };
};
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
      ? modelFor(v)?.name || '语音服务已失效'
      : providerFor(v)?.id || '请选择语音服务';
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
    expression: row.expression ?? null,
    ruleId: row.rule_id || '',
    settings: s,
    voice: state.voices.findIndex((v) => v.id === row.preset_id),
    targets,
    targetMode: 'and',
    users: [...(row.users || [])],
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
    const parts = row.umo.split(':');
    const k = row.group_id && parts.length >= 2 ? [parts[0], parts[1], row.group_id].join(':') : row.umo;
    let i = targetIndex.keys.indexOf(k, targetIndex.people + 1);
    if (i < 0) {
      i = targetIndex.keys.length;
      targetIndex.keys.push(k);
    }
    targetIndex.labels[i] = row.name || k;
    const meta = [row.platform_label, row.chat_type].filter(Boolean).join(' · ');
    const tail = targetIndex.labels[i] === k ? '' : k;
    targetIndex.details[i] = [meta, tail].filter(Boolean).join(' · ');
  }
}
const protocols = {
  edge_tts: 'Edge TTS',
  fish_audio: 'Fish Audio',
  openai: 'OpenAI 兼容',
  minimax: 'MiniMax',
  dashscope: '阿里云百炼',
  mimo: 'MiMo',
  deepseek: 'DeepSeek',
  stepfun: '阶跃星辰',
  elevenlabs: 'ElevenLabs',
  gemini: 'Google Gemini',
  volcengine: '火山引擎豆包',
  azure: '微软 Azure',
  gpt_sovits: 'GPT-SoVITS',
};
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
  edge_tts: {
    name: 'Edge TTS (免费)',
    protocol: 'edge_tts',
    base_url: 'https://speech.platform.bing.com',
    model: 'edge-tts',
  },
  fish: {
    name: 'Fish Audio 官方',
    protocol: 'fish_audio',
    base_url: 'https://api.fish.audio',
    model: 's1',
  },
  siliconflow: {
    name: '硅基流动 CosyVoice2',
    protocol: 'openai',
    base_url: 'https://api.siliconflow.cn/v1',
    model: 'FunAudioLLM/CosyVoice2-0.5B',
  },
  minimax: {
    name: 'MiniMax T2A v2',
    protocol: 'minimax',
    base_url: 'https://api.minimaxi.com/v1',
    model: 'speech-2.8-hd',
  },
  dashscope: {
    name: '阿里云百炼 DashScope',
    protocol: 'dashscope',
    base_url: 'https://dashscope.aliyuncs.com',
    model: 'cosyvoice-v3-flash',
  },
  mimo: {
    name: '小米 MiMo TTS',
    protocol: 'mimo',
    base_url: 'https://api.xiaomimimo.com/v1',
    model: 'mimo-v2.5-tts',
  },
  deepseek: {
    name: 'DeepSeek TTS',
    protocol: 'deepseek',
    base_url: 'https://api.deepseek.com/v1',
    model: 'deepseek-tts',
  },
  stepfun: {
    name: '阶跃星辰 StepFun',
    protocol: 'stepfun',
    base_url: 'https://api.stepfun.com/v1',
    model: 'stepaudio-3-tts',
  },
  openai: {
    name: 'OpenAI 官方 TTS',
    protocol: 'openai',
    base_url: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini-tts',
  },
  elevenlabs: {
    name: 'ElevenLabs 官方',
    protocol: 'elevenlabs',
    base_url: 'https://api.elevenlabs.io/v1',
    model: 'eleven_multilingual_v2',
  },
  gemini: {
    name: 'Google Gemini TTS',
    protocol: 'gemini',
    base_url: 'https://generativelanguage.googleapis.com',
    model: 'gemini-3.8-flash-tts',
  },
  volcengine: {
    name: '火山引擎豆包 TTS',
    protocol: 'volcengine',
    base_url: 'https://openspeech.bytedance.com',
    model: 'seed-tts-2.0',
  },
  azure: {
    name: '微软 Azure AI Speech',
    protocol: 'azure',
    base_url: 'https://eastus.tts.speech.microsoft.com',
    model: 'azure-neural',
  },
  gpt_sovits: {
    name: 'GPT-SoVITS (api_v2)',
    protocol: 'gpt_sovits',
    base_url: 'http://127.0.0.1:9880',
    model: 'api_v2',
  },
  relay: {
    name: '自定义中转兼容',
    protocol: 'fish_audio',
    base_url: 'https://',
    model: 's1',
  },
};
function connectionName(m) {
  const same = state.models.filter((o) => o.name === m.name);
  return same.length > 1 || state.providers.some((o) => o.id === m.name)
    ? m.name + ' · ' + modelInfo(m) + ' #' + (same.indexOf(m) + 1)
    : m.name;
}
function needsTone(v) {
  if (!v || !controlsFor(v)) return false;
  if (v.tone_missing) return true;
  if (v.sample_id) return !state.library.some((t) => t.mime && t.id === v.sample_id);
  return !v.voice_id?.trim() && !v.use_default_tone;
}
function toneName(v) {
  if (needsTone(v)) return v.sample_id ? '参考音频不可用' : '待选音色';
  if (v.use_default_tone) return '服务默认音色';
  if (v.sample_id)
    return '克隆 · ' + (state.library.find((t) => t.id === v.sample_id)?.name || '参考音频不可用');
  const preset = state.library.find((t) => t.source === sourceKey(v) && t.voice === v.voice_id && t.voice);
  if (preset) return preset.name + ' · ' + preset.voice;
  const ctrl = controlsFor(v);
  const official = ctrl ? builtinVoiceName(ctrl.protocol, sharedModel(v), v.voice_id, ctrl.base_url || '') : '';
  return official ? official + ' · ' + v.voice_id : v.voice_id;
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
  effectiveProfile,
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
