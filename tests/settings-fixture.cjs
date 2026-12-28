const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { basename, join } = require('node:path');
const { chromium } = require('playwright');

const root = join(__dirname, '../views/settings');
const [defaultRule] = require('../_conf_schema.json').voice_rules.default;
const { id, name, ...ruleTemplate } = defaultRule;
const audioOverrides = [{
  protocol: 'dashscope', pattern: '^qwen(?!-audio)',
  values: { formats: ['wav'], rates: [0], format_rates: {}, fixed: [], speed: false, volume: false,
    pitch: false, cloning: 'none', qwen_multimodal: true },
}];
const data = {
  version: 'test', revision: { body: 'plans', access: 'on' },
  config: {
    config_version: 4, enable: true, tts_concurrency: 4, provider_models: [],
    custom_tts_models: [{ id: 'direct', name: '服务', protocol: 'openai',
      base_url: 'https://one.invalid', model: 'tts-1', has_api_key: true }],
  },
  routing: {
    voice_plans: [], voice_rules: [{ ...defaultRule, id: 'rule' }], rule_template: ruleTemplate,
    voice_presets: [{ id: 'one', name: '声音', active_custom_tts_id: 'direct', voice_id: 'a' }],
  },
  audio_overrides: audioOverrides,
  audio_profiles: { openai: { formats: ['mp3'], rates: [0], speed: true } },
  preview_samples: { 中文: '你好', 日语: 'テスト' }, tts_providers: [], personas: [], sessions: [],
};

async function openSettings(t, init, hosted = false, prepare) {
  const { fresh } = await import('../views/settings/models.js');
  const fixture = structuredClone(data);
  fixture.routing.voice_plans = [{
    name: '方案', plan_id: 'plan', status: 'enabled', preset_id: 'one', rule_id: 'rule', settings: fresh(),
    personas: [], users: [], sessions: [], all_sessions: true,
  }];
  if (hosted) {
    fixture.audio_profiles.dashscope = {
      formats: ['mp3', 'wav', 'opus'], rates: [22050, 24000], speed: true, volume: true,
      volume_max: 6, volume_scale: 50,
    };
    fixture.tts_providers = [{ id: 'host', label: '百炼', protocol: 'dashscope', model: 'cosyvoice-v3-flash' }];
    fixture.routing.voice_presets = [{
      id: 'one', name: '声音', tts_provider_id: 'host', voice_id: 'a',
      format: 'opus', sample_rate: 24000, speed: 1.6, volume: 7,
    }];
  }
  prepare?.(fixture);
  return openPanel(t, fixture, init);
}

async function openPanel(t, fixture, init, mobile = false) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({
    reducedMotion: 'reduce', ...(mobile ? { viewport: { width: 390, height: 844 }, hasTouch: true } : {}),
  });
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
  await page.waitForSelector(fixture.config.config_version === 4 ? 'main' : '#loading button');
  t.after(() => assert.deepEqual(errors, []));
  return page;
}

module.exports = { openPanel, openSettings, defaultRule, ruleTemplate, audioOverrides };
