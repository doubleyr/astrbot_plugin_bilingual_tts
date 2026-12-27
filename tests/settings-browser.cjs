// Optional offline UI regression. Run with Playwright and Chromium available:
// CHROMIUM_PATH=/usr/bin/chromium node --test tests/settings-browser.cjs
const assert = require('node:assert/strict');
const test = require('node:test');
const { openSettings } = require('./settings-fixture.cjs');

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
  await page.fill('#scriptText', '测试');
  await page.click('#scriptPlay');
  await page.waitForFunction(() => preview.length === 1);
  await page.evaluate(() => { host.model = 'cosyvoice-v3-flash'; });
  await page.click('#scriptPlay');
  await page.waitForFunction(() => preview.length === 2);
  const values = await page.evaluate(() => [saved, ...preview].map(v =>
    [v.model_id || '', v.format, v.sample_rate, v.speed ?? 1, v.volume ?? 0]));
  assert.deepEqual(values, [
    ['', 'opus', 24000, 1.6, 7],
    ['qwen3-tts-flash', 'wav', 0, 1, 0],
    ['cosyvoice-v3-flash', 'opus', 24000, 1.6, 7],
  ]);
});

test('fixed voice settings survive editing and can be cleared without invoking the old controls', async t => {
  const page = await openSettings(t, config => {
    config.config.custom_tts_models[0].protocol = 'azure';
    config.audio_profiles.azure = {
      formats: ['wav'], rates: [24000], speed: true, volume: true, pitch: true, emotion: true,
    };
    config.extra_schemas = { azure: [
      { key: 'styledegree', label: '风格强度', type: 'float', min: 0.01, max: 2, step: 0.01 },
    ] };
    Object.assign(config.routing.voice_presets[0], {
      emotion: 'cheerful', extra: { styledegree: 1 }, emotion_tuning: { happy: { speed: 1.2 } },
    });
    window.previews = [];
    window.saved = [];
    window.AstrBotPluginView = {
      ready: async () => {},
      apiGet: async () => structuredClone(config),
      apiPost: async (path, body) => {
        if (path === 'config/save') {
          saved.push(body.voice_presets[0]);
          return { saved: true, revision: config.revision, access: { enable: true } };
        }
        if (path === 'tts/preview') previews.push(body);
        throw Error('仅检查试听请求');
      },
    };
  });
  await page.click('[data-page=studio]');
  assert.equal(await page.isVisible('#fixedEmotion'), false);
  await page.click('.voice-advanced summary');
  assert.equal(await page.inputValue('#fixedEmotion'), 'cheerful');
  assert.doesNotMatch(await page.innerText('#studio'), /演绎|情绪参数|语速倍率|情绪强度/);
  assert.equal(await page.locator('#phoneScene, #exFineTune, #exEffect').count(), 0);
  await page.fill('#fixedEmotion', 'calm');
  await page.fill('#speed', '1.3');
  await page.fill('#volume', '-2.5');
  await page.fill('#pitch', '3');
  await page.fill('#extra-styledegree', '1.25');
  await page.click('#scriptPlay');
  await page.waitForFunction(() => previews.length === 1);
  const body = await page.evaluate(() => previews[0]);
  assert.equal(body.text, '你好');
  assert.equal(body.pitch, 3);
  assert.equal(body.emotion, 'calm');
  assert.equal(body.custom_tts_model.speed, 1.3);
  assert.equal(body.custom_tts_model.volume, -2.5);
  assert.deepEqual(body.custom_tts_model.extra, { styledegree: 1.25 });
  assert.doesNotMatch(JSON.stringify(body), /expression_test|voice_draft|voice_ref|emotion_tuning/);
  await page.click('#saveVoice');
  await page.waitForFunction(() => saved.length === 1);
  const voice = await page.evaluate(() => saved[0]);
  assert.equal(voice.id, 'one');
  assert.equal(voice.emotion, 'calm');
  assert.equal(voice.pitch, 3);
  assert.deepEqual(voice.extra, { styledegree: 1.25 });
  assert.equal(Object.hasOwn(voice, 'emotion_tuning'), false);
  await page.click('.voice-advanced summary');
  await page.click('#releaseEmotion');
  await page.click('#saveVoice');
  await page.waitForFunction(() => saved.length === 2);
  assert.equal(await page.evaluate(() => Object.hasOwn(saved[1], 'emotion')), false);
  assert.equal(await page.locator('#fixedEmotion').count(), 0);
});

function previewFixture(config) {
  const header = atob('UklGRmQDAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YUADAAA=');
  const audio_base64 = btoa(header + '\\0'.repeat(832));
  window.previews = [];
  window.host = config.tts_providers[0];
  if (host) host.revision = 'v1';
  window.AstrBotPluginView = {
    ready: async () => {},
    apiGet: async () => structuredClone(config),
    apiPost: async (path, body) => {
      if (path !== 'tts/preview') throw Error('仅允许试听');
      previews.push(body);
      return { mime: 'audio/wav', audio_base64 };
    },
  };
}

test('ordinary auditions reuse unchanged segments and keep pinned A/B clips on mobile', async t => {
  const page = await openSettings(t, previewFixture);
  await page.click('[data-page=studio]');
  assert.equal(await page.isVisible('#takeHistory'), false);
  await page.fill('#scriptText', '第一段');
  await page.click('#addPart');
  await page.selectOption('#language', '日语');
  await page.click('#scriptPlay');
  await page.waitForSelector('#resultDownload[href]');
  assert.equal(await page.isVisible('.take-card'), false);
  assert.equal(await page.getAttribute('#toggleTakes', 'aria-expanded'), 'false');
  await page.click('#toggleTakes');
  await page.waitForSelector('.take-card');
  await page.click('.take-pin');
  const pinned = await page.getAttribute('.take-download', 'href');
  await page.fill('#scriptText', '第二段');
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card:nth-child(2)');
  assert.equal(await page.getAttribute('.take-card:first-child .take-download', 'href'), pinned);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForSelector('#phonePreview #scriptText');
  assert.equal(await page.isVisible('#scriptPlay'), false);
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
  await page.click('#quickVoice');
  await page.click('#studioPicker [data-pick="0"]');
  await page.click('#dockToggle');
  assert.equal(await page.getAttribute('#dockDetails .take-card:first-child .take-download', 'href'), pinned);
  await page.click('[data-part="0"]');
  await page.locator('#pauseMs').press('ArrowRight');
  assert.equal(await page.inputValue('#pauseMs'), '350');
  const before = await page.getAttribute('.take-card:nth-child(2) .take-download', 'href');
  await page.click('#dockMiniPlay');
  await page.waitForFunction(url => document.querySelector('.take-card:nth-child(2) .take-download').href !== url, before);
  await page.setViewportSize({ width: 1280, height: 920 });
  await page.waitForSelector('#auditionStage .aud-body .take-card');
  assert.equal(await page.getAttribute('.take-card:first-child .take-download', 'href'), pinned);
  assert.deepEqual(await page.evaluate(() => previews.map(p => p.text)), ['第一段', 'テスト', '第二段']);
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(previews)), /expression_test|voice_draft|emotion_tuning/);
  assert.equal(await page.isDisabled('#saveVoice'), true);
});

test('editing a pending script prevents stale playback and further billed requests', async t => {
  const page = await openSettings(t, config => {
    window.previews = [];
    window.AstrBotPluginView = {
      ready: async () => {},
      apiGet: async () => structuredClone(config),
      apiPost: async (_, body) => {
        previews.push(body.text);
        if (previews.length === 1) await new Promise(resolve => { window.finishFirst = resolve; });
        return { audio_base64: 'YQ==' };
      },
    };
  });
  await page.click('[data-page=studio]');
  await page.fill('#scriptText', '一');
  await page.click('#addPart');
  await page.fill('#scriptText', '二');
  await page.click('#scriptPlay');
  await page.waitForFunction(() => !!window.finishFirst);
  assert.equal(await page.isDisabled('#partPlay'), true);
  await page.fill('#scriptText', '改动');
  await page.evaluate(() => finishFirst());
  await page.waitForSelector('#scriptPlay:enabled');
  assert.deepEqual(await page.evaluate(() => previews), ['一']);
  assert.match(await page.innerText('#scriptStatus'), /已停止/);
  assert.equal(await page.locator('.take-card').count(), 0);
});

test('one line follows plan and studio in both directions without changing the voice or billing twice', async t => {
  const page = await openSettings(t, previewFixture);
  await page.click('[data-a=audition]');
  await page.selectOption('#language', '日语');
  await page.fill('#words', '按这句原文朗读');
  assert.match(await page.innerText('#dialogHint'), /不翻译.*计费/);
  await page.click('#play');
  await page.waitForSelector('#download[href]');
  await page.click('#dialog .action [data-a=cancel]');
  await page.click('[data-page=studio]');
  assert.equal(await page.inputValue('#scriptText'), '按这句原文朗读');
  assert.equal(await page.inputValue('#language'), '日语');
  assert.match(await page.innerText('#scriptPlay'), /回放/);
  await page.click('#scriptPlay');
  await page.waitForSelector('#resultDownload[href]');
  await page.selectOption('#language', '中文');
  assert.match(await page.innerText('#scriptPlay'), /回放/);
  await page.click('#scriptPlay');
  await page.fill('#scriptText', '第二句');
  assert.match(await page.innerText('#scriptPlay'), /生成/);
  await page.click('#scriptPlay');
  await page.waitForSelector('#takes .take-card:nth-child(2)', { state: 'attached' });
  assert.equal(await page.isDisabled('#saveVoice'), true);
  await page.click('[data-page=plans]');
  await page.click('[data-a=audition]');
  assert.equal(await page.inputValue('#words'), '第二句');
  assert.equal(await page.inputValue('#language'), '中文');
  assert.match(await page.innerText('#play'), /回放/);
  await page.click('#play');
  await page.waitForSelector('#download[href]');
  assert.deepEqual(await page.evaluate(() => previews.map(p => p.text)), ['按这句原文朗读', '第二句']);
});

test('multi-line scripts and the plan single line keep independent text, language, order and pauses', async t => {
  const page = await openSettings(t, previewFixture);
  await page.click('[data-page=studio]');
  await page.fill('#scriptText', '单句');
  await page.click('#addPart');
  await page.fill('#scriptText', '第二段');
  await page.selectOption('#language', '日语');
  await page.click('[data-part="0"]');
  await page.fill('#scriptText', '剧本开场');
  await page.locator('#pauseMs').press('ArrowRight');
  await page.click('[data-page=plans]');
  await page.click('[data-a=audition]');
  assert.equal(await page.inputValue('#words'), '单句');
  assert.equal(await page.inputValue('#language'), '中文');
  await page.fill('#words', '修改的单句');
  await page.selectOption('#language', '英语');
  await page.click('#dialog .action [data-a=cancel]');
  await page.click('[data-page=studio]');
  assert.equal(await page.inputValue('#scriptText'), '剧本开场');
  assert.equal(await page.inputValue('#language'), '中文');
  assert.equal(await page.inputValue('#pauseMs'), '350');
  await page.click('[data-part="1"]');
  assert.equal(await page.inputValue('#scriptText'), '第二段');
  assert.equal(await page.inputValue('#language'), '日语');
  assert.equal(await page.evaluate(() => previews.length), 0);
});

test('paid regeneration requires an explicit action and keeps A/B history', async t => {
  const page = await openSettings(t, previewFixture);
  await page.click('[data-page=studio]');
  await page.click('#scriptPlay');
  await page.waitForSelector('#resultDownload[href]');
  const original = await page.getAttribute('#resultDownload', 'href');
  await page.click('.preview-regenerate summary');
  assert.match(await page.innerText('.preview-regenerate'), /可能产生费用/);
  assert.equal(await page.evaluate(() => previews.length), 1);
  await page.click('.preview-regenerate button');
  await page.waitForFunction(url => document.querySelector('#resultDownload').href !== url, original);
  await page.click('#toggleTakes');
  assert.equal(await page.getAttribute('.take-card:nth-child(2) .take-download', 'href'), original);
  assert.equal(await page.evaluate(() => previews.length), 2);
  await page.click('[data-page=plans]');
  await page.click('[data-a=audition]');
  await page.click('.preview-regenerate summary');
  await page.click('.preview-regenerate button');
  await page.waitForSelector('#download[href]');
  assert.equal(await page.evaluate(() => previews.length), 3);
});

test('host recheck happens before cache reuse and a new revision cannot replay an earlier result', async t => {
  const page = await openSettings(t, previewFixture, true);
  await page.click('[data-a=audition]');
  assert.match(await page.innerText('#dialogHint'), /核对托管服务.*计费/);
  await page.click('#play');
  await page.waitForSelector('#download[href]');
  await page.click('#dialog .action [data-a=cancel]');
  await page.click('[data-page=studio]');
  await page.click('#scriptPlay');
  await page.waitForSelector('#resultDownload[href]');
  assert.equal(await page.evaluate(() => previews.length), 1);
  await page.evaluate(() => { host.revision = 'v2'; });
  await page.click('#scriptPlay');
  await page.waitForSelector('#takes .take-card:nth-child(2)', { state: 'attached' });
  assert.deepEqual(await page.evaluate(() => previews.map(p => p.voice_options.host_revision)), ['v1', 'v2']);
});
