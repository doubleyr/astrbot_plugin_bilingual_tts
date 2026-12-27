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

async function openSettings(t, init, hosted = false) {
  const { fresh } = await import('../views/settings/models.js');
  const fixture = structuredClone(data);
  fixture.routing.voice_rules = [{ id: 'rule', name: '默认规则' }];
  fixture.routing.voice_plans = [{
    name: '方案', enabled: true, preset_id: 'one', rule_id: 'rule', settings: fresh(),
    personas: [], users: [], sessions: [], all_sessions: true,
  }];
  if (hosted) {
    fixture.expression_catalog = {
      emotions: { calm: '平静' }, styles: {},
      defaults: { emotion: 'calm', speed: 1, intensity: 0.5, style: '' },
    };
    fixture.audio_profiles.dashscope = {
      formats: ['mp3', 'wav', 'opus'], rates: [22050, 24000], speed: true, volume: true,
    };
    fixture.tts_providers = [{ id: 'host', label: '百炼', protocol: 'dashscope', model: 'cosyvoice-v3-flash' }];
    fixture.routing.voice_presets = [{
      id: 'one', name: '声音', tts_provider_id: 'host', voice_id: 'a',
      format: 'opus', sample_rate: 24000, speed: 1.6, volume: 7,
    }];
  }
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
  await page.addInitScript(init, fixture);
  await page.goto('https://ui.invalid/index.html');
  await page.waitForSelector('main');
  t.after(() => assert.deepEqual(errors, []));
  return page;
}

test('service dialogs isolate pending credentials and restore the studio before leaving', async t => {
  const page = await openSettings(t, config => {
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
  });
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
  await page.click('#deleteVoice');
  await page.click('#dialog .action [data-a=cancel]');
  assert.equal(await page.inputValue('#speed'), '1.5');
  assert.equal(await page.textContent('#voiceState'), '未保存');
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

  await page.click('[data-page=plans]');
  await page.click('[data-a=voices]');
  await page.click('#dialog [data-a=modify]');
  await page.fill('#speed', '1.7');
  await page.click('#dialog [data-a=modify]');
  await page.click('#urlField [data-jump-about]');
  await page.click('#leaveVoice [value=cancel]');
  assert.equal(await page.inputValue('#speed'), '1.7');
  await page.click('#dialog [data-a=modify]');
  await page.click('#urlField [data-jump-about]');
  await page.click('#leaveVoice [value=save]');
  await page.waitForURL(url => url.hash === '#/about');
  assert.equal(await page.evaluate(() => calls.at(-1).payload.voice_presets[0].speed), 1.7);
});

test('confirmed shutdown stays visible after an unrelated save fails', async t => {
  const page = await openSettings(t, config => {
    window.requests = [];
    window.AstrBotPluginView = {
      ready: async () => {},
      apiGet: async () => structuredClone(config),
      apiPost: async (_, body) => {
        if (body.cancel_save_id) return { cancelled: body.cancel_save_id };
        requests.push(body.disable_only ? 'off' : 'edit');
        if (requests.length === 1) await new Promise(resolve => { window.resumeSave = resolve; });
        if (!body.disable_only) throw Error('声音校验失败');
        config.config.enable = false;
        config.revision.access = 'off';
        return { saved: true, revision: config.revision, access: { enable: false } };
      },
    };
  });
  await page.click('[data-a=enabled]');
  await page.waitForFunction(() => !!window.resumeSave);
  await page.click('#top [data-a=master]');
  await page.evaluate(() => resumeSave());
  await page.waitForFunction(() => requests.length === 3 && !document.querySelector('#failure').hidden);
  assert.deepEqual(await page.evaluate(() => requests), ['edit', 'off', 'edit']);
  assert.equal(await page.textContent('#masterOff span'), '全局语音已关闭');
  assert.match(await page.textContent('#failure span'), /声音校验失败/);
});

test('a hosted model change affects previews without overwriting the original settings', async t => {
  const page = await openSettings(t, config => {
    window.preview = [];
    window.host = config.tts_providers[0];
    window.AstrBotPluginView = {
      ready: async () => {},
      apiGet: async () => structuredClone(config),
      apiPost: async (path, body) => {
        if (path === 'config/save') {
          window.saved = body.voice_presets[0];
          return { saved: true, access: { enable: true }, revision: config.revision,
            tts_providers: structuredClone(config.tts_providers), hosted_audio: [saved] };
        }
        if (path === 'tts/preview') preview.push(body.voice_options);
        throw Error('仅检查试听请求');
      },
    };
  }, true);
  await page.evaluate(() => { host.model = 'qwen3-tts-flash'; });
  await page.click('[data-a=rename]');
  await page.fill('#title', '新名称');
  await page.click('#dialog [data-a=ok]');
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  await page.click('[data-page=studio]');
  await page.fill('#exText', '测试');
  await page.click('#exPlay');
  await page.waitForFunction(() => preview.length === 1);
  await page.evaluate(() => { host.model = 'cosyvoice-v3-flash'; });
  await page.click('#exPlay');
  await page.waitForFunction(() => preview.length === 2);
  const values = await page.evaluate(() => [saved, ...preview].map(v =>
    [v.model_id || '', v.format, v.sample_rate, v.speed ?? 1, v.volume ?? 0]));
  assert.deepEqual(values, [
    ['', 'opus', 24000, 1.6, 7],
    ['qwen3-tts-flash', 'wav', 0, 1, 0],
    ['cosyvoice-v3-flash', 'opus', 24000, 1.6, 7],
  ]);
});
