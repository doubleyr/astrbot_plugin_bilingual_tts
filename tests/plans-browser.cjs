// Offline with Playwright: CHROMIUM_PATH=/usr/bin/chromium node --test tests/plans-browser.cjs
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { basename, join } = require('node:path');
const test = require('node:test');
const { chromium } = require('playwright');
const root = join(__dirname, '../views/settings');

async function openPlans(t, empty = false) {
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
