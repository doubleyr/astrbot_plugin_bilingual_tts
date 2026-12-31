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
      if (body.action === 'read') return { audio: window.badMedia ? btoa('invalid') : recording(), mime: 'audio/wav' };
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
      if (body.action === 'preset') config.library.unshift({ ...body, id: 'manual' });
      if (body.action === 'delete') config.library = config.library.filter(t => t.id !== body.id);
      if (body.action === 'rename') config.library.find(t => t.id === body.id).name = body.name;
      if (body.action === 'transcript') config.library.find(t => t.id === body.id).transcript = body.text;
      if (['list', 'preset', 'delete', 'rename', 'transcript'].includes(body.action)) return { items: structuredClone(config.library) };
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

async function searchDirectory(page, source, keyword = '') {
  await page.fill('#findTone', keyword);
  if (source) await page.selectOption('#onlineSource', source);
  await page.click('[data-op=online]');
}

test('search stays local until explicitly requested, and returning keeps the filter, script and player', async t => {
  const page = await library(t);
  assert.equal(await page.isVisible('[data-op=online]'), false);
  await page.click('.tone-pick:has-text("第二项")');
  await page.fill('#scriptText', '试听草稿');
  await page.evaluate(() => { window.longPreview = true; });
  await page.click('#scriptPlay');
  await page.waitForSelector('#scriptPlay:has-text("暂停")');
  await page.click('#scriptPlay');
  await page.waitForSelector('#scriptPlay:has-text("继续")');
  await page.click('#filterTones');
  await page.click('[data-filter=source][value="m:fish_audio"]');
  await page.keyboard.press('Escape');
  await page.focus('#findTone');
  assert.equal(await page.innerText('[data-op=online]'), '浏览在线音色');
  assert.equal(await page.inputValue('#onlineSource'), 'm:fish_audio');
  await page.fill('#findTone', '第二');
  assert.match(await page.innerText('[data-op=online]'), /在线搜「第二」/);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.endpoint)), ['tts/preview']);
  await page.click('[data-op=online]');
  await page.waitForSelector('.tone-picker .online-row');
  assert.equal(await page.isVisible('#toneRows'), false);
  assert.equal(await page.isVisible('#toneDetail'), true);
  assert.equal(await page.inputValue('#toneSearch'), '第二');
  // An unrelated save can return a fresh copy of the same hosted services.
  await page.evaluate(async () => {
    const { updateProviders } = await import('./voice-directory.js');
    const { tts_providers } = await window.AstrBotPluginView.apiGet('config');
    updateProviders(tts_providers);
  });
  await page.fill('#toneSearch', '临时修改');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  assert.equal(await page.inputValue('#findTone'), '第二');
  assert.equal(await page.innerText('#toneDetail h3'), '第二项');
  assert.equal(await page.inputValue('#scriptText'), '试听草稿');
  assert.equal(await page.innerText('#scriptPlay'), '继续');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('btts.filters.tones')).source), 'm:fish_audio');
  assert.deepEqual(await page.evaluate(() => calls.slice(1).map(c => [c.body.action, c.body.source, c.body.query])),
    [['discover', 'm:fish_audio', '第二']]);
});

for (const pending of [false, true]) {
  test(`searching the same Fish ID keeps a ${pending ? 'pending' : 'playing'} audition when sample links change`, async t => {
    const page = await library(t);
    await page.evaluate(hold => {
      window.hold = hold;
      window.longPreview = true;
      const api = window.AstrBotPluginView, post = api.apiPost;
      api.apiPost = async (endpoint, body) => {
        const result = await post(endpoint, body);
        if (body.action !== 'discover') return result;
        return { items: [{ voice: 'same', name: '第二项', preview_url: window.sampleUrl }] };
      };
    }, pending);
    await page.click('.tone-pick:has-text("第二项")');
    await page.click('#scriptPlay');
    const progress = page.locator('#auditionStage .preview-wave input');
    if (pending) await page.waitForFunction(() => !!window.finishRequest);
    else await page.waitForFunction(() => document.querySelector('#auditionStage .preview-wave input').valueAsNumber > 0);
    const latest = 'https://sample.invalid/new';
    for (const url of pending ? [latest] : ['', 'https://sample.invalid/old', latest]) {
      const before = Number(await progress.inputValue());
      await page.evaluate(url => { window.sampleUrl = url; }, url);
      await searchDirectory(page, 'm:fish_audio', '第二');
      await page.waitForSelector('.online-row');
      await page.click('#doneToneAction');
      await page.waitForSelector('#toneAction', { state: 'detached' });
      assert.equal(await page.isVisible('#toneDetail [data-op=sample]'), !!url);
      if (pending) await page.evaluate(() => finishRequest());
      await page.waitForSelector('#scriptPlay:has-text("暂停")');
      assert.ok(Number(await progress.inputValue()) >= before);
    }
    assert.equal(await page.locator('.take-card').count(), 1);
    await page.click('#toneDetail [data-op=sample]');
    await page.waitForSelector('#toneDetail .sample-player input:enabled');
    assert.deepEqual(await page.evaluate(() => calls.filter(c => c.body.action !== 'discover')
      .map(c => c.body.url || c.endpoint)), ['tts/preview', latest]);
  });
}

test('a refreshed sample link waits for the current sample and leaves the next audition intact', async t => {
  const page = await library(t);
  await page.evaluate(() => {
    window.longPreview = true;
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (endpoint, body) => {
      const data = await post(endpoint, body);
      if (body.action === 'discover') {
        data.items[0].name = body.query;
        data.items[0].preview_url += '/' + body.query;
      }
      return data;
    };
  });
  await searchDirectory(page, 'm:fish_audio', 'first');
  await page.click('.online-row .option-main');
  await page.click('#toneApply');
  const play = page.locator('#toneDetail [data-op=sample]');
  await play.click();
  await page.waitForFunction(() => document.querySelector('#toneDetail .sample-player input').valueAsNumber > 0);
  await searchDirectory(page, 'm:fish_audio', 'second');
  await page.waitForSelector('.online-row');
  await page.click('#doneToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  assert.equal(await play.innerText(), '暂停');
  await page.click('#scriptPlay');
  await page.waitForSelector('#scriptPlay:has-text("暂停")');
  assert.equal(await page.innerText('#toneDetail h3'), 'second');
  assert.equal(await page.innerText('.take-card strong'), 'second');
  await play.click();
  await page.waitForSelector('#toneDetail [data-op=sample]:has-text("暂停")');
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.body.action !== 'discover')
    .map(c => c.body.url || c.endpoint)), ['https://sample.invalid/audio/first', 'tts/preview', 'https://sample.invalid/audio/second']);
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
  await searchDirectory(page, 'm:edge_tts');
  await page.fill('#toneSearch', '女声');
  assert.deepEqual(await page.locator('.online-row strong').allTextContents(), ['在线甲']);
  await page.click('.online-row .option-main');
  await page.click('#toneApply');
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

async function uploadRecording(page, fail = false) {
  await page.fill('#clipName', '新录音');
  await page.setInputFiles('#clipInput', {
    name: 'sample.wav', mimeType: 'audio/wav',
    buffer: Buffer.from('UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==', 'base64'),
  });
  assert.equal(await page.evaluate(() => calls.some(c => c.body.action === 'upload')), false);
  await page.click('#confirmUpload');
  if (fail) await page.waitForSelector('#toneAction .tone-msg:has-text("上传失败")');
  else await page.waitForSelector('#toneAction', { state: 'detached' });
}

test('uploading from a filtered recording list selects the new clip on the displayed cloud service', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  await page.selectOption('#toneDetail [data-service]', 'm:mimo');
  await page.click('#filterTones');
  await page.click('[data-filter=source][value="m:minimax"]');
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#toneDetail [data-service]'), 'm:mimo');
  await page.click('[data-op=upload]');
  assert.equal(await page.inputValue('#librarySource'), 'm:minimax');
  await uploadRecording(page);
  await page.waitForSelector('#toneDetail h3:has-text("新录音")');
  assert.equal(await page.inputValue('#toneDetail [data-service]'), 'm:minimax');
  assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '新录音');
  assert.match(await page.innerText('#toneDetail [data-op=clone]'), /云端创建/);
  assert.equal(await page.isVisible('#scriptPlay'), false);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('btts.filters.recordings')).source), 'm:minimax');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['upload']);
});

test('switching service in the upload dialog keeps compatible filters and previews the exact new recording', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  await page.selectOption('#toneDetail [data-service]', 'm:minimax');
  await page.click('#filterTones');
  await page.click('[data-filter=source][value="m:fish_audio"]');
  await page.click('[data-filter=status][value=ready]');
  await page.keyboard.press('Escape');
  await page.click('[data-op=upload]');
  assert.equal(await page.inputValue('#librarySource'), 'm:fish_audio');
  await page.selectOption('#librarySource', 'm:mimo');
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

test('failed uploads preserve the selection, and retry requires a fresh confirmation', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  await page.click('[data-op=upload]');
  await page.selectOption('#librarySource', 'm:minimax');
  await page.evaluate(() => { window.failUpload = true; });
  await uploadRecording(page, true);
  assert.equal(await page.inputValue('#clipName'), '新录音');
  await page.click('#doneToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '录音');
  assert.equal(await page.inputValue('#toneDetail [data-service]'), 'm:fish_audio');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['upload']);
});

test('recording actions open directly and only the confirmed changes are sent', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  await page.click('#toneDetail [data-op=transcript]');
  assert.equal(await page.locator('#toneList, #libraryValue, #cloneManager').count(), 0);
  await page.fill('#referenceText', '放弃修改');
  await page.click('#doneToneAction');
  await page.click('#discardTranscript [value=discard]');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  await page.click('#toneDetail [data-op=transcript]');
  assert.equal(await page.inputValue('#referenceText'), '原文');
  await page.fill('#referenceText', '新的原文');
  await page.click('#saveText');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  await page.click('#toneDetail [data-op=edit]');
  assert.equal(await page.inputValue('#voiceTranscript'), '新的原文');
  await page.click('#dialog .action [data-a=cancel]');
  await page.waitForSelector('#dialog', { state: 'hidden' });
  async function openMenu(op) {
    await page.click('#toneDetail .tone-menu summary');
    await page.click('#toneDetail [data-op=' + op + ']');
    await page.waitForSelector('#toneAction');
    assert.equal(await page.locator('#toneAction select, #toneAction .tabs').count(), 0);
  }
  await openMenu('rename');
  await page.fill('#toneName', '改名后的录音');
  await page.click('#confirmToneAction');
  await page.waitForSelector('#toneDetail h3:has-text("改名后的录音")');
  await openMenu('remove');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  assert.equal(await page.innerText('#toneDetail h3'), '改名后的录音');
  await openMenu('remove');
  await page.click('#confirmToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  assert.equal(await page.locator('.tone-row').count(), 0);
  assert.deepEqual(await page.evaluate(() => calls.map(c => [c.body.action, c.body.id])),
    [['transcript', 'clip'], ['rename', 'clip'], ['delete', 'clip']]);
});

for (const mobile of [false, true]) {
  test((mobile ? 'mobile' : 'desktop') + ' transcript editing keeps the original recording and seek position', async t => {
    const page = await library(t, mobile);
    await page.click('[data-op=recordings]');
    if (mobile) await page.click('.tone-more');
    const detail = mobile ? '#dialog .tone-sheet' : '#toneDetail';
    await page.click(detail + ' [data-op=sample]');
    const seek = page.locator(detail + ' .sample-player input');
    await page.waitForSelector(detail + ' .sample-player input:enabled');
    await seek.evaluate(input => {
      input.value = '200';
      input.dispatchEvent(new Event('input'));
    });
    await page.click(detail + ' [data-op=transcript]');
    const play = page.locator('#toneAction [data-op=sample]');
    const position = page.locator('#toneAction .sample-player input');
    assert.equal(await play.innerText(), '暂停');
    assert.ok(Number(await position.inputValue()) >= 195);
    await play.click();
    await page.waitForSelector('#toneAction [data-op=sample]:has-text("播放原声")');
    await page.fill('#referenceText', '一边听一边改');
    await page.keyboard.press('Escape');
    await page.click('#discardTranscript [value=continue]');
    assert.equal(await page.inputValue('#referenceText'), '一边听一边改');
    assert.ok(Number(await position.inputValue()) >= 195);
    assert.ok(await page.locator('#toneAction').evaluate(el => el.scrollWidth <= el.clientWidth));
    await play.click();
    await page.waitForSelector('#toneAction [data-op=sample]:has-text("暂停")');
    await page.click('#saveText');
    await page.waitForSelector('#toneAction', { state: 'detached' });
    assert.equal(await page.innerText(detail + ' [data-op=sample]'), '暂停');
    assert.ok(Number(await seek.inputValue()) >= 195);
    await page.click(detail + ' [data-op=transcript]');
    assert.equal(await page.inputValue('#referenceText'), '一边听一边改');
    await page.click('#closeToneAction');
    await page.waitForSelector('#toneAction', { state: 'detached' });
    assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['read', 'transcript']);
  });
}

test('the original player stays accessible when the transcript editor crosses the mobile breakpoint', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  await page.click('#toneDetail [data-op=sample]');
  await page.waitForSelector('#toneDetail .sample-player input:enabled');
  for (const [from, width, to] of [['#toneDetail', 390, '#dialog'], ['#dialog', 960, '#toneDetail']]) {
    await page.click(from + ' [data-op=transcript]');
    await page.setViewportSize({ width, height: 844 });
    await page.click('#closeToneAction');
    await page.waitForSelector('#toneAction', { state: 'detached' });
    await page.waitForSelector(to + ' [data-op=sample]:has-text("暂停")');
  }
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['read']);
});

test('transcript close, cancel, backdrop and Back all keep the draft until discarded', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  await page.click('#toneDetail [data-op=transcript]');
  await page.fill('#referenceText', '暂不保存');
  for (const close of [
    () => page.click('#closeToneAction'), () => page.click('#doneToneAction'),
    () => page.mouse.click(4, 4), () => page.evaluate(() => { location.hash = '/plans'; }),
  ]) {
    await close();
    await page.waitForSelector('#discardTranscript');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#discardTranscript', { state: 'detached' });
    assert.equal(await page.inputValue('#referenceText'), '暂不保存');
  }
  await page.click('#closeToneAction');
  await page.click('#discardTranscript [value=discard]');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  await page.click('[data-op=upload]');
  await page.fill('#referenceText', '准备导入');
  await page.click('#doneToneAction');
  await page.click('#discardTranscript [value=continue]');
  assert.equal(await page.inputValue('#referenceText'), '准备导入');
  await page.fill('#referenceText', '');
  await page.click('#doneToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  assert.deepEqual(await page.evaluate(() => calls), []);
});

test('the cloud dialog lets users replay the original without creating a voice', async t => {
  const page = await library(t, true);
  await page.click('[data-op=recordings]');
  await page.click('.tone-more');
  await page.click('#dialog [data-op=sample]');
  await page.waitForSelector('#dialog .sample-player input:enabled');
  await page.selectOption('#dialog [data-service]', 'm:minimax');
  assert.equal(await page.innerText('#dialog [data-op=sample]'), '暂停');
  await page.click('#dialog [data-op=clone]');
  await page.click('#toneAction [data-op=sample]:has-text("暂停")');
  await page.waitForSelector('#toneAction [data-op=sample]:has-text("播放原声")');
  await page.click('#doneToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  assert.ok(await page.isEnabled('#dialog .sample-player input'));
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['read']);
});

test('a mobile recording opened from the list keeps a visible player after editing', async t => {
  const page = await openSettings(t, fixture, false, config => {
    Object.assign(config.config.custom_tts_models[0], { protocol: 'stepfun', model: 'step-tts-2.5' });
    config.audio_profiles.stepfun = { formats: ['mp3'], rates: [0], cloning: 'cloud' };
    config.library = [{ id: 'clip', mime: 'audio/wav', name: '录音', size: 876 }];
  });
  await page.setViewportSize({ width: 320, height: 560 });
  await page.click('[data-page=studio]');
  await page.click('[data-op=recordings]');
  await page.click('.tone-row [data-op=clone]');
  await page.click('#toneAction [data-op=sample]');
  await page.waitForSelector('#toneAction .sample-player input:enabled');
  assert.ok(await page.locator('#toneAction').evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.fill('#stepfunText', '尚未提交');
  await page.click('#doneToneAction');
  await page.click('#discardTranscript [value=discard]');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  await page.click('#dialog [data-op=sample]:has-text("暂停")');
  await page.click('#dialog [data-op=clone]');
  await page.evaluate(() => { window.pending = true; });
  await page.fill('#stepfunText', '确认提交');
  await page.click('#cloudCreate');
  await page.waitForSelector('[aria-label="待确认的音色 ID"]');
  await page.click('#doneToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['read', 'read', 'clone']);
  assert.equal(await page.evaluate(() => calls.at(-1).body.sample_text), '确认提交');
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
  await page.waitForSelector('#dialog .sample-player input:enabled');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action || c.endpoint)), ['tts/preview', 'read']);
  await page.selectOption('#dialog [data-service]', 'm:edge_tts');
  assert.match(await page.innerText('#dialog option:checked'), /不支持克隆/);
  await page.selectOption('#dialog [data-service]', 'm:minimax');
  assert.match(await page.innerText('#dialog [data-op=clone]'), /云端创建/);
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
  assert.equal(await page.evaluate(() => calls.length), 2);
  await page.click('#dialog [data-a=ok]');
  await page.waitForSelector('#plans article.open');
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
  await searchDirectory(page, 'm:fish_audio');
  await page.click('.online-row .option-main');
  assert.equal(await page.locator('.online-row .sample-player').count(), 0);
  await page.click('#toneApply');
  await page.waitForSelector('#toneDetail h3:has-text("在线样本")');
  assert.equal(await page.locator('#toneRows [data-op=sample]').count(), 0);
  await page.click('#toneDetail [data-op=sample]');
  await page.waitForSelector('#toneDetail .sample-player input:enabled');
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.body.action !== 'list').map(c => c.body.action)),
    ['preset', 'discover', 'preview_sample']);
});

test('saved sample links survive another search only for local IDs on the same service', async t => {
  const page = await openSettings(t, fixture, false, config => {
    Object.assign(config.config.custom_tts_models[0], { protocol: 'fish_audio', model: 's1' });
    config.config.custom_tts_models.push({ id: 'other', name: '另一服务', protocol: 'fish_audio', model: 's1' });
    config.audio_profiles.fish_audio = { formats: ['mp3'], rates: [0], cloning: 'instant' };
    config.library = [
      { id: 'left', source: 'm:direct', voice: 'saved', name: '已存' },
      { id: 'right', source: 'm:other', voice: 'saved', name: '同 ID' },
    ];
  });
  await page.evaluate(() => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (route, body) => {
      const result = await post(route, body);
      if (body.action !== 'discover') return result;
      if (body.query === '冲突') return { conflict: true };
      if (body.query === '撤回') return { items: [{ voice: 'a' }] };
      return { items: body.query === '首轮' ? ['saved', 'a', 'temp'].map(voice =>
        ({ voice, preview_url: 'https://sample.invalid/' + voice })) : [] };
    };
  });
  async function search(query) {
    await searchDirectory(page, 'm:direct', query);
    await page.waitForSelector(query === '冲突' ? '.tone-error' : '#onlineSearchBtn:enabled');
    await page.click('#doneToneAction');
    await page.waitForSelector('#toneAction', { state: 'detached' });
    await page.fill('#findTone', '');
  }
  await page.click('[data-page=studio]');
  await page.click('.tone-pick:has-text("同 ID")');
  await search('首轮');
  await search('其他');
  await page.click('#filterTones');
  await page.click('#toneFilters [name=audio]');
  await page.keyboard.press('Escape');
  const names = page.locator('.tone-pick strong');
  assert.deepEqual(await names.allTextContents(), ['已存', 'a']);
  for (const row of await page.locator('.tone-pick').all()) {
    await row.click();
    await page.click('#toneDetail [data-op=sample]');
    await page.waitForSelector('#toneDetail .sample-player input:enabled');
  }
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.body.action !== 'list').map(c =>
    [c.body.action, c.body.source, c.body.url || ''])), [
    ['discover', 'm:direct', ''], ['discover', 'm:direct', ''],
    ['preview_sample', 'm:direct', 'https://sample.invalid/saved'],
    ['preview_sample', 'm:direct', 'https://sample.invalid/a'],
  ]);
  await search('撤回');
  await search('其他');
  assert.deepEqual(await names.allTextContents(), ['已存']);
  await search('冲突');
  assert.equal(await names.count(), 0);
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
  await searchDirectory(page, 'm:fish_audio');
  await page.click('.online-row .option-main');
  await page.click('#toneSelected [data-op=sample]');
  await page.waitForFunction(() => document.querySelector('#toneSelected input').valueAsNumber > 0);
  await page.selectOption('#onlineLang', 'ja');
  await page.waitForSelector('#toneList .tone-empty');
  assert.equal(await page.innerText('#toneSelected strong'), '在线样本');
  assert.match(await page.innerText('#toneSelected [data-op=sample]'), /暂停/);
  await page.click('#toneApply');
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
    await searchDirectory(page, 'm:direct', query);
    if (query === '空') await page.waitForSelector('#toneList .tone-empty:has-text("没有匹配")');
    else if (close === '#toneApply') await page.click('.online-row .option-main');
    else await page.waitForSelector('.online-row');
    await page.click(close);
    await page.waitForSelector('#toneAction', { state: 'detached' });
    await page.fill('#findTone', '');
  }
  await page.click('[data-page=studio]');
  await search('A', '#toneApply');
  await page.fill('#scriptText', '保留台词');
  await search('B', '#closeToneAction');
  assert.deepEqual(await page.locator('.tone-pick strong').allTextContents(), ['在线B']);
  assert.equal(await page.locator('.tone-row[aria-current=true]').count(), 0);
  assert.equal(await page.innerText('#toneDetail h3'), '在线A');
  await search('空', '#doneToneAction');
  assert.equal(await page.locator('.tone-row').count(), 0);
  await page.click('#myVoices');
  await page.click('#toneLibrary');
  assert.equal(await page.innerText('#toneDetail h3'), '在线A');
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card');
  await page.click('#toneDetail [data-op=edit]');
  assert.equal(await page.inputValue('#voiceId'), 'A');
  await page.click('#dialog .action [data-a=cancel]');
  // The queued close handler replaces the search input after the dialog hides.
  await page.waitForSelector('#dialog .studio-page', { state: 'detached' });
  await search('A', '#closeToneAction');
  assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '在线A');
  await search('B', '#toneApply');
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
  await page.click('#dialog [data-a=ok]');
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
  await searchDirectory(page, 'm:fish_audio');
  await page.click('.online-row .option-main');
  await page.click('#toneApply');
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
    await page.click('#toneDetail [data-op=clone]');
    await page.waitForSelector('#cloudCreate:enabled');
    assert.equal(await page.isVisible('#toneApply'), false);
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
  await page.click('#toneDetail .tone-menu summary');
  await page.click('#toneDetail [data-op=remove]');
  await page.click('#confirmToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  assert.equal(await page.locator('.tone-row:has-text("cloud-2")').count(), 0);
  assert.equal(await page.locator('.tone-row:has-text("cloud-1")').count(), 1);
});

test('a pending clone shows the returned ID without offering a previous selection', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  await page.selectOption('#toneDetail [data-service]', 'm:minimax');
  await page.click('#toneDetail [data-op=clone]');
  await page.click('#cloudCreate:enabled');
  await page.waitForSelector('#toneDetail .tone-code span:has-text("cloud-1")');
  await page.evaluate(() => { window.pending = true; });
  await page.click('[data-op=recordings]');
  await page.click('#toneDetail [data-op=clone]');
  await page.click('#cloudCreate:enabled');
  await page.waitForSelector('[aria-label="待确认的音色 ID"]');
  assert.equal(await page.inputValue('[aria-label="待确认的音色 ID"]'), 'cloud-2');
  assert.equal(await page.isVisible('#cloudCreate'), false);
  assert.equal(await page.isVisible('#toneApply'), false);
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
  assert.match(await page.innerText('#toneDetail [data-op=clone]'), /云端创建/);
  await page.click('#myVoices');
  assert.match(await page.innerText('#toneDetail'), /existing-id/);
  const calls = await page.evaluate(() => window.calls);
  assert.deepEqual(calls.map(c => c.body.action || c.endpoint), ['config/save']);
  assert.equal(calls[0].body.custom_tts_models[0].model, 'eleven_flash_v2_5');
  assert.equal(calls[0].body.custom_tts_models[0].api_key, 'rotated-key');
  assert.equal(calls[0].body.voice_presets[0].voice_id, 'existing-id');
  assert.equal(calls[0].body.voice_plans[0].preset_id, 'one');
});

test('rotating a key in either editor drops stale samples and waits for a manual search', async t => {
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
      const items = [{ voice: 'id-' + generation + '-' + body.page, name: '目录' + generation }];
      if (body.page === 1) items.push({ voice: 'kept', preview_url: 'https://sample.invalid/old' });
      return { items, has_more: body.page === 0, next_page: 1 };
    };
  });
  await page.click('[data-page=studio]');
  await searchDirectory(page, 'p:direct');
  await page.waitForSelector('.online-row');
  await page.selectOption('#librarySource', 'm:direct');
  await page.fill('#toneSearch', '查询词');
  await page.selectOption('#onlineLang', 'zh');
  await page.click('#onlineSearchBtn:enabled');
  await page.click('.online-more');
  await page.waitForSelector('.online-row:nth-child(2)');
  await page.click('#closeToneAction');
  await page.waitForSelector('.tone-row:has-text("其他服务")');
  await page.click('#myServices');
  await page.click('#toneLibrary');
  assert.equal(await page.locator('.tone-row:has-text("目录0")').count(), 2);
  await page.click('.tone-pick:has-text("手动预设")');
  await page.waitForSelector('#toneDetail [data-op=sample]');
  await page.click('.tone-row:has-text("手动预设") [data-op=edit]');
  await page.click('#dialog .connection [data-a=modify]');
  await page.fill('#key', 'first-rotation');
  await page.click('#dialog .action [data-a=ok]');
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  await page.click('#dialog .action [data-a=cancel]');
  await page.waitForSelector('#dialog', { state: 'hidden' });
  await page.waitForSelector('.tone-row:has-text("目录0")', { state: 'detached' });
  assert.equal(await page.locator('#toneDetail [data-op=sample]').count(), 0);
  assert.equal(await page.evaluate(() => calls.filter(c => c.body.action === 'discover').length), 3);
  await searchDirectory(page, 'm:direct', '第一次手动查询');
  await page.waitForFunction(() => !!window.finishFirst);
  await page.click('#closeToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  await page.click('#myServices');
  await page.click('[data-service="m:direct"] [data-edit]');
  await page.fill('#key', 'second-rotation');
  await page.click('#dialog .action [data-a=ok]');
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  await page.click('#toneLibrary');
  assert.equal(await page.evaluate(() => calls.filter(c => c.body.action === 'discover').length), 4);
  await searchDirectory(page, 'm:direct');
  await page.waitForSelector('.online-row:has-text("目录2")');
  await page.click('#closeToneAction');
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
  assert.deepEqual(calls[4].body, { ...calls[1].body, config_revision: 'saved-1', query: '第一次手动查询', language: '' });
  assert.deepEqual(calls[6].body, { ...calls[1].body, config_revision: 'saved-2', query: '', language: '' });
});

async function openCommunity(t, addResult = { target_changed: true, voice: 'original-id' }) {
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
      if (body.page === 1 && window.pageError) throw Error(window.pageError);
      if (body.page === 1) return { conflict: true };
      return { items: [{ voice: 'public', name: '社区音色', can_add: true, public_owner_id: 'owner' }],
        has_more: true, next_page: 1 };
    };
  }, addResult);
  await page.click('[data-page=studio]');
  await searchDirectory(page, 'm:direct', '示例词');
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

test('pagination errors keep the first page and its selection on the same connection', async t => {
  const page = await openCommunity(t);
  await page.click('.online-row .option-main');
  for (const error of ['鉴权失败（HTTP 401）', '在线查询超时']) {
    await page.evaluate(message => { window.pageError = message; }, error);
    await page.click('.online-more');
    await page.waitForSelector('.online-more:enabled');
    assert.equal(await page.innerText('.tone-error'), error);
    assert.equal(await page.inputValue('#toneSearch'), '示例词');
    assert.equal(await page.innerText('.online-row [aria-pressed=true] strong'), '社区音色');
    assert.equal(await page.innerText('#toneSelected small'), 'public');
  }
  await page.click('#toneApply');
  await page.waitForSelector('#toneDetail h3:has-text("社区音色")');
});

test('a stale page drops the previous search and directory on a pagination conflict', async t => {
  const page = await openCommunity(t);
  await page.click('.online-row .option-main');
  await page.click('.online-more');
  await page.waitForSelector('.tone-error:has-text("刷新页面")');
  assert.equal(await page.inputValue('#toneSearch'), '');
  assert.equal(await page.isVisible('#toneSelected'), false);
  assert.equal(await page.isDisabled('#toneApply'), true);
  assert.equal(await page.locator('.online-row, .online-more').count(), 0);
  assert.doesNotMatch(await page.innerText('#toneSelected'), /社区音色/);
  await page.click('#closeToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  assert.doesNotMatch(await page.innerText('#toneRows'), /社区音色|public/);
});

test('an inline search conflict immediately revokes a private online audition until another tone is chosen', async t => {
  const page = await library(t);
  await page.evaluate(() => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    let changed = false;
    api.apiPost = async (endpoint, body) => {
      const result = await post(endpoint, body);
      if (body.action !== 'discover') return result;
      if (changed) return { conflict: true };
      if (body.scope !== 'self') return { items: [] };
      changed = true;
      return { items: [{ voice: 'private-A', name: '账号 A 私有音色' }] };
    };
  });
  await searchDirectory(page, 'm:fish_audio');
  await page.waitForSelector('#onlineSearchBtn:enabled');
  await page.selectOption('#onlineScope', 'self');
  await page.click('.online-row .option-main');
  await page.click('#toneApply');
  await page.waitForSelector('#toneDetail h3:has-text("账号 A 私有音色")');
  await page.fill('#scriptText', '保留台词');
  assert.equal(await page.isVisible('#scriptPlay:enabled'), true);

  await searchDirectory(page, 'm:fish_audio');
  await page.waitForSelector('#toneAction .tone-error:has-text("刷新页面")');
  const previews = () => page.evaluate(() => calls.filter(c => c.endpoint === 'tts/preview').map(({ body }) =>
    [body.custom_tts_model?.id, body.voice_options?.voice_id, body.text]));
  // Keep the inline panel open. A fallback voice would send the text to the wrong target too.
  if (await page.isVisible('#scriptPlay:enabled')) await page.click('#scriptPlay');
  assert.deepEqual(await previews(), []);
  assert.doesNotMatch(await page.innerText('#toneDetail'), /账号 A 私有音色|private-A/);
  assert.equal(await page.isDisabled('#toneApply'), true);
  await page.click('#doneToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  assert.doesNotMatch(await page.innerText('#toneRows'), /账号 A 私有音色|private-A/);
  assert.equal(await page.locator('.tone-row[aria-current=true], #toneDetail #scriptPlay:enabled').count(), 0);
  await page.click('.tone-pick:has-text("第二项")');
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card');
  assert.deepEqual(await previews(), [['fish_audio', 'same', '保留台词']]);
});

test('a shared config conflict on another direct service revokes a private tone and its unsaved editor draft', async t => {
  const page = await library(t);
  await page.evaluate(() => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (endpoint, body) => {
      const result = await post(endpoint, body);
      return body.action === 'discover' && body.source === 'm:minimax' ? { conflict: true } : result;
    };
  });
  await searchDirectory(page, 'm:fish_audio');
  await page.click('.online-row .option-main');
  await page.click('#toneApply');
  await page.waitForSelector('#toneDetail h3:has-text("在线样本")');
  await page.click('#toneDetail [data-op=edit]');
  await page.fill('#words', '草稿试听');
  await page.click('#play');
  await page.waitForSelector('#recentTakes:visible');
  await page.click('#dialog .action [data-a=cancel]');
  // The dialog hides before its close handler remounts the gallery and search input.
  await page.waitForSelector('#takes .take-card:has-text("草稿试听")');
  await searchDirectory(page, 'm:minimax');
  await page.waitForSelector('#toneAction .tone-error:has-text("刷新页面")');
  assert.equal(await page.locator('#toneDetail #scriptPlay').count(), 0);
  await page.click('#doneToneAction');
  await page.click('.tone-pick:has-text("第二项")');
  await page.click('#takes [data-reuse]');
  await page.waitForSelector('#toast:has-text("已失效")');
  assert.equal(await page.isVisible('#voiceId'), false);
  assert.equal(await page.evaluate(() => calls.filter(c => c.endpoint === 'tts/preview').length), 1);
});

test('a filter conflict cannot turn an online pick into a manual ID or change the next preview', async t => {
  const page = await library(t);
  await page.evaluate(() => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (endpoint, body) =>
      body.action === 'discover' && body.language ? { conflict: true } : post(endpoint, body);
  });
  await page.click('.tone-pick:has-text("第二项")');
  await searchDirectory(page, 'm:fish_audio');
  await page.click('.online-row .option-main');
  assert.equal(await page.innerText('#toneSelected small'), 'remote');
  await page.selectOption('#onlineLang', 'ja');
  await page.waitForSelector('.tone-error:has-text("刷新页面")');
  assert.equal(await page.isVisible('#toneSelected'), false);
  assert.equal(await page.isDisabled('#toneApply'), true);
  assert.equal(await page.locator('#addTone').count(), 0);
  assert.equal(await page.innerText('#toneDetail h3'), '第二项');
  assert.equal(await page.isEnabled('#scriptPlay'), true);
  await page.click('#doneToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  assert.doesNotMatch(await page.innerText('#toneRows'), /在线样本|remote/);
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card');
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.endpoint !== 'library').map(({ endpoint, body }) =>
    [endpoint, body.custom_tts_model?.id, body.voice_options?.voice_id])), [['tts/preview', 'fish_audio', 'same']]);
});

test('a conflict clears online results without blocking an explicit manual ID', async t => {
  const page = await openCommunity(t);
  await page.click('.online-row .option-main');
  assert.equal(await page.locator('#libraryValue, #addTone, #cloneManager, #clips').count(), 0);
  await page.click('.online-more');
  await page.waitForSelector('.tone-error:has-text("刷新页面")');
  await page.click('#doneToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  await page.click('[data-op=manual]');
  await page.fill('#manualId', 'public');
  await page.click('#dialog [data-a=ok]');
  await page.waitForSelector('#toneDetail h3:has-text("public")');
  assert.doesNotMatch(await page.innerText('#toneRows'), /社区音色/);
});

test('a conflict while adding a shared voice also drops the online pick', async t => {
  const page = await openCommunity(t, { conflict: true });
  await page.click('.online-row .option-main');
  await page.click('.online-add-account');
  await page.waitForSelector('.tone-msg:has-text("本次操作已取消")');
  assert.equal(await page.isVisible('#toneSelected'), false);
  assert.equal(await page.isDisabled('#toneApply'), true);
});

test('a shared ID from a replaced connection is copyable without replacing the selection', async t => {
  const page = await openCommunity(t);
  const previous = await page.innerText('#toneDetail h3');
  await page.click('.online-row .option-main');
  await page.click('.online-add-account');
  await page.waitForSelector('.tone-msg:has-text("连接已变更")');
  assert.equal(await page.locator('.online-row').count(), 0);
  assert.equal(await page.inputValue('.tone-msg input[readonly]'), 'original-id');
  assert.equal(await page.innerText('#toneDetail h3'), previous);
  assert.doesNotMatch(await page.innerText('.tone-msg'), /本地保存失败/);
});

test('a pending key blocks discovery and a failed manual search does not undo the save', async t => {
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
  await searchDirectory(page, 'm:direct');
  await page.waitForSelector('.tone-error:has-text("请先保存语音服务")');
  assert.equal(await page.evaluate(() => calls.some(c => c.body.action === 'discover')), false);
  await page.click('#closeToneAction');
  await page.evaluate(() => ack());
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  assert.equal(await page.evaluate(() => calls.some(c => c.body.action === 'discover')), false);
  assert.match(await page.innerText('#toneRows'), /手动预设/);
  await searchDirectory(page, 'm:direct');
  await page.waitForSelector('.tone-error:has-text("无法连接")');
  assert.equal(await page.getAttribute('#sync', 'data-state'), 'saved');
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

test('a hosted connection update clears the open online choice before it can be applied', async t => {
  const page = await pendingHostUpdate(t);
  await searchDirectory(page, 'p:host');
  await page.click('.online-row .option-main');
  assert.equal(await page.innerText('#toneSelected small'), 'remote');
  await page.evaluate(() => ack());
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  assert.equal(await page.isVisible('#toneSelected'), false);
  assert.equal(await page.isDisabled('#toneApply'), true);
  assert.equal(await page.locator('.online-row').count(), 0);
  assert.match(await page.innerText('#toneList'), /托管服务已变更/);
  assert.equal(await page.evaluate(() => calls.filter(c => c.body.action === 'discover').length), 1);
});

async function privateFishTone(t, { select = true, direct = false } = {}) {
  const source = direct ? 'm:direct' : 'p:host';
  const initial = direct ? 'plans' : 'A';
  const page = await openSettings(t, fixture, false, config => {
    const fish = { protocol: 'fish_audio', model: 's1' };
    if (direct) Object.assign(config.config.custom_tts_models[0], fish);
    else config.tts_providers = [{ ...fish, id: 'host', revision: initial }];
    config.audio_profiles.fish_audio = { formats: ['mp3'], rates: [0], cloning: 'instant' };
    config.library = [{ id: 'local', source, voice: 'saved', name: '本地预设' }];
  });
  await page.evaluate(initial => {
    const api = window.AstrBotPluginView, get = api.apiGet, post = api.apiPost;
    window.revision = initial;
    api.apiGet = async (endpoint, body) => {
      const config = await get(endpoint, body);
      calls.push({ endpoint, body: { ...body, revision } });
      if (body?.providers_only && config.tts_providers.length) config.tts_providers[0].revision = revision;
      return config;
    };
    api.apiPost = async (endpoint, body) => {
      // As in the API, requests from older clients omit the optional revision.
      if (endpoint === 'tts/preview' && 'config_revision' in body && body.config_revision !== revision) {
        calls.push({ endpoint, body: structuredClone(body) });
        return { conflict: true };
      }
      const result = await post(endpoint, body);
      if (body.action !== 'discover') return result;
      return { items: body.scope === 'self' ? [{ voice: 'private-A', name: '私有音色 A' }] : [] };
    };
  }, initial);
  await page.click('[data-page=studio]');
  await searchDirectory(page, source);
  await page.waitForSelector('#onlineSearchBtn:enabled');
  await page.selectOption('#onlineScope', 'self');
  await page.click('.online-row .option-main');
  if (select) {
    await page.click('#toneApply');
    await page.waitForSelector('#toneDetail h3:has-text("私有音色 A")');
  }
  const requests = () => page.evaluate(() => calls.map(({ endpoint, body }) => {
    if (endpoint === 'tts/preview') {
      const { host_revision, voice_id } = body.voice_options;
      return body.custom_tts_model ? [endpoint, body.custom_tts_model.id, body.config_revision, voice_id]
        : [endpoint, body.tts_provider_id, host_revision, voice_id];
    }
    return [endpoint, body.action || body.providers_only, body.config_revision || body.host_revision || body.revision];
  }));
  const expected = [['library', 'discover', initial], ['library', 'discover', initial]];
  const preview = ['tts/preview', direct ? 'direct' : 'host', initial, 'private-A'];
  // Only the next direct preview or providers_only lookup can observe the other tab's change.
  const replaceHost = () => page.evaluate(() => { window.revision = 'B'; });
  return {
    page, requests, expected, replaceHost, direct,
    success: direct ? [preview] : [['config', '1', 'A'], preview],
    rejected: direct ? preview : ['config', '1', 'B'],
  };
}

function testPrivatePreview(title, run) {
  for (const service of ['hosted', 'direct']) {
    test(title(service), async t => run(await privateFishTone(t, { direct: service === 'direct' })));
  }
}

for (const regenerate of [false, true]) {
  const action = regenerate ? 'regeneration' : 'first synthesis';
  testPrivatePreview(s => `a live revision check protects a private ${s} tone on ${action}`, async setup => {
    const { page, requests, expected, replaceHost, success, rejected } = setup;
    let cached, beforeReplay;
    if (regenerate) {
      await page.click('#scriptPlay');
      await page.waitForSelector('#scriptPlay:has-text("回放")');
      cached = await page.getAttribute('.take-download', 'href');
      beforeReplay = await requests();
      expected.push(...success);
    }
    await replaceHost();
    await page.click('#scriptPlay');
    if (regenerate) {
      await page.waitForSelector('#scriptPlay:has-text("回放")');
      await page.click('.preview-regenerate summary');
      assert.deepEqual(await requests(), beforeReplay);
      await page.click('.preview-regenerate button');
    }
    await page.waitForFunction(() => !document.querySelector('#scriptPlay[aria-busy=true]'));
    expected.push(rejected);
    assert.deepEqual(await requests(), expected);
    assert.equal(await page.locator('.tone-row[aria-current=true], #toneDetail #scriptPlay:enabled').count(), 0);
    assert.doesNotMatch(await page.innerText('#toneRows'), /私有音色 A|private-A/);
    await page.click('.tone-pick:has-text("本地预设")');
    assert.equal(await page.locator('#takes .take-card').count(), regenerate ? 1 : 0);
    if (regenerate) {
      await page.click('#takes [data-replay]');
      assert.match(cached, /^blob:/);
      assert.equal(await page.getAttribute('#resultDownload', 'href'), cached);
      const download = page.waitForEvent('download');
      await page.click('#takes .take-download');
      assert.equal(await (await download).failure(), null);
      assert.deepEqual(await requests(), expected);
    }
  });
}

test('the online preset shortcut checks the selected host before saving a private ID', async t => {
  const { page, requests, expected, replaceHost } = await privateFishTone(t, { select: false });
  await replaceHost();
  await page.click('.online-save-preset');
  await page.waitForSelector('.tone-error:has-text("刷新")');
  assert.deepEqual(await requests(), [...expected, ['config', '1', 'B']]);
  assert.equal(await page.locator('.online-row').count(), 0);
  assert.equal(await page.isDisabled('#toneApply'), true);
});

test('a private tone reused from history keeps its source after an empty search', async t => {
  const { page, replaceHost } = await privateFishTone(t);
  await page.click('#scriptPlay');
  await page.waitForSelector('#takes .take-card');
  await page.click('.tone-pick:has-text("本地预设")');
  await searchDirectory(page, 'p:host');
  await page.waitForSelector('#toneList:has-text("没有匹配")');
  await page.click('#doneToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  await page.click('#takes [data-reuse]');
  assert.equal(await page.inputValue('#voiceId'), 'private-A');
  await replaceHost();
  await page.click('#saveVoice');
  await page.waitForSelector('#error:has-text("已失效")');
  assert.equal(await page.inputValue('#voiceId'), '');
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.endpoint === 'config/save' ||
    c.endpoint === 'tts/preview').map(c => c.endpoint)), ['tts/preview']);
});

test('only the first save of a temporary hosted voice carries the directory revision', async t => {
  const { page, replaceHost } = await privateFishTone(t);
  await page.click('#toneDetail [data-op=edit]');
  await page.click('#saveVoice');
  await page.waitForSelector('#dialog .studio-page', { state: 'detached' });
  await replaceHost();
  await page.click('#toneDetail [data-op=edit]');
  await page.fill('#voice-name', '新名称');
  await page.click('#saveVoice');
  await page.waitForSelector('#dialog .studio-page', { state: 'detached' });
  assert.deepEqual(await page.evaluate(() => calls.slice(2).map(({ endpoint, body }) => {
    const v = body.voice_presets?.at(-1);
    return v ? [endpoint, v.voice_id, v.host_revision] : [endpoint, body.revision];
  })), [['config', 'A'], ['config/save', 'private-A', 'A'], ['config/save', 'private-A', undefined]]);
});

testPrivatePreview(s => `an unconfirmed ${s} save cannot turn a private ID into a local preview target`, async setup => {
  const { page, requests, rejected, replaceHost, direct } = setup;
  await page.evaluate(() => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (endpoint, body) => {
      const result = await post(endpoint, body);
      if (endpoint === 'config/save') return { conflict: true };
      return result;
    };
  });
  await page.click('#toneDetail [data-op=edit]');
  await page.click('#saveVoice');
  await page.waitForSelector('#dialog .studio-page', { state: 'detached' });
  await page.waitForSelector('#failure');
  await replaceHost();
  await page.click('#scriptPlay');
  await page.waitForSelector('#toast:has-text("已失效")');
  const previews = (await requests()).filter(([endpoint]) => endpoint === 'tts/preview');
  assert.deepEqual(previews, direct ? [rejected] : []);
  assert.equal(await page.locator('#takes .take-card').count(), 0);
});

test('a delayed provider check cannot overwrite a newer manual ID or commit a cancelled editor', async t => {
  const { page, requests, expected } = await privateFishTone(t);
  await page.click('#toneDetail [data-op=edit]');
  await page.evaluate(() => {
    const api = window.AstrBotPluginView, get = api.apiGet;
    api.apiGet = async (...args) => {
      const result = await get(...args);
      await new Promise(resolve => { window.releaseCheck = resolve; });
      return result;
    };
  });
  for (const cancel of [false, true]) {
    await page.click('#saveVoice');
    await page.waitForFunction(() => !!window.releaseCheck);
    if (cancel) await page.click('#dialog .action [data-a=cancel]');
    else await page.fill('#voiceId', 'manual');
    await page.evaluate(() => { releaseCheck(); delete window.releaseCheck; });
    if (!cancel) {
      await page.waitForSelector('#saveVoice:enabled');
      assert.equal(await page.inputValue('#voiceId'), 'manual');
      await page.fill('#voiceId', 'private-A');
    }
    expected.push(['config', '1', 'A']);
  }
  await page.waitForSelector('#dialog .studio-page', { state: 'detached' });
  assert.deepEqual(await requests(), expected);
});

for (const leaving of [false, true]) {
  test('a stale private tone cannot be saved without preview ' + (leaving ? 'on exit' : 'in the editor'), async t => {
    const { page, requests, expected, replaceHost } = await privateFishTone(t);
    await page.click('#toneDetail [data-op=edit]');
    await page.fill('#voice-name', '保留这份草稿');
    await replaceHost();
    if (leaving) {
      await page.keyboard.press('Escape');
      await page.click('#leaveVoice [value=save]');
    } else await page.click('#saveVoice');
    await page.waitForFunction(() => calls.some(c => c.endpoint === 'config/save' || c.body.providers_only));
    expected.push(['config', '1', 'B']);
    assert.deepEqual(await requests(), expected);
    await page.waitForSelector('#error:has-text("已失效")');
    assert.equal(await page.inputValue('#voiceId'), '');
    assert.equal(await page.inputValue('#voice-name'), '保留这份草稿');
    assert.equal(await page.isDisabled('#play'), true);
    await page.click('#voiceId');
    assert.equal(await page.locator('#knownTones [title="private-A"]').count(), 0);
    await page.click('#knownTones [title="saved"]');
    await page.click('#saveVoice');
    await page.waitForSelector('#dialog', { state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => calls.filter(c => c.endpoint === 'config/save')
      .map(c => c.body.voice_presets.at(-1).voice_id)), ['saved']);
    assert.equal(await page.evaluate(() => calls.some(c => c.endpoint === 'tts/preview')), false);
  });
}

testPrivatePreview(s => `a live revision check clears a private ${s} ID on preview and keeps it out of a later save`, async setup => {
  const { page, requests, expected, replaceHost, rejected } = setup;
  await page.click('#toneDetail [data-op=edit]');
  const service = await page.innerText('#model');
  assert.equal(await page.inputValue('#voiceId'), 'private-A');
  await replaceHost();
  await page.click('#play');
  await page.waitForFunction(() => !document.querySelector('#play[aria-busy=true]'));
  expected.push(rejected);
  assert.deepEqual(await requests(), expected);
  assert.match(await page.innerText('#error'), /已失效/);
  assert.equal(await page.innerText('#model'), service);
  assert.equal(await page.inputValue('#voiceId'), '');
  assert.equal(await page.isDisabled('#play'), true);
  await page.click('#saveVoice');
  assert.equal(await page.isVisible('#voiceId'), true);
  assert.match(await page.innerText('#error'), /选择有效音色/);
  assert.deepEqual(await requests(), expected);
  await page.click('#dialog .action [data-a=cancel]');
  await page.waitForSelector('#toneDetail .catalog-empty');
  assert.equal(await page.locator('.tone-row[aria-current=true]').count(), 0);
  assert.doesNotMatch(await page.innerText('#toneRows'), /私有音色 A|private-A/);
});

test('a replaced host revokes the outer audition but keeps a different directory and cached audio usable', async t => {
  const page = await openSettings(t, fixture, false, config => {
    const fish = { id: 'direct', protocol: 'fish_audio', model: 'model' };
    Object.assign(config.config.custom_tts_models[0], fish);
    config.tts_providers = [{ ...fish, revision: 'initial' }];
    config.audio_profiles.fish_audio = { formats: ['mp3'], rates: [0] };
    config.library = [];
  });
  await page.click('[data-page=studio]');
  await searchDirectory(page, 'p:direct');
  await page.click('.online-row .option-main');
  await page.click('#toneApply');
  await page.waitForSelector('#toneDetail h3:has-text("在线样本")');
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card');
  await page.click('.preview-regenerate summary');
  await searchDirectory(page, 'm:direct');
  await page.click('.online-row .option-main');
  // Both services expose the same ID. Only the host used by the inspector changed.
  await page.evaluate(async () => {
    const { updateProviders } = await import('./voice-directory.js');
    const { tts_providers } = await window.AstrBotPluginView.apiGet('config');
    updateProviders([{ ...tts_providers[0], revision: 'changed' }]);
  });
  assert.equal(await page.locator('#toneDetail :is(#scriptPlay, .preview-regenerate, [data-op=sample], [data-op=edit])').count(), 0);
  assert.equal(await page.innerText('#toneSelected small'), 'remote');
  await page.click('#toneApply');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  await page.click('#takes [data-replay]');
  assert.match(await page.getAttribute('#resultDownload', 'href'), /^blob:/);
  await page.click('#takes [data-reuse]');
  await page.waitForSelector('#toast:has-text("已失效")');
  assert.equal(await page.isVisible('#voiceId'), false);
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.endpoint === 'tts/preview')
    .map(c => [c.body.tts_provider_id, c.body.voice_options.voice_id])), [['direct', 'remote']]);
});

test('a hosted clone dialog keeps its opening revision even when a save supplies a newer provider', async t => {
  const page = await pendingHostUpdate(t);
  await page.click('[data-op=recordings]');
  await page.selectOption('#toneDetail [data-service]', 'p:host');
  await page.click('#toneDetail [data-op=clone]');
  await page.waitForSelector('#cloudCreate:enabled');
  await page.evaluate(() => ack());
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  await page.click('#cloudCreate');
  await page.waitForSelector('.tone-msg:has-text("托管服务已变更")');
  await page.click('#closeToneAction');
  await page.click('#toneDetail [data-op=clone]');
  await page.click('#cloudCreate:enabled');
  await page.waitForSelector('#toneDetail .tone-code span:has-text("cloud-1")');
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
  assert.equal(await page.locator('#toneSelect, #clips, #resetTone').count(), 0);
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
  await page.waitForSelector('#toneDetail .sample-player input:enabled');
  await page.click('#myVoices');
  await page.click('.tone-tabs [data-op=create]');
  assert.equal(await page.isVisible('#voice-name'), true);
  assert.ok(await page.isDisabled('#saveVoice'));
  assert.match(await page.innerText('#model'), /添加语音服务/);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['read']);
});

test('following a voice, its source and its plan on mobile is read only and preserves the script', async t => {
  const page = await library(t, true);
  await page.click('#dockToggle');
  await page.fill('#scriptText', '保留这句');
  await page.click('#dockToggle');
  await page.click('#myVoices');
  await page.click('.tone-more');
  assert.match(await page.innerText('#dialog .voice-values'), /MP3/);
  await page.click('#dialog [data-op=parent]');
  await page.waitForSelector('#dialog [data-child]');
  assert.equal(await page.innerText('#dialog .tone-code'), 'a');
  assert.equal(await page.innerText('#dialog [data-child] strong'), '声音');
  await page.click('#dialog [data-child]');
  await page.waitForSelector('#dialog [data-plan]');
  assert.equal(await page.inputValue('#scriptText'), '保留这句');
  await page.click('#dialog [data-plan]');
  await page.waitForSelector('#plans article.open .fold:focus');
  assert.deepEqual(await page.evaluate(() => calls), []);
});

test('manual lookup uses the service and exact ID, and returns from recordings without duplicating the tone', async t => {
  const page = await library(t);
  await page.fill('#findTone', 'same');
  await page.click('[data-op=recordings]');
  await page.click('[data-op=manual]');
  await page.fill('#manualId', 'same');
  await page.selectOption('#manualSource', 'm:fish_audio');
  assert.match(await page.innerText('#manualHint'), /第二项/);
  assert.ok(await page.isDisabled('#manualName'));
  await page.click('#dialog [data-a=ok]');
  await page.waitForSelector('#toneDetail h3:has-text("第二项")');
  assert.equal(await page.inputValue('#findTone'), 'same');
  assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '第二项');
  assert.deepEqual(await page.evaluate(() => calls), []);
});

test('dropping a recording stages a local preview, cancellation sends no audio, and confirmation uploads once', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  const drop = () => page.locator('.recording-upload').evaluate(zone => {
    const dataTransfer = new DataTransfer();
    const bytes = Uint8Array.from(atob('UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA=='), c => c.charCodeAt(0));
    dataTransfer.items.add(new File([bytes], '原稿.wav', { type: 'audio/wav' }));
    zone.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true }));
  });
  await drop();
  assert.equal(await page.inputValue('#clipName'), '原稿');
  assert.match(await page.getAttribute('#clipPreview', 'src'), /^blob:/);
  await page.click('#doneToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.body.action !== 'list')), []);
  await drop();
  await page.fill('#clipName', '最终稿');
  await page.click('#confirmUpload');
  await page.waitForSelector('#toneDetail h3:has-text("最终稿")');
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.body.action !== 'list')
    .map(c => [c.body.action, c.body.name])), [['upload', '最终稿']]);
});

test('original recording uses its own seek bar and competes with synthesis for one player', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  const sample = '#toneDetail .sample-player';
  await page.click(sample + ' button');
  await page.waitForSelector(sample + ' input:enabled');
  await page.press(sample + ' input', 'End');
  await page.waitForFunction(() => document.querySelector('.sample-player [data-elapsed]').textContent === '0:12');
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card');
  assert.ok(await page.isDisabled(sample + ' input'));
  await page.click(sample + ' button');
  await page.waitForSelector(sample + ' input:enabled');
  assert.ok(await page.isDisabled('#auditionStage .preview-wave input'));
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action || c.endpoint)), ['read', 'tts/preview']);
});

test('retrying an unreadable recording fetches fresh audio without synthesizing', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  const sample = page.locator('#toneDetail .sample-player');
  await page.evaluate(() => { window.badMedia = true; });
  await sample.locator('button').click();
  await sample.getByText('原声无法播放，请重试。').waitFor();
  await page.evaluate(() => { window.badMedia = false; });
  await sample.locator('button').click();
  await sample.locator('input:enabled').waitFor();
  assert.equal(await sample.locator('[role=status]').textContent(), '');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['read', 'read']);
});

test('presets from a removed service keep their ID and never enter another service’s editor', async t => {
  const page = await openSettings(t, fixture, false, config => {
    config.library = [{ id: 'old', source: 'm:gone', name: '旧预设', voice: 'unavailable-id' }];
  });
  await page.click('[data-page=studio]');
  await page.click('.tone-pick:has-text("旧预设")');
  assert.equal(await page.innerText('#toneDetail .tone-code span'), 'unavailable-id');
  assert.match(await page.innerText('#toneDetail'), /原服务不可用/);
  assert.equal(await page.locator('#scriptPlay, #toneDetail [data-op=edit]').count(), 0);
  await page.click('#myVoices');
  await page.click('#toneDetail [data-op=edit]');
  await page.click('#voiceId');
  assert.doesNotMatch(await page.innerText('#knownTones'), /旧预设|unavailable-id/);
  assert.equal(await page.locator('#toneSelect, #cloneManager, #addPart').count(), 0);
  assert.deepEqual(await page.evaluate(() => calls), []);
});

test('extra language filters reopen on the selection, and recorded voices filter by their bound service', async t => {
  const page = await openSettings(t, fixture, false, config => {
    config.config.custom_tts_models.push({ id: 'edge', name: 'Edge TTS', protocol: 'edge_tts' },
      { id: 'fish', name: 'Fish', protocol: 'fish_audio' });
    config.audio_profiles.edge_tts = { formats: ['mp3'], rates: [0], cloning: 'none' };
    config.audio_profiles.fish_audio = { formats: ['mp3'], rates: [0], cloning: 'instant' };
    config.library = [
      { id: 'rec-1', mime: 'audio/wav', name: '已用录音', transcript: '原话', size: 876 },
      { id: 'rec-2', mime: 'audio/wav', name: '空闲录音', size: 876 },
    ];
    config.routing.voice_presets = [{ id: 'one', name: '讲解', active_custom_tts_id: 'fish', sample_id: 'rec-1' }];
  });
  await page.click('[data-page=studio]');
  await page.click('#filterTones');
  await page.click('#moreLanguages');
  await page.click('[data-filter=language][value="方言"]');
  assert.ok(await page.locator('.tone-row').count() > 0);
  await page.keyboard.press('Escape');
  await page.click('#filterTones');
  assert.equal(await page.getAttribute('#moreLanguages', 'aria-expanded'), 'true');
  await page.click('#toneFilters .primary');
  await page.click('[data-op=recordings]');
  await page.fill('#findTone', 'rec-2');
  assert.deepEqual(await page.locator('.tone-pick strong').allTextContents(), ['空闲录音']);
  await page.fill('#findTone', '');
  await page.click('#filterTones');
  await page.click('[data-filter=status][value=linked]');
  assert.deepEqual(await page.locator('.tone-pick strong').allTextContents(), ['已用录音']);
  await page.click('[data-filter=source][value="m:edge"]');
  assert.equal(await page.locator('.tone-row').count(), 0);
  await page.click('[data-filter=source][value="m:fish"]');
  assert.deepEqual(await page.locator('.tone-pick strong').allTextContents(), ['已用录音']);
  assert.deepEqual(await page.evaluate(() => calls), []);
});

test('uploading with a transcript retries only the failed text write', async t => {
  const page = await library(t, true);
  await page.evaluate(() => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (endpoint, body) => {
      if (body.action === 'transcript' && !window.failedOnce) {
        window.failedOnce = true;
        return { error: '写入失败' };
      }
      return post(endpoint, body);
    };
  });
  await page.click('[data-op=recordings]');
  await page.click('[data-op=upload]');
  await page.fill('#referenceText', '录音里的台词');
  await page.setInputFiles('#clipInput', {
    name: '新录音.wav', mimeType: 'audio/wav',
    buffer: Buffer.from('UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==', 'base64'),
  });
  await page.click('#confirmUpload');
  await page.waitForSelector('.tone-msg:has-text("录音已上传，原文未保存")');
  assert.ok(await page.isDisabled('#uploadClip'));
  assert.equal(await page.inputValue('#referenceText'), '录音里的台词');
  await page.click('#confirmUpload');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  assert.deepEqual(await page.evaluate(() => calls.map(({ body }) => [body.action, body.id, body.text])),
    [['upload', undefined, undefined], ['transcript', 'new-clip', '录音里的台词']]);
});

test('keyboard navigation follows the visible tone list across the desktop and dock breakpoint', async t => {
  const page = await library(t);
  const active = page.locator('.tone-pick[aria-pressed=true]');
  await active.focus();
  await page.keyboard.press('ArrowDown');
  assert.equal(await active.locator('strong').innerText(), await page.innerText('#toneDetail h3'));
  assert.ok(await active.evaluate(el => document.activeElement === el));
  await page.keyboard.press('End');
  assert.ok(await page.locator('.tone-row:last-child [aria-pressed=true]').isVisible());
  await page.keyboard.press('Home');
  assert.equal(await page.innerText('#toneDetail h3'), '第一项');

  await page.setViewportSize({ width: 855, height: 800 });
  await page.click('#dockToggle');
  await page.fill('#scriptText', '继续编辑');
  await page.click('#findTone');
  assert.equal(await page.getAttribute('#dockToggle', 'aria-expanded'), 'false');
  await page.fill('#findTone', '第二项');
  await page.press('#toneRows', 'ArrowDown');
  assert.equal(await page.innerText('.listen-picked strong'), '第二项');
  await page.click('.tone-more');
  assert.equal(await page.innerText('#dialog .tone-info h3'), '第二项');
  await page.setViewportSize({ width: 856, height: 800 });
  await page.waitForSelector('#dialog', { state: 'hidden' });
  assert.equal(await page.isVisible('#dockToggle'), false);
  assert.equal(await page.inputValue('#scriptText'), '继续编辑');
  assert.deepEqual(await page.evaluate(() => calls), []);
});

test('recording service links switch the preview target without uploading or synthesizing', async t => {
  const page = await library(t);
  await page.click('[data-op=recordings]');
  await page.click('#toneDetail .recording-links summary');
  await page.click('[data-binding="m:minimax"]');
  assert.equal(await page.inputValue('#toneDetail .clone-options [data-service]'), 'm:minimax');
  assert.equal(await page.isVisible('#scriptPlay'), false);
  await page.click('#toneDetail .recording-links summary');
  await page.click('[data-binding="m:mimo"]');
  assert.equal(await page.inputValue('#auditionStage [data-service]'), 'm:mimo');
  assert.equal(await page.isVisible('#scriptPlay'), true);
  assert.deepEqual(await page.evaluate(() => calls), []);
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card');
  assert.deepEqual(await page.evaluate(() => calls.map(c =>
    [c.endpoint, c.body.custom_tts_model?.id, c.body.voice_options?.sample_id])), [['tts/preview', 'mimo', 'clip']]);
});

test('renamed presets keep regional restrictions in details without adding style filters', async t => {
  const page = await openSettings(t, fixture, false, config => {
    config.config.custom_tts_models.push({ id: 'cn', name: '百炼', protocol: 'dashscope', model: 'cosyvoice-v2' });
    config.audio_profiles.dashscope = { formats: ['mp3'], rates: [0] };
    config.library = [{ id: 'saved', source: 'm:cn', name: '我的主播', voice: 'loongstella_v2' }];
  });
  await page.click('[data-page=studio]');
  await page.fill('#findTone', 'loongstella_v2');
  await page.click('.tone-pick:has-text("我的主播")');
  assert.match(await page.innerText('#toneDetail .tone-note'), /仅北京地域，不支持 Instruct/);
  await page.click('#filterTones');
  assert.equal(await page.locator('[data-filter][value="新闻播报"]').count(), 0);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('.tone-more');
  assert.match(await page.innerText('.tone-sheet .tone-note'), /仅北京地域，不支持 Instruct/);
  assert.equal(await page.innerText('.tone-sheet .tone-code'), 'loongstella_v2');
  assert.deepEqual(await page.evaluate(() => calls), []);
});

test('MiniMax directory matches missing gender and language by built-in ID without a second request', async t => {
  const page = await library(t);
  await page.evaluate(() => {
    const api = window.AstrBotPluginView, post = api.apiPost;
    api.apiPost = async (endpoint, body) => {
      const result = await post(endpoint, body);
      if (body.action !== 'discover') return result;
      return { items: [{ voice: 'male-qn-qingse', name: '青年' }] };
    };
  });
  await searchDirectory(page, 'm:minimax');
  await page.waitForSelector('.online-row');
  for (const query of ['中文', '男声', '女声']) {
    await page.fill('#toneSearch', query);
    assert.deepEqual(await page.locator('.online-row strong').allTextContents(), query === '女声' ? [] : ['青年']);
  }
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['discover']);
});
