// Offline regression for plan-local and shared edits. No provider or bot is contacted.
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
    await page.click('#toneSelect');
    await page.click('#clips');
    await page.click('[data-kind=custom] .option-main');
    await page.click('#toneApply');
    assert.equal(await page.innerText('#toneSelect'), '克隆 · 原录音');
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
async function checkImpact(page, selector) {
  const text = await page.innerText(selector);
  for (const plan of ['方案甲', '方案乙']) assert.ok(text.includes(plan), 'missing impact for ' + plan);
}
async function rules(page, local) {
  const advanced = page.locator('article.open details.plan-advanced');
  if (!await advanced.evaluate(el => el.open)) await advanced.locator('summary').click();
  if (local) return advanced.locator('[data-a=editPlanRule]').click();
  await advanced.locator('[data-a=rules]').click();
  await page.click('#dialog [data-a=inspect]');
}

test('audition, cancel and unchanged save never fork a voice; an actual plan edit forks once', async t => {
  const page = await openSettings(t);
  await page.click('[data-a=audition]');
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
  await page.fill('#speed', '0.85');
  await page.click(accept);
  const first = await saved(page);
  assert.equal(first.voice_presets.length, 2);
  const [mine, other] = first.voice_plans;
  const copy = first.voice_presets.find(v => v.id === mine.preset_id);
  assert.ok(copy);
  assert.notEqual(copy.id, 'original');
  assert.notEqual(copy.name, voice.name);
  assert.deepEqual(copy, { ...voice, id: copy.id, name: copy.name, speed: 0.85 });
  assert.equal(other.preset_id, 'original');
  assert.deepEqual(first.voice_presets.find(v => v.id === other.preset_id), voice);
  assert.equal(first.custom_tts_models.length, 1);
  assert.equal(first.custom_tts_models[0].has_api_key, true);
  assert.equal(first.custom_tts_models[0].api_key, undefined);
  await page.click('[data-a=audition]');
  assert.equal(await page.inputValue('#speed'), '0.85');
  await page.fill('#speed', '0.9');
  await page.click(accept);
  const second = await saved(page);
  assert.deepEqual(second.voice_plans, first.voice_plans);
  assert.equal(second.voice_presets.length, 2);
  assert.equal(second.voice_presets.find(v => v.id === copy.id).speed, 0.9);
});

test('a copied draft on mobile edits its voice through the picker and retries the same binding', async t => {
  const page = await openSettings(t, { mobile: true, count: 1 });
  await page.click('[data-a=copy]');
  await page.press('article input[aria-label="方案名称"]', 'Enter');
  const before = await saved(page);
  assert.equal(before.voice_presets.length, 1);
  assert.equal(before.voice_plans[1].status, 'draft');
  await page.click('article.open [data-a=voices]');
  await page.click('#dialog .option-row [data-a=modify]');
  await page.fill('#speed', '1.4');
  await page.evaluate(() => { window.rejectNext = true; });
  await page.click(accept);
  if (await page.isVisible('#dialog [data-voice]')) await page.keyboard.press('Escape');
  await page.click('#failure [data-a=retry]');
  const after = await saved(page);
  assert.deepEqual(after.voice_plans[0], before.voice_plans[0]);
  const copy = after.voice_presets.find(v => v.id !== 'original');
  assert.ok(copy);
  assert.equal(copy.speed, 1.4);
  assert.deepEqual(after.voice_plans[1], { ...before.voice_plans[1], preset_id: copy.id });
  const attempts = await page.evaluate(() => saves.filter(s => s.voice_presets.length > 1));
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0].voice_presets, attempts[1].voice_presets);
  assert.deepEqual(attempts[0].voice_plans, attempts[1].voice_plans);
  assert.equal(after.voice_presets.length, 2);
});

test('editing an unselected library voice leaves the source intact and rebinds only after an edit', async t => {
  const alternate = { ...voice, id: 'alternate', name: '备用', speed: 1.2 };
  const page = await openSettings(t, { voices: [voice, alternate] });
  const edit = '#dialog .option-row:has([data-voice="1"]) [data-a=modify]';
  await page.click('[data-a=voices]');
  await page.click(edit);
  await noChange(page);
  if (!await page.isVisible('#dialog [data-voice]')) await page.click('[data-a=voices]');
  await page.click(edit);
  await page.fill('#speed', '1.3');
  await page.click(accept);
  const { voice_presets: voices, voice_plans: [mine, other] } = await saved(page);
  assert.equal(voices.length, 3);
  assert.deepEqual(voices.find(v => v.id === alternate.id), alternate);
  assert.deepEqual(voices.find(v => v.id === other.preset_id), voice);
  assert.equal(voices.find(v => v.id === mine.preset_id).speed, 1.3);
});

test('custom replacements and deletions work independently from both built-in cleaning switches', async t => {
  const page = await openSettings(t, { count: 1 });
  const lines = 'TTS => 语音合成\n/说明.*/ =>\n# 注释\n删除词';
  await rules(page, true);
  for (const key of ['enable_text_clean', 'skip_code_and_url'])
    await page.click('[data-switch=' + key + '] [data-a=ruleSwitch]');
  const replacements = page.locator('[data-field=custom_clean_rules]');
  assert.ok(await replacements.evaluate(el => el.clientWidth > el.closest('.rule-grid').clientWidth * .8));
  await page.setViewportSize({ width: 320, height: 720 });
  assert.ok(await page.locator('#dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
  await replacements.fill(lines);
  await page.click(accept);
  const { voice_plans: [plan], voice_rules } = await saved(page);
  const copy = voice_rules.find(r => r.id === plan.rule_id);
  assert.deepEqual(copy, {
    ...rule, id: plan.rule_id, name: copy.name, enable_text_clean: false, skip_code_and_url: false, custom_clean_rules: lines,
  });
  const { fresh } = await import('../views/settings/models.js');
  assert.deepEqual(plan.settings, fresh());
  await rules(page, true);
  assert.equal(await page.inputValue('[data-field=custom_clean_rules]'), lines);
  assert.equal(await page.evaluate(() => saves.length), 1);
});

test('plan rules fork on change for both the default and named shared rules', async t => {
  for (const ruleId of ['default', 'shared']) {
    const page = await openSettings(t, { ruleId, count: ruleId === 'default' ? 1 : 2 });
    await rules(page, true);
    assert.equal(await page.inputValue('#rule-name'), rule.name);
    await noChange(page);
    await rules(page, true);
    await page.click('[data-switch=enable_text_clean] [data-a=ruleSwitch]');
    await page.click(accept);
    const first = await saved(page);
    const [mine, other] = first.voice_plans;
    assert.notEqual(mine.rule_id, ruleId);
    if (other) assert.equal(other.rule_id, ruleId);
    assert.deepEqual(first.voice_rules.find(r => r.id === ruleId), { ...rule, id: ruleId });
    const copy = first.voice_rules.find(r => r.id === mine.rule_id);
    assert.notEqual(copy.name, rule.name);
    assert.deepEqual(copy, { ...rule, id: mine.rule_id, name: copy.name, enable_text_clean: false });
    await rules(page, true);
    await page.click('[data-switch=skip_code_and_url] [data-a=ruleSwitch]');
    await page.click(accept);
    const second = await saved(page);
    assert.equal(second.voice_rules.length, 2);
    assert.equal(second.voice_rules.find(r => r.id === mine.rule_id).skip_code_and_url, false);
  }
});

test('shared rule and studio editors list affected plans and update one shared object', async t => {
  const page = await openSettings(t);
  await rules(page, false);
  await checkImpact(page, '#dialog');
  await page.click('[data-switch=enable_text_clean] [data-a=ruleSwitch]');
  await page.click(accept);
  const first = await saved(page);
  assert.deepEqual(first.voice_rules, [{ ...rule, enable_text_clean: false }]);
  assert.ok(first.voice_plans.every(p => p.rule_id === rule.id));
  await page.click('[data-page=studio]');
  await page.fill('#speed', '1.5');
  await checkImpact(page, '#studio');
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
    for (const selector of ['#volume', '[data-range=volume]']) {
      assert.deepEqual(await page.locator(selector).evaluate(el =>
        [Number(el.min), Number(el.max), el.valueAsNumber]), [min, 6, shown]);
    }
    assert.ok(await page.isDisabled('#saveVoice'));
    await page.fill('#speed', '1.2');
    await page.click('#saveVoice');
    assert.deepEqual((await saved(page)).voice_presets.map(v => v.volume), [stored]);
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
  const id = first.voice_plans[0].preset_id;
  assert.notEqual(id, original.id);
  const copy = { ...original, id, name: '甲的新声音' };
  assert.deepEqual(first.voice_presets, [original, { ...copy, copy_from_id: original.id }]);
  await page.click('[data-a=audition]');
  await page.fill('#voice-name', '甲的声音');
  await page.click(accept);
  assert.deepEqual((await saved(page)).voice_presets, [original, { ...copy, name: '甲的声音' }]);
});

test('a disabled plan retains its shared rule and voice when the live plan changes', async t => {
  const page = await openSettings(t, { disabled: true, ruleId: 'shared' });
  await page.click('[data-a=audition]');
  await page.fill('#speed', '0.9');
  await page.click(accept);
  const first = await saved(page);
  await rules(page, true);
  await page.fill('#rule-name', '仅甲');
  await page.click(accept);
  const second = await saved(page);
  const [mine, other] = second.voice_plans;
  assert.equal(other.status, 'disabled');
  assert.equal(other.preset_id, voice.id);
  assert.equal(other.rule_id, 'shared');
  assert.deepEqual(other, first.voice_plans[1]);
  assert.notEqual(mine.preset_id, voice.id);
  assert.notEqual(mine.rule_id, other.rule_id);
  assert.equal(second.voice_rules.find(r => r.id === mine.rule_id).name, '仅甲');
});

test('a queued edit of a hosted copy keeps its id and does not resend its creation source', async t => {
  const original = {
    id: 'original', name: '原声', active_custom_tts_id: '', tts_provider_id: 'host', voice_id: 'a',
    format: 'opus', sample_rate: 24000, speed: 1.6, volume: 7,
  };
  const page = await openSettings(t, { voices: [original], qwen: true });
  await page.evaluate(() => { window.holdNext = true; });
  for (const name of ['首次另存', '更新此声音']) {
    await page.click('[data-a=audition]');
    await page.fill('#voice-name', name);
    await page.click(accept);
  }
  assert.equal(await page.evaluate(() => saves.length), 1);
  await page.evaluate(() => window.confirmWrite());
  await page.waitForFunction(() => saves.length === 2);
  const [create, update] = await page.evaluate(() => saves);
  assert.equal(create.voice_presets[1].copy_from_id, original.id);
  assert.deepEqual(update.voice_plans, create.voice_plans);
  assert.deepEqual(update.voice_presets, [
    original, { ...original, id: create.voice_presets[1].id, name: '更新此声音' },
  ]);
});
