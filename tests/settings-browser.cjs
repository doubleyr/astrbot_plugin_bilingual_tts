// Optional offline UI regression. Run with Playwright and Chromium available:
// CHROMIUM_PATH=/usr/bin/chromium node --test tests/settings-browser.cjs
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { openSettings } = require('./settings-fixture.cjs');

test('About keeps guides readable offline and links back to each settings page', async t => {
  const page = await openSettings(t, config => {
    window.calls = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
    window.AstrBotPluginView = {
      ready: async () => {},
      apiGet: async path => {
        calls.push(path);
        return path === 'diagnostics' ? { recent: [], counts: {}, environment: {} } : structuredClone(config);
      },
      apiPost: async path => calls.push(path),
    };
  });
  await page.click('[data-page=about]');
  const about = page.locator('#about');
  await about.locator('summary').filter({ hasText: 'Cloudflare Workers' }).click();
  const route = about.getByText('/azure/eastus', { exact: true });
  await route.waitFor();
  await about.getByRole('button', { name: '复制 Worker 代码' }).click();
  assert.equal(await page.evaluate(() => window.copied), readFileSync(join(__dirname, '../docs/tts-worker.mjs'), 'utf8'));
  await about.getByRole('button', { name: '一键复制' }).click();
  assert.equal(await page.evaluate(() => window.copied), await about.locator('#workerPrompt').textContent());
  await about.locator('details').evaluateAll(topics => topics.forEach(topic => { topic.open = true; }));
  const { fresh, outputs } = await import('../views/settings/models.js');
  const defaultMode = fresh().output_mode;
  assert.deepEqual(await about.locator('.output-guide :is(dt, dd)').allTextContents(),
    Object.entries(outputs).flatMap(([mode, { label, hint }]) =>
      [mode === defaultMode ? label + '（默认）' : label, hint]));
  const footerLinks = about.locator('section:last-child > p:last-child a');
  assert.equal(await footerLinks.count(), 1);
  assert.equal(await footerLinks.getAttribute('href'), 'https://github.com/doubleyr/astrbot_plugin_bilingual_tts');
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 720 });
    const overflow = await about.evaluate(root => [root, ...root.querySelectorAll('dl, dd, pre')]
      .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent.slice(0, 40)));
    assert.deepEqual(overflow, [], `overflow at ${width}px`);
  }
  assert.deepEqual(await page.evaluate(() => calls), ['config']);
  for (const id of ['plans', 'studio', 'library', 'general']) {
    await about.locator(`a[href="#/${id}"]`).click();
    await page.waitForSelector(id === 'library' ? '#studio .library' : '#' + id);
    assert.ok(await page.isVisible(`[data-page="${id}"][aria-current=page]`));
    await page.click('[data-page=about]');
    await about.waitFor();
  }
  assert.ok(await route.isVisible());
});

test('service dialogs isolate pending credentials and external help keeps both drafts open', async t => {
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
  await page.click('#toneDetail [data-op=edit]');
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
  await page.click('#model');
  await page.click('#dialog .dialog-title [data-a=cancel]');
  assert.equal(await page.inputValue('#speed'), '1.5');
  assert.equal(await page.textContent('#voiceState'), '未保存');
  await page.click('[data-a=modify]');
  const guide = page.locator('#urlField a.conn-guide-link');
  assert.equal(await guide.getAttribute('target'), '_blank');
  assert.match(await guide.getAttribute('href'), /\/blob\/refactor\/README\.md#没有-api语音服务选型$/);
  // Intercept the external link without leaving the local test page.
  await page.evaluate(() => document.addEventListener('click', e => {
    if (e.target.closest('.conn-guide-link')) e.preventDefault();
  }, true));
  await page.fill('#m-name', '未保存的连接名称');
  await guide.click();
  assert.equal(await page.inputValue('#m-name'), '未保存的连接名称');
  await page.click('#dialog .dialog-title [data-a=cancel]');
  assert.equal(await page.inputValue('#speed'), '1.5');
  await page.keyboard.press('Escape');
  await page.click('#leaveVoice [value=save]');
  await page.click('[data-page=plans]');
  await page.waitForURL(url => url.hash === '#/plans');
  assert.equal(await page.evaluate(() => calls.at(-1).payload.voice_presets[0].speed), 1.5);

  await page.click('[data-a=voices]');
  await page.click('#dialog [data-a=modify]');
  await page.fill('#speed', '1.7');
  await page.click('#dialog [data-a=modify]');
  await guide.click();
  await page.click('#dialog .dialog-title [data-a=cancel]');
  assert.equal(await page.inputValue('#speed'), '1.7');
  await page.click('#dialog .action [data-a=ok]');
  await page.waitForFunction(() => calls.at(-1).payload.voice_presets[0].speed === 1.7);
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
    ['cosyvoice-v3-flash', 'opus', 24000, 1.6, 6],
  ]);
});

test('direct preview uses only text, service and voice parameters', async t => {
  const page = await openSettings(t, config => {
    config.config.custom_tts_models[0].protocol = 'azure';
    config.audio_profiles.azure = {
      formats: ['wav'], rates: [24000], speed: true, volume: true, pitch: true,
    };
    config.extra_schemas = { azure: [
      { key: 'role', label: '角色', type: 'select', options: [
        ['', '默认'], ['YoungAdultFemale', '青年女性'], ['YoungAdultMale', '青年男性'],
      ] },
    ] };
    config.routing.voice_presets[0].extra = { role: 'YoungAdultFemale' };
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
  await page.click('#toneDetail [data-op=edit]');
  assert.equal(await page.isVisible('#fixedEmotion'), false);
  await page.click('.voice-advanced summary');
  assert.equal(await page.locator('#fixedEmotion').count(), 0);
  assert.doesNotMatch(await page.innerText('#dialog'), /演绎|情绪参数|语速倍率|情绪强度/);
  assert.equal(await page.locator('#phoneScene, #exFineTune, #exEffect').count(), 0);
  await page.fill('#speed', '1.3');
  await page.fill('#volume', '-2.5');
  await page.fill('#pitch', '3');
  await page.selectOption('#extra-role', 'YoungAdultMale');
  await page.click('#play');
  await page.waitForFunction(() => previews.length === 1);
  const body = await page.evaluate(() => previews[0]);
  assert.equal(body.text, '你好');
  assert.deepEqual(Object.keys(body).sort(), ['custom_tts_model', 'text', 'voice_options']);
  assert.equal(body.voice_options.pitch, 3);
  assert.equal(body.voice_options.speed, 1.3);
  assert.equal(body.voice_options.volume, -2.5);
  assert.deepEqual(body.voice_options.extra, { role: 'YoungAdultMale' });
  assert.equal(body.custom_tts_model.id, 'direct');
  for (const key of ['speed', 'volume', 'voice_id', 'format']) assert.ok(!(key in body.custom_tts_model));
  await page.click('#saveVoice');
  await page.waitForFunction(() => saved.length === 1);
  const voice = await page.evaluate(() => saved[0]);
  assert.equal(voice.id, 'one');
  assert.equal(voice.pitch, 3);
  assert.deepEqual(voice.extra, { role: 'YoungAdultMale' });
  assert.equal(Object.hasOwn(voice, 'emotion'), false);
});

function previewFixture(config) {
  const header = atob('UklGRmQDAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YUADAAA=');
  const audio_base64 = btoa(header + '\0'.repeat(832));
  window.previews = [];
  window.host = config.tts_providers[0];
  window.rechecks = [];
  if (host) host.revision = 'v1';
  window.AstrBotPluginView = {
    ready: async () => {},
    apiGet: async (path, query) => {
      if (path === 'config' && query?.providers_only) rechecks.push(host.revision);
      return structuredClone(config);
    },
    apiPost: async (path, body) => {
      if (path === 'config/save' && window.saves) {
        saves.push(body);
        return { saved: true, revision: config.revision, access: { enable: true } };
      }
      if (path !== 'tts/preview') throw Error('仅允许试听');
      previews.push(body);
      return { mime: 'audio/wav', audio_base64 };
    },
  };
}

const loadedTake = '#takes .take-card:has([data-replay][aria-current=true]) .take-download[href]';

test('each preview sends the entire text once and history replays across layout changes', async t => {
  const page = await openSettings(t, previewFixture);
  await page.click('[data-page=studio]');
  await page.waitForSelector('#scriptText');
  assert.equal(await page.isVisible('#takeHistory'), false);
  assert.equal(await page.locator('.take-card').count(), 0);
  assert.equal(await page.locator('#auditionStage textarea').count(), 1);
  await page.fill('#scriptText', '你好。\nまたね。');
  await page.click('#scriptPlay');
  await page.waitForSelector(loadedTake);
  const first = await page.getAttribute(loadedTake, 'href');
  assert.equal(await page.locator('#showHistory, #resultDownload, #takes [data-reuse]').count(), 0);
  await page.fill('#scriptText', '换一句');
  assert.equal(await page.locator(loadedTake).count(), 0);
  await page.click('#scriptPlay');
  await page.waitForSelector('.take-card:nth-child(2)', { state: 'attached' });
  assert.equal(await page.getAttribute('.take-card:last-child .take-download', 'href'), first);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.isVisible('#scriptText'), false);
  assert.equal(await page.isVisible('#scriptPlay'), true);
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
  await page.click('#dockToggle');
  await page.click('#takes [data-replay="1"]');
  assert.equal(await page.getAttribute(loadedTake, 'href'), first);
  assert.equal(await page.inputValue('#scriptText'), '换一句');
  assert.equal(await page.locator('#auditionStage textarea').count(), 1);
  await page.setViewportSize({ width: 1160, height: 844 });
  await page.waitForSelector('#takes [data-replay="1"][aria-current=true][aria-pressed=false]');
  assert.equal(await page.getAttribute(loadedTake, 'href'), first);
  assert.deepEqual(await page.evaluate(() => previews.map(p => p.text)), ['你好。\nまたね。', '换一句']);
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(previews)), /expression_test|voice_draft|emotion_tuning/);
  assert.equal(await page.locator('.take-pin, #takeComparison').count(), 0);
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
  await page.click('#scriptPlay');
  await page.waitForFunction(() => !!window.finishFirst);
  assert.equal(await page.isDisabled('#scriptPlay'), true);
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
  await page.click('#dialog [data-language=日语]');
  await page.fill('#words', '按这句原文朗读');
  assert.match(await page.innerText('#dialogHint'), /不翻译.*计费/);
  await page.click('#play');
  await page.waitForSelector('#download[href]');
  await page.click('#dialog .action [data-a=cancel]');
  await page.click('[data-page=studio]');
  assert.equal(await page.inputValue('#scriptText'), '按这句原文朗读');
  assert.equal(await page.innerText('[data-language][aria-pressed=true]'), '日语');
  assert.match(await page.innerText('#scriptPlay'), /回放/);
  await page.click('#scriptPlay');
  await page.waitForSelector(loadedTake);
  await page.click('[data-language=中文]');
  assert.match(await page.innerText('#scriptPlay'), /回放/);
  await page.click('#scriptPlay');
  await page.fill('#scriptText', '第二句');
  assert.match(await page.innerText('#scriptPlay'), /合成/);
  await page.click('#scriptPlay');
  await page.waitForSelector('#takes .take-card:nth-child(2)', { state: 'attached' });
  assert.equal(await page.locator('#voiceState').count(), 0);
  await page.click('[data-page=plans]');
  await page.click('[data-a=audition]');
  assert.equal(await page.inputValue('#words'), '第二句');
  assert.equal(await page.innerText('#dialog [data-language][aria-pressed=true]'), '中文');
  assert.match(await page.innerText('#play'), /回放/);
  await page.click('#play');
  await page.waitForSelector('#download[href]');
  assert.deepEqual(await page.evaluate(() => previews.map(p => p.text)), ['按这句原文朗读', '第二句']);
});

test('recent takes replay inside the editor without replacing the script or submitting another request', async t => {
  const page = await openSettings(t, previewFixture);
  await page.click('[data-a=audition]');
  await page.fill('#words', '第一句');
  await page.click('#play');
  await page.waitForSelector('#download[href]');
  const url = await page.getAttribute('#download', 'href');
  await page.fill('#words', '保留这句');
  await page.click('#dialog [data-language=日语]');
  await page.click('#recentTakes');
  await page.click('#editorTakes [data-replay="0"]');
  assert.equal(await page.getAttribute('#download', 'href'), url);
  assert.equal(await page.inputValue('#words'), '保留这句');
  await page.click('#dialog .restore-line');
  assert.equal(await page.inputValue('#words'), '');
  assert.equal(await page.getAttribute('#words', 'placeholder'), 'テスト');
  assert.equal(await page.isVisible('#download'), false);
  assert.deepEqual(await page.evaluate(() => previews.map(p => p.text)), ['第一句']);
});

test('paid regeneration requires confirmation and replaces the equivalent take in both editors', async t => {
  const page = await openSettings(t, previewFixture);
  await page.click('[data-page=studio]');
  await page.click('#scriptPlay');
  await page.waitForSelector(loadedTake);
  const original = await page.getAttribute(loadedTake, 'href');
  await page.click('.preview-regenerate summary');
  assert.match(await page.innerText('.preview-regenerate'), /可能产生费用/);
  assert.equal(await page.evaluate(() => previews.length), 1);
  await page.click('.preview-regenerate button');
  await page.waitForSelector(`${loadedTake}:not([href="${original}"])`);
  assert.equal(await page.locator('.take-card').count(), 1);
  assert.equal(await page.evaluate(() => previews.length), 2);
  await page.click('[data-page=plans]');
  await page.click('[data-a=audition]');
  await page.click('.preview-regenerate summary');
  await page.click('.preview-regenerate button');
  await page.waitForSelector('#download[href]');
  assert.equal(await page.evaluate(() => previews.length), 3);
  await page.click('#recentTakes');
  assert.equal(await page.locator('#editorTakes .take-card').count(), 1);
  assert.equal(await page.getAttribute('#editorTakes .take-download', 'href'), await page.getAttribute('#download', 'href'));
});

test('the last ten recordings replay locally and only restoring one replaces the line and tuning', async t => {
  const page = await openSettings(t, previewFixture);
  await page.evaluate(() => { window.saves = []; });
  await page.click('[data-page=studio]');
  await page.click('[data-language=中文]');
  await page.fill('#listen-speed', '0.8');
  for (let i = 0; i < 11; i++) {
    await page.fill('#scriptText', '台词' + i);
    await page.click('#scriptPlay');
    await page.waitForSelector(loadedTake);
  }
  assert.equal(await page.locator('#takes .take-card').count(), 10);
  const oldest = await page.getAttribute('#takes .take-card:last-child .take-download', 'href');
  await page.fill('#scriptText', '台词0');
  assert.equal(await page.innerText('#scriptPlay'), '合成试听');
  await page.fill('#scriptText', '台词1');
  assert.equal(await page.innerText('#scriptPlay'), '回放');
  await page.click('#scriptPlay');
  await page.waitForSelector(loadedTake);
  assert.equal(await page.getAttribute(loadedTake, 'href'), oldest);
  await page.click('[data-language=日语]');
  await page.fill('#scriptText', '临时草稿');
  await page.fill('#listen-speed', '1.2');
  await page.click('#takes [data-replay="9"]');
  assert.equal(await page.getAttribute(loadedTake, 'href'), oldest);
  assert.equal(await page.inputValue('#scriptText'), '临时草稿');
  assert.equal(await page.innerText('[data-language][aria-pressed=true]'), '日语');
  assert.equal(await page.inputValue('#listen-speed'), '1.2');
  await page.click('#takes [data-restore="9"]');
  assert.equal(await page.inputValue('#scriptText'), '台词1');
  assert.equal(await page.innerText('[data-language][aria-pressed=true]'), '中文');
  assert.equal(await page.inputValue('#listen-speed'), '0.8');
  assert.equal(await page.innerText('#scriptPlay'), '回放');
  assert.equal(await page.evaluate(() => saves.length), 0);
  await page.click('#saveTuning');
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  assert.deepEqual(await page.evaluate(() => saves.map(s => s.voice_presets.map(v => [v.id, v.speed]))),
    [[['one', .8]]]);
  await page.click('#clearHistory');
  assert.equal(await page.locator('.take-card').count(), 0);
  assert.equal(await page.innerText('#scriptPlay'), '合成试听');
  assert.equal(await page.evaluate(() => previews.length), 11);
});

test('hosted previews replay locally across editors and recheck only for a new synthesis', async t => {
  const page = await openSettings(t, previewFixture, true);
  const requests = () => page.evaluate(() => ({
    checks: rechecks,
    syntheses: previews.map(p => [p.text, p.voice_options.host_revision]),
  }));
  const firstRequest = { checks: ['v1'], syntheses: [['第一句', 'v1']] };
  const regenerated = { checks: ['v1', 'v2'], syntheses: [['第一句', 'v1'], ['第一句', 'v2']] };

  await page.click('[data-a=audition]');
  assert.equal(await page.innerText('#play'), '合成试听');
  assert.match(await page.innerText('#dialogHint'), /计费/);
  await page.fill('#words', '第一句');
  assert.deepEqual(await requests(), { checks: [], syntheses: [] });
  await page.click('#play');
  await page.waitForSelector('#download[href]');
  const first = await page.getAttribute('#download', 'href');
  await page.waitForSelector('#play:has-text("回放")');
  assert.deepEqual(await requests(), firstRequest);
  await page.click('#dialog .action [data-a=cancel]');

  // A remote change cannot turn a local replay into a paid request.
  await page.evaluate(() => { host.revision = 'v2'; });
  await page.click('[data-page=studio]');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.innerText('#scriptPlay'), '回放');
  await page.click('#scriptPlay');
  await page.waitForSelector(loadedTake, { state: 'attached' });
  assert.equal(await page.getAttribute(loadedTake, 'href'), first);
  assert.deepEqual(await requests(), firstRequest);

  await page.setViewportSize({ width: 1160, height: 844 });
  await page.waitForSelector('#scriptPlay:has-text("回放")');
  await page.click('.preview-regenerate summary');
  assert.deepEqual(await requests(), firstRequest);
  await page.click('.preview-regenerate button:has-text("确认重新合成")');
  await page.waitForSelector('#takes .take-card:nth-child(2)', { state: 'attached' });
  const second = await page.getAttribute(loadedTake, 'href');
  assert.notEqual(second, first);
  assert.equal(await page.getAttribute('#takes .take-card:nth-child(2) .take-download', 'href'), first);
  assert.deepEqual(await requests(), regenerated);

  await page.click('[data-page=plans]');
  await page.click('[data-a=audition]');
  assert.equal(await page.innerText('#play'), '回放');
  await page.click('#play');
  await page.waitForSelector('#download[href]');
  assert.equal(await page.getAttribute('#download', 'href'), second);
  await page.fill('#words', '第二句');
  assert.equal(await page.innerText('#play'), '合成试听');
  assert.deepEqual(await requests(), regenerated);
  await page.click('#play');
  await page.waitForSelector('#download[href]');
  assert.deepEqual(await requests(), {
    checks: ['v1', 'v2', 'v2'],
    syntheses: [['第一句', 'v1'], ['第一句', 'v2'], ['第二句', 'v2']],
  });
});
