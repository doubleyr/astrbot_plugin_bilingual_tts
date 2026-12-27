// Offline with Playwright: CHROMIUM_PATH=/usr/bin/chromium node --test tests/plans-browser.cjs
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { basename, join } = require('node:path');
const test = require('node:test');
const { chromium } = require('playwright');
const root = join(__dirname, '../views/settings');

async function openPlans(t, empty = false, customize = () => {}) {
  const { fresh } = await import('../views/settings/models.js');
  const fixture = {
    version: 'test', revision: { body: 'plans', access: 'on' },
    config: { enable: true, custom_tts_models: [
      { id: 'direct', name: '服务', protocol: 'openai', model: 'tts-1', has_api_key: true },
    ] },
    routing: {
      voice_rules: [{ id: 'default', name: '默认规则' }], rule_template: {},
      voice_plans: empty ? [] : [{
        plan_id: 'original', name: '旧方案', enabled: true, preset_id: 'one', rule_id: 'default',
        personas: ['A'], sessions: ['qq:GroupMessage:1'], users: ['@qq/42'], settings: fresh(),
      }],
      voice_presets: [{ id: 'one', name: '声音', active_custom_tts_id: 'direct', voice_id: 'a' }],
    },
    audio_profiles: { openai: { formats: ['mp3'], rates: [0], speed: true } },
    preview_samples: { 日语: 'テスト' }, tts_providers: [], personas: ['A', 'B'],
    sessions: [{ umo: 'qq:GroupMessage:1', name: '朋友群' }, { umo: 'qq:GroupMessage:2', name: '工作群' }],
    users: [{ target: '@qq/42', user_id: '42', name: '同事', instance: 'qq' }],
  };
  customize(fixture);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.stack));
  t.after(() => assert.deepEqual(errors, []));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const path = join(root, basename(url.pathname));
    return url.origin === 'https://ui.invalid' && existsSync(path) ? route.fulfill({ path }) : route.abort();
  });
  await page.addInitScript(config => {
    window.calls = [];
    window.AstrBotPluginView = {
      ready: async () => {},
      apiGet: async () => structuredClone(config),
      apiPost: async (path, body) => {
        if (path !== 'config/save') throw Error(path);
        calls.push(structuredClone(body));
        if (window.delay) await new Promise(resolve => { window.resume = resolve; });
        config.routing.voice_plans = body.voice_plans;
        return { saved: true, revision: config.revision, access: { enable: true } };
      },
    };
  }, fixture);
  await page.goto('https://ui.invalid/index.html');
  await page.waitForSelector('main');
  return page;
}

const lastPlans = page => page.evaluate(() => calls.at(-1).voice_plans);
const accept = '#dialog .action [data-a=ok]';
const cancel = '#dialog .action [data-a=cancel]';
const advanced = 'article.open details.plan-advanced > summary';

test('advanced settings open only on request, stay open across edits and never alter a plan by themselves', async t => {
  const page = await openPlans(t);
  const extras = ['[data-a=rules]', '[data-a=mode]', '[data-key=limit]', '[data-key=cooldown]'];
  for (const control of ['[data-a=targets]', '[data-a=voices]', '[data-key=lang]', '[data-key=out]', '.speak-card'])
    assert.ok(await page.isVisible(control), control);
  assert.equal(await page.getAttribute('[data-a=audition]', 'title'), '试听与调音（仅当前方案）');
  for (const control of extras) assert.ok(await page.isHidden(control), control);
  await page.click(advanced);
  for (const control of extras) assert.ok(await page.isVisible(control), control);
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
  assert.equal(settings.advanced.group_cooldown, 17);
  assert.equal(settings.advanced.max_voice_length, 92);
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
    const clipped = await page.locator('article .body').evaluate(body => {
      const frame = body.getBoundingClientRect();
      return [...body.querySelectorAll('button, input, select, .lab, .effect, summary')].filter(control => {
        const box = control.getBoundingClientRect();
        return box.width && (box.left < frame.left - 1 || box.right > frame.right + 1);
      }).map(control => control.outerHTML);
    });
    assert.deepEqual(clipped, [], `${width}px`);
  }
  await page.click('[data-a=mode][data-n="0"]');
  assert.equal((await lastPlans(page))[0].settings.enable_advanced_tts, false);
});

test('smart tiers show scenarios, switching to an exact probability keeps both settings', async t => {
  const page = await openPlans(t);
  for (const [value, scenario] of [[0, /强烈情绪/], [25, /安慰/], [50, /闲聊/], [75, /简短问答/], [100, /长回答/]]) {
    await page.click(`[data-a=tendency][data-n="${value}"]`);
    const text = await page.textContent('.effect.smart-side');
    assert.match(text, scenario);
    assert.doesNotMatch(text, /评分|\d/);
    const [{ settings }] = await lastPlans(page);
    assert.equal(settings.speak_tendency, value);
    assert.equal(settings.speak_probability, 50);
  }
  await page.click('[data-a=smart][data-n="0"]');
  for (const [prob, hint] of [[0, /只发文字/], [100, /每轮都尝试/], [37, /37%/]]) {
    await page.fill('[data-exact]', String(prob));
    await page.press('[data-exact]', 'Enter');
    assert.match(await page.textContent('.effect.prob-side'), hint);
    assert.equal(await page.inputValue('[data-prob]'), String(prob));
    assert.equal((await lastPlans(page))[0].settings.speak_probability, prob);
  }
  await page.click('[data-a=smart][data-n="1"]');
  const [{ settings }] = await lastPlans(page);
  assert.ok(settings.enable_smart_judge);
  assert.equal(settings.speak_tendency, 100);
  assert.equal(settings.speak_probability, 37);
});

test('a draft never substitutes another rule for a missing default and offers an immediate choice', async t => {
  const page = await openPlans(t, true, data => {
    data.routing.voice_rules = [{ id: 'custom', name: '其他规则' }];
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
  const [{ rule_id, enabled }] = await lastPlans(page);
  assert.ok(enabled && rule_id);
  assert.equal(await page.evaluate(() => calls.at(-1).voice_rules[0].id), rule_id);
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
  assert.equal(draft.draft, true);
  assert.equal(draft.enabled, false);
  assert.ok(await page.evaluate(() => calls.every(c => c.voice_plans[0].draft && !c.voice_plans[0].enabled)));
  assert.match(await page.textContent('.caption'), /草稿/);
  assert.doesNotMatch(await page.textContent('#plans'), /演绎/);
  await page.click('[data-a=hint][data-key=output]');
  assert.match(await page.textContent('dialog[open]'), /完整.*保留文字/);
  await page.click('[data-a=closeHint]');
  await page.evaluate(() => { window.delay = true; });
  await page.click('[data-a=enabled]');
  assert.match(await page.textContent('#planCheck'), /尚未确认/);
  await page.evaluate(() => resume());
  await page.waitForSelector('#planCheck', { state: 'hidden' });
  const [launched] = await lastPlans(page);
  assert.deepEqual(launched, { ...draft, enabled: true, draft: false });
  assert.equal(await page.getAttribute('[data-a=enabled]', 'aria-checked'), 'true');
  assert.equal(await page.locator('.draft-label').count(), 0);
});

test('creating from a voice and duplicating an active plan both require explicit activation', async t => {
  const page = await openPlans(t, true);
  await page.click('[data-page=studio]');
  await page.click('#firstPlan [data-a=useVoice]');
  await page.click('#tab1');
  await page.check('#choices [value=""]');
  await page.click(accept);
  const [draft] = await lastPlans(page);
  assert.equal(draft.draft, true);
  assert.equal(draft.enabled, false);
  assert.equal(draft.all_sessions, true);
  assert.equal(draft.preset_id, 'one');
  await page.click('[data-a=enabled]');
  await page.click('[data-a=copy]');
  await page.press('article input[aria-label="方案名称"]', 'Enter');
  const [original, copy] = await lastPlans(page);
  assert.equal(original.plan_id, draft.plan_id);
  assert.ok(original.enabled && !original.draft);
  assert.ok(copy.plan_id && copy.plan_id !== original.plan_id);
  assert.ok(!copy.enabled && copy.draft && copy.all_sessions);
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
  assert.ok(changed.enabled && !changed.draft);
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
  await page.click('#firstPlan [data-a=useVoice]');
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
  assert.ok(cleared.enabled && !cleared.draft);
  await page.click('[data-a=targets][data-tab="0"]');
  await page.check('#choices [value=A]');
  await page.click(accept);
  assert.match(await page.textContent('#dialog'), /确认扩大.*未选择目标.*人格 A/s);
  await page.click(cancel);
  assert.deepEqual((await lastPlans(page))[0].personas, []);
});
