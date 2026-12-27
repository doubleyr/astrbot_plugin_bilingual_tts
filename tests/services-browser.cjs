// Real settings modules served in memory. No provider or message platform is contacted.
const assert = require('node:assert/strict');
const test = require('node:test');
const { openSettings } = require('./settings-fixture.cjs');

const ok = '#dialog .action [data-a=ok]';
const cancel = '#dialog .action [data-a=cancel]';
const direct = '[data-service="m:direct"]';
const host = '[data-service="p:host"]';

function serviceFixture(config) {
  config.audio_profiles.edge_tts = { formats: ['mp3'], rates: [0], speed: true };
  config.audio_profiles.gpt_sovits = { formats: ['wav'], rates: [0] };
  config.audio_profiles.fish_audio = { formats: ['wav'], rates: [0] };
  config.audio_profiles.dashscope = { formats: ['mp3', 'wav', 'opus'], rates: [22050, 24000],
    speed: true, volume: true, pitch: true };
  window.calls = [];
  window.AstrBotPluginView = {
    ready: async () => {},
    apiGet: async () => structuredClone(config),
    apiPost: async (path, payload) => {
      if (path === 'library' && payload.action === 'list') return { items: [] };
      calls.push({ path, payload: structuredClone(payload) });
      if (path === 'tts/catalog') {
        if (window.hold) await new Promise(resolve => { window.release = resolve; });
        if (payload.tts_provider_id) return { ok: false, scope: 'preview_required',
          detail: '没有可用目录，未验证合成。请主动试听。', models: [] };
        return { ok: true, scope: 'models', models: ['new-tts'], detail: '已读取模型目录。尚未验证语音合成。' };
      }
      if (path !== 'config/save') throw Error('unexpected request ' + path);
      return { saved: true, revision: config.revision, access: { enable: true } };
    },
  };
}

async function openManager(t, hosted = false, width = 1160) {
  const page = await openSettings(t, serviceFixture, hosted);
  await page.setViewportSize({ width, height: 824 });
  await page.click('[data-page=studio]');
  await page.click('#myServices');
  await page.waitForSelector('#serviceDesk');
  return page;
}
async function lastSave(page) {
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  return page.evaluate(() => calls.filter(call => call.path === 'config/save').at(-1).payload);
}
test('shared services can be tested, edited and removed without touching the tuner', async t => {
  const page = await openManager(t);
  assert.equal(await page.locator('#previewSlot, #scriptPlay').count(), 0);
  await page.click(direct + ' summary');
  assert.match(await page.innerText(direct), /声音.*\n.*方案/s);
  await page.click(direct + ' [data-probe]');
  await page.waitForSelector(direct + ' [role=status]:has-text("尚未验证")');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.path)), ['tts/catalog']);
  await page.click(direct + ' [data-edit]');
  await page.fill('#key', 'updated');
  await page.click(ok);
  const saved = await lastSave(page);
  assert.equal(saved.custom_tts_models[0].api_key, 'updated');
  assert.equal(saved.voice_plans[0].preset_id, 'one');
  assert.equal(saved.voice_presets[0].active_custom_tts_id, 'direct');
  assert.doesNotMatch(await page.content(), /value="updated"/);
  await page.click(direct + ' [data-remove]');
  assert.match(await page.innerText('#dialog'), /关联的 1 个方案/);
  await page.click(cancel);
  assert.equal(await page.evaluate(() => calls.length), 2);
  await page.click(direct + ' [data-remove]');
  await page.click(ok);
  const after = await lastSave(page);
  assert.equal(after.custom_tts_models.length, 0);
  assert.equal(after.voice_presets[0].active_custom_tts_id, '');
  assert.equal(after.voice_presets[0].voice_id, '');
  assert.equal(after.voice_plans[0].preset_id, 'one');
  await page.click('#myVoices');
  assert.equal(await page.isDisabled('#toneSelect'), true);
  await page.click('[data-page=plans]');
  await page.waitForSelector('#plans');
  await page.click('[data-page=studio]');
  await page.waitForSelector('#myServices');
});

test('hosted model overrides are explicit, reversible, and restricted to model fields', async t => {
  const page = await openManager(t, true, 320);
  assert.equal(await page.locator(host + ' [data-remove]').count(), 0);
  await page.click(host + ' [data-probe]');
  assert.match(await page.innerText(host), /未验证合成/);
  assert.deepEqual(await page.evaluate(() => calls[0].payload), { tts_provider_id: 'host', model_id: 'cosyvoice-v3-flash' });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.click(host + ' [data-edit]');
  assert.equal(await page.locator('#key,#url,#proxy').count(), 0);
  assert.ok(await page.isChecked('#followHost'));
  await page.click(ok);
  assert.equal(await page.evaluate(() => calls.length), 1);
  await page.click(host + ' [data-edit]');
  await page.uncheck('#followHost');
  await page.selectOption('#catalog', 'qwen3-tts-flash');
  await page.click(ok);
  const saved = await lastSave(page);
  assert.deepEqual(saved.provider_models, [{ id: 'host', model: 'qwen3-tts-flash' }]);
  assert.equal(saved.voice_presets[0].format, 'opus');
  assert.ok(!('model_id' in saved.voice_presets[0]));
  assert.ok(!('model' in saved.voice_presets[0]));
  await page.click('#myVoices');
  assert.equal(await page.isVisible('#speed'), false);
  assert.equal(await page.isVisible('#audioFormat'), false);
  await page.click('#myServices');
  await page.click(host + ' [data-edit]');
  await page.check('#followHost');
  await page.click(ok);
  assert.deepEqual((await lastSave(page)).provider_models, []);
  await page.click('#myVoices');
  assert.equal(await page.inputValue('#speed'), '1.6');
  await page.click('.voice-advanced summary');
  assert.equal(await page.inputValue('#audioFormat'), 'opus');
});

test('a direct model change keeps tuning through an unrelated voice edit and restores it on return', async t => {
  const page = await openSettings(t, serviceFixture, false, config => {
    Object.assign(config.config.custom_tts_models[0], { protocol: 'dashscope', model: 'cosyvoice-v3-flash' });
    Object.assign(config.routing.voice_presets[0], {
      format: 'opus', sample_rate: 24000, speed: 1.6, volume: 7, pitch: 3,
    });
  });
  await page.click('[data-page=studio]');
  const changeModel = async model => {
    await page.click('#myServices');
    await page.click(direct + ' [data-edit]');
    await page.selectOption('#catalog', model);
    await page.click(ok);
    const save = await lastSave(page);
    assert.equal(save.custom_tts_models[0].model, model);
    assert.equal(save.voice_presets[0].format, 'opus');
    await page.click('#myVoices');
  };
  await changeModel('qwen3-tts-flash');
  assert.equal(await page.locator('#speed, #volume, #pitch').count(), 0);
  await page.click('.voice-advanced summary');
  assert.equal(await page.inputValue('#audioFormat'), 'wav');
  await page.click('#toneSelect');
  await page.fill('#libraryValue', 'second-tone');
  await page.click('#toneApply');
  await page.click('#saveVoice');
  const { voice_id, format, sample_rate, speed, volume, pitch } = (await lastSave(page)).voice_presets[0];
  assert.deepEqual([voice_id, format, sample_rate, speed, volume, pitch], ['second-tone', 'opus', 24000, 1.6, 7, 3]);
  await changeModel('cosyvoice-v3-flash');
  for (const [key, value] of Object.entries({ speed, volume, pitch }))
    assert.equal(await page.inputValue('#' + key), String(value));
  await page.click('.voice-advanced summary');
  assert.equal(await page.inputValue('#audioFormat'), 'opus');
  assert.match(await page.innerText('#toneSelect'), /second-tone/);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.path)), Array(3).fill('config/save'));
});

test('new service fields follow the provider and stale directory results cannot cross targets', async t => {
  const page = await openManager(t, false, 375);
  await page.click('#newService');
  for (const selector of ['#protocol', '#url', '#proxy', '#key', '#catalog'])
    assert.equal(await page.isVisible(selector), false, selector);
  await page.selectOption('#preset', 'dashscope');
  assert.ok(await page.isVisible('#key'));
  assert.ok(await page.isVisible('#catalog'));
  assert.equal(await page.isVisible('#url'), false);
  await page.fill('#key', 'first-key');
  await page.evaluate(() => { window.hold = true; });
  await page.click('#ping');
  await page.waitForFunction(() => window.release);
  await page.selectOption('#preset', 'relay');
  assert.ok(await page.isVisible('#url'));
  assert.ok(await page.isVisible('#protocol'));
  assert.equal(await page.inputValue('#key'), '');
  await page.evaluate(() => window.release());
  await page.selectOption('#protocol', 'openai');
  assert.equal(await page.inputValue('#url'), 'https://');
  assert.doesNotMatch(await page.innerText('#probeStatus'), /已读取/);
  assert.equal(await page.locator('#catalog option[value="new-tts"]').count(), 0);
  await page.selectOption('#preset', 'gpt_sovits');
  assert.ok(await page.isVisible('#url'));
  await page.selectOption('#preset', 'edge_tts');
  await page.click(ok);
  const body = await lastSave(page);
  assert.equal(body.custom_tts_models.length, 2);
  assert.equal(body.custom_tts_models[1].api_key, '');
  assert.equal(body.custom_tts_models[1].protocol, 'edge_tts');
  assert.equal(body.voice_presets.length, 1);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.path)), ['tts/catalog', 'config/save']);
});

test('switching tabs guards a draft and choosing a tone never saves it prematurely', async t => {
  const page = await openSettings(t, serviceFixture);
  await page.click('[data-page=studio]');
  await page.click('#toneSelect');
  await page.fill('#libraryValue', 'manual-voice');
  await page.click('#toneApply');
  assert.equal(await page.evaluate(() => calls.length), 0);
  await page.click('#myServices');
  await page.keyboard.press('Escape');
  assert.match(await page.innerText('#toneSelect'), /manual-voice/);
  await page.click('#myServices');
  await page.click('#leaveVoice [value=save]');
  await page.waitForSelector('#serviceDesk');
  assert.equal((await lastSave(page)).voice_presets[0].voice_id, 'manual-voice');
  await page.click('#myVoices');
  await page.fill('#speed', '1.5');
  await page.click('#myServices');
  await page.click('#leaveVoice [value=discard]');
  await page.click('#myVoices');
  assert.notEqual(await page.inputValue('#speed'), '1.5');
  assert.equal(await page.evaluate(() => calls.length), 1);
});
