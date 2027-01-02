// Run alongside the preview tests with node --test tests/*.test.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addSession, connectionKey, controlsFor, fresh, hasTargets, makePlan, mergeTargets, selectSession, serviceLabel, serviceProfile,
  audioValues, broadensTargets, effectiveProfile, sameKeyTarget,
  CTTS_PRESETS, missingFields, outputs, serializePlan, sharedModel, suggestPreviewLanguage,
} from '../views/settings/models.js';
import { loadState, targetIndex } from '../views/settings/store.js';
import { builtinVoiceName, builtinVoicesFor } from '../views/settings/presets.js';
import { matchesMetadata, toneMetadata } from '../views/settings/tone-metadata.js';
import { buildCatalog, cloneChoice, serviceTones, toneKey } from '../views/settings/tones.js';

function savedPlan() {
  loadState({ voices: [{ id: 'voice' }], rules: [{ id: 'rule' }] });
  return {
    name: '会话方案', plan_id: 'plan-1', status: 'enabled',
    preset_id: 'voice', rule_id: 'rule',
    personas: ['qq:GroupMessage:12', '旧人格'], sessions: ['qq:GroupMessage:12'],
    users: ['@qq/123'], all_sessions: false, settings: fresh(),
  };
}

test('one status field represents drafts, enabled and disabled plans even when missing a voice', () => {
  for (const status of ['draft', 'enabled', 'disabled']) {
    const row = { ...savedPlan(), status, preset_id: '' };
    const plan = makePlan(row, 9);
    assert.equal(plan.status, status);
    assert.deepEqual(missingFields(plan), ['声音']);
    assert.deepEqual(serializePlan(plan), row);
  }
});

test('readiness checks service, exactly one usable tone, a target and a rule', () => {
  const row = savedPlan();
  const v = { id: row.preset_id, active_custom_tts_id: 'fish', voice_id: '   ' };
  loadState({
    voices: [v], rules: [{ id: row.rule_id }], models: [{ id: 'fish', protocol: 'fish_audio', model: 's1' }],
    library: [{ id: 'live', mime: 'audio/wav' }, { id: 'lost' }], audioProfiles: { fish_audio: { cloning: 'instant', transcript: 'required' } },
  });
  const plan = makePlan(row, 0);
  assert.deepEqual(missingFields(plan), ['音色']);
  v.use_default_tone = true;
  assert.deepEqual(missingFields(plan), []);
  v.sample_id = 'live';
  assert.deepEqual(missingFields(plan), ['音色']);
  delete v.use_default_tone;
  assert.deepEqual(missingFields(plan), ['音色']);
  v.sample_text = '晚安';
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

test('an inherited model change marks the saved recording unavailable without removing it', () => {
  const row = savedPlan();
  const host = { id: 'host', protocol: 'openai', model: 'cosy' };
  const v = { id: row.preset_id, tts_provider_id: host.id, sample_id: 'live', sample_text: '晚安' };
  loadState({
    voices: [v], rules: [{ id: row.rule_id }], models: [], providers: [host], hostModels: new Map(),
    library: [{ id: 'live', mime: 'audio/wav' }], audioProfiles: { openai: { cloning: 'cloud' } },
    audioOverrides: [{ protocol: 'openai', pattern: /^cosy$/, values: { cloning: 'instant', transcript: 'required' } }],
  });
  const plan = makePlan(row, 0);
  assert.deepEqual(missingFields(plan), []);
  host.model = 'tts-1';
  assert.deepEqual(missingFields(plan), ['音色']);
  host.model = 'cosy';
  assert.deepEqual(missingFields(plan), []);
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
  // In a specific chat an unscoped sender can newly match outside OneBot.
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
  assert.deepEqual(Object.values(outputs).map(mode => mode.label), ['文字在前', '语音在前', '独立发送', '仅发语音']);
  for (const output_mode of Object.keys(outputs)) {
    row.settings.output_mode = output_mode;
    const plan = makePlan(row, 0);
    assert.equal(plan.out, output_mode);
    assert.deepEqual(missingFields(plan), ['声音']);
    assert.deepEqual(serializePlan(plan), row);
  }
});

test('plans contain only local choices, with independent score threshold and probability', () => {
  assert.deepEqual(fresh(), {
    voice_language: '中文', output_mode: 'text_then_voice', threshold: 3,
    speak_probability: 50, enable_smart_judge: true, enable_advanced_tts: true,
    max_voice_length: 200, group_cooldown: 0,
  });
  for (const threshold of [5, 4, 3, 2, 1]) for (const speak_probability of [0, 37, 100]) {
    const row = savedPlan();
    Object.assign(row.settings, { threshold, speak_probability, enable_smart_judge: false });
    const plan = makePlan(row, 0);
    plan.smart = true;
    assert.deepEqual(serializePlan(plan).settings, { ...row.settings, enable_smart_judge: true });
    assert.equal(serializePlan(plan).rule_id, 'rule');
  }
});

test('creating from a recording only uses the library transcript and leaves existing voices alone', () => {
  const voice = { sample_id: 'clip', sample_text: '已保存的声音' };
  const service = { ref: { active_custom_tts_id: 'fish' }, profile: { cloning: 'instant', transcript: 'required' } };
  loadState({ voices: [voice], models: [{ id: 'fish', protocol: 'fish_audio' }], audioProfiles: { fish_audio: service.profile } });
  const choice = transcript => cloneChoice({ id: 'clip', transcript }, service);
  assert.equal(choice().kind, 'transcript');
  assert.equal(choice('').tone.sample_text, '');
  assert.equal(choice('库内原文').tone.sample_text, '库内原文');
  assert.equal(voice.sample_text, '已保存的声音');
});

test('preview examples follow the plan until the user edits the preview text or chooses a language', () => {
  const draft = { language: '日语', text: '' };
  loadState({ test: draft });
  suggestPreviewLanguage('中文');
  assert.equal(draft.language, '中文');
  suggestPreviewLanguage('英语');
  assert.equal(draft.language, '英语');
  draft.text = 'Keep me';
  suggestPreviewLanguage('日语');
  assert.deepEqual(draft, { language: '英语', text: 'Keep me' });
  draft.text = '';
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

test('tone filters use built-in language and gender data for each model', () => {
  loadState({ voices: [], library: [] });
  for (const [service, id, gender, languages] of [
    [CTTS_PRESETS.volcengine, 'zh_female_vv_uranus_bigtts', '女声', ['中文', '英语', '日语']],
    [CTTS_PRESETS.volcengine, 'ICL_uranus_zh_male_zhuanyefuwu_xiaodai_tob', '男声', ['中文']],
    [{ protocol: 'volcengine', model: 'seed-tts-1.0' }, 'multi_zh_male_youyoujunzi_moon_bigtts', '男声', ['日语']],
    [{ protocol: 'volcengine', base: '/api/v1/tts' }, 'BV524_streaming', '男声', ['日语']],
    [CTTS_PRESETS.azure, 'zh-TW-HsiaoChenNeural', '女声', ['中文']],
    [CTTS_PRESETS.dashscope, 'longanyang', '男声', ['中文', '英语']],
    [CTTS_PRESETS.dashscope, 'longjiaxin_v3', '女声', ['粤语', '英语']],
    [{ protocol: 'dashscope', model: 'qwen3-tts' }, 'Kiki', '女声', ['中文', '英语', '日语', '韩语', '粤语']],
    [CTTS_PRESETS.siliconflow, CTTS_PRESETS.siliconflow.model + ':alex', '男声', ['中文', '英语', '日语', '韩语']],
    [CTTS_PRESETS.stepfun, 'kailangqingnian', '男声', ['中文', '英语']],
    [CTTS_PRESETS.dashscope, 'longjiqi_v3', '', ['中文', '英语']],
  ]) {
    const tone = serviceTones({ ...service, key: 'm:test' }).get(id);
    assert.equal(tone.gender, gender, id);
    for (const language of languages) assert.ok(tone.languages.includes(language), id + ' ' + language);
    if (languages.length > 1) assert.ok(tone.info.includes('多语种'), id);
  }
});

test('other matches unlisted values alongside named options, including mixed-language presets', () => {
  loadState({ voices: [], library: [] });
  const qwen = serviceTones({ key: 'm:q', protocol: 'dashscope', model: 'qwen3-tts-flash' });
  assert.ok(qwen.has('Cherry'));
  for (const tone of qwen.values()) {
    assert.ok(matchesMetadata(tone, { language: '中文' }), tone.id);
    assert.ok(matchesMetadata(tone, { language: '其他' }), tone.id);
  }
  const volc = serviceTones({ key: 'm:v', protocol: 'volcengine', model: 'seed-tts-1.0' });
  const bilingual = volc.get('multi_female_maomao_conversation_wvae_bigtts');
  assert.ok(matchesMetadata(bilingual, { language: '日语' }));
  assert.ok(matchesMetadata(bilingual, { language: '其他', gender: '女声' }));

  const online = language => toneMetadata('gemini', null, { language, gender: 'neutral' });
  assert.ok(matchesMetadata(online('zh-CN, fr-FR'), { language: '中文', gender: '其他' }));
  assert.ok(matchesMetadata(online('zh-CN, fr-FR'), { language: '其他', gender: '其他' }));
  assert.ok(matchesMetadata(online('en, vi'), { language: '其他' }));
  assert.ok(matchesMetadata(online('中文, 闽南话'), { language: '中文' }));
  assert.ok(matchesMetadata(online('中文, 闽南话'), { language: '其他' }));
  assert.ok(matchesMetadata({}, { language: '其他', gender: '其他' }));
  assert.equal(matchesMetadata(online('zh-CN, en-US'), { language: '其他' }), false);
  assert.equal(matchesMetadata(online('zh-HK'), { language: '其他' }), false);
  assert.equal(matchesMetadata(online('粤语, 英语, 方言, 多语种'), { language: '其他' }), false);
  assert.ok(matchesMetadata(online('zh-HK, fr'), { language: '其他' }));
  assert.equal(matchesMetadata(bilingual, { language: '其他', gender: '其他' }), false);
});

test('dialect tags stay searchable without adding a language to Hong Kong voices', () => {
  const service = { key: 'm:edge', protocol: 'edge_tts', discoverable: true };
  const voice = 'zh-HK-HiuMaanNeural';
  loadState({ voices: [], library: [{ id: 'saved', source: service.key, voice, favorite: true }] });
  const items = [voice, 'zh-HK-HiuGaaiNeural', 'zh-HK-WanLungNeural'].map(voice => ({ voice, language: 'zh-HK' }));
  const catalog = buildCatalog([service], new Map([[service.key, { items }]]));
  for (const item of items) {
    const online = toneMetadata(service.protocol, service.presets.get(item.voice), item);
    assert.ok(matchesMetadata(online, { language: '中文' }), item.voice);
    assert.ok(matchesMetadata(online, { language: '粤语' }), item.voice);
    assert.equal(matchesMetadata(online, { language: '其他' }), false, item.voice);
  }
  for (const rows of [catalog.favorites, catalog.custom, catalog.featured]) {
    const row = rows.find(t => t.id === voice);
    assert.ok(row.info.includes('方言'));
    assert.ok(matchesMetadata(row, { language: '粤语', gender: '女声' }));
    assert.equal(matchesMetadata(row, { language: '其他', gender: '女声' }), false);
  }
});

test('specific dialects outside the five choices remain selectable alongside English', () => {
  for (const [model, minnan, northeast, shaanxi, cantonese] of [
    ['cosyvoice-v2', 'longanmin', 'longlaotie_v2', 'longshange', 'longtao_v2'],
    ['cosyvoice-v3-flash', 'longanmin_v3', 'longlaotie_v3', 'longshange_v3', 'longjiaxin_v3'],
  ]) {
    const service = { key: 'm:test', protocol: 'dashscope', model, discoverable: false };
    loadState({ voices: [], library: [{ id: 'saved', source: service.key, voice: minnan, favorite: true }] });
    const catalog = buildCatalog([service], new Map());
    for (const rows of [catalog.favorites, catalog.custom, catalog.featured]) {
      const tone = rows.find(row => row.id === minnan);
      assert.ok(tone.languages.includes('闽南话'));
      assert.ok(matchesMetadata(tone, { language: '英语', gender: '女声' }), minnan);
      assert.ok(matchesMetadata(tone, { language: '其他', gender: '女声' }), minnan);
      assert.equal(matchesMetadata(tone, { language: '其他', gender: '男声' }), false);
    }
    for (const id of [northeast, shaanxi, cantonese]) {
      const tone = catalog.featured.find(row => row.id === id);
      assert.ok(matchesMetadata(tone, { language: '英语' }), id);
      assert.equal(matchesMetadata(tone, { language: '其他' }), id !== cantonese, id);
    }
  }
});

test('only structured language data and counts affect the language filter', () => {
  const presets = builtinVoicesFor('deepseek');
  assert.ok(presets.length);
  for (const preset of presets) {
    const meta = toneMetadata('deepseek', preset);
    assert.ok(matchesMetadata(meta, { language: '英语' }), preset.voice);
    assert.ok(matchesMetadata(meta, { language: '其他' }), preset.voice);
  }
  const named = toneMetadata('example', {
    languages: ['中文', '日语', '英语', '韩语', '粤语'], meta: '方言 多语种 法语 10 语种',
  });
  assert.equal(matchesMetadata(named, { language: '其他' }), false);
  const unknown = toneMetadata('example', { name: '英语老师', tag: '日语', meta: '方言 多语种' });
  assert.equal(matchesMetadata(unknown, { language: '英语' }), false);
  assert.ok(matchesMetadata(unknown, { language: '其他' }));
});

test('the same mixed metadata matches in online results, favorites, custom and featured', () => {
  const service = { key: 'm:g', protocol: 'gemini' };
  const item = { voice: 'Kore', language: 'zh,fr', gender: '中性' };
  loadState({ voices: [], library: [{ id: 'saved', source: service.key, voice: item.voice, favorite: true }] });
  const catalog = buildCatalog([service], new Map([[service.key, { items: [item] }]]));
  const online = toneMetadata('gemini', service.presets.get(item.voice), item);
  for (const row of [online, catalog.favorites[0], catalog.custom[0], catalog.featured.find(t => t.id === item.voice)]) {
    assert.ok(matchesMetadata(row, { language: '中文', gender: '女声' }));
    assert.ok(matchesMetadata(row, { language: '其他', gender: '其他' }));
    assert.equal(matchesMetadata(row, { language: '其他', gender: '男声' }), false);
  }
});

test('online tone filters use structured fields only within the same service and preserve saved names', () => {
  const services = ['edge_tts', 'gemini', 'elevenlabs', 'fish_audio'].map(protocol => ({ key: 'm:' + protocol, protocol }));
  const id = 'zh_female_example';
  loadState({ voices: [], library: [
    { id: 'one', source: 'm:gemini', name: '别名', voice: id },
    { id: 'two', source: 'm:edge_tts', name: '自填男声', voice: id },
  ] });
  const online = new Map([
    ['m:edge_tts', { items: [{ voice: 'en-US-TestMultilingualNeural', language: 'en-US', gender: '男' }] }],
    ['m:gemini', { items: [{ voice: id, language: 'ja-JP, en-US', gender: '女' }] }],
    ['m:elevenlabs', { items: [{ voice: id, language: 'ko', gender: '男', desc: '中文女声' }] }],
    ['m:fish_audio', { items: [{ voice: id, name: '中文女声', tag: '男声', desc: '粤语' }] }],
  ]);
  const { byKey } = buildCatalog(services, online);
  const find = (protocol, voice = id) => byKey.get(toneKey('m:' + protocol, voice));
  const edge = find('edge_tts', 'en-US-TestMultilingualNeural');
  assert.equal(edge.gender, '男声');
  assert.deepEqual(edge.languages, ['英语']);
  assert.ok(edge.info.includes('多语种'));
  assert.equal(find('gemini').name, '别名');
  assert.equal(find('gemini').gender, '女声');
  assert.deepEqual(find('gemini').languages, ['日语', '英语']);
  assert.ok(find('gemini').info.includes('多语种'));
  assert.equal(find('elevenlabs').gender, '男声');
  assert.deepEqual(find('elevenlabs').languages, ['韩语']);
  for (const p of ['fish_audio', 'edge_tts']) {
    assert.equal(find(p).gender, '');
    assert.deepEqual(find(p).languages, []);
  }
});

test('CosyVoice2 model spelling does not change the catalog or the exact voice IDs', () => {
  const { protocol, model } = CTTS_PRESETS.siliconflow;
  const expected = builtinVoicesFor(protocol, model);
  assert.equal(expected.length, 8);
  assert.equal(expected[0].voice, model + ':alex');
  for (const id of [model.toLowerCase(), model.toUpperCase(), '  ' + model + '  ']) {
    assert.deepEqual(builtinVoicesFor(protocol, id), expected);
    for (const { voice, name } of expected)
      assert.equal(builtinVoiceName(protocol, id, voice), name);
  }
  for (const id of [model + '-other', 'my/' + model, model.replace('.', 'x'), 'tts-1']) {
    assert.equal(builtinVoiceName(protocol, id, expected[0].voice), '');
  }
});

test('a hosted connection uses its actual model unless the user chose a different one', () => {
  const provider = { id: 'host', protocol: 'openai', model: 'tts-1' };
  const voice = { tts_provider_id: provider.id };
  const hostModels = new Map();
  loadState({ providers: [provider], models: [], voices: [voice], hostModels });
  assert.equal(sharedModel(voice), 'tts-1');
  assert.equal(hostModels.size, 0);
  delete provider.model;
  assert.equal(sharedModel(voice), '');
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
  loadState({ providers: [host], models: [], voices: [voice, unrelated], hostModels, audioProfiles,
    audioOverrides: [{ protocol: 'dashscope', pattern: /^qwen(?!-audio)/i, values: { formats: ['wav'], rates: [0] } }],
  });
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

test('model capabilities follow the server table without changing other models', () => {
  loadState({ audioProfiles: { openai: { speed: true, cloning: 'none' }, another: { speed: true } },
    audioOverrides: [{ protocol: 'openai', pattern: /^future-model$/i, values: { speed: false, cloning: 'instant' } }],
  });
  assert.deepEqual(serviceProfile('openai', ' Future-Model '), { speed: false, cloning: 'instant' });
  assert.deepEqual(serviceProfile('openai', 'future-model-2'), { speed: true, cloning: 'none' });
  assert.deepEqual(serviceProfile('another', 'future-model'), { speed: true });
});

test('unknown services stay editable without enabling preview or erasing their settings', () => {
  const model = { id: 'old', protocol: 'other', name: '待检查服务' };
  const voice = { active_custom_tts_id: model.id };
  loadState({ models: [model], voices: [voice], audioProfiles: { edge_tts: {} } });
  const before = { ...model };
  assert.deepEqual(model, before);
  assert.equal(controlsFor(voice), null);
  assert.equal(serviceLabel(voice), '待检查服务');
  model.protocol = 'edge_tts';
  assert.equal(controlsFor(voice), model);
});
