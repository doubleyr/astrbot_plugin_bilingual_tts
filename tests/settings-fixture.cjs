const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { basename, join } = require('node:path');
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
  preview_samples: { 中文: '你好', 日语: 'テスト' }, tts_providers: [], personas: [], sessions: [],
};

async function openSettings(t, init, hosted = false, prepare) {
  const { fresh } = await import('../views/settings/models.js');
  const fixture = structuredClone(data);
  fixture.routing.voice_rules = [{ id: 'rule', name: '默认规则' }];
  fixture.routing.voice_plans = [{
    name: '方案', plan_id: 'plan', enabled: true, draft: false, preset_id: 'one', rule_id: 'rule', settings: fresh(),
    personas: [], users: [], sessions: [], all_sessions: true,
  }];
  if (hosted) {
    fixture.audio_profiles.dashscope = {
      formats: ['mp3', 'wav', 'opus'], rates: [22050, 24000], speed: true, volume: true,
    };
    fixture.tts_providers = [{ id: 'host', label: '百炼', protocol: 'dashscope', model: 'cosyvoice-v3-flash' }];
    fixture.routing.voice_presets = [{
      id: 'one', name: '声音', tts_provider_id: 'host', voice_id: 'a',
      format: 'opus', sample_rate: 24000, speed: 1.6, volume: 7,
    }];
  }
  prepare?.(fixture);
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

module.exports = { openSettings };
