// Use the shipped modules and an in-memory bridge. No real provider or bot.
const assert = require('node:assert/strict');
const test = require('node:test');
const { openSettings } = require('./settings-fixture.cjs');

function fixture(config) {
  const header = atob('UklGRmQDAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YUADAAA=');
  const audio = btoa(header + '\0'.repeat(832));
  window.calls = [];
  window.AstrBotPluginView = {
    ready: async () => {},
    apiGet: async () => structuredClone(config),
    apiPost: async (endpoint, body) => {
      calls.push({ endpoint, body: structuredClone(body) });
      if (endpoint === 'config/save') {
        if (body.custom_tts_models[0]?.api_key === 'account-b-key')
          config.clone_targets.direct = 'account-b';
        return { saved: true, revision: config.revision, access: { enable: true }, clone_targets: config.clone_targets };
      }
      if (endpoint === 'tts/preview') {
        if (window.hold) await new Promise(resolve => { window.finishRequest = resolve; });
        return { audio_base64: audio, mime: 'audio/wav' };
      }
      if (endpoint !== 'library') throw Error(endpoint);
      if (body.action === 'discover') return { items: [{
        voice: 'remote', name: '在线样本', preview_url: 'https://sample.invalid/audio',
      }] };
      if (['read', 'preview_sample'].includes(body.action)) return { audio, mime: 'audio/wav' };
      if (body.action === 'preset') config.library.unshift({ ...body, id: 'manual' });
      if (['list', 'preset'].includes(body.action)) return { items: structuredClone(config.library) };
      throw Error(body.action);
    },
  };
}

async function library(t, mobile = false) {
  const page = await openSettings(t, fixture, false, config => {
    for (const [protocol, name, cloning] of [
      ['edge_tts', 'Edge TTS', 'none'], ['fish_audio', 'Fish', 'instant'], ['minimax', '云服务', 'cloud'],
    ]) {
      config.config.custom_tts_models.push({ id: protocol, name, protocol, model: 'model' });
      config.audio_profiles[protocol] = { formats: ['mp3'], rates: [0], speed: true, cloning };
    }
    config.clone_targets = { minimax: 'account-a' };
    config.library = [
      { id: 'a', source: 'm:direct', name: '第一项', voice: 'same' },
      { id: 'b', source: 'm:fish_audio', name: '第二项', voice: 'same' },
      { id: 'clip', mime: 'audio/wav', name: '录音', transcript: '原文', size: 876 },
      { id: 'link', source: 'm:minimax', name: '云端 ID', voice: 'cloud', recording_id: 'clip',
        clone_protocol: 'minimax', clone_model: 'model', clone_target: 'account-a' },
    ];
  });
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  await page.click('[data-page=studio]');
  await page.waitForSelector('.tone-pick');
  return page;
}

test('desktop selection never synthesizes, and history plays older takes without billing or changing the script', async t => {
  const page = await library(t);
  const [left, right] = await Promise.all(['.tone-picker', '#auditionStage'].map(s => page.locator(s).boundingBox()));
  assert.ok(left.x + left.width < right.x);
  assert.equal(await page.isVisible('#dockToggle'), false);
  await page.fill('#scriptText', '你好呀');
  await page.click('.tone-pick:has-text("第一项")');
  assert.deepEqual(await page.evaluate(() => calls), []);
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card');
  await page.click('.tone-pick:has-text("第二项")');
  assert.equal(await page.inputValue('#scriptText'), '你好呀');
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card:nth-child(2)');
  await page.click('[data-replay="1"]');
  assert.deepEqual(await page.evaluate(() => calls.map(({ endpoint, body }) =>
    [endpoint, body.text, body.custom_tts_model.id, body.voice_options.voice_id])), [
    ['tts/preview', '你好呀', 'direct', 'same'], ['tts/preview', '你好呀', 'fish_audio', 'same'],
  ]);
  await page.click('[data-reuse="1"]');
  assert.equal(await page.inputValue('#voiceId'), 'same');
  assert.match(await page.innerText('#model'), /服务/);
  await page.click('#dialog .action [data-a=cancel]');
  await page.click('#clearHistory');
  assert.equal(await page.locator('.take-card').count(), 0);
  assert.equal(await page.evaluate(() => calls.length), 2);
});

test('live filters survive dismissal, tab switches and reload without persisting search or script', async t => {
  const page = await library(t, true);
  await page.click('#filterTones');
  await page.click('[data-filter=source][value="m:edge_tts"]');
  await page.click('[data-filter=gender][value="女声"]');
  const count = await page.locator('.tone-row').count();
  assert.ok(count > 0);
  assert.ok((await page.locator('.tone-pick').allInnerTexts()).every(text => /Edge TTS.*女声/.test(text)));
  await page.keyboard.press('Escape');
  await page.click('#filterTones');
  await page.click('[data-filter=language][value="中文"]');
  await page.mouse.click(12, 12);
  assert.equal(await page.isVisible('#toneFilters'), false);
  assert.match(await page.innerText('#filterTones'), /3/);
  await page.click('[data-op=recordings]');
  assert.doesNotMatch(await page.innerText('#filterTones'), /\d/);
  await page.click('[data-op=tones]');
  await page.fill('#findTone', '晓晓');
  await page.click('#dockToggle');
  await page.fill('#scriptText', '不要持久化');
  await page.reload();
  await page.waitForSelector('.tone-row');
  assert.match(await page.innerText('#filterTones'), /3/);
  assert.equal(await page.inputValue('#findTone'), '');
  assert.equal(await page.inputValue('#scriptText'), '');
  assert.deepEqual(await page.evaluate(() => calls), []);
});

test('mobile selection, dock and detail sample are separate actions; stale replies cannot play', async t => {
  const page = await library(t, true);
  await page.click('.tone-pick:has-text("第二项")');
  assert.equal(await page.isVisible('#scriptText'), false);
  assert.equal(await page.isVisible('.listen-title canvas'), true);
  assert.ok((await page.locator('#scriptPlay').boundingBox()).y > 740);
  assert.equal(await page.evaluate(() => calls.length), 0);
  await page.evaluate(() => { window.hold = true; });
  await page.click('#scriptPlay');
  await page.waitForFunction(() => !!window.finishRequest);
  await page.click('.tone-pick:has-text("第一项")');
  await page.evaluate(() => finishRequest());
  await page.click('#dockToggle');
  assert.equal(await page.locator('.take-card').count(), 0);
  assert.equal(await page.isVisible('.preview-wave canvas'), true);
  await page.click('#dockToggle');
  await page.click('[data-op=recordings]');
  assert.equal(await page.locator('.tone-row').count(), 1);
  await page.click('.tone-more');
  await page.click('#dialog [data-op=sample]');
  await page.waitForSelector('#dialog audio');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action || c.endpoint)), ['tts/preview', 'read']);
  await page.selectOption('#dialog [data-service]', 'm:edge_tts');
  assert.match(await page.innerText('#dialog option:checked'), /不支持克隆/);
  await page.selectOption('#dialog [data-service]', 'm:minimax');
  await page.click('#dialog [data-op=edit]');
  assert.equal(await page.inputValue('#voiceRecording'), 'clip');
  assert.match(await page.innerText('#sourceStatus'), /已关联.*cloud/);
  await page.click('#saveVoice');
  await page.waitForFunction(() => calls.length === 3);
  const saved = await page.evaluate(() => calls.at(-1).body.voice_presets.at(-1));
  assert.equal(saved.voice_id, 'cloud');
  assert.equal(saved.sample_id, undefined);
});

test('blank creation, cancellation, clone reuse and assigning one plan keep independent settings', async t => {
  const page = await library(t);
  await page.click('#myVoices');
  await page.click('[data-op=create]');
  await page.fill('#voiceId', 'not-saved');
  await page.click('#dialog .action [data-a=cancel]');
  assert.deepEqual(await page.evaluate(() => calls), []);
  await page.click('[data-op=create]');
  assert.equal(await page.inputValue('#voiceId'), '');
  await page.fill('#voice-name', '旁白');
  await page.click('#model');
  await page.click('[data-conn="m:fish_audio"]');
  await page.click('[data-kind=clip]');
  await page.selectOption('#voiceRecording', 'clip');
  await page.fill('#speed', '0.8');
  await page.click('#saveVoice');
  await page.waitForSelector('#toneDetail h3:has-text("旁白")');
  await page.click('#toneDetail [data-op=copy]');
  await page.fill('#speed', '1.2');
  await page.click('#saveVoice');
  await page.waitForSelector('#toneDetail h3:has-text("副本")');
  await page.click('#toneDetail [data-op=use]');
  await page.click('#dialog [data-bind="0"]');
  await page.waitForFunction(() => calls.length === 3);
  const [first, second, assigned] = await page.evaluate(() => calls.map(c => c.body));
  assert.equal(first.voice_plans[0].preset_id, 'one');
  assert.equal(second.voice_plans[0].preset_id, 'one');
  const [, original, copy] = assigned.voice_presets;
  assert.deepEqual([original, copy].map(v => [v.sample_id, v.sample_text, v.speed]), [
    ['clip', '原文', .8], ['clip', '原文', 1.2],
  ]);
  assert.notEqual(copy.id, original.id);
  assert.equal(assigned.voice_plans[0].preset_id, copy.id);
  assert.equal(assigned.voice_plans[0].status, 'enabled');
});

test('manual IDs and explicit online directory results feed the same list; samples stay in details', async t => {
  const page = await library(t);
  await page.click('[data-op=manual]');
  await page.fill('#manualId', 'manually-entered');
  await page.click('#dialog [data-a=ok]');
  await page.waitForSelector('#toneDetail h3:has-text("manually-entered")');
  await page.click('[data-op=online]');
  await page.selectOption('#librarySource', 'm:fish_audio');
  await page.click('#onlineSearchBtn');
  await page.click('.online-row .option-main');
  assert.equal(await page.locator('.online-row .online-play').count(), 0);
  await page.click('#toneApply');
  await page.waitForSelector('#toneDetail h3:has-text("在线样本")');
  assert.equal(await page.locator('#toneRows [data-op=sample]').count(), 0);
  await page.click('#toneDetail [data-op=sample]');
  await page.waitForSelector('#toneDetail audio');
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.body.action !== 'list').map(c => c.body.action)),
    ['preset', 'discover', 'preview_sample']);
});

test('the same recording can switch services without sending it or creating a second cloud ID', async t => {
  const page = await library(t);
  assert.equal(await page.locator('.tone-row:has-text("云端 ID")').count(), 0);
  await page.click('[data-op=recordings]');
  await page.click('#toneDetail [data-op=edit]');
  await page.click('#toneSelect');
  await page.waitForSelector('#toneApply:enabled');
  assert.equal(await page.isVisible('#cloudCreate'), false);
  assert.equal(await page.innerText('#toneApply'), '选用已关联音色');
  await page.click('#toneApply');
  await page.click('#model');
  await page.click('[data-conn="m:fish_audio"]');
  assert.equal(await page.inputValue('#voiceRecording'), 'clip');
  assert.equal(await page.inputValue('#voiceId'), '');
  assert.match(await page.innerText('#dialogHint'), /上传参考音频和原文/);
  await page.click('#model');
  await page.click('[data-conn="m:minimax"]');
  assert.equal(await page.inputValue('#voiceId'), 'cloud');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['list']);
});

test('replacing the key on one service keeps its presets but removes the old recording link immediately', async t => {
  const page = await openSettings(t, fixture, false, config => {
    Object.assign(config.config.custom_tts_models[0], {
      protocol: 'elevenlabs', model: 'eleven_multilingual_v2', base_url: 'https://api.elevenlabs.io/v1',
    });
    config.audio_profiles.elevenlabs = { formats: ['mp3'], rates: [0], cloning: 'cloud' };
    config.clone_targets = { direct: 'account-a' };
    config.library = [
      { id: 'clip', name: '录音', mime: 'audio/wav', size: 876 },
      { id: 'link', source: 'm:direct', name: '旧音色', voice: 'private-A', recording_id: 'clip',
        clone_protocol: 'elevenlabs', clone_model: 'eleven_multilingual_v2', clone_target: 'account-a' },
    ];
  });
  await page.click('[data-page=studio]');
  await page.click('[data-op=recordings]');
  assert.match(await page.innerText('#toneDetail'), /private-A/);
  await page.click('#myServices');
  await page.click('[data-service="m:direct"] [data-edit]');
  await page.fill('#key', 'account-b-key');
  await page.click('#dialog .action [data-a=ok]');
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  await page.click('#toneLibrary');
  assert.doesNotMatch(await page.innerText('#toneDetail'), /private-A/);
  assert.match(await page.innerText('#toneDetail [data-op=manage]'), /云端创建/);
  await page.click('#toneDetail [data-op=manage]');
  await page.waitForSelector('#cloudCreate:enabled');
  assert.equal(await page.isVisible('#toneApply'), false);
  await page.click('#closeLibrary');
  await page.click('[data-op=tones]');
  await page.waitForSelector('.tone-row:has-text("旧音色")');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action || c.endpoint)), ['config/save', 'list']);
});

test('remote GPT-SoVITS accepts a server path only, switching from local cannot carry a recording', async t => {
  const page = await openSettings(t, fixture, false, config => {
    config.config.custom_tts_models = [
      { id: 'local', name: '本机', protocol: 'gpt_sovits', model: 'api_v2', base_url: 'http://127.0.0.1:9880' },
      { id: 'remote', name: '远程', protocol: 'gpt_sovits', model: 'api_v2', base_url: 'http://tts.internal:9880' },
    ];
    config.audio_profiles.gpt_sovits = { formats: ['wav'], rates: [0], cloning: 'instant' };
    config.library = [{ id: 'clip', name: '录音', mime: 'audio/wav', size: 876 }];
    config.routing.voice_plans = [];
    config.routing.voice_presets = [];
  });
  await page.click('[data-page=studio]');
  await page.click('[data-op=recordings]');
  await page.selectOption('#toneDetail [data-service]', 'm:remote');
  assert.equal(await page.isVisible('#scriptPlay'), false);
  assert.match(await page.innerText('#toneDetail [data-op=edit]'), /填写路径/);
  await page.selectOption('#toneDetail [data-service]', 'm:local');
  await page.click('#toneDetail [data-op=edit]');
  assert.equal(await page.inputValue('#voiceRecording'), 'clip');
  await page.click('#model');
  await page.click('[data-conn="m:remote"]');
  assert.equal(await page.isVisible('[data-kind=clip]'), false);
  assert.equal(await page.isVisible('#voiceRecording'), false);
  assert.equal(await page.isVisible('#toneDefault'), false);
  assert.equal(await page.isDisabled('#play'), true);
  await page.click('#saveVoice');
  assert.match(await page.innerText('#error'), /服务端参考音频路径/);
  await page.click('#toneSelect');
  await page.click('#clips');
  assert.equal(await page.isVisible('#toneApply'), false);
  assert.equal(await page.isVisible('#resetTone'), false);
  await page.click('#closeLibrary');
  await page.fill('#voiceId', '/srv/voice/reference.wav');
  await page.click('#model');
  await page.click('[data-conn="m:local"]');
  assert.equal(await page.inputValue('#voiceRecording'), 'clip');
  await page.click('#model');
  await page.click('[data-conn="m:remote"]');
  assert.equal(await page.inputValue('#voiceId'), '/srv/voice/reference.wav');
  await page.click('#play');
  await page.waitForSelector('#download[href]');
  await page.click('#saveVoice');
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  const calls = await page.evaluate(() => window.calls);
  assert.deepEqual(calls.map(c => c.body.action || c.endpoint), ['list', 'tts/preview', 'config/save']);
  assert.equal(calls[1].body.custom_tts_model.id, 'remote');
  for (const v of [calls[1].body.voice_options, calls[2].body.voice_presets[0]]) {
    assert.equal(v.voice_id, '/srv/voice/reference.wav');
    assert.equal(v.sample_id, undefined);
  }
});

test('recordings remain manageable with no service, and voice creation starts directly in the form', async t => {
  const page = await openSettings(t, fixture, false, config => {
    config.config.custom_tts_models = [];
    config.routing.voice_plans = [];
    config.routing.voice_presets = [];
    config.library = [{ id: 'clip', name: '未关联录音', mime: 'audio/wav', size: 876 }];
  });
  await page.click('[data-page=studio]');
  await page.click('[data-op=recordings]');
  assert.match(await page.innerText('#toneDetail'), /未关联录音/);
  await page.click('#toneDetail [data-op=sample]');
  await page.waitForSelector('#toneDetail audio');
  await page.click('#myVoices');
  await page.click('.tone-tabs [data-op=create]');
  assert.equal(await page.isVisible('#voice-name'), true);
  assert.ok(await page.isDisabled('#saveVoice'));
  assert.match(await page.innerText('#model'), /添加语音服务/);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['read']);
});
