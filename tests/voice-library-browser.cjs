// Use the shipped modules and an in-memory bridge. No real provider or bot.
const assert = require('node:assert/strict');
const test = require('node:test');
const { openSettings } = require('./settings-fixture.cjs');

function fixture(config) {
  const header = atob('UklGRmQDAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YUADAAA=');
  const audio = btoa(header + '\0'.repeat(832));
  // Twelve seconds of silent mono WAV for duration checks and ongoing playback.
  const recording = () => btoa(atob('UklGRiTuAgBXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQDuAgA=') + '\0'.repeat(192000));
  window.calls = [];
  window.AstrBotPluginView = {
    ready: async () => {},
    apiGet: async () => structuredClone(config),
    apiPost: async (endpoint, body) => {
      calls.push({ endpoint, body: structuredClone(body) });
      if (endpoint === 'config/save')
        return { saved: true, revision: config.revision, access: { enable: true } };
      if (endpoint === 'tts/preview') {
        if (window.hold) await new Promise(resolve => { window.finishRequest = resolve; });
        return { audio_base64: window.longPreview ? recording() : audio, mime: 'audio/wav' };
      }
      if (endpoint !== 'library') throw Error(endpoint);
      if (body.action === 'discover') return { items: [{
        voice: 'remote', name: '在线样本', preview_url: 'https://sample.invalid/audio',
      }] };
      if (body.action === 'preview_sample') return { audio: window.longPreview ? recording() : audio, mime: 'audio/wav' };
      if (body.action === 'read') return { audio: recording(), mime: 'audio/wav' };
      if (body.action === 'upload') {
        if (window.failUpload) return { error: '上传失败' };
        const id = 'new-clip';
        config.library.unshift({ id, name: body.name, mime: 'audio/wav', size: atob(body.audio).length });
        return { id, items: structuredClone(config.library) };
      }
      if (body.action === 'clone') {
        const voice = 'cloud-' + calls.filter(c => c.body.action === 'clone').length;
        if (window.pending) return { voice, pending: true, saved: false };
        config.library.unshift({ id: voice, source: body.source, name: body.name, voice });
        return { voice, items: structuredClone(config.library) };
      }
      if (body.action === 'preset') config.library.unshift({ ...body, name: body.name || '音色1', id: 'manual' });
      if (body.action === 'rename') config.library.find(t => t.id === body.id).name = body.name;
      if (body.action === 'delete') config.library = config.library.filter(t => t.id !== body.id);
      if (['list', 'preset', 'delete', 'rename'].includes(body.action)) return { items: structuredClone(config.library) };
      throw Error(body.action);
    },
  };
}

async function library(t, mobile = false) {
  const page = await openSettings(t, fixture, false, config => {
    for (const [protocol, name, cloning] of [
      ['edge_tts', 'Edge TTS', 'none'], ['fish_audio', 'Fish', 'instant'], ['minimax', '云服务', 'cloud'],
      ['mimo', 'MiMo', 'instant'],
    ]) {
      config.config.custom_tts_models.push({ id: protocol, name, protocol, model: 'model' });
      config.audio_profiles[protocol] = { formats: ['mp3'], rates: [0], speed: true, cloning };
    }
    config.library = [
      { id: 'a', source: 'm:direct', name: '第一项', voice: 'same' },
      { id: 'b', source: 'm:fish_audio', name: '第二项', voice: 'same' },
      { id: 'clip', mime: 'audio/wav', name: '录音', transcript: '原文', size: 876 },
      { id: 'preset', source: 'm:minimax', name: '云端 ID', voice: 'cloud' },
    ];
  });
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  await page.click('[data-page=studio]');
  await page.waitForSelector('.tone-pick');
  return page;
}

test('existing voices, plan references and recovered assets survive saving and reloading the settings page', async t => {
  const page = await openSettings(t, config => {
    const items = [
      { id: 'tone', name: '常用预设', source: 'm:direct', voice: 'a' },
      { id: 'clip', name: '旧录音', mime: 'audio/wav', transcript: '原文' },
    ];
    let attempts = 0;
    window.AstrBotPluginView = {
      ready: async () => {},
      apiGet: async () => {
        const saved = await window.readSaved?.();
        if (saved) return { ...config, routing: { ...config.routing, ...saved }, library: items };
        return { ...config, library_unavailable: true };
      },
      apiPost: async (route, body) => {
        if (route === 'library' && body.action === 'list') {
          if (!attempts++) throw Error('暂时无法读取');
          return { items };
        }
        if (route !== 'config/save') throw Error(route);
        await window.keepSaved(body);
        return { saved: true, revision: config.revision, access: { enable: true } };
      },
    };
  });
  let persisted;
  await page.exposeFunction('keepSaved', ({ voice_presets, voice_plans }) => {
    persisted = { voice_presets, voice_plans };
  });
  await page.exposeFunction('readSaved', () => persisted);
  await page.click('[data-page=studio]');
  await page.click('#retryLibrary');
  await page.waitForSelector('#toast:has-text("仍无法读取")');
  await page.click('#retryLibrary');
  await page.waitForSelector('.tone-pick:has-text("常用预设")');
  await page.click('#myVoices');
  await page.click('#toneDetail [data-op=edit]');
  await page.fill('#voice-name', '调整过的声音');
  await page.click('#saveVoice');
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  await page.reload();
  await page.waitForSelector('.tone-pick:has-text("常用预设")');
  await page.click('[data-op=recordings]');
  assert.match(await page.innerText('#toneDetail'), /旧录音[\s\S]*原文/);
  await page.click('#myVoices');
  assert.match(await page.innerText('#toneDetail'), /调整过的声音[\s\S]*方案[\s\S]*已启用/);
  assert.equal(await page.innerText('#toneDetail .tone-code span'), 'a');
});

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

test('online language and gender filters keep playing the selected tone through one and zero matches', async t => {
  const page = await library(t);
  await page.evaluate(() => {
    window.longPreview = true;
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (endpoint, body) => {
      const result = await post(endpoint, body);
      if (body.action !== 'discover') return result;
      return { items: [
        { voice: 'ja-JP-TestANeural', name: '在线甲', language: 'ja-JP', gender: '女' },
        { voice: 'en-US-TestBNeural', name: '在线乙', language: 'en-US', gender: '男' },
      ] };
    };
  });
  await page.click('[data-op=online]');
  await page.selectOption('#onlineService', 'm:edge_tts');
  await page.click('#onlineSearchBtn');
  await page.fill('#toneSearch', '女声');
  assert.deepEqual(await page.locator('.online-row strong').allTextContents(), ['在线甲']);
  await page.click('.online-row .option-main');
  await page.click('#onlineUse');
  await page.waitForSelector('#toneDetail h3:has-text("在线甲")');
  await page.click('#scriptPlay');
  await page.waitForFunction(() => document.querySelector('#auditionStage .preview-wave input').valueAsNumber > 0);
  await page.fill('#findTone', '在线');
  await page.click('#filterTones');
  await page.click('[data-filter=language][value="英语"]');
  assert.deepEqual(await page.locator('.tone-pick strong').allTextContents(), ['在线乙']);
  await page.click('[data-filter=gender][value="女声"]');
  assert.equal(await page.locator('.tone-row').count(), 0);
  assert.equal(await page.innerText('#toneDetail h3'), '在线甲');
  await page.keyboard.press('Escape');
  const progress = await page.inputValue('#auditionStage .preview-wave input');
  await page.click('.catalog-empty [data-op=reset]');
  await page.waitForFunction(p => document.querySelector('#auditionStage .preview-wave input').valueAsNumber > p, Number(progress));
  assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '在线甲');
  await page.fill('#findTone', '在线 日语 女声');
  assert.deepEqual(await page.locator('.tone-pick strong').allTextContents(), ['在线甲']);
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.body.action !== 'list').map(c => c.body.action || c.endpoint)),
    ['discover', 'tts/preview']);
});

test('filtering out the playing tone keeps its panel and playback even with zero results', async t => {
  const page = await library(t);
  await page.click('.tone-pick:has-text("第二项")');
  await page.fill('#scriptText', '连续试听');
  await page.evaluate(() => { window.longPreview = true; });
  await page.click('#scriptPlay');
  await page.waitForFunction(() => document.querySelector('#auditionStage .preview-wave input').valueAsNumber > 0);
  const panel = await page.$('#auditionStage');
  await page.click('#filterTones');
  await page.click('[data-filter=source][value="m:direct"]');
  assert.ok(await page.locator('.tone-row').count() > 0);
  assert.equal(await page.locator('.tone-row[aria-current=true]').count(), 0);
  assert.equal(await page.innerText('#toneDetail h3'), '第二项');
  await page.click('#toneFilters [name=audio]');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.tone-row').count(), 0);
  assert.ok(await panel.isVisible());
  assert.match(await page.innerText('#scriptPlay'), /暂停/);
  const progress = await page.inputValue('#auditionStage .preview-wave input');
  await page.waitForFunction(p => document.querySelector('#auditionStage .preview-wave input').valueAsNumber > p, Number(progress));
  await page.click('.catalog-empty [data-op=reset]');
  assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '第二项');
  assert.equal(await page.inputValue('#scriptText'), '连续试听');
  assert.ok(await panel.isVisible());
  assert.match(await page.innerText('#scriptPlay'), /暂停/);
  await page.click('.tone-pick:has-text("第一项")');
  assert.equal(await page.innerText('#toneDetail h3'), '第一项');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.endpoint)), ['tts/preview']);
});

test('mobile search and filters keep the pending audition and its target until an explicit selection', async t => {
  const page = await library(t, true);
  await page.click('.tone-pick:has-text("第二项")');
  await page.evaluate(() => { window.hold = true; });
  await page.click('#scriptPlay');
  await page.waitForFunction(() => !!window.finishRequest);
  await page.fill('#findTone', '第一项');
  assert.equal(await page.innerText('.listen-title strong'), '第二项');
  await page.click('#filterTones');
  await page.click('[data-filter=source][value="m:fish_audio"]');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.tone-row').count(), 0);
  assert.ok(await page.isVisible('#scriptPlay:disabled'));
  await page.evaluate(() => finishRequest());
  await page.click('#dockToggle');
  await page.waitForSelector('.take-card');
  assert.equal(await page.innerText('.take-card strong'), '第二项');
  await page.click('#dockToggle');
  await page.click('[data-op=reset]');
  assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '第二项');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.custom_tts_model.id)), ['fish_audio']);
});

test('filtering saved voices down to none keeps the current voice for the next preview', async t => {
  const page = await library(t);
  await page.click('#myVoices');
  await page.fill('#scriptText', '第一段');
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card');
  const panel = await page.$('#auditionStage');
  await page.click('#filterTones');
  await page.click('[data-filter=status][value=free]');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.tone-row').count(), 0);
  assert.ok(await panel.isVisible());
  await page.fill('#scriptText', '第二段');
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card:nth-child(2)');
  assert.deepEqual(await page.evaluate(() => calls.map(({ endpoint, body }) =>
    [endpoint, body.text, body.custom_tts_model.id, body.voice_options.voice_id])), [
    ['tts/preview', '第一段', 'direct', 'a'], ['tts/preview', '第二段', 'direct', 'a'],
  ]);
});

test('filtering recordings leaves the selected clone service intact until the row is picked', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  const panel = await page.$('#auditionStage');
  await page.click('#filterTones');
  await page.click('[data-filter=source][value="m:minimax"]');
  await page.keyboard.press('Escape');
  assert.match(await page.innerText('.tone-row'), /云端创建/);
  assert.ok(await panel.isVisible());
  assert.equal(await page.inputValue('#toneDetail [data-service]'), 'm:fish_audio');
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card');
  await page.click('#toneDetail [data-op=edit]');
  assert.match(await page.innerText('#model'), /Fish/);
  await page.click('#dialog .action [data-a=cancel]');
  await page.click('.tone-pick');
  assert.equal(await page.inputValue('#toneDetail [data-service]'), 'm:minimax');
  assert.equal(await page.isVisible('#scriptPlay'), false);
  await page.selectOption('#toneDetail [data-service]', 'm:fish_audio');
  assert.ok(await page.isVisible('#scriptPlay'));
  assert.equal(await page.locator('.tone-row[aria-current=true]').count(), 0);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.custom_tts_model.id)), ['fish_audio']);

  // A fresh page has only the saved filter, with no previous selection to preserve.
  await page.reload();
  await page.click('[data-op=recordings]');
  assert.equal(await page.inputValue('#toneDetail [data-service]'), 'm:minimax');
  assert.match(await page.innerText('.tone-row[aria-current=true]'), /云端创建/);
});

async function uploadRecording(page) {
  await page.setInputFiles('#clipInput', {
    name: 'sample.wav', mimeType: 'audio/wav',
    buffer: Buffer.from('UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==', 'base64'),
  });
  await page.fill('#clipName', '新录音');
  await page.click('#uploadClip');
}

test('uploading selects the new clip on the displayed cloud service even with no matches', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  await page.selectOption('#toneDetail [data-service]', 'm:minimax');
  await page.click('#filterTones');
  await page.click('[data-filter=source][value="m:minimax"]');
  await page.keyboard.press('Escape');
  await page.fill('#findTone', '过滤掉所有结果');
  await page.click('[data-op=upload]');
  await uploadRecording(page);
  await page.waitForSelector('#toneDetail h3:has-text("新录音")');
  assert.equal(await page.inputValue('#toneDetail [data-service]'), 'm:minimax');
  assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '新录音');
  assert.match(await page.innerText('#toneDetail [data-op=manage]'), /云端创建/);
  assert.equal(await page.isVisible('#scriptPlay'), false);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('btts.filters.recordings')).source), 'm:minimax');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['upload']);
});

test('the displayed service wins over a conflicting list filter when importing', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  await page.selectOption('#toneDetail [data-service]', 'm:mimo');
  await page.click('#filterTones');
  await page.click('[data-filter=source][value="m:fish_audio"]');
  await page.click('[data-filter=status][value=ready]');
  await page.keyboard.press('Escape');
  await page.click('[data-op=upload]');
  await uploadRecording(page);
  await page.waitForSelector('#toneDetail h3:has-text("新录音")');
  assert.equal(await page.inputValue('#toneDetail [data-service]'), 'm:mimo');
  assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '新录音');
  const filters = await page.evaluate(() => JSON.parse(localStorage.getItem('btts.filters.recordings')));
  assert.deepEqual([filters.source, filters.status], ['', 'ready']);
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card');
  assert.deepEqual(await page.evaluate(() => calls.map(({ endpoint, body }) =>
    body.action || [endpoint, body.custom_tts_model.id, body.voice_options.sample_id])),
    ['upload', ['tts/preview', 'mimo', 'new-clip']]);
});

test('failed or deleted uploads leave the previous recording and service selected', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  for (const fail of [true, false]) {
    await page.click('[data-op=upload]');
    await page.evaluate(value => { window.failUpload = value; }, fail);
    await uploadRecording(page);
    if (fail) {
      await page.waitForSelector('#assetMessage:has-text("上传失败")');
      await page.click('#assetCancel');
    } else {
      await page.waitForSelector('#toneDetail h3:has-text("新录音")');
      await page.click('#toneDetail summary');
      await page.click('#toneDetail [data-op=remove]');
      await page.click('#editOK');
    }
    await page.waitForSelector('#assetForm', { state: 'detached' });
    assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '录音');
    assert.equal(await page.inputValue('#toneDetail [data-service]'), 'm:fish_audio');
  }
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
  await page.waitForSelector('#dialog .sample-controls .preview-wave');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action || c.endpoint)), ['tts/preview', 'read']);
  await page.selectOption('#dialog [data-service]', 'm:edge_tts');
  assert.match(await page.innerText('#dialog option:checked'), /不支持克隆/);
  await page.selectOption('#dialog [data-service]', 'm:minimax');
  assert.match(await page.innerText('#dialog [data-op=manage]'), /云端创建/);
  await page.keyboard.press('Escape');
  await page.click('[data-op=tones]');
  await page.click('.tone-row:has-text("云端 ID") [data-op=edit]');
  assert.equal(await page.inputValue('#voiceId'), 'cloud');
  assert.equal(await page.isVisible('#voiceRecording'), false);
  await page.click('#saveVoice');
  await page.waitForFunction(() => calls.length === 3);
  const saved = await page.evaluate(() => calls.at(-1).body.voice_presets.at(-1));
  assert.equal(saved.voice_id, 'cloud');
  assert.equal(saved.sample_id, undefined);
});

test('mobile detail returns from a voice draft and can seek even without Web Audio', async t => {
  const page = await library(t, true);
  await page.evaluate(() => { window.OfflineAudioContext = undefined; });
  await page.click('[data-op=recordings]');
  await page.click('.tone-more');
  await page.selectOption('#dialog [data-service]', 'm:fish_audio');
  await page.click('.tone-sheet [data-op=edit]');
  await page.fill('#voice-name', '临时声音');
  await page.click('#dialog .action [data-a=cancel]');
  assert.equal(await page.inputValue('.tone-sheet [data-service]'), 'm:fish_audio');
  await page.click('.tone-sheet .sample-play');
  await page.waitForSelector('.tone-sheet .sample-play:has-text("暂停")');
  await page.click('.tone-sheet .sample-play');
  const seek = page.locator('.tone-sheet .preview-wave input:enabled');
  await seek.fill('500');
  await page.waitForSelector('.tone-sheet [data-elapsed]:has-text("0:06")');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action || c.endpoint)), ['read']);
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
  await page.click('#manualSave');
  await page.waitForSelector('#toneDetail .tone-code:has-text("manually-entered")');
  await page.click('[data-op=online]');
  await page.selectOption('#onlineService', 'm:fish_audio');
  await page.click('#onlineSearchBtn');
  await page.click('.online-row .option-main');
  assert.equal(await page.locator('.online-row .online-play').count(), 0);
  await page.click('#onlineUse');
  await page.waitForSelector('#toneDetail h3:has-text("在线样本")');
  assert.equal(await page.locator('#toneRows [data-op=sample]').count(), 0);
  await page.click('#toneDetail [data-op=sample]');
  await page.waitForSelector('#toneDetail .sample-controls .preview-wave');
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.body.action !== 'list').map(c => c.body.action)),
    ['preset', 'discover', 'preview_sample']);
});

test('a remote filter can hide the selected sample without cancelling playback or losing its details', async t => {
  const page = await library(t);
  await page.evaluate(() => {
    window.longPreview = true;
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (endpoint, body) => {
      if (body.action === 'discover' && body.language) return { items: [] };
      return post(endpoint, body);
    };
  });
  await page.click('[data-op=online]');
  await page.selectOption('#onlineService', 'm:fish_audio');
  await page.click('#onlineSearchBtn');
  await page.click('.online-row .option-main');
  await page.click('.online-play');
  await page.waitForFunction(() => document.querySelector('.online-audio input').valueAsNumber > 0);
  await page.selectOption('#onlineLang', 'ja');
  await page.waitForSelector('.online-results .online-empty');
  assert.equal(await page.innerText('.online-choice strong'), '在线样本');
  assert.equal(await page.innerText('.online-play'), '暂停');
  await page.click('#onlineUse');
  await page.waitForSelector('#toneDetail h3:has-text("在线样本")');
  assert.equal(await page.isVisible('#toneDetail [data-op=sample]'), true);
});

test('online searches preserve the audition and creation target until a choice is applied', async t => {
  const page = await openSettings(t, fixture, false, config => {
    Object.assign(config.config.custom_tts_models[0], { protocol: 'fish_audio', model: 's1' });
    config.audio_profiles.fish_audio = { formats: ['mp3'], rates: [0], cloning: 'instant' };
    config.library = [];
    config.routing.voice_presets = [];
    config.routing.voice_plans = [];
  });
  await page.evaluate(() => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (route, body) => {
      const result = await post(route, body);
      if (body.action !== 'discover') return result;
      return { items: body.query === '空' ? [] : [{ voice: body.query, name: '在线' + body.query }] };
    };
  });
  async function search(query, close) {
    await page.click('[data-op=online]');
    await page.fill('#toneSearch', query);
    await page.click('#onlineSearchBtn:enabled');
    if (query === '空') await page.waitForSelector('.online-results .online-empty:has-text("没有匹配")');
    else if (close === '#onlineUse') await page.click('.online-row .option-main');
    else await page.waitForSelector('.online-row');
    await page.click(close);
    await page.waitForSelector('#onlineCatalog', { state: 'detached' });
  }
  await page.click('[data-page=studio]');
  await search('A', '#onlineUse');
  await page.fill('#scriptText', '保留台词');
  await search('B', '#onlineBack');
  assert.deepEqual(await page.locator('.tone-pick strong').allTextContents(), ['在线B', '在线A']);
  assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '在线A');
  assert.equal(await page.innerText('#toneDetail h3'), '在线A');
  await search('空', '#onlineBack');
  assert.deepEqual(await page.locator('.tone-pick strong').allTextContents(), ['在线A']);
  await page.click('#myVoices');
  await page.click('#toneLibrary');
  assert.equal(await page.innerText('#toneDetail h3'), '在线A');
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card');
  await page.click('#toneDetail [data-op=edit]');
  assert.equal(await page.inputValue('#voiceId'), 'A');
  await page.click('#dialog .action [data-a=cancel]');
  await search('A', '#onlineBack');
  assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '在线A');
  await search('B', '#onlineUse');
  assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '在线B');
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card:nth-child(2)');
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.endpoint !== 'library').map(({ endpoint, body }) =>
    [endpoint, body.custom_tts_model?.id, body.voice_options?.voice_id, body.text])), [
    ['tts/preview', 'direct', 'A', '保留台词'], ['tts/preview', 'direct', 'B', '保留台词'],
  ]);
});

test('manual cross-service selection survives filters through preview, voice save and plan serialization', async t => {
  const page = await library(t);
  await page.click('#myVoices');
  await page.click('#filterTones');
  await page.click('[data-filter=status][value=busy]');
  await page.keyboard.press('Escape');
  await page.click('#toneLibrary');
  await page.click('#filterTones');
  await page.click('[data-filter=source][value="m:direct"]');
  await page.click('#toneFilters [name=used]');
  await page.keyboard.press('Escape');
  await page.click('[data-op=manual]');
  await page.selectOption('#manualSource', 'm:fish_audio');
  await page.fill('#manualId', 'added-fish');
  await page.fill('#manualName', 'added-fish');
  await page.click('#manualSave');
  await page.waitForSelector('#toneDetail h3:has-text("added-fish")');
  assert.match(await page.innerText('.tone-row[aria-current=true]'), /added-fish/);
  assert.match(await page.innerText('.tone-row[aria-current=true]'), /Fish/);
  assert.doesNotMatch(await page.innerText('#filterTones'), /[0-9]/);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body)), [
    { action: 'preset', source: 'm:fish_audio', voice: 'added-fish', name: 'added-fish' },
  ]);
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card');
  await page.click('#toneDetail [data-op=edit]');
  assert.equal(await page.inputValue('#voiceId'), 'added-fish');
  await page.fill('#voice-name', '新声音');
  await page.click('#saveVoice');
  await page.waitForSelector('#toneDetail h3:has-text("新声音")');
  assert.doesNotMatch(await page.innerText('#filterTones'), /[0-9]/);
  const [, preview, save] = await page.evaluate(() => calls.map(c => c.body));
  assert.deepEqual([preview.custom_tts_model.id, preview.voice_options.voice_id], ['fish_audio', 'added-fish']);
  assert.deepEqual(save.voice_presets.map(v => [v.active_custom_tts_id, v.voice_id]),
    [['direct', 'a'], ['fish_audio', 'added-fish']]);
  assert.equal(save.voice_plans[0].preset_id, 'one');
});

test('mobile online choice clears only conflicting filters and never triggers synthesis', async t => {
  const page = await library(t, true);
  await page.click('#filterTones');
  await page.click('[data-filter=source][value="m:edge_tts"]');
  await page.click('#toneFilters [name=audio]');
  await page.keyboard.press('Escape');
  await page.click('[data-op=online]');
  await page.selectOption('#onlineService', 'm:fish_audio');
  await page.click('#onlineSearchBtn');
  await page.click('.online-row .option-main');
  await page.click('#onlineUse');
  await page.waitForSelector('.tone-row[aria-current=true]:has-text("在线样本")');
  assert.match(await page.innerText('.tone-row[aria-current=true]'), /Fish/);
  const filters = await page.evaluate(() => JSON.parse(localStorage.getItem('btts.filters.tones')));
  assert.equal(filters.source, '');
  assert.equal(filters.audio, true);
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.body.action !== 'list').map(c => c.body.action)),
    ['discover']);
});

test('each explicit cloud creation produces an independent usable ID, even with the same recording', async t => {
  const page = await library(t);
  await page.click('#filterTones');
  await page.click('[data-filter=source][value="m:direct"]');
  await page.keyboard.press('Escape');
  for (const n of [1, 2]) {
    await page.click('[data-op=recordings]');
    await page.selectOption('#toneDetail [data-service]', 'm:minimax');
    await page.click('#toneDetail [data-op=manage]');
    await page.waitForSelector('#cloudCreate:enabled');
    await page.fill('#cloneName', '云端新音色' + n);
    await page.click('#cloudCreate');
    await page.waitForSelector('#toneDetail h3:has-text("云端新音色' + n + '")');
    assert.equal(await page.innerText('#toneDetail .tone-code span'), 'cloud-' + n);
    assert.equal(await page.locator('.tone-row:has-text("云端新音色")').count(), n);
  }
  assert.equal(await page.locator('.tone-row:has-text("云端 ID")').count(), 1);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['read', 'clone', 'read', 'clone']);
  await page.click('#toneDetail [data-op=edit]');
  assert.equal(await page.inputValue('#voiceId'), 'cloud-2');
  await page.click('#model');
  await page.click('[data-conn="m:fish_audio"]');
  assert.equal(await page.inputValue('#voiceId'), '');
  assert.equal(await page.isVisible('#voiceRecording'), false);
  await page.click('#model');
  await page.click('[data-conn="m:minimax"]');
  assert.equal(await page.inputValue('#voiceId'), 'cloud-2');
  await page.click('#dialog .action [data-a=cancel]');
  await page.click('#toneDetail .asset-menu summary');
  await page.click('#toneDetail [data-op=remove]');
  await page.click('#editOK');
  await page.waitForSelector('#assetForm', { state: 'detached' });
  assert.equal(await page.locator('.tone-row:has-text("cloud-2")').count(), 0);
  assert.equal(await page.locator('.tone-row:has-text("cloud-1")').count(), 1);
});

test('a pending clone shows the returned ID without offering a previous selection', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  await page.selectOption('#toneDetail [data-service]', 'm:minimax');
  await page.click('#toneDetail [data-op=manage]');
  await page.click('#cloudCreate:enabled');
  await page.waitForSelector('#toneDetail .tone-code:has-text("cloud-1")');
  await page.evaluate(() => { window.pending = true; });
  await page.click('[data-op=recordings]');
  await page.click('#toneDetail [data-op=manage]');
  await page.click('#cloudCreate:enabled');
  await page.waitForSelector('[aria-label="待确认的音色 ID"]');
  assert.equal(await page.inputValue('[aria-label="待确认的音色 ID"]'), 'cloud-2');
  assert.equal(await page.isVisible('#cloudCreate'), false);
  assert.doesNotMatch(await page.innerText('#assetForm'), /cloud-1/);
  assert.equal(await page.evaluate(() => calls.filter(c => c.body.action === 'clone').length), 2);
});

test('changing the key and model keeps the saved ID and never assigns it to a recording', async t => {
  const page = await openSettings(t, fixture, false, config => {
    Object.assign(config.config.custom_tts_models[0], {
      protocol: 'elevenlabs', model: 'eleven_multilingual_v2', base_url: 'https://api.elevenlabs.io/v1',
    });
    config.audio_profiles.elevenlabs = { formats: ['mp3'], rates: [0], cloning: 'cloud' };
    config.routing.voice_presets[0].voice_id = 'existing-id';
    config.library = [
      { id: 'clip', name: '录音', mime: 'audio/wav', size: 876 },
      { id: 'preset', source: 'm:direct', name: '旧音色', voice: 'existing-id' },
    ];
  });
  await page.click('[data-page=studio]');
  await page.click('#myServices');
  await page.click('[data-service="m:direct"] [data-edit]');
  await page.fill('#key', 'rotated-key');
  await page.selectOption('#catalog', 'eleven_flash_v2_5');
  await page.click('#dialog .action [data-a=ok]');
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  await page.click('#toneLibrary');
  await page.waitForSelector('.tone-row:has-text("旧音色")');
  await page.click('[data-op=recordings]');
  assert.doesNotMatch(await page.innerText('#toneDetail'), /existing-id/);
  assert.match(await page.innerText('#toneDetail [data-op=manage]'), /云端创建/);
  await page.click('#myVoices');
  assert.match(await page.innerText('#toneDetail'), /existing-id/);
  const calls = await page.evaluate(() => window.calls);
  assert.deepEqual(calls.map(c => c.body.action || c.endpoint), ['config/save', 'discover']);
  assert.deepEqual(calls[1].body, { action: 'discover', source: 'm:direct', config_revision: 'plans' });
  assert.equal(calls[0].body.custom_tts_models[0].model, 'eleven_flash_v2_5');
  assert.equal(calls[0].body.custom_tts_models[0].api_key, 'rotated-key');
  assert.equal(calls[0].body.voice_presets[0].voice_id, 'existing-id');
  assert.equal(calls[0].body.voice_plans[0].preset_id, 'one');
});

test('rotating a key refreshes just that directory from its first page through either editor', async t => {
  const page = await openSettings(t, fixture, false, config => {
    Object.assign(config.config.custom_tts_models[0], { protocol: 'elevenlabs', model: 'eleven_multilingual_v2' });
    config.tts_providers = [{ id: 'direct', protocol: 'elevenlabs', model: 'eleven_multilingual_v2', revision: 'host' }];
    config.audio_profiles.elevenlabs = { formats: ['mp3'], rates: [0], cloning: 'cloud' };
    config.library = [{ id: 'keep', source: 'm:direct', name: '手动预设', voice: 'kept' }];
  });
  await page.evaluate(() => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    let saves = 0;
    api.apiPost = async (endpoint, body) => {
      if (endpoint === 'config/save') {
        const result = await post(endpoint, body);
        return { ...result, revision: { ...result.revision, body: 'saved-' + ++saves } };
      }
      if (body.action !== 'discover') return post(endpoint, body);
      calls.push({ endpoint, body: structuredClone(body) });
      if (body.source === 'p:direct') return { items: [{ name: '其他服务', voice: 'other' }] };
      const generation = saves;
      if (generation === 1) await new Promise(resolve => { window.finishFirst = resolve; });
      return { items: [{ voice: 'id-' + generation + '-' + body.page, name: '目录' + generation }],
        has_more: body.page === 0, next_page: 1 };
    };
  });
  await page.click('[data-page=studio]');
  await page.click('[data-op=online]');
  await page.selectOption('#onlineService', 'p:direct');
  await page.click('#onlineSearchBtn:enabled');
  await page.waitForSelector('.online-row');
  await page.selectOption('#onlineService', 'm:direct');
  await page.fill('#toneSearch', '查询词');
  await page.selectOption('#onlineLang', 'zh');
  await page.click('#onlineSearchBtn:enabled');
  await page.click('.online-more');
  await page.waitForSelector('.online-row:nth-child(2)');
  await page.click('#onlineBack');
  await page.waitForSelector('.tone-row:has-text("其他服务")');
  await page.click('#myServices');
  await page.click('#toneLibrary');
  assert.equal(await page.locator('.tone-row:has-text("目录0")').count(), 2);
  await page.click('.tone-row:has-text("手动预设") [data-op=edit]');
  await page.click('#dialog .connection [data-a=modify]');
  await page.fill('#key', 'first-rotation');
  await page.click('#dialog .action [data-a=ok]');
  await page.waitForFunction(() => !!window.finishFirst);
  await page.click('#dialog .action [data-a=cancel]');
  await page.waitForSelector('#dialog', { state: 'hidden' });
  await page.waitForSelector('.tone-row:has-text("目录0")', { state: 'detached' });
  await page.click('#myServices');
  await page.click('[data-service="m:direct"] [data-edit]');
  await page.fill('#key', 'second-rotation');
  await page.click('#dialog .action [data-a=ok]');
  await page.click('#toneLibrary');
  await page.waitForSelector('.tone-row:has-text("目录2")');
  await page.evaluate(() => finishFirst());
  await page.click('#myServices');
  await page.click('#toneLibrary');
  const rows = await page.innerText('#toneRows');
  assert.match(rows, /手动预设/);
  assert.match(rows, /其他服务/);
  assert.match(rows, /目录2/);
  assert.doesNotMatch(rows, /目录0|目录1/);
  const calls = await page.evaluate(() => window.calls.filter(c => c.body.action !== 'list'));
  assert.deepEqual(calls.map(c => c.body.action || c.endpoint), [
    'discover', 'discover', 'discover', 'config/save', 'discover', 'config/save', 'discover',
  ]);
  assert.equal(calls[0].body.host_revision, 'host');
  assert.equal(calls[1].body.query, '查询词');
  assert.equal(calls[1].body.language, 'zh');
  assert.equal(calls[2].body.page, 1);
  assert.equal(calls[1].body.config_revision, 'plans');
  assert.equal(calls[2].body.config_revision, 'plans');
  assert.deepEqual(calls[4].body, { ...calls[1].body, config_revision: 'saved-1' });
  assert.deepEqual(calls[6].body, { ...calls[1].body, config_revision: 'saved-2' });
});

async function openCommunity(t, addResult = { target_changed: true, voice: 'original-id' }, editor = false) {
  const page = await openSettings(t, fixture, false, config => {
    Object.assign(config.config.custom_tts_models[0], { protocol: 'elevenlabs', model: 'eleven_multilingual_v2' });
    config.audio_profiles.elevenlabs = { formats: ['mp3'], rates: [0], cloning: 'cloud' };
    config.library = [];
  });
  await page.evaluate(addResult => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (endpoint, body) => {
      if (body.action === 'add_shared') return addResult;
      const result = await post(endpoint, body);
      if (body.action !== 'discover') return result;
      if (body.page === 1) return { conflict: true };
      return { items: [{ voice: 'public', name: '社区音色', can_add: true, public_owner_id: 'owner' }],
        has_more: true, next_page: 1 };
    };
  }, addResult);
  await page.click('[data-page=studio]');
  if (editor) {
    await page.click('#myVoices');
    await page.click('.tone-tabs [data-op=create]');
    await page.fill('#voiceId', 'public');
    await page.click('#sourceOnline');
  } else await page.click('[data-op=online]');
  await page.fill('#toneSearch', '示例词');
  await page.click('#onlineSearchBtn:enabled');
  await page.waitForSelector('.online-row');
  return page;
}

test('changing online filters during a query cannot restore results from the previous filters', async t => {
  const page = await openCommunity(t);
  await page.evaluate(() => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (endpoint, body) => {
      if (body.action !== 'discover') return post(endpoint, body);
      if (!body.gender) await new Promise(resolve => { window.finishQuery = resolve; });
      return { items: [{ voice: 'filtered', name: body.language + '-' + body.gender }] };
    };
  });
  await page.selectOption('#onlineLang', 'ja');
  await page.waitForFunction(() => !!window.finishQuery);
  await page.selectOption('#onlineGender', 'female');
  await page.evaluate(() => finishQuery());
  await page.waitForSelector('#onlineSearchBtn:enabled');
  assert.equal(await page.innerText('.online-row strong'), 'ja-female');
});

test('a stale page drops the previous search and directory on a pagination conflict', async t => {
  const page = await openCommunity(t);
  await page.click('.online-row .option-main');
  await page.click('.online-more');
  await page.waitForSelector('.tone-error:has-text("刷新页面")');
  assert.equal(await page.inputValue('#toneSearch'), '');
  assert.equal(await page.locator('.online-choice .online-id').count(), 0);
  assert.equal(await page.isDisabled('#onlineUse'), true);
  assert.equal(await page.locator('.online-row, .online-more').count(), 0);
  assert.doesNotMatch(await page.innerText('.online-choice'), /社区音色/);
  await page.click('#onlineBack');
  await page.waitForSelector('#onlineCatalog', { state: 'detached' });
  assert.doesNotMatch(await page.innerText('#toneRows'), /社区音色|public/);
});

test('a filter conflict cannot turn an online pick into a manual ID or change the next preview', async t => {
  const page = await library(t);
  await page.evaluate(() => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (endpoint, body) =>
      body.action === 'discover' && body.language ? { conflict: true } : post(endpoint, body);
  });
  await page.click('.tone-pick:has-text("第二项")');
  await page.click('[data-op=online]');
  await page.selectOption('#onlineService', 'm:fish_audio');
  await page.click('#onlineSearchBtn');
  await page.click('.online-row .option-main');
  assert.match(await page.innerText('.online-choice'), /remote/);
  await page.selectOption('#onlineLang', 'ja');
  await page.waitForSelector('.tone-error:has-text("刷新页面")');
  assert.equal(await page.locator('.online-choice .online-id').count(), 0);
  assert.ok(await page.isDisabled('#onlineUse'));
  assert.equal(await page.locator('.online-save-preset').count(), 0);
  await page.click('#onlineBack');
  await page.waitForSelector('#onlineCatalog', { state: 'detached' });
  assert.doesNotMatch(await page.innerText('#toneRows'), /在线样本|remote/);
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card');
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.endpoint !== 'library').map(({ endpoint, body }) =>
    [endpoint, body.custom_tts_model?.id, body.voice_options?.voice_id])), [['tts/preview', 'fish_audio', 'same']]);
});

test('a conflict preserves a manually entered ID even if it matches an online result', async t => {
  const page = await openCommunity(t, undefined, true);
  await page.click('.online-row .option-main');
  await page.click('.online-more');
  await page.waitForSelector('.tone-error:has-text("刷新页面")');
  await page.click('#onlineBack');
  assert.equal(await page.inputValue('#voiceId'), 'public');
  await page.click('#saveVoice');
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  assert.equal(await page.evaluate(() => calls.at(-1).body.voice_presets.at(-1).voice_id), 'public');
});

test('a conflict while adding a shared voice also drops the online pick', async t => {
  const page = await openCommunity(t, { conflict: true });
  await page.click('.online-row .option-main');
  await page.click('.online-add-account');
  await page.waitForSelector('.online-message:has-text("本次操作已取消")');
  assert.equal(await page.locator('.online-choice .online-id').count(), 0);
  assert.equal(await page.isDisabled('#onlineUse'), true);
});

test('a shared ID from a replaced connection is copyable without replacing the selection', async t => {
  const page = await openCommunity(t);
  await page.click('.online-row .option-main');
  await page.click('.online-add-account');
  await page.waitForSelector('.online-message:has-text("连接已变更")');
  assert.equal(await page.locator('.online-row').count(), 0);
  assert.equal(await page.inputValue('.online-message input[readonly]'), 'original-id');
  assert.ok(await page.isDisabled('#onlineUse'));
  assert.doesNotMatch(await page.innerText('#toneDetail'), /original-id/);
  assert.doesNotMatch(await page.innerText('.online-message'), /本地保存失败/);
});

test('a pending key cannot query the old directory and a failed refresh does not undo the save', async t => {
  const page = await openSettings(t, fixture, false, config => {
    Object.assign(config.config.custom_tts_models[0], { protocol: 'elevenlabs', model: 'eleven_multilingual_v2' });
    config.audio_profiles.elevenlabs = { formats: ['mp3'], rates: [0], cloning: 'cloud' };
    config.library = [{ id: 'keep', source: 'm:direct', name: '手动预设', voice: 'kept' }];
  });
  await page.evaluate(() => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (route, body) => {
      if (route === 'config/save') await new Promise(resolve => { window.ack = resolve; });
      const result = await post(route, body);
      return body.action === 'discover' ? { error: '无法连接' } : result;
    };
  });
  await page.click('[data-page=studio]');
  await page.click('#myServices');
  await page.click('[data-service="m:direct"] [data-edit]');
  await page.fill('#key', 'replacement');
  await page.click('#dialog .action [data-a=ok]');
  await page.waitForFunction(() => !!window.ack);
  await page.click('#toneLibrary');
  await page.click('[data-op=online]');
  await page.click('#onlineSearchBtn:enabled');
  await page.waitForSelector('.tone-error:has-text("请先保存语音服务")');
  assert.equal(await page.evaluate(() => calls.some(c => c.body.action === 'discover')), false);
  await page.click('#onlineBack');
  await page.evaluate(() => ack());
  await page.waitForSelector('#toast:has-text("在线音色刷新失败")');
  assert.equal(await page.getAttribute('#sync', 'data-state'), 'saved');
  assert.match(await page.innerText('#toneRows'), /手动预设/);
  assert.equal(await page.evaluate(() => calls.filter(c => c.body.action === 'discover').length), 1);
});

async function pendingHostUpdate(t) {
  const page = await openSettings(t, fixture, false, config => {
    config.tts_providers = [{ id: 'host', protocol: 'elevenlabs', model: 'eleven_multilingual_v2', revision: 'initial' }];
    config.audio_profiles.elevenlabs = { formats: ['mp3'], rates: [0], cloning: 'cloud' };
    config.library = [{ id: 'clip', name: '录音', mime: 'audio/wav', size: 192044 }];
  });
  await page.evaluate(() => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (route, body) => {
      if (route === 'config/save') {
        const result = await post(route, body);
        const { tts_providers } = await api.apiGet('config');
        tts_providers[0].revision = 'updated';
        await new Promise(resolve => { window.ack = resolve; });
        return { ...result, tts_providers };
      }
      if (body.action === 'clone' && body.host_revision !== 'updated') {
        calls.push({ endpoint: route, body });
        throw Error('托管服务已变更，请刷新页面后重新选择');
      }
      return post(route, body);
    };
  });
  await page.click('[data-page=studio]');
  await page.click('#myServices');
  await page.click('[data-service="m:direct"] [data-edit]');
  await page.fill('#m-name', '修改名称');
  await page.click('#dialog .action [data-a=ok]');
  await page.waitForFunction(() => !!window.ack);
  await page.click('#toneLibrary');
  return page;
}

test('an unrelated hosted update preserves the selected custom service and playing take', async t => {
  const page = await pendingHostUpdate(t);
  await page.evaluate(() => { window.longPreview = true; });
  await page.click('.tone-pick:has-text("修改名称")');
  await page.fill('#scriptText', '正在合成的台词');
  await page.click('#scriptPlay');
  await page.waitForSelector('#scriptPlay:has-text("暂停")');
  const player = await page.locator('#scriptPlay').elementHandle();
  await page.evaluate(() => ack());
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  assert.ok(await player.evaluate(node => node.isConnected));
  assert.match(await player.innerText(), /暂停/);
  assert.equal(await page.inputValue('#scriptText'), '正在合成的台词');
  assert.equal(await page.evaluate(() => calls.filter(c => c.endpoint === 'tts/preview').length), 1);
});

test('a hosted connection update clears the open online choice before it can be applied', async t => {
  const page = await pendingHostUpdate(t);
  await page.click('[data-op=online]');
  await page.click('#onlineSearchBtn:enabled');
  await page.click('.online-row .option-main');
  assert.match(await page.innerText('.online-choice'), /remote/);
  await page.evaluate(() => ack());
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  assert.equal(await page.locator('.online-choice .online-id').count(), 0);
  assert.equal(await page.isDisabled('#onlineUse'), true);
  assert.equal(await page.locator('.online-row').count(), 0);
  assert.match(await page.innerText('.online-results'), /托管服务已变更/);
});

test('a hosted clone dialog keeps its opening revision even when a save supplies a newer provider', async t => {
  const page = await pendingHostUpdate(t);
  await page.click('[data-op=recordings]');
  await page.selectOption('#toneDetail [data-service]', 'p:host');
  await page.click('#toneDetail [data-op=manage]');
  await page.waitForSelector('#cloudCreate:enabled');
  await page.evaluate(() => ack());
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  await page.waitForSelector('#cloudMessage:has-text("托管服务已变更")');
  assert.ok(await page.isDisabled('#cloudCreate'));
  await page.click('#assetCancel');
  await page.click('#toneDetail [data-op=manage]');
  await page.click('#cloudCreate:enabled');
  await page.waitForSelector('#toneDetail .tone-code:has-text("cloud-1")');
  const sent = await page.evaluate(() => calls.filter(c => ['read', 'clone'].includes(c.body.action))
    .map(c => [c.body.action, c.body.source, c.body.host_revision]));
  assert.deepEqual(sent, [['read', 'p:host', 'updated'], ['clone', 'p:host', 'updated']]);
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
  assert.equal(await page.isVisible('#sourceToggle'), false);
  assert.equal(await page.isVisible('#sourceOnline'), false);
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
  assert.deepEqual(calls.map(c => c.body.action || c.endpoint), ['tts/preview', 'config/save']);
  assert.equal(calls[0].body.custom_tts_model.id, 'remote');
  for (const v of [calls[0].body.voice_options, calls[1].body.voice_presets[0]]) {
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
  await page.waitForSelector('#toneDetail .sample-controls .preview-wave');
  await page.click('#myVoices');
  await page.click('.tone-tabs [data-op=create]');
  assert.equal(await page.isVisible('#voice-name'), true);
  assert.ok(await page.isDisabled('#saveVoice'));
  assert.match(await page.innerText('#model'), /添加语音服务/);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['read']);
});

test('mouse double click commits exactly once in both entry points, samples can be retried on mobile', async t => {
  const page = await library(t);
  await page.evaluate(() => {
    window.longPreview = true;
    const api = window.AstrBotPluginView, post = api.apiPost;
    let fail = true;
    api.apiPost = async (route, body) => {
      const result = await post(route, body);
      if (body.action === 'preview_sample' && fail) {
        fail = false;
        throw Error('样音不可用');
      }
      return result;
    };
  });
  for (const editor of [false, true]) {
    if (editor) {
      await page.click('#toneDetail [data-op=edit]');
      await page.fill('#voice-name', '保留的草稿');
      await page.fill('#words', '保留的台词');
      await page.click('#sourceToggle');
      await page.click('#sourceOnline');
    } else {
      await page.click('[data-op=online]');
      await page.selectOption('#onlineService', 'm:fish_audio');
    }
    await page.click('#onlineSearchBtn');
    const row = page.locator('.online-row .option-main');
    await row.click();
    const target = await row.elementHandle();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click('.online-play');
    if (!editor) await page.click('.online-play:has-text("重试")');
    await page.click('.online-play:has-text("暂停")');
    await page.setViewportSize({ width: 1200, height: 860 });
    assert.ok(await target.evaluate(button => button.isConnected));
    await row.dblclick();
    await page.waitForSelector('.online-panel', { state: 'detached' });
    if (!editor) assert.equal(await page.innerText('#toneDetail .tone-code span'), 'remote');
    else {
      assert.equal(await page.inputValue('#voiceId'), 'remote');
      assert.equal(await page.inputValue('#voice-name'), '保留的草稿');
      assert.equal(await page.inputValue('#words'), '保留的台词');
    }
  }
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action || c.endpoint)), [
    'discover', 'preview_sample', 'preview_sample', 'discover', 'preview_sample',
  ]);
});

test('pending gallery audio survives browsing and cannot reclaim playback from a sample', async t => {
  const page = await library(t);
  await page.evaluate(() => { window.longPreview = window.hold = true; });
  const browse = async () => {
    await page.click('#scriptPlay');
    await page.waitForFunction(() => !!window.finishRequest);
    await page.click('[data-op=online]');
    await page.selectOption('#onlineService', 'm:fish_audio');
    await page.click('#onlineSearchBtn');
    await page.click('.online-row .option-main');
  };
  await page.fill('#scriptText', '第一句');
  await browse();
  await page.evaluate(() => { finishRequest(); window.finishRequest = null; });
  await page.waitForSelector('.online-now:has-text("正在播放")');
  await page.click('#onlineBack');
  assert.match(await page.innerText('#scriptPlay'), /暂停/);
  await page.fill('#scriptText', '第二句');
  await browse();
  await page.click('.online-play');
  await page.waitForSelector('.online-play:has-text("暂停")');
  await page.evaluate(() => finishRequest());
  await page.waitForSelector('#scriptPlay:enabled', { state: 'attached' });
  assert.match(await page.innerText('.online-play'), /暂停/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#scriptPlay');
  assert.equal(await page.inputValue('#scriptText'), '第二句');
  assert.equal(await page.locator('.take-card').count(), 1);
  assert.doesNotMatch(await page.innerText('#scriptPlay'), /暂停/);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action || c.endpoint)), [
    'tts/preview', 'discover', 'tts/preview', 'discover', 'preview_sample',
  ]);
});
