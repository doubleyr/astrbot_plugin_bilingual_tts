// Offline with Playwright: CHROMIUM_PATH=/usr/bin/chromium node --test tests/plans-browser.cjs
const assert = require('node:assert/strict');
const test = require('node:test');
const { openPanel, defaultRule, ruleTemplate, audioOverrides, accept, cancel } = require('./settings-fixture.cjs');

async function openPlans(t, empty = false, customize = () => {}) {
  const { fresh } = await import('../views/settings/models.js');
  const fixture = {
    version: 'test', revision: { body: 'plans', access: 'on' },
    config: { config_version: 4, tts_concurrency: 4, enable: true, provider_models: [], custom_tts_models: [
      { id: 'direct', name: '服务', protocol: 'openai', model: 'tts-1', has_api_key: true },
    ] },
    routing: {
      voice_rules: [defaultRule], rule_template: ruleTemplate,
      voice_plans: empty ? [] : [{
        plan_id: 'original', name: '旧方案', status: 'enabled', preset_id: 'one', rule_id: 'default',
        all_sessions: false, personas: ['A'], sessions: ['qq:GroupMessage:1'], users: ['@qq/42'], settings: fresh(),
      }],
      voice_presets: [{ id: 'one', name: '声音', active_custom_tts_id: 'direct', voice_id: 'a' }],
    },
    audio_overrides: audioOverrides,
    audio_profiles: { openai: { formats: ['mp3'], rates: [0], speed: true } },
    preview_samples: { 日语: 'テスト' }, tts_providers: [], personas: ['A', 'B'],
    sessions: [{ umo: 'qq:GroupMessage:1', name: '朋友群' }, { umo: 'qq:GroupMessage:2', name: '工作群' }],
    users: [{ target: '@qq/42', user_id: '42', name: '同事', instance: 'qq' }],
  };
  customize(fixture);
  return openPanel(t, fixture, (config, { saveResult }) => {
    return {
      apiPost: async (path, body) => {
        if (path !== 'config/save') throw Error(path);
        calls.push(structuredClone(body));
        if (window.delay) await new Promise(resolve => { window.resume = resolve; });
        config.routing.voice_plans = body.voice_plans;
        return saveResult();
      },
    };
  });
}

const lastPlans = page => page.evaluate(() => calls.at(-1).voice_plans);
const advanced = 'article.open details.plan-advanced > summary';

test('an unrelated plan save preserves legacy GPT-SoVITS voices and the picker allows repair before use', async t => {
  const base = { active_custom_tts_id: 'gpt', tts_provider_id: '', voice_id: '', speed: 1.25 };
  const legacy = [
    { ...base, id: 'old-clip', name: '旧录音', sample_id: 'a'.repeat(32), sample_text: '原文' },
    { ...base, id: 'old-default', name: '旧默认', use_default_tone: true },
  ];
  const page = await openPlans(t, false, data => {
    data.config.custom_tts_models.push({ id: 'gpt', name: '远程服务', protocol: 'gpt_sovits',
      model: 'api_v2', base_url: 'http://tts.internal:9880' });
    data.audio_profiles.gpt_sovits = { formats: ['wav'], rates: [0], speed: true, cloning: 'instant', transcript: 'optional' };
    data.library = [{ id: legacy[0].sample_id, name: '保留录音', mime: 'audio/wav' }];
    data.routing.voice_presets.push(...legacy);
  });
  await page.click('[data-a=rename]');
  await page.fill('#title', '改名后');
  await page.click(accept);
  await page.waitForFunction(() => calls.length === 1);
  assert.deepEqual(await page.evaluate(() => calls[0].voice_presets.slice(1)), legacy);
  await page.click('[data-a=voices]');
  assert.ok(await page.isDisabled('[data-voice="1"]'));
  assert.ok(await page.isDisabled('[data-voice="2"]'));
  await page.click('.option-row:has([data-voice="1"]) [data-a=modify]');
  await page.fill('#voiceId', '/srv/ref.wav');
  await page.click(accept);
  await page.waitForFunction(() => calls.length === 2);
  const [, fixed, untouched] = await page.evaluate(() => calls[1].voice_presets);
  assert.equal(fixed.voice_id, '/srv/ref.wav');
  assert.equal(fixed.sample_id, undefined);
  assert.equal(fixed.sample_text, undefined);
  assert.deepEqual(untouched, legacy[1]);
  await page.click('[data-a=voices]');
  assert.ok(await page.isEnabled('[data-voice="1"]'));
  await page.click('[data-voice="1"]');
  assert.equal((await lastPlans(page))[0].preset_id, 'old-clip');
});

test('an incompatible settings version blocks editing before any save', async t => {
  const page = await openPlans(t, false, data => { data.config.config_version = 3; });
  assert.match(await page.innerText('#loading'), /配置格式已更新.*备份.*重新配置/);
  assert.ok(await page.isHidden('main'));
  assert.equal(await page.evaluate(() => calls.length), 0);
});

test('switching plans keeps the new heading on screen and tapping its name always toggles', async t => {
  const page = await openPlans(t, false, ({ routing }) => {
    routing.voice_plans.push({ ...routing.voice_plans[0], plan_id: 'next', name: '名称很长的第二个语音方案' });
  });
  await page.setViewportSize({ width: 390, height: 700 });
  await page.click(advanced);
  const card = page.locator('article.card').nth(1);
  const caption = await card.locator('.caption').innerText();
  const title = card.locator('.name');
  const width = (await title.boundingBox()).width;
  await card.locator('.fold').click();
  assert.equal(await title.getAttribute('aria-expanded'), 'true');
  assert.equal(await card.locator('.caption').innerText(), caption);
  const after = await title.boundingBox();
  assert.equal(after.width, width);
  assert.ok(after.y >= (await page.locator('header').boundingBox()).height && after.y < 700);
  await title.click();
  assert.equal(await title.getAttribute('aria-expanded'), 'false');
  await card.locator('[data-a=rename]').click();
  assert.equal(await page.inputValue('#title'), '名称很长的第二个语音方案');
  assert.equal(await page.evaluate(() => calls.length), 0);
});

test('advanced settings open only on request, stay open across edits and never alter a plan by themselves', async t => {
  const page = await openPlans(t);
  const extras = ['[data-a=rules]', '[data-a=mode]', '[data-key=limit]', '[data-key=cooldown]'];
  for (const control of ['[data-a=targets]', '[data-a=voices]', '[data-key=lang]', '[data-key=out]', '.speak-card'])
    assert.ok(await page.isVisible(control), control);
  assert.equal(await page.getAttribute('[data-a=audition]', 'title'), '试听与调音');
  for (const control of extras) assert.ok(await page.isHidden(control), control);
  await page.click(advanced);
  for (const control of extras) assert.ok(await page.isVisible(control), control);
  assert.equal(await page.getAttribute('[data-a=editPlanRule]', 'title'), '编辑共用规则');
  assert.equal(await page.evaluate(() => calls.length), 0);
  await page.fill('[data-key=limit]', '92');
  await page.fill('[data-key=cooldown]', '17');
  await page.click('[data-a=mode][data-n="0"]');
  await page.selectOption('[data-key=lang]', '日语');
  await page.click('[data-a=collapse]');
  await page.waitForSelector('article .body', { state: 'detached' });
  await page.click('button[data-a=fold]');
  assert.ok(await page.isVisible('[data-a=rules]'));
  assert.equal(await page.inputValue('[data-key=cooldown]'), '17');
  assert.equal(await page.inputValue('[data-key=limit]'), '92');
  assert.equal(await page.getAttribute('[data-a=mode][data-n="0"]', 'aria-pressed'), 'true');
  await page.click(advanced);
  await page.selectOption('[data-key=out]', 'voice_then_text');
  assert.ok(await page.isHidden('[data-key=limit]'));
  const [{ settings }] = await lastPlans(page);
  assert.equal(settings.enable_advanced_tts, false);
  assert.equal(settings.group_cooldown, 17);
  assert.equal(settings.max_voice_length, 92);
  assert.equal(settings.voice_language, '日语');
});

test('each delivery label, hint and caption refer to the same saved mode on desktop and mobile', async t => {
  const page = await openPlans(t);
  const { outputs } = await import('../views/settings/models.js');
  const select = 'select[data-key=out]';
  for (const [id, { label, hint }] of Object.entries(outputs).reverse()) {
    await page.selectOption(select, id);
    assert.equal(await page.textContent(select + ' option:checked'), label);
    assert.equal(await page.textContent('.output-summary'), label);
    assert.equal(await page.textContent('.output-hint'), hint);
    assert.equal((await lastPlans(page))[0].settings.output_mode, id);
  }
  await page.click('[data-a=hint][data-key=output]');
  const text = await page.textContent('dialog[open]');
  for (const { label, hint } of Object.values(outputs)) assert.ok(text.includes(label + hint));
  await page.click('[data-a=closeHint]');
  await page.click(advanced);
  for (const width of [761, 375, 320]) {
    await page.setViewportSize({ width, height: 700 });
    await page.selectOption(select, width === 375 ? 'text_async_voice' : 'voice_only');
    assert.ok(await page.isVisible('.output-hint'));
    assert.ok(await page.isVisible('.limits-card'));
    const heading = page.locator('.speak-head');
    const { height } = await heading.boundingBox();
    for (const smart of [0, 1]) {
      await page.click(`[data-a=smart][data-n="${smart}"]`);
      assert.equal((await heading.boundingBox()).height, height, `${width}px strategy buttons stay in place`);
      const clipped = await page.locator('article .body').evaluate(body => {
        const frame = body.getBoundingClientRect();
        return [...body.querySelectorAll('button, input, select, .lab, .effect, summary, .prob-mark, .exact')].filter(control => {
          const box = control.getBoundingClientRect();
          return box.width && (box.left < frame.left - 1 || box.right > frame.right + 1);
        }).map(control => control.outerHTML);
      });
      assert.deepEqual(clipped, [], `${width}px, smart=${smart}`);
    }
  }
  await page.click('[data-a=mode][data-n="0"]');
  assert.equal((await lastPlans(page))[0].settings.enable_advanced_tts, false);
});

test('switching policy, mode or output preserves a pending language and focus without committing it', async t => {
  let other;
  const page = await openPlans(t, false, ({ routing }) => {
    other = structuredClone(routing.voice_plans[0]);
    Object.assign(other, { plan_id: 'other', personas: ['B'], name: '其他方案' });
    Object.assign(other.settings, { voice_language: '日语', threshold: 2, speak_probability: 12 });
    routing.voice_plans.push(other);
  });
  await page.click(advanced);
  await page.selectOption('[data-key=lang]', '自定义…');
  const language = page.getByLabel('语言或方言');
  await language.fill('闽南语');
  for (const selector of ['[data-a=mode][data-n="0"]', '[data-a=threshold][data-n="4"]',
    '[data-a=smart][data-n="0"]', '[data-key=out]']) {
    const choice = page.locator(selector);
    await choice.focus();
    if (selector === '[data-key=out]') await choice.selectOption('voice_only');
    else await choice.click();
    assert.equal(await language.isVisible(), true, selector);
    assert.equal(await language.inputValue(), '闽南语');
    assert.ok(await choice.evaluate(el => el === document.activeElement), selector);
  }
  assert.ok(await page.evaluate(() => calls.every(c => c.voice_plans[0].settings.voice_language === '中文')));
  assert.equal(await page.evaluate(() => calls.length), 4);
  await language.press('Enter');
  const [{ settings }] = await lastPlans(page);
  assert.equal(settings.voice_language, '闽南语');
  assert.equal(settings.output_mode, 'voice_only');
  assert.equal(settings.enable_advanced_tts, false);
  assert.equal(settings.enable_smart_judge, false);
  assert.equal(settings.threshold, 4);
  assert.equal(await page.evaluate(() => calls.length), 5);
  for (const saved of await page.evaluate(() => calls.map(c => c.voice_plans[1]))) {
    assert.equal(saved.plan_id, other.plan_id);
    assert.deepEqual(saved.settings, other.settings);
  }
});

test('smart tiers show scenarios, switching to an exact probability keeps both settings', async t => {
  const page = await openPlans(t);
  const guidance = page.locator('.speak-card .effect');
  assert.equal(await guidance.count(), 1);
  assert.equal(await page.isHidden('[data-exact]'), true);
  for (const [value, scenario] of [[5, /强烈情绪/], [4, /安慰/], [3, /闲聊/], [2, /简短问答/], [1, /长回答/]]) {
    await page.click(`[data-a=threshold][data-n="${value}"]`);
    assert.equal(await page.getAttribute('[data-a=threshold][aria-pressed=true]', 'data-n'), String(value));
    const text = await guidance.textContent();
    assert.match(text, scenario);
    assert.doesNotMatch(text, /评分|\d/);
    const [{ settings }] = await lastPlans(page);
    assert.equal(settings.threshold, value);
    assert.equal(settings.speak_probability, 50);
  }
  await page.click('[data-a=smart][data-n="0"]');
  assert.equal(await page.isHidden('[data-a=threshold]'), true);
  for (const [prob, hint] of [[0, /只发文字，不合成/], [100, /每轮都尝试/], [37, /收到台词后.*37%/]]) {
    await page.fill('[data-exact]', String(prob));
    await page.press('[data-exact]', 'Enter');
    assert.match(await guidance.textContent(), hint);
    assert.match(await guidance.textContent(), /同轮生成正文和台词，不按场景评分/);
    assert.equal(await page.inputValue('[data-prob]'), String(prob));
    assert.equal((await lastPlans(page))[0].settings.speak_probability, prob);
  }
  const calls = await page.evaluate(() => window.calls.length);
  await page.fill('[data-exact]', '125');
  await page.press('[data-exact]', 'Enter');
  assert.equal(await page.inputValue('[data-exact]'), '37');
  assert.equal(await page.evaluate(() => window.calls.length), calls);
  await page.press('[data-prob]', 'ArrowRight');
  assert.equal(await page.inputValue('[data-exact]'), '38');
  assert.equal((await lastPlans(page))[0].settings.speak_probability, 38);
  await page.press('[data-prob]', 'ArrowLeft');
  await page.click('[data-a=smart][data-n="1"]');
  assert.match(await guidance.textContent(), /长回答/);
  const [{ settings }] = await lastPlans(page);
  assert.ok(settings.enable_smart_judge);
  assert.equal(settings.threshold, 1);
  assert.equal(settings.speak_probability, 37);
});

test('a draft never substitutes another rule for a missing default and offers an immediate choice', async t => {
  const page = await openPlans(t, true, data => {
    data.routing.voice_rules = [{ ...defaultRule, id: 'custom', name: '其他规则' }];
  });
  await page.click('#empty [data-a=new]');
  await page.check('#choices [value=A]');
  await page.click(accept);
  await page.click('[data-a=voices]');
  await page.click('#dialog [data-voice="0"]');
  assert.equal((await lastPlans(page))[0].rule_id, '');
  assert.ok(await page.isDisabled('[data-a=enabled]'));
  assert.ok(await page.isVisible('.plan-advanced [data-a=rules]'));
  await page.click(advanced);
  await page.click('.plan-hint [data-a=rules]');
  assert.equal(await page.getAttribute('#dialog [data-rule]', 'aria-pressed'), 'false');
  await page.click('#dialog [data-rule]');
  assert.equal((await lastPlans(page))[0].rule_id, 'custom');
  assert.ok(await page.isEnabled('[data-a=enabled]'));
  assert.equal(await page.locator('.plan-hint [data-a=rules]').count(), 0);
  assert.ok(await page.isHidden('.plan-advanced [data-a=rules]'));
});

test('an incomplete published plan can directly create its first rule', async t => {
  const page = await openPlans(t, false, data => {
    data.routing.voice_rules = [];
    data.routing.voice_plans[0].rule_id = '';
  });
  assert.match(await page.textContent('.plan-hint'), /只发文字.*缺少语音规则.*新建规则/);
  await page.click('.plan-hint [data-a=rules]');
  await page.fill('#rule-name', '首条规则');
  await page.click(accept);
  const [{ rule_id, status }] = await lastPlans(page);
  assert.equal(status, 'enabled');
  assert.ok(rule_id);
  assert.deepEqual(await page.evaluate(() => calls.at(-1).voice_rules[0]), {
    ...ruleTemplate, name: '首条规则', id: rule_id,
  });
  assert.equal(await page.locator('.plan-hint').count(), 0);
  assert.match(await page.textContent('.plan-advanced [data-a=rules]'), /首条规则/);
});

test('a new plan stays a draft through target and voice selection until enabled and saved', async t => {
  const page = await openPlans(t, true);
  await page.click('#empty [data-a=new]');
  await page.click(accept);
  assert.equal(await page.isDisabled('[data-a=enabled]'), true);
  assert.match(await page.textContent('.caption'), /草稿.*目标、声音/);
  await page.click('[data-a=targets][data-tab="0"]');
  await page.check('#choices [value=A]');
  await page.click(accept);
  assert.equal(await page.isDisabled('[data-a=enabled]'), true);
  await page.click('[data-a=voices]');
  await page.click('#dialog [data-voice="0"]');
  const [draft] = await lastPlans(page);
  assert.equal(draft.preset_id, 'one');
  assert.equal(await page.inputValue('select[data-key=out]'), 'text_then_voice');
  assert.equal(draft.settings.output_mode, 'text_then_voice');
  assert.equal(draft.status, 'draft');
  assert.ok(await page.evaluate(() => calls.every(c => c.voice_plans[0].status === 'draft')));
  assert.match(await page.textContent('.caption'), /草稿/);
  assert.doesNotMatch(await page.textContent('#plans'), /演绎/);
  await page.click('[data-a=hint][data-key=output]');
  const help = await page.textContent('dialog[open]');
  assert.ok(help.includes('文字和语音互不等待，谁先准备好就先发谁。'));
  assert.ok(help.includes('只发语音，失败时自动回退到文字。'));
  await page.click('[data-a=closeHint]');
  await page.evaluate(() => { window.delay = true; });
  await page.click('[data-a=enabled]');
  assert.match(await page.textContent('#planCheck'), /尚未确认/);
  await page.evaluate(() => resume());
  await page.waitForSelector('#planCheck', { state: 'hidden' });
  const [launched] = await lastPlans(page);
  assert.deepEqual(launched, { ...draft, status: 'enabled' });
  assert.equal(await page.getAttribute('[data-a=enabled]', 'aria-checked'), 'true');
  assert.equal(await page.locator('.draft-label').count(), 0);
});

test('creating from a voice and duplicating an active plan both require explicit activation', async t => {
  const page = await openPlans(t, true);
  await page.click('[data-page=studio]');
  await page.click('[data-op=use]');
  await page.click(accept);
  await page.click('#tab1');
  await page.check('#choices [value=""]');
  await page.click(accept);
  const [draft] = await lastPlans(page);
  assert.equal(draft.status, 'draft');
  assert.equal(draft.all_sessions, true);
  assert.equal(draft.preset_id, 'one');
  assert.equal(draft.settings.output_mode, 'text_then_voice');
  await page.selectOption('[data-key=out]', 'text_async_voice');
  await page.click('[data-a=enabled]');
  await page.click('[data-a=copy]');
  await page.press('article input[aria-label="方案名称"]', 'Enter');
  const [original, copy] = await lastPlans(page);
  assert.equal(original.plan_id, draft.plan_id);
  assert.ok(original.status === 'enabled');
  assert.ok(copy.plan_id && copy.plan_id !== original.plan_id);
  assert.ok(copy.status === 'draft' && copy.all_sessions);
  assert.equal(original.settings.output_mode, 'text_async_voice');
  assert.equal(copy.settings.output_mode, 'text_async_voice');
  assert.equal(copy.preset_id, original.preset_id);
  assert.equal(await page.isHidden('#planCheck'), true);
});

test('inline removal is staged even when a prior save completes during confirmation', async t => {
  const page = await openPlans(t);
  await page.evaluate(() => { window.delay = true; });
  await page.click(advanced);
  await page.click('[data-a=mode][data-n="0"]');
  await page.click('[data-a=remove][data-group=users]');
  assert.match(await page.textContent('#dialog'), /修改前.*同事.*42.*qq.*修改后.*全部发言人/s);
  await page.evaluate(() => { window.delay = false; resume(); });
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  assert.equal(await page.evaluate(() => calls.length), 1);
  await page.click(cancel);
  await page.click('[data-a=mode][data-n="1"]');
  assert.ok(await page.evaluate(() => calls.every(c => c.voice_plans[0].users[0] === '@qq/42')));
  await page.click('[data-a=remove][data-group=users]');
  await page.click(accept);
  const [changed] = await lastPlans(page);
  assert.deepEqual(changed.users, []);
  assert.equal(changed.plan_id, 'original');
  assert.ok(changed.status === 'enabled');
});

test('the target editor confirms expanded scopes and discards cancelled manual entries', async t => {
  const page = await openPlans(t);
  const sessions = '[data-a=targets][data-tab="1"]';
  await page.click(sessions);
  await page.fill('#manual input', 'qq:GroupMessage:9');
  await page.click('#manual button');
  await page.click(accept);
  assert.match(await page.textContent('#dialog'), /确认扩大.*朋友群.*qq:GroupMessage:9/s);
  await page.keyboard.press('Escape');
  await page.click(sessions);
  assert.equal(await page.locator('#choices [value="qq:GroupMessage:9"]').count(), 0);
  await page.check('#choices [value=""]');
  await page.click(accept);
  assert.match(await page.textContent('#dialog'), /修改前.*朋友群.*修改后.*全部会话/s);
  assert.equal(await page.evaluate(() => calls.length), 0);
  await page.click(accept);
  assert.equal((await lastPlans(page))[0].all_sessions, true);
  await page.click(sessions);
  await page.check('#choices [value="qq:GroupMessage:2"]');
  await page.click(accept);
  assert.equal(await page.isHidden('#dialog'), true);
  assert.deepEqual((await lastPlans(page))[0].sessions, ['qq:GroupMessage:2']);
});

test('clearing the last active target warns about fallback, clearing a draft stays local to the draft', async t => {
  const page = await openPlans(t, true);
  await page.click('[data-page=studio]');
  await page.click('[data-op=use]');
  await page.click(accept);
  await page.check('#choices [value=A]');
  await page.click(accept);
  const remove = '[data-a=remove][data-group=personas]';
  await page.click(remove);
  assert.equal(await page.isHidden('#dialog'), true);
  assert.deepEqual((await lastPlans(page))[0].personas, []);
  await page.click('[data-a=targets][data-tab="0"]');
  await page.check('#choices [value=B]');
  await page.click(accept);
  await page.click('[data-a=enabled]');
  const before = await page.evaluate(() => calls.length);
  await page.click(remove);
  assert.match(await page.textContent('#dialog'), /将不再匹配，排在后面的其他方案可能接替/);
  await page.click(cancel);
  assert.equal(await page.evaluate(() => calls.length), before);
  assert.match(await page.textContent('.target-groups'), /B/);
  await page.click(remove);
  await page.click(accept);
  const [cleared] = await lastPlans(page);
  assert.deepEqual(cleared.personas, []);
  assert.ok(cleared.status === 'enabled');
  await page.click('[data-a=targets][data-tab="0"]');
  await page.check('#choices [value=A]');
  await page.click(accept);
  assert.match(await page.textContent('#dialog'), /确认扩大.*未选择目标.*人格 A/s);
  await page.click(cancel);
  assert.deepEqual((await lastPlans(page))[0].personas, []);
});
