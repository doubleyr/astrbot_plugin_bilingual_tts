// Offline regression for editing shared items and explicitly creating new ones.
const assert = require('node:assert/strict');
const test = require('node:test');
const { openPanel, defaultRule, ruleTemplate, audioOverrides } = require('./settings-fixture.cjs');
const accept = '#dialog .action [data-a=ok]';
const cancel = '#dialog .action [data-a=cancel]';
const sample = 'a'.repeat(32);
const voice = {
  id: 'original', name: '原声', active_custom_tts_id: 'service', tts_provider_id: '', voice_id: '',
  sample_id: sample, sample_text: '参考原文', speed: 1.1, volume: -2, format: 'wav', sample_rate: 24000,
};
const rule = defaultRule;

async function openSettings(t, { mobile = false, voices = [voice], ruleId = 'default', count = 2, disabled = false, qwen = false, prepare } = {}) {
  const { fresh } = await import('../views/settings/models.js');
  const fixture = {
    version: 'test', revision: { body: 'plans', access: 'on' },
    config: { config_version: 4, tts_concurrency: 4, enable: true, provider_models: [], custom_tts_models: [
      { id: 'service', name: '服务', protocol: 'fish_audio', model: 's1',
        base_url: 'https://service.invalid/v1', has_api_key: true },
    ] },
    routing: {
      voice_plans: ['甲', '乙'].slice(0, count).map(id => ({
        plan_id: id, name: '方案' + id, status: disabled && id === '乙' ? 'disabled' : 'enabled', preset_id: 'original', rule_id: ruleId,
        all_sessions: false, personas: [id], sessions: [], users: [], settings: fresh(),
      })),
      voice_rules: [{ ...rule, id: ruleId }], rule_template: ruleTemplate, voice_presets: voices,
    },
    audio_overrides: audioOverrides,
    audio_profiles: { fish_audio: {
      formats: ['mp3', 'wav'], rates: [0, 24000], speed: true, volume: true, cloning: 'instant',
    } },
    library: [{ id: sample, mime: 'audio/wav', name: '原录音' }],
    preview_samples: { 中文: '你好', 日语: 'テスト' }, tts_providers: [], personas: ['甲', '乙'], sessions: [],
  };
  if (qwen) {
    const service = { protocol: 'dashscope', model: 'qwen3-tts-flash' };
    fixture.tts_providers = [{ id: 'host', ...service }];
    Object.assign(fixture.config.custom_tts_models[0], service);
    fixture.audio_profiles.dashscope = {
      formats: ['mp3', 'wav', 'opus'], rates: [22050, 24000], speed: true, volume: true, pitch: true,
    };
    fixture.extra_schemas = { dashscope: [
      { key: 'bit_rate', label: 'Opus 码率', type: 'int', min: 6, max: 510, only_format: 'opus', non_qwen3: true },
    ] };
  }
  prepare?.(fixture);
  return openPanel(t, fixture, config => {
    window.saves = [];
    window.previews = [];
    window.AstrBotPluginView = {
      ready: async () => {},
      apiGet: async () => structuredClone(config),
      apiPost: async (path, body) => {
        if (path === 'library' && body.action === 'list') return { items: config.library };
        if (path === 'tts/preview') {
          previews.push(structuredClone(body));
          const header = atob('UklGRmQDAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YUADAAA=');
          return { mime: 'audio/wav', audio_base64: btoa(header + '\0'.repeat(832)) };
        }
        if (path !== 'config/save') throw Error(path);
        if (body.cancel_save_id) return { cancelled: body.cancel_save_id };
        saves.push(structuredClone(body));
        if (window.holdNext) {
          window.holdNext = false;
          await new Promise(resolve => { window.confirmWrite = resolve; });
        }
        if (window.rejectNext) {
          window.rejectNext = false;
          throw Error('模拟保存失败');
        }
        Object.assign(config.routing, structuredClone(body));
        return { saved: true, revision: config.revision, access: { enable: true } };
      },
    };
  }, mobile);
}

async function saved(page) {
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  return page.evaluate(() => saves.at(-1));
}

for (const [protocol, model] of [['fish_audio', 's1'], ['openai', 'FunAudioLLM/CosyVoice2-0.5B']]) {
  test(`${protocol} labels a newly selected recording before saving its transcript`, async t => {
    const page = await openSettings(t, { prepare(config) {
      Object.assign(config.config.custom_tts_models[0], { protocol, model });
      config.audio_profiles[protocol] = config.audio_profiles.fish_audio;
      config.library[0].transcript = voice.sample_text;
      config.routing.voice_presets = [{ ...voice, voice_id: 'ordinary', sample_id: '', sample_text: '' }];
    } });
    await page.click('[data-page=studio]');
    await page.click('#myVoices');
    await page.click('.tone-row[aria-current=true] [data-op=edit]');
    await page.click('#toneMode [data-kind=clip]');
    await page.selectOption('#voiceRecording', sample);
    assert.equal(await page.innerText('#voiceRecording option:checked'), '原录音 · 即时克隆');
    assert.equal(await page.evaluate(() => saves.length), 0);
    await page.click('#saveVoice');
    assert.deepEqual((await saved(page)).voice_presets, [voice]);
  });
}

test('an incompatible hosted recording can be disabled and cannot be re-enabled', async t => {
  const clip = { ...voice, active_custom_tts_id: '', tts_provider_id: 'host', sample_rate: 0 };
  const page = await openSettings(t, { count: 1, voices: [clip], prepare(config) {
    config.tts_providers = [{ id: 'host', protocol: 'openai', model: 'tts-1' }];
    config.audio_profiles.openai = { formats: ['mp3', 'wav'], rates: [0], cloning: 'cloud' };
  } });
  assert.match(await page.textContent('.caption'), /音色/);
  await page.click('[data-a=enabled]');
  const result = await saved(page);
  assert.equal(result.voice_plans[0].status, 'disabled');
  assert.deepEqual(result.voice_presets, [clip]);
  assert.ok(await page.isDisabled('[data-a=enabled]'));
});

async function noChange(page) {
  await page.click(await page.isDisabled(accept) ? cancel : accept);
  assert.equal(await page.evaluate(() => saves.length), 0);
}
async function checkImpact(page, selector, plans = ['方案甲', '方案乙']) {
  const section = page.locator(selector + ' .rule-users').filter({ hasText: '受影响的方案' });
  await section.waitFor({ state: 'visible' });
  assert.deepEqual(await section.locator('.tags span').allTextContents(), plans);
}
async function rules(page, action = 'card') {
  const advanced = page.locator('article.open details.plan-advanced');
  if (!await advanced.evaluate(el => el.open)) await advanced.locator('summary').click();
  if (action === 'card') return advanced.locator('[data-a=editPlanRule]').click();
  await advanced.locator('[data-a=rules]').click();
  await page.click('#dialog ' + action);
}

test('audition and cancel leave the voice alone; saving updates the same voice on both cards', async t => {
  const page = await openSettings(t);
  await page.click('[data-a=audition]');
  await checkImpact(page, '#dialog');
  await page.fill('#dialog #speed', '0.85');
  await page.click('#play');
  await page.waitForSelector('#download');
  assert.equal(await page.evaluate(() => previews[0].voice_options.speed), 0.85);
  await page.click(cancel);
  await page.click('[data-a=audition]');
  assert.equal(await page.inputValue('#speed'), '1.1');
  await page.fill('#speed', '1.10');
  await noChange(page);
  await page.click('[data-a=audition]');
  await page.fill('#voice-name', '共用原声');
  await page.fill('#speed', '0.85');
  await page.click(accept);
  const first = await saved(page);
  assert.deepEqual(first.voice_presets, [{ ...voice, name: '共用原声', speed: 0.85 }]);
  assert.deepEqual(first.voice_plans.map(p => p.preset_id), [voice.id, voice.id]);
  assert.equal(await page.locator('article .caption').filter({ hasText: '共用原声' }).count(), 2);
  assert.equal(first.custom_tts_models.length, 1);
  assert.equal(first.custom_tts_models[0].has_api_key, true);
  assert.equal(first.custom_tts_models[0].api_key, undefined);
  await page.click('article:not(.open) .name');
  await page.click('article.open [data-a=audition]');
  assert.equal(await page.inputValue('#speed'), '0.85');
  await page.click('#toneMode [data-kind=id]');
  await page.fill('#voiceId', 'shared-tone');
  await page.fill('#speed', '0.9');
  await page.click(accept);
  const second = await saved(page);
  assert.deepEqual(second.voice_plans, first.voice_plans);
  const { sample_id, sample_text, ...tuning } = first.voice_presets[0];
  assert.deepEqual(second.voice_presets, [{ ...tuning, voice_id: 'shared-tone', speed: 0.9 }]);
  await page.click('article:not(.open) .name');
  await page.click('article.open [data-a=audition]');
  assert.match(await page.inputValue('#voiceId'), /shared-tone/);
});

test('a copied draft on mobile edits the shared voice through the picker and retries in place', async t => {
  const page = await openSettings(t, { mobile: true, count: 1 });
  await page.click('[data-a=copy]');
  await page.press('article input[aria-label="方案名称"]', 'Enter');
  const before = await saved(page);
  assert.equal(before.voice_presets.length, 1);
  assert.equal(before.voice_plans[1].status, 'draft');
  await page.click('article.open [data-a=voices]');
  await page.click('#dialog .option-row [data-a=modify]');
  await checkImpact(page, '#dialog', before.voice_plans.map(p => p.name));
  await page.fill('#speed', '1.4');
  await page.evaluate(() => { window.rejectNext = true; });
  await page.click(accept);
  if (await page.isVisible('#dialog [data-voice]')) await page.keyboard.press('Escape');
  await page.click('#failure [data-a=retry]');
  const after = await saved(page);
  assert.deepEqual(after.voice_plans, before.voice_plans);
  assert.deepEqual(after.voice_presets, [{ ...voice, speed: 1.4 }]);
  const attempts = await page.evaluate(() => saves.filter(s => s.voice_presets[0].speed === 1.4));
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0].voice_presets, attempts[1].voice_presets);
  assert.deepEqual(attempts[0].voice_plans, attempts[1].voice_plans);
  await rules(page);
  await checkImpact(page, '#dialog', before.voice_plans.map(p => p.name));
  await page.fill('#rule-name', '共用规则');
  await page.click(accept);
  const changed = await saved(page);
  assert.deepEqual(changed.voice_rules, [{ ...rule, name: '共用规则' }]);
  assert.deepEqual(changed.voice_plans, before.voice_plans);
});

test('editing an unselected voice in the picker leaves selection to the name button', async t => {
  const alternate = { ...voice, id: 'alternate', name: '备用', speed: 1.2 };
  const page = await openSettings(t, { voices: [voice, alternate], prepare(config) {
    config.routing.voice_plans[1].preset_id = alternate.id;
  } });
  const edit = '#dialog .option-row:has([data-voice="1"]) [data-a=modify]';
  await page.click('[data-a=voices]');
  await page.click(edit);
  await checkImpact(page, '#dialog', ['方案乙']);
  await noChange(page);
  if (!await page.isVisible('#dialog [data-voice]')) await page.click('[data-a=voices]');
  await page.click(edit);
  await page.fill('#speed', '1.3');
  await page.click(accept);
  const edited = await saved(page);
  assert.deepEqual(edited.voice_presets, [voice, { ...alternate, speed: 1.3 }]);
  assert.deepEqual(edited.voice_plans.map(p => p.preset_id), [voice.id, alternate.id]);
  if (!await page.isVisible('#dialog [data-voice]')) await page.click('[data-a=voices]');
  await page.click('#dialog [data-voice="1"]');
  const selected = await saved(page);
  assert.deepEqual(selected.voice_presets, edited.voice_presets);
  assert.deepEqual(selected.voice_plans.map(p => p.preset_id), [alternate.id, alternate.id]);
});

test('adding a voice explicitly selects a separate item only for the current plan', async t => {
  const page = await openSettings(t);
  await page.click('[data-a=voices]');
  await page.click('#create');
  await page.click('#dialog [data-api="0"]');
  await page.fill('#voice-name', '独立声音');
  await page.fill('#voiceId', 'new-tone');
  await page.click(accept);
  const { voice_presets, voice_plans: [mine, other] } = await saved(page);
  assert.equal(voice_presets.length, 2);
  const [original, added] = voice_presets;
  assert.deepEqual(original, voice);
  assert.equal(other.preset_id, voice.id);
  assert.ok(added.id && added.id !== voice.id);
  assert.equal(mine.preset_id, added.id);
  assert.equal(added.name, '独立声音');
  assert.equal(added.voice_id, 'new-tone');
  assert.equal(added.active_custom_tts_id, voice.active_custom_tts_id);
  assert.ok(!('copy_from_id' in added));
});

test('custom replacements and deletions work independently from both built-in cleaning switches', async t => {
  const page = await openSettings(t, { count: 1 });
  const lines = 'TTS => 语音合成\n/说明.*/ =>\n# 注释\n删除词';
  await rules(page);
  for (const key of ['enable_text_clean', 'skip_code_and_url'])
    await page.click('[data-switch=' + key + '] [data-a=ruleSwitch]');
  const replacements = page.locator('[data-field=custom_clean_rules]');
  assert.ok(await replacements.evaluate(el => el.clientWidth > el.closest('.rule-grid').clientWidth * .8));
  await page.setViewportSize({ width: 320, height: 720 });
  assert.ok(await page.locator('#dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
  await replacements.fill(lines);
  await page.click(accept);
  const { voice_plans: [plan], voice_rules } = await saved(page);
  assert.equal(plan.rule_id, rule.id);
  assert.deepEqual(voice_rules, [{
    ...rule, enable_text_clean: false, skip_code_and_url: false, custom_clean_rules: lines,
  }]);
  const { fresh } = await import('../views/settings/models.js');
  assert.deepEqual(plan.settings, fresh());
  await rules(page);
  assert.equal(await page.inputValue('[data-field=custom_clean_rules]'), lines);
  assert.equal(await page.evaluate(() => saves.length), 1);
});

test('the card pencil edits the default and named shared rules in place', async t => {
  for (const ruleId of ['default', 'shared']) {
    const page = await openSettings(t, { ruleId });
    await rules(page);
    await checkImpact(page, '#dialog');
    assert.equal(await page.inputValue('#rule-name'), rule.name);
    await noChange(page);
    await rules(page);
    await page.fill('#rule-name', '取消的修改');
    await page.click(cancel);
    assert.equal(await page.evaluate(() => saves.length), 0);
    await rules(page);
    assert.equal(await page.inputValue('#rule-name'), rule.name);
    await page.fill('#rule-name', '更新规则');
    await page.click('[data-switch=enable_text_clean] [data-a=ruleSwitch]');
    await page.click(accept);
    const first = await saved(page);
    assert.deepEqual(first.voice_plans.map(p => p.rule_id), [ruleId, ruleId]);
    assert.deepEqual(first.voice_rules, [{ ...rule, id: ruleId, name: '更新规则', enable_text_clean: false }]);
    assert.equal(await page.innerText('article.open [data-a=rules]'), '更新规则');
    await page.click('article:not(.open) .name');
    await rules(page);
    assert.equal(await page.inputValue('#rule-name'), '更新规则');
    await page.click('[data-switch=skip_code_and_url] [data-a=ruleSwitch]');
    await page.click(accept);
    const second = await saved(page);
    assert.deepEqual(second.voice_plans, first.voice_plans);
    assert.deepEqual(second.voice_rules, [{ ...first.voice_rules[0], skip_code_and_url: false }]);
  }
});

for (const [action, copy] of [['#createRule', false], ['[data-a=cloneRule]', true]]) {
  test(`${copy ? 'copying' : 'creating'} a rule binds a separate rule only to the current plan`, async t => {
    const source = { ...rule, custom_clean_rules: 'TTS => 语音' };
    const page = await openSettings(t, { prepare(config) {
      config.routing.voice_rules = [source];
    } });
    await rules(page, action);
    const expected = copy ? source : rule;
    assert.equal(await page.inputValue('[data-field=custom_clean_rules]'), expected.custom_clean_rules);
    await page.fill('#rule-name', '独立规则');
    await page.click('[data-switch=enable_text_clean] [data-a=ruleSwitch]');
    await page.click(accept);
    const { voice_plans: [mine, other], voice_rules } = await saved(page);
    assert.ok(mine.rule_id && mine.rule_id !== source.id);
    assert.equal(other.rule_id, source.id);
    assert.deepEqual(voice_rules, [source, {
      ...expected, id: mine.rule_id, name: '独立规则', enable_text_clean: false,
    }]);
  });
}

test('shared rule and studio editors list affected plans and update one shared object', async t => {
  const page = await openSettings(t);
  await rules(page, '[data-a=inspect]');
  await checkImpact(page, '#dialog');
  await page.click('[data-switch=enable_text_clean] [data-a=ruleSwitch]');
  await page.click(accept);
  const first = await saved(page);
  assert.deepEqual(first.voice_rules, [{ ...rule, enable_text_clean: false }]);
  assert.ok(first.voice_plans.every(p => p.rule_id === rule.id));
  await page.click('[data-page=studio]');
  await page.click('#myVoices');
  await page.click('.tone-row[aria-current=true] [data-op=edit]');
  await page.fill('#speed', '1.5');
  await checkImpact(page, '#dialog');
  await page.click('#saveVoice');
  const second = await saved(page);
  assert.deepEqual(second.voice_presets, [{ ...voice, speed: 1.5 }]);
  assert.ok(second.voice_plans.every(p => p.preset_id === voice.id));
});

test('a shared service edit lists all users and saves separately from an unsaved voice', async t => {
  const page = await openSettings(t);
  await page.click('[data-a=audition]');
  await page.fill('#dialog #speed', '1.5');
  await page.click('#dialog .connection [data-a=modify]');
  await checkImpact(page, '#dialog');
  assert.match(await page.innerText('#dialog'), /原声/);
  await page.fill('#m-name', '新服务名称');
  await page.click(accept);
  const result = await saved(page);
  assert.equal(result.custom_tts_models[0].name, '新服务名称');
  assert.deepEqual(result.voice_presets, [voice]);
  assert.equal(await page.inputValue('#speed'), '1.5');
  await page.click(cancel);
  await page.click('[data-a=audition]');
  assert.match(await page.innerText('#model'), /新服务名称/);
  assert.equal(await page.inputValue('#speed'), '1.1');
  assert.equal(await page.evaluate(() => saves.length), 1);
});

for (const [protocol, model, min, scale, stored, shown] of [
  ['dashscope', 'cosyvoice-v3-flash', -20, 50, 20, 6],
  ['volcengine', 'seed-tts-2.0', -6, 100, -20, -6],
]) {
  test(`${protocol} displays effective volume without rewriting a shared preference`, async t => {
    const page = await openSettings(t, { prepare(fixture) {
      Object.assign(fixture.config.custom_tts_models[0], { protocol, model });
      fixture.audio_profiles[protocol] = {
        formats: ['wav'], rates: [24000], speed: true, volume: true,
        volume_min: min, volume_max: 6, volume_scale: scale,
      };
      fixture.routing.voice_presets = [{
        id: 'original', name: '原声', active_custom_tts_id: 'service', tts_provider_id: '',
        voice_id: 'a', format: 'wav', sample_rate: 24000, speed: 1, volume: stored,
      }];
    } });
    await page.click('[data-a=audition]');
    assert.equal(await page.inputValue('#volume'), String(shown));
    await page.click('#play');
    await page.waitForSelector('#download');
    assert.equal(await page.evaluate(() => previews[0].voice_options.volume), shown);
    await noChange(page);
    await page.click('[data-page=studio]');
    await page.click('#myVoices');
    await page.click('.tone-row[aria-current=true] [data-op=edit]');
    for (const selector of ['#volume', '[data-range=volume]']) {
      assert.deepEqual(await page.locator(selector).evaluate(el =>
        [Number(el.min), Number(el.max), el.valueAsNumber]), [min, 6, shown]);
    }
    assert.ok(await page.isDisabled('#saveVoice'));
    await page.fill('#speed', '1.2');
    await page.click('#saveVoice');
    assert.deepEqual((await saved(page)).voice_presets.map(v => v.volume), [stored]);
    await page.click('.tone-row[aria-current=true] [data-op=edit]');
    await page.fill('#volume', '3');
    await page.click('#saveVoice');
    assert.deepEqual((await saved(page)).voice_presets.map(v => v.volume), [3]);
  });
}

test('a disabled option on a direct model is not an edit in the plan or studio', async t => {
  const original = {
    id: 'original', name: '原声', active_custom_tts_id: 'service', tts_provider_id: '', voice_id: 'a',
    format: 'wav', sample_rate: 0, extra: { bit_rate: 96 },
  };
  const page = await openSettings(t, { voices: [original], qwen: true });
  await page.click('[data-a=audition]');
  await noChange(page);
  await page.click('[data-page=studio]');
  await page.click('#myVoices');
  await page.click('.tone-row[aria-current=true] [data-op=edit]');
  assert.equal(await page.isDisabled('#saveVoice'), true);
});

test('a model change on the host cannot create a copy or erase unsupported saved preferences', async t => {
  const original = {
    id: 'original', name: '原声', active_custom_tts_id: '', tts_provider_id: 'host', voice_id: 'a',
    format: 'opus', sample_rate: 24000, speed: 1.6, volume: 7, pitch: 3, extra: { bit_rate: 96 },
  };
  const page = await openSettings(t, { voices: [original], qwen: true });
  await page.click('[data-a=audition]');
  await noChange(page);
  await page.click('[data-a=audition]');
  await page.fill('#voice-name', '甲的新声音');
  await page.click(accept);
  const first = await saved(page);
  assert.deepEqual(first.voice_plans.map(p => p.preset_id), [original.id, original.id]);
  assert.deepEqual(first.voice_presets, [{ ...original, name: '甲的新声音' }]);
  await page.click('[data-a=audition]');
  await page.fill('#voice-name', '甲的声音');
  await page.click(accept);
  assert.deepEqual((await saved(page)).voice_presets, [{ ...original, name: '甲的声音' }]);
});

test('disabled plans appear in both impact lists and keep the updated voice and rule', async t => {
  const page = await openSettings(t, { disabled: true, ruleId: 'shared' });
  await page.click('[data-a=audition]');
  await checkImpact(page, '#dialog');
  await page.fill('#speed', '0.9');
  await page.click(accept);
  const first = await saved(page);
  await rules(page);
  await checkImpact(page, '#dialog');
  await page.fill('#rule-name', '甲乙共用');
  await page.click(accept);
  const second = await saved(page);
  assert.deepEqual(second.voice_plans, first.voice_plans);
  assert.deepEqual(second.voice_plans.map(p => p.status), ['enabled', 'disabled']);
  assert.ok(second.voice_plans.every(p => p.preset_id === voice.id && p.rule_id === 'shared'));
  assert.deepEqual(second.voice_presets, [{ ...voice, speed: 0.9 }]);
  assert.deepEqual(second.voice_rules, [{ ...rule, id: 'shared', name: '甲乙共用' }]);
});

test('queued hosted edits both keep the original ID, preferences and plan bindings', async t => {
  const original = {
    id: 'original', name: '原声', active_custom_tts_id: '', tts_provider_id: 'host', voice_id: 'a',
    format: 'opus', sample_rate: 24000, speed: 1.6, volume: 7,
  };
  const page = await openSettings(t, { voices: [original], qwen: true });
  await page.evaluate(() => { window.holdNext = true; });
  for (const name of ['首次更新', '更新此声音']) {
    await page.click('[data-a=audition]');
    await page.fill('#voice-name', name);
    await page.click(accept);
  }
  assert.equal(await page.evaluate(() => saves.length), 1);
  await page.evaluate(() => window.confirmWrite());
  await page.waitForFunction(() => saves.length === 2);
  const [first, second] = await page.evaluate(() => saves);
  assert.deepEqual(first.voice_presets, [{ ...original, name: '首次更新' }]);
  assert.deepEqual(second.voice_presets, [{ ...original, name: '更新此声音' }]);
  assert.deepEqual(first.voice_plans.map(p => p.preset_id), [original.id, original.id]);
  assert.deepEqual(second.voice_plans, first.voice_plans);
});

test('source choices resolve unique names, isolate aliases and require explicit selection for ambiguous input', async t => {
  const page = await openSettings(t, { prepare(fixture) {
    fixture.config.custom_tts_models.push({ id: 'edge', name: 'Edge', protocol: 'edge_tts', model: 'edge-tts' });
    fixture.audio_profiles.edge_tts = { formats: ['mp3'], rates: [0] };
    fixture.library.push(
      { id: 'a', source: 'm:edge', voice: 'id-x', name: '广播' },
      { id: 'b', source: 'm:edge', voice: 'id-x', name: '播音' },
      { id: 'c', source: 'm:edge', voice: 'id-y', name: '广播' },
      { id: 'd', source: 'm:service', voice: 'fish-id', name: '晓晓' },
    );
  } });
  await page.click('[data-a=voices]');
  await page.click('#create');
  await page.click('#dialog [data-api="1"]');
  assert.equal(await page.getAttribute('#voiceId', 'role'), 'combobox');
  await page.fill('#voiceId', '广播');
  assert.equal(await page.locator('#sourceList [role=option]').count(), 2);
  assert.equal(await page.isDisabled('#play'), true);
  await page.click(accept);
  assert.match(await page.innerText('#error'), /请选择对应音色/);
  assert.equal(await page.evaluate(() => saves.length), 0);
  await page.fill('#voiceId', '播音');
  assert.match(await page.innerText('#sourceStatus'), /已匹配 · 播音 · id-x/);
  await page.press('#voiceId', 'ArrowDown');
  assert.equal(await page.inputValue('#voiceId'), '播音');
  await page.press('#voiceId', 'Enter');
  assert.equal(await page.inputValue('#voiceId'), 'id-x');
  assert.equal(await page.isVisible('#sourceMenu'), false);
  await page.fill('#voiceId', '播');
  await page.press('#voiceId', 'Escape');
  assert.equal(await page.inputValue('#voiceId'), 'id-x');
  await page.fill('#voiceId', '广播');
  await page.click('#useTypedId');
  assert.match(await page.innerText('#sourceStatus'), /将使用此 ID · 广播/);
  await page.click('#sourceToggle');
  await page.click('#toneDefault');
  await page.click('#play');
  await page.waitForSelector('#download');
  assert.equal(await page.evaluate(() => previews[0].voice_options.voice_id), '');
  await page.locator('#voiceId').evaluate(input => {
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    input.value = '晓晓';
    input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
  });
  assert.match(await page.innerText('#sourceStatus'), /服务默认/);
  await page.dispatchEvent('#voiceId', 'compositionend');
  assert.match(await page.innerText('#sourceStatus'), /已匹配 · 晓晓 · zh-CN-XiaoxiaoNeural/);
  await page.click(accept);
  const result = await saved(page);
  const next = result.voice_presets[1];
  assert.equal(next.voice_id, 'zh-CN-XiaoxiaoNeural');
  assert.equal(next.use_default_tone, undefined);
  assert.equal(next.sample_id, undefined);
  assert.deepEqual(result.voice_plans.map(p => p.preset_id), [next.id, voice.id]);
  assert.deepEqual(await page.evaluate(() => [previews.length, saves.length]), [1, 1]);
});

test('recording transcripts, single-line scripts and tuning survive service switches and reset independently', async t => {
  const page = await openSettings(t, { mobile: true, prepare(config) {
    config.library[0].transcript = '库内原文';
    config.library.push({ id: 'second', name: '另一段', transcript: '另一段原文', mime: 'audio/mpeg' });
    config.extra_schemas = { fish_audio: [{ key: 'temperature', type: 'float', label: '温度', step: 0.1 }] };
    config.config.custom_tts_models.push({ id: 'mimo', name: '小米', protocol: 'mimo', model: 'mimo' });
    config.audio_profiles.mimo = { formats: ['wav'], rates: [0], cloning: 'instant' };
  } });
  await page.setViewportSize({ width: 320, height: 680 });
  await page.click('[data-a=audition]');
  assert.equal(await page.inputValue('#voiceTranscript'), voice.sample_text);
  await page.fill('#voice-name', '新的旁白');
  await page.fill('#words', '只在当前草稿试听');
  await page.fill('#voiceTranscript', '');
  await page.selectOption('#voiceRecording', 'second');
  assert.equal(await page.inputValue('#voiceTranscript'), '另一段原文');
  await page.fill('#voiceTranscript', '新稿');
  await page.selectOption('#voiceRecording', sample);
  assert.equal(await page.inputValue('#voiceTranscript'), '');
  await page.click(accept);
  assert.match(await page.innerText('#error'), /请填写录音原文/);
  await page.selectOption('#voiceRecording', 'second');
  await page.click('.voice-advanced summary');
  await page.fill('#extra-temperature', '0.8');
  await page.click('#model');
  await page.click('[data-conn="m:mimo"]');
  assert.equal(await page.isVisible('#voiceTranscript'), false);
  await page.fill('#words', '小米台词');
  await page.click('#play');
  await page.waitForSelector('#download');
  assert.equal(await page.evaluate(() => previews[0].voice_options.sample_text), undefined);
  await page.click('#model');
  await page.click('[data-conn="m:service"]');
  assert.equal(await page.inputValue('#voiceTranscript'), '新稿');
  assert.equal(await page.inputValue('#words'), '只在当前草稿试听');
  assert.equal(await page.inputValue('#volume'), '-2');
  await page.click('#resetTuning');
  assert.equal(await page.inputValue('#voice-name'), '新的旁白');
  assert.match(await page.innerText('.voice-format summary'), /MP3 · 自动/);
  assert.equal(await page.inputValue('#extra-temperature'), '0.8');
  assert.equal(await page.inputValue('#voiceTranscript'), '新稿');
  assert.equal(await page.evaluate(() => saves.length), 0);
  assert.ok(await page.locator('#dialog .dialog-body').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.click(accept);
  const result = await saved(page);
  assert.deepEqual(result.voice_presets, [{
    ...voice, name: '新的旁白', sample_id: 'second', sample_text: '新稿',
    speed: 1, volume: 0, format: 'mp3', sample_rate: 0, extra: { temperature: 0.8 },
  }]);
});

test('an editor import, transcript save and cloud creation each require a separate action', async t => {
  const page = await openSettings(t, { prepare(config) {
    config.config.custom_tts_models.push({ id: 'cloud', name: '云端', protocol: 'minimax', model: 's' });
    config.audio_profiles.minimax = { formats: ['mp3'], rates: [0], cloning: 'cloud' };
  } });
  await page.evaluate(async () => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    const { library } = await api.apiGet('config');
    window.writes = [];
    api.apiPost = async (path, body) => {
      if (path !== 'library') return post(path, body);
      writes.push([body.action, body.id, body.text]);
      if (body.action === 'upload') {
        library.push({ id: 'uploaded', name: body.name, mime: 'audio/wav' });
        return { items: structuredClone(library), id: 'uploaded' };
      }
      if (body.action === 'transcript') library.find(item => item.id === body.id).transcript = body.text;
      if (body.action === 'read') {
        const header = atob('UklGRiTuAgBXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQDuAgA=');
        return { audio: btoa(header + '\0'.repeat(192000)), mime: 'audio/wav' };
      }
      if (body.action === 'clone') {
        library.push({ id: 'saved', source: body.source, name: '新预设', voice: 'cloud-id' });
        return { items: structuredClone(library), voice: 'cloud-id' };
      }
      return { items: structuredClone(library) };
    };
  });
  await page.click('[data-a=audition]');
  await page.fill('#voice-name', '正在编辑');
  await page.selectOption('#voiceRecording', 'import');
  await page.click('#assetCancel');
  assert.equal(await page.inputValue('#voiceRecording'), sample);
  await page.selectOption('#voiceRecording', 'import');
  await page.setInputFiles('#clipInput', { name: 'voice.wav', mimeType: 'audio/wav',
    buffer: Buffer.from('UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==', 'base64') });
  await page.fill('#clipName', '新录音');
  await page.fill('#clipTranscript', '库内原文');
  assert.equal(await page.evaluate(() => writes.length), 0);
  await page.click('#uploadClip');
  await page.waitForSelector('#assetForm', { state: 'detached' });
  assert.equal(await page.inputValue('#voiceRecording'), 'uploaded');
  assert.equal(await page.inputValue('#voiceTranscript'), '库内原文');
  await page.fill('#voiceTranscript', '补写原文');
  await page.click('#saveToRecording');
  await page.waitForSelector('#recordingOptions [role=status]:has-text("已保存")');
  await page.click('#model');
  await page.click('[data-conn="m:cloud"]');
  assert.equal(await page.inputValue('#voiceRecording'), 'uploaded');
  await page.click(accept);
  assert.match(await page.innerText('#error'), /创建云端音色/);
  assert.deepEqual(await page.evaluate(() => writes), [
    ['upload', undefined, undefined], ['transcript', 'uploaded', '库内原文'], ['transcript', 'uploaded', '补写原文'],
  ]);
  await page.click('#cloudCreate');
  await page.waitForSelector('#voiceId:visible');
  assert.equal(await page.inputValue('#voiceId'), 'cloud-id');
  assert.equal(await page.inputValue('#voice-name'), '正在编辑');
  await page.click(cancel);
  assert.deepEqual(await page.evaluate(() => [saves.length, previews.length, ...writes.slice(3)]),
    [0, 0, ['read', 'uploaded', undefined], ['clone', 'uploaded', undefined]]);
});
