// Run alongside the preview tests with node --test tests/*.test.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addSession, connectionKey, controlsFor, fresh, hasTargets, makePlan, mergeTargets, selectSession, syncModels,
  audioValues, broadensTargets, effectiveProfile, sameKeyTarget,
  missingFields, outputs, serializePlan, sharedModel, suggestPreviewLanguage,
} from '../views/settings/models.js';
import { loadState, targetIndex } from '../views/settings/store.js';
import { builtinVoiceName, builtinVoicesFor } from '../views/settings/presets.js';

function savedPlan() {
  loadState({ voices: [{ id: 'voice' }], rules: [{ id: 'rule' }] });
  return {
    name: '会话方案', plan_id: 'plan-1', enabled: true, draft: false, target_mode: 'and',
    preset_id: 'voice', rule_id: 'rule',
    personas: ['qq:GroupMessage:12', '旧人格'], sessions: ['qq:GroupMessage:12'],
    users: ['@qq/123'], all_sessions: false, settings: fresh(),
  };
}

test('previously published plans keep their identity when incomplete, drafts cannot join routing', () => {
  const legacy = { ...savedPlan(), preset_id: '', expression: { mode: 'unused' } };
  delete legacy.draft;
  const plan = makePlan(legacy, 9);
  assert.equal(plan.draft, false);
  assert.equal(plan.enabled, true);
  assert.deepEqual(missingFields(plan), ['声音']);
  assert.equal(serializePlan(plan).plan_id, 'plan-1');
  assert.equal(Object.hasOwn(serializePlan(plan), 'expression'), false);
  const draft = makePlan({ ...legacy, draft: true }, 0);
  assert.equal(draft.enabled, false);
  draft.enabled = true;
  assert.equal(serializePlan(draft).enabled, false);
  assert.equal(serializePlan(draft).draft, true);
  assert.equal(makePlan({ ...legacy, draft: 'false' }, 3).enabled, false);
});

test('readiness checks service, exactly one usable tone, a target and a rule', () => {
  const row = savedPlan();
  const v = { id: row.preset_id, active_custom_tts_id: 'edge', voice_id: '   ' };
  loadState({
    voices: [v], rules: [{ id: row.rule_id }], models: [{ id: 'edge', protocol: 'edge_tts' }],
    library: [{ id: 'live', mime: 'audio/wav' }, { id: 'lost' }], audioProfiles: { edge_tts: {} },
  });
  const plan = makePlan(row, 0);
  assert.deepEqual(missingFields(plan), ['音色']);
  v.use_default_tone = true;
  assert.deepEqual(missingFields(plan), []);
  v.sample_id = 'live';
  assert.deepEqual(missingFields(plan), ['音色']);
  delete v.use_default_tone;
  assert.deepEqual(missingFields(plan), []);
  v.sample_id = 'lost';
  assert.deepEqual(missingFields(plan), ['音色']);
  delete v.sample_id;
  v.voice_id = 'v';
  assert.deepEqual(missingFields(plan), []);
  v.tone_missing = true;
  assert.deepEqual(missingFields(plan), ['音色']);
  v.active_custom_tts_id = 'gone';
  Object.assign(plan, { personas: [], sessions: [], users: [], ruleId: '' });
  assert.deepEqual(missingFields(plan), ['目标', '语音服务', '规则']);
});

test('audience expansion uses AND across groups and OR within a group', () => {
  const none = { personas: [], sessions: [], users: [] };
  const all = { ...none, sessions: [''] };
  const scoped = { personas: ['A'], sessions: ['chat'], users: ['@a/1'] };
  for (const group of ['personas', 'sessions', 'users']) {
    const added = { ...scoped, [group]: [...scoped[group], 'another'] };
    const replaced = { ...scoped, [group]: ['another'] };
    const cleared = { ...scoped, [group]: [] };
    assert.ok(broadensTargets(scoped, added), group);
    assert.ok(broadensTargets(scoped, replaced), group);
    assert.ok(broadensTargets(scoped, cleared), group);
    assert.ok(!broadensTargets(added, scoped), group);
    assert.ok(!broadensTargets(cleared, scoped), group);
    assert.ok(!broadensTargets(added, { ...added, [group]: added[group].toReversed() }), group);
  }
  assert.ok(!broadensTargets(scoped, none));
  assert.ok(!broadensTargets(all, scoped));
  assert.ok(broadensTargets(none, all));
  assert.ok(broadensTargets(scoped, { ...scoped, sessions: [''] }));
  assert.ok(!broadensTargets({ ...scoped, sessions: [] }, { ...scoped, sessions: [''] }));
  // In a specific chat the legacy sender fallback can newly match outside OneBot.
  assert.ok(broadensTargets({ ...none, users: ['123'] }, { ...none, users: ['123'], sessions: ['chat'] }));
  assert.ok(!broadensTargets(all, { ...none, users: ['123'], sessions: ['chat'] }));
});

test('refresh and renamed groups keep the original targets, even with overlapping IDs', () => {
  const row = savedPlan();
  mergeTargets({
    personas: ['qq:GroupMessage:12'],
    sessions: [{ umo: 'qq:GroupMessage:123_12', group_id: '12', name: '朋友群' }],
  }, [row]);
  const plan = makePlan(row, 0);
  assert.equal(targetIndex.sessions.get('qq:GroupMessage:12').label, '朋友群');
  assert.equal(targetIndex.personas.get('qq:GroupMessage:12').label, 'qq:GroupMessage:12');
  assert.match(targetIndex.personas.get('旧人格').label, /未找到/);
  addSession('qq:GroupMessage:12');
  mergeTargets({ personas: ['新人格', '旧人格'], sessions: [] });
  assert.equal(targetIndex.personas.get('旧人格').label, '旧人格');
  assert.equal(targetIndex.sessions.get('qq:GroupMessage:12').label, '朋友群');
  assert.deepEqual(serializePlan(plan), row);
});

test('a specific conversation and all conversations cannot be newly selected together', () => {
  const plan = makePlan({ ...savedPlan(), all_sessions: true, personas: [], sessions: [], users: [] }, 0);
  assert.ok(hasTargets(plan));
  const selected = new Set(plan.sessions);
  selectSession(selected, 'qq:GroupMessage:1');
  selectSession(selected, 'qq:GroupMessage:2');
  plan.sessions = [...selected];
  assert.equal(serializePlan(plan).all_sessions, false);
  assert.deepEqual(serializePlan(plan).sessions, ['qq:GroupMessage:1', 'qq:GroupMessage:2']);
  selectSession(selected, '');
  plan.sessions = [...selected];
  assert.equal(serializePlan(plan).all_sessions, true);
  assert.deepEqual(serializePlan(plan).sessions, []);
  plan.sessions = [];
  assert.equal(hasTargets(plan), false);
});

test('an unassigned plan keeps its scope and needs a voice in every output mode', () => {
  const row = { ...savedPlan(), preset_id: '' };
  assert.deepEqual(Object.keys(outputs), ['text_then_voice', 'voice_then_text', 'text_async_voice', 'voice_only']);
  assert.deepEqual(Object.values(outputs).map(mode => mode.label), ['文字优先', '语音优先', '独立发送', '仅发语音']);
  for (const output_mode of Object.keys(outputs)) {
    row.settings.output_mode = output_mode;
    const plan = makePlan(row, 0);
    assert.equal(plan.out, output_mode);
    assert.deepEqual(missingFields(plan), ['声音']);
    assert.deepEqual(serializePlan(plan), row);
  }
});

test('legacy probability survives switching modes and saving unrelated fields', () => {
  const row = savedPlan();
  delete row.settings.speak_probability;
  row.settings.speak_tendency = 37;
  row.settings.enable_smart_judge = false;
  const plan = makePlan(row, 0);
  plan.smart = true;
  plan.lang = '英语';
  const settings = serializePlan(plan).settings;
  assert.equal(settings.speak_tendency, 25);
  assert.equal(settings.speak_probability, 37);
  assert.equal(settings.voice_language, '英语');
});

test('the first manually created plan can inherit an old probability, including zero', () => {
  for (const probability of [0, 37]) {
    const first = fresh({ enable_smart_judge: false, speak_probability: probability });
    assert.equal(first.enable_smart_judge, false);
    assert.equal(first.speak_probability, probability);
  }
  assert.equal(fresh().enable_smart_judge, true);
  assert.equal(fresh({ enable_smart_judge: true, speak_probability: 37 }).speak_probability, 50);
});

test('preview examples follow the plan until the user edits a script or chooses a language', () => {
  const draft = { language: '日语', words: '' };
  loadState({ test: draft });
  suggestPreviewLanguage('中文');
  assert.equal(draft.language, '中文');
  draft.script = { rows: [{ language: '中文', text: '' }] };
  suggestPreviewLanguage('英语');
  assert.equal(draft.script.rows[0].language, '英语');
  draft.script.rows[0].text = 'Keep me';
  suggestPreviewLanguage('日语');
  assert.deepEqual(draft.script.rows[0], { language: '英语', text: 'Keep me' });
  draft.script.rows[0].text = '';
  draft.languageChosen = true;
  suggestPreviewLanguage('中文');
  assert.equal(draft.language, '英语');
});

test('voice search uses the catalog of the selected service, model and region', () => {
  for (const [protocol, model, url] of [
    ['edge_tts', 'edge-tts'], ['stepfun', 'stepaudio-3-tts'],
    ['openai', 'tts-1'], ['minimax', 'speech-2.8-hd', 'https://api.minimax.io'],
    ['volcengine', 'seed-tts-2.0'], ['dashscope', 'cosyvoice-v3-flash'],
  ]) {
    const voices = builtinVoicesFor(protocol, model, url);
    assert.ok(voices.length > 0);
    for (const { voice, name } of voices) {
      assert.equal(builtinVoiceName(protocol, model, voice, url), name);
    }
  }
});

test('a hosted connection uses its actual model unless the user chose a different one', () => {
  const provider = { id: 'host', protocol: 'openai', model: 'tts-1' };
  const voice = { tts_provider_id: provider.id };
  const hostModels = new Map();
  loadState({ providers: [provider], models: [], voices: [voice], hostModels });
  syncModels();
  assert.equal(sharedModel(voice), 'tts-1');
  assert.equal(hostModels.size, 0);
  delete provider.model;
  assert.equal(sharedModel(voice), '');
  voice.model_id = 'tts-1-hd';
  assert.equal(sharedModel(voice), 'tts-1-hd');
  hostModels.set(provider.id, 'gpt-4o-mini-tts');
  assert.equal(sharedModel(voice), 'gpt-4o-mini-tts');
});

test('switching a hosted model projects its format without erasing saved or draft preferences', () => {
  const host = { id: 'host', protocol: 'dashscope', model: 'cosyvoice-v3-flash' };
  const voice = { tts_provider_id: host.id, format: 'mp3', sample_rate: 22050 };
  const unrelated = { ...voice, tts_provider_id: 'other' };
  const draft = { ...voice, format: 'wav', sample_rate: 24000 };
  const audioProfiles = { dashscope: { formats: ['mp3', 'wav'], rates: [16000, 22050, 24000] } };
  const hostModels = new Map();
  loadState({ providers: [host], models: [], voices: [voice, unrelated], hostModels, audioProfiles });
  hostModels.set(host.id, 'qwen3-tts-flash');
  for (const v of [voice, draft]) {
    assert.deepEqual(audioValues(effectiveProfile(v), v), { format: 'wav', sample_rate: 0 });
  }
  assert.equal(sharedModel(voice), 'qwen3-tts-flash');
  hostModels.set(host.id, 'cosyvoice-v3-plus');
  assert.deepEqual(audioValues(effectiveProfile(voice), voice), { format: 'mp3', sample_rate: 22050 });
  assert.deepEqual(audioValues(effectiveProfile(draft), draft), { format: 'wav', sample_rate: 24000 });
  assert.equal(unrelated.format, 'mp3');
  assert.equal(unrelated.sample_rate, 22050);
});

test('an open connection editor cannot reuse a pending key at another target', () => {
  const original = { protocol: 'openai', base_url: 'http://one.invalid', api_key: 'pending' };
  const target = { protocol: original.protocol, base_url: original.base_url };
  assert.equal(connectionKey(original, target, '', false).api_key, 'pending');
  for (const change of [{ protocol: 'mimo' }, { base_url: 'https://two.invalid' }, { proxy: 'http://proxy.invalid' }]) {
    const next = { ...target, ...change };
    assert.equal(sameKeyTarget(original, next), false);
    assert.equal(connectionKey(original, next, '', false).api_key, '');
    assert.equal(connectionKey(original, next, 'fresh', false).api_key, 'fresh');
  }
  Object.assign(original, { api_key: '', has_api_key: true });
  assert.deepEqual(connectionKey(original, target, '', false), { api_key: '', has_api_key: true });
  assert.equal(connectionKey(original, target, 'newer', false).api_key, 'newer');
  assert.deepEqual(connectionKey(original, target, 'newer', true), { api_key: '', has_api_key: false });
});

test('legacy tuning follows each voice on first use, retaining explicit values and tone selection', () => {
  const model = { id: 'old', protocol: 'openai', name: '旧服务', speed: 1.2, volume: -3, voice_id: 'old' };
  const unused = { ...model, id: 'other' };
  const before = { ...unused };
  const voices = [
    { active_custom_tts_id: model.id, use_default_tone: true },
    { active_custom_tts_id: model.id, voice_id: 'kept', speed: 1 },
    { active_custom_tts_id: model.id, sample_id: 'file', volume: 0 },
    { tts_provider_id: model.id },
  ];
  loadState({ models: [model, unused], voices, providers: [], audioProfiles: { openai: {} } });
  syncModels();
  assert.deepEqual(voices.map(v => [v.speed, v.volume]), [[1.2, -3], [1, -3], [1.2, 0], [undefined, undefined]]);
  assert.deepEqual(voices.map(v => v.voice_id), [undefined, 'kept', undefined, undefined]);
  assert.deepEqual(model, { id: 'old', protocol: 'openai', name: '旧服务' });
  assert.deepEqual(unused, before);
  const migrated = structuredClone(voices);
  syncModels();
  assert.deepEqual(voices, migrated);
});

test('unknown services stay editable without enabling preview or erasing their settings', () => {
  const model = { id: 'old', protocol: 'other', name: '旧服务', speed: 1.2, voice_id: 'abc' };
  const voice = { active_custom_tts_id: model.id };
  loadState({ models: [model], voices: [voice], audioProfiles: { edge_tts: {} } });
  const before = { ...model };
  syncModels();
  assert.deepEqual(model, before);
  assert.equal(controlsFor(voice), null);
  assert.equal(voice.model, '旧服务');
  model.protocol = 'edge_tts';
  assert.equal(controlsFor(voice), model);
});
