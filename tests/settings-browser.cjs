// Optional offline UI regression. Run with Playwright and Chromium available:
// CHROMIUM_PATH=/usr/bin/chromium node --test tests/settings-browser.cjs
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { basename, join } = require('node:path');
const test = require('node:test');
const { chromium } = require('playwright');

const root = join(__dirname, '../views/settings');
const data = {
  version: 'test', revision: { body: 'plans', access: 'on' },
  config: {
    enable: true,
    custom_tts_models: [{ id: 'direct', name: '服务', protocol: 'openai',
      base_url: 'https://one.invalid', model: 'tts-1', has_api_key: true }],
  },
  routing: {
    voice_plans: [], voice_rules: [], rule_template: {},
    voice_presets: [{ id: 'one', name: '声音', active_custom_tts_id: 'direct', voice_id: 'a' }],
  },
  audio_profiles: { openai: { formats: ['mp3'], rates: [0], speed: true } },
  preview_samples: { 日语: 'テスト' }, tts_providers: [], personas: [], sessions: [],
};

test('service dialogs isolate pending credentials and restore the studio before leaving', async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', err => {
    errors.push(err.message);
    t.diagnostic(err.stack);
  });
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
      apiPost: async (endpoint, payload) => {
        calls.push({ endpoint, payload: structuredClone(payload) });
        if (calls.length === 1) await new Promise(resolve => { window.acknowledge = resolve; });
        return { saved: true, revision: config.revision, access: { enable: true } };
      },
    };
  }, data);
  await page.goto('https://ui.invalid/index.html');
  await page.click('[data-page=studio]');
  await page.click('[data-a=modify]');
  await page.fill('#key', 'pending');
  await page.click('#dialog [data-a=ok]');
  await page.click('[data-a=modify]');
  assert.equal(await page.inputValue('#key'), '');
  await page.fill('#key', 'newer');
  await page.evaluate(() => acknowledge());
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  assert.equal(await page.inputValue('#key'), 'newer');
  await page.fill('#url', 'https://other.invalid');
  assert.equal(await page.inputValue('#key'), '');
  await page.click('#ping');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.endpoint)), ['config/save']);
  await page.click('#dialog .dialog-title [data-a=cancel]');

  await page.fill('#speed', '1.5');
  await page.click('[data-a=modify]');
  await page.click('#urlField [data-jump-about]');
  await page.click('#leaveVoice [value=cancel]');
  assert.equal(await page.inputValue('#speed'), '1.5');
  // Opening through the connection picker adds an extra dialog to unwind.
  await page.click('#model');
  await page.click('[data-a=editConn]');
  await page.click('#urlField [data-jump-about]');
  await page.click('#leaveVoice [value=save]');
  await page.waitForURL(url => url.hash === '#/about');
  assert.equal(await page.evaluate(() => calls.at(-1).payload.voice_presets[0].speed), 1.5);
  assert.deepEqual(errors, []);
});
