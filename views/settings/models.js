import { state, targetIndex } from './store.js';
export function sameKeyTarget(original, next) {
  return original.protocol === next.protocol && original.base_url === next.base_url &&
    (!/^http:\/\//i.test(next.base_url) || (original.proxy || '') === (next.proxy || ''));
}
// An unacknowledged key stays on the model, never in a reopened password field.
// Read the live model so an acknowledgement can replace the key with a reference.
export function connectionKey(original, next, entered, clear) {
  if (next.protocol === 'edge_tts' || clear) return { api_key: '', has_api_key: false };
  const pending = sameKeyTarget(original, next) ? original.api_key : '';
  return { api_key: entered || pending || '', has_api_key: !!original.has_api_key };
}
function sharedModel(v) {
  const host = providerFor(v);
  return (
    modelFor(v)?.model ||
    state.hostModels.get(v.tts_provider_id) ||
    v.model_id ||
    host?.model ||
    ''
  );
}
export const ratesFor = (profile, format) =>
  profile.format_rates?.[format] ?? (profile.fixed?.includes(format) ? [0] : profile.rates);
export function audioValues(profile, v) {
  if (!profile) return {};
  const format = profile.formats.includes(v.format) ? v.format : profile.formats[0];
  const rates = ratesFor(profile, format);
  // The host fallback is a complete pair, including when moving from
  // Qwen's automatic WAV rate back to a model that also offers WAV.
  if (v.tts_provider_id && v.sample_rate != null && !rates.includes(v.sample_rate)) {
    const first = profile.formats[0];
    return { format: first, sample_rate: ratesFor(profile, first)[0] };
  }
  return { format, sample_rate: rates.includes(v.sample_rate) ? v.sample_rate : rates[0] };
}
const outputs = {
  text_then_voice: { label: '文字优先', hint: '等语音合成后，先发文字，再发语音。' },
  voice_then_text: { label: '语音优先', hint: '等语音合成后，先发语音，再发文字。' },
  text_async_voice: { label: '独立发送', hint: '文字不用等语音，谁先准备好就先发谁。' },
  voice_only: {
    label: '仅发语音',
    hint: '台词能完整表达回复时只发语音。遇到代码、链接、台词超长或语音失败时，保留文字。',
  },
};
const languages = ['跟随正文', '中文', '日语', '英语', '韩语', '粤语'];
const fresh = (legacy) => ({
  voice_language: '中文',
  output_mode: 'text_then_voice',
  speak_tendency: 50,
  speak_probability: legacy?.enable_smart_judge === false ? normalizeProb(legacy.speak_probability) : 50,
  enable_smart_judge: legacy?.enable_smart_judge !== false,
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
const hasTargets = p => Boolean(p.personas.length || p.sessions.length || p.users.length);
// Groups intersect. Inside each group, adding an alternative can widen the
// audience, as can removing its last restriction while another group remains.
export function broadensTargets(before, after) {
  if (!hasTargets(after)) return false;
  if (!hasTargets(before)) return true;
  for (const key of ['personas', 'sessions', 'users']) {
    const was = before[key], next = after[key];
    const unrestricted = items => !items.length || (key === 'sessions' && items.includes(''));
    if (unrestricted(was)) {
      // A legacy unscoped sender ID also works outside OneBot once scoped to a chat.
      if (key === 'sessions' && !unrestricted(next) && before.users.length &&
          after.users.some(id => !(id.startsWith('@') && id.includes('/')))) return true;
      continue;
    }
    const selected = new Set(was);
    if (unrestricted(next) || next.some(id => !selected.has(id))) return true;
  }
  return false;
}
const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
function missingFields(p) {
  const v = state.voices[p.voice];
  return [
    !hasTargets(p) && '目标',
    !v && '声音',
    v && !controlsFor(v) && '语音服务',
    needsTone(v) && '音色',
    !ruleFor(p) && '规则',
  ].filter(Boolean);
}
const modelFor = (v) => state.models.find((m) => m.id === v?.active_custom_tts_id);
const providerFor = (v) =>
  v?.tts_provider_id ? state.providers.find((p) => p.id === v.tts_provider_id) : null;
export function supportedService(service) {
  const protocol = service?.protocol === 'nimo' ? 'mimo' : service?.protocol;
  return Object.hasOwn(protocols, protocol) && Object.hasOwn(state.audioProfiles, protocol);
}
function controlsFor(v) {
  if (!!v?.active_custom_tts_id === !!v?.tts_provider_id) return null;
  const service = v?.active_custom_tts_id ? modelFor(v) : providerFor(v);
  return supportedService(service) ? service : null;
}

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
    if (!supportedService(m)) continue;
    const users = modelUsers(m);
    if (!users.length) continue;
    // A legacy connection can supply tuning to several voices independently.
    // Tone selection always belongs to the voice, including the default tone.
    for (const key of ['speed', 'volume']) {
      if (m[key] != null) {
        for (const voice of users) voice[key] ??= m[key];
      }
      delete m[key];
    }
    delete m.voice_id;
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
  const draft = Object.hasOwn(row, 'draft') && row.draft !== false;
  const tendency = normalizeTendency(s.speak_tendency);
  const prob = normalizeProb(s.speak_probability, normalizeProb(s.speak_tendency));
  return {
    id,
    name: row.name,
    planId: row.plan_id || uid(),
    ruleId: row.rule_id || '',
    settings: s,
    voice: state.voices.findIndex((v) => v.id === row.preset_id),
    personas: [...row.personas],
    sessions: row.all_sessions ? ['', ...row.sessions] : [...row.sessions],
    users: [...(row.users || [])],
    draft,
    enabled: !draft && row.enabled === true,
    lang: s.voice_language,
    advanced: s.enable_advanced_tts !== false,
    smart: s.enable_smart_judge !== false,
    tendency,
    prob,
    out: Object.hasOwn(outputs, s.output_mode) ? s.output_mode : 'text_then_voice',
    limit: s.advanced.max_voice_length,
    cooldown: s.advanced.group_cooldown,
  };
}
export function serializePlan(p) {
  return {
    name: p.name,
    rule_id: ruleFor(p)?.id || '',
    plan_id: p.planId,
    draft: p.draft,
    enabled: !p.draft && p.enabled,
    preset_id: state.voices[p.voice]?.id || '',
    target_mode: 'and',
    users: p.users,
    personas: p.personas,
    sessions: p.sessions.filter(Boolean),
    all_sessions: p.sessions.includes(''),
    settings: {
      ...p.settings,
      voice_language: p.lang,
      output_mode: p.out,
      enable_smart_judge: p.smart,
      enable_advanced_tts: p.advanced,
      single_round_tool: true,
      speak_tendency: p.tendency,
      speak_probability: p.prob,
      advanced: { ...p.settings.advanced, max_voice_length: p.limit, group_cooldown: p.cooldown },
    },
  };
}

// Use a matching example until the user starts a script or chooses a language.
export function suggestPreviewLanguage(language) {
  const test = state.test;
  if (test.languageChosen || test.words || !languages.includes(language)) return;
  const rows = test.script?.rows;
  if (rows) {
    if (rows.length !== 1 || rows[0].text) return;
    rows[0].language = language;
  }
  test.language = language;
}

// Refresh only the display data. Selections, including unsaved ones and offline
// contacts, keep their original IDs regardless of list order.
function mergeTargets({ personas = ['default'], sessions = [] }, plans) {
  const index = targetIndex;
  if (plans) {
    index.personas.clear();
    index.sessions.clear();
    index.sessions.set('', { label: '全部会话' });
  }
  const known = new Set(personas || ['default']);
  const keys = new Set([...known, ...index.personas.keys()]);
  for (const p of plans || []) {
    for (const id of p.personas) keys.add(id);
    for (const id of p.sessions) addSession(id);
  }
  for (const id of keys) {
    if (!personas && index.personas.has(id)) continue;
    const label = id === 'default' ? '默认人格' : known.has(id) ? id : id + '（未找到）';
    index.personas.set(id, { label });
  }
  for (const row of sessions) {
    if (!row.umo) continue;
    const parts = row.umo.split(':');
    const id = row.group_id && parts.length >= 2 ? [parts[0], parts[1], row.group_id].join(':') : row.umo;
    const label = row.name || id;
    const detail = [row.platform_label, row.chat_type, label !== id && id].filter(Boolean).join(' · ');
    index.sessions.set(id, { label, detail });
  }
}
export function selectSession(sessions, id) {
  // A blank ID means all conversations. Never broaden a selection silently.
  if (id) sessions.delete('');
  else sessions.clear();
  sessions.add(id);
}
function addSession(id) {
  if (!targetIndex.sessions.has(id)) targetIndex.sessions.set(id, { label: id });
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
const modelInfo = (m) => [supportedService(m) ? protocols[m.protocol] : '需重选协议', m.model].filter(Boolean).join(' · ');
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
  const tones = [v.voice_id?.trim(), v.sample_id, v.use_default_tone === true].filter(Boolean);
  if (v.tone_missing || tones.length !== 1) return true;
  return !!v.sample_id && !state.library.some((t) => t.mime && t.id === v.sample_id);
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
  mergeTargets,
  addSession,
  outputs,
  ruleFor,
  missingFields,
  controlsFor,
  needsTone,
  sourceKey,
  languages,
  hasTargets,
  cloneProtocol,
  usesText,
  modelUsers,
  impactedPlans,
  voiceUsers,
  uid,
  providerFor,
  connectionName,
  clipText,
  protocols,
  CTTS_PRESETS,
  isCosy,
  ruleUsers,
  fresh,
  normalizeProb,
};
