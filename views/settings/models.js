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
    host?.model ||
    ''
  );
}
export const ratesFor = (profile, format) =>
  profile.format_rates?.[format] ?? (profile.fixed?.includes(format) ? [0] : profile.rates);
export function volumeRange(profile) {
  return [profile?.volume_min ?? -20, profile?.volume_max ?? 20];
}
export function playbackVolume(profile, value) {
  const [min, max] = volumeRange(profile);
  return Math.max(min, Math.min(max, Number(value ?? 0)));
}
export function audioValues(profile, v) {
  if (!profile) return {};
  const format = profile.formats.includes(v.format) ? v.format : profile.formats[0];
  const rates = ratesFor(profile, format);
  // The fallback is a complete pair, including when moving from
  // Qwen's automatic WAV rate back to a model that also offers WAV.
  if (v.sample_rate != null && !rates.includes(v.sample_rate)) {
    const first = profile.formats[0];
    return { format: first, sample_rate: ratesFor(profile, first)[0] };
  }
  return { format, sample_rate: rates.includes(v.sample_rate) ? v.sample_rate : rates[0] };
}

export function extraDisabled(spec, profile, model, format) {
  const id = model.trim().toLowerCase();
  return !!((spec.non_qwen3 && profile.qwen_multimodal) ||
    (spec.only_models && !spec.only_models.includes(id)) ||
    (spec.only_prefixes && !spec.only_prefixes.some(prefix => id.startsWith(prefix))) ||
    spec.exclude_prefixes?.some(prefix => id.startsWith(prefix)) ||
    (spec.only_format && format !== spec.only_format));
}

// Plan editor and diagnostic thresholds follow SPEAK_TENDENCY_TIERS (5 to 1).
export const tendencies = [
  ['极少', '仅强烈情绪或撒娇。'],
  ['偶尔', '明显情绪、关心、安慰或吐槽。'],
  ['日常', '问候、闲聊或情绪交流。'],
  ['主动', '含简短问答和确认的大多数对话。'],
  ['频繁', '含信息说明和长回答的各类对话。'],
];
const outputs = {
  text_then_voice: { label: '文字在前', hint: '等语音合成后，先发文字，再发语音。' },
  voice_then_text: { label: '语音在前', hint: '等语音合成后，先发语音，再发文字。' },
  text_async_voice: { label: '独立发送', hint: '文字和语音互不等待，谁先准备好就先发谁。' },
  voice_only: { label: '仅发语音', hint: '只发语音，失败时自动回退到文字。' },
};
const languages = ['跟随正文', '中文', '日语', '英语', '韩语', '粤语'];
const fresh = () => ({
  voice_language: '中文',
  // 默认等合成完成再连续发送，减少群聊中正文和语音被其他消息隔开的情况。
  output_mode: 'text_then_voice',
  threshold: 3,
  speak_probability: 50,
  enable_smart_judge: true,
  enable_advanced_tts: true,
  max_voice_length: 200,
  group_cooldown: 0,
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
      // A manually entered unscoped sender ID also works outside OneBot once scoped to a chat.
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
  const protocol = service?.protocol;
  return Object.hasOwn(protocols, protocol) && Object.hasOwn(state.audioProfiles, protocol);
}
function controlsFor(v) {
  if (!!v?.active_custom_tts_id === !!v?.tts_provider_id) return null;
  const service = v?.active_custom_tts_id ? modelFor(v) : providerFor(v);
  return supportedService(service) ? service : null;
}

// Model-specific overrides come from the same capability data used for synthesis.
export function serviceProfile(protocol, model = '') {
  const base = state.audioProfiles[protocol];
  if (!base) return null;
  const override = state.audioOverrides?.find(o => o.protocol === protocol && o.pattern.test(model.trim()));
  return override ? { ...base, ...override.values } : base;
}
// api_v2 reads a path on the server. Only the adapter's loopback hosts can read our temp file.
export function remoteSovits(service) {
  if (service?.protocol !== 'gpt_sovits') return false;
  const address = (service.base_url || '').trim();
  return !!address && !/^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(address);
}
function effectiveProfile(v) {
  const service = controlsFor(v);
  const profile = service && serviceProfile(service.protocol, sharedModel(v));
  return remoteSovits(service) ? { ...profile, cloning: 'none' } : profile;
}

export const serviceLabel = v => v.active_custom_tts_id
  ? modelFor(v)?.name || '语音服务已失效'
  : providerFor(v)?.id || '请选择语音服务';

function makePlan(row, id) {
  const s = row.settings;
  return {
    id,
    name: row.name,
    planId: row.plan_id,
    ruleId: row.rule_id,
    voice: state.voices.findIndex((v) => v.id === row.preset_id),
    personas: [...row.personas],
    sessions: row.all_sessions ? ['', ...row.sessions] : [...row.sessions],
    users: [...row.users],
    status: row.status,
    lang: s.voice_language,
    advanced: s.enable_advanced_tts,
    smart: s.enable_smart_judge,
    threshold: s.threshold,
    prob: s.speak_probability,
    out: s.output_mode,
    limit: s.max_voice_length,
    cooldown: s.group_cooldown,
  };
}
export function serializePlan(p) {
  return {
    name: p.name,
    rule_id: ruleFor(p)?.id || '',
    plan_id: p.planId,
    status: p.status,
    preset_id: state.voices[p.voice]?.id || '',
    users: p.users,
    personas: p.personas,
    sessions: p.sessions.filter(Boolean),
    all_sessions: p.sessions.includes(''),
    settings: {
      voice_language: p.lang,
      output_mode: p.out,
      enable_smart_judge: p.smart,
      enable_advanced_tts: p.advanced,
      threshold: p.threshold,
      speak_probability: p.prob,
      max_voice_length: p.limit,
      group_cooldown: p.cooldown,
    },
  };
}

// Keep user-entered text and explicit language selections when switching plans.
export function suggestPreviewLanguage(language) {
  const line = state.test;
  if (!line.text && !line.languageChosen && languages.includes(language)) line.language = language;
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
  if (controlsFor(v).protocol === 'gpt_sovits' && v.use_default_tone) return true;
  const tones = [v.voice_id?.trim(), v.sample_id, v.use_default_tone === true].filter(Boolean);
  if (v.tone_missing || tones.length !== 1) return true;
  return !!v.sample_id && (effectiveProfile(v).cloning !== 'instant' ||
    (usesText(cloneProtocol(v)) && !v.sample_text) ||
    !state.library.some((t) => t.mime && t.id === v.sample_id));
}
const isCosy = (v) =>
  controlsFor(v)?.protocol === 'openai' && effectiveProfile(v).cloning === 'instant';
const cloneProtocol = (d) => (isCosy(d) ? 'cosy' : controlsFor(d)?.protocol);
const usesText = (p) => ['fish_audio', 'cosy'].includes(p);
const ruleFor = (p) => state.rules.find((r) => r.id === p.ruleId);
const ruleUsers = (r) => state.plans.filter((p) => p.ruleId === r.id);

export {
  sharedModel,
  modelFor,
  effectiveProfile,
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
  protocols,
  CTTS_PRESETS,
  ruleUsers,
  fresh,
};
