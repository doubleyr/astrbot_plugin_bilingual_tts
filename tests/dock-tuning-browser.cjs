// Exercise the shipped floating player with an in-memory bridge.
const assert = require('node:assert/strict');
const test = require('node:test');
const { openSettings } = require('./settings-fixture.cjs');

const currentDownload = '#takes .take-card:has([data-replay][aria-current=true]) .take-download[href]';

function player(t, single = false) {
  return openSettings(t, config => {
    const wav = atob('UklGRmQDAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YUADAAA=');
    window.calls = [];
    window.AstrBotPluginView = {
      ready: async () => {},
      apiGet: async () => structuredClone(config),
      apiPost: async (path, body) => {
        calls.push({ path, body: structuredClone(body) });
        if (path === 'tts/preview') return { mime: 'audio/wav', audio_base64: btoa(wav + '\0'.repeat(832)) };
        if (path === 'config/save') return { saved: true, revision: config.revision, access: { enable: true } };
        throw Error(path);
      },
    };
  }, false, data => {
    data.config.custom_tts_models[0].protocol = 'edge_tts';
    data.audio_profiles.edge_tts = { formats: ['mp3'], rates: [0], speed: true, pitch: true, volume: true, volume_max: 6 };
    const first = data.routing.voice_presets[0];
    Object.assign(first, { name: '晚安', voice_id: 'zh-CN-XiaoxiaoNeural', speed: .9, pitch: 2, volume: 7 });
    if (!single) data.routing.voice_presets.push({ ...first, id: 'two', name: '早安', speed: 1.2, pitch: -1 });
    data.routing.voice_plans.push({ ...data.routing.voice_plans[0], name: '备用', plan_id: 'two', status: 'disabled' });
  });
}

test('phone tuning survives collapse and filtering but is discarded when switching saved voices or leaving', async t => {
  const page = await player(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('[data-page=studio]');
  await page.click('.tone-pick:has-text("晚安")');
  assert.equal(await page.locator('#auditionStage .dock-edit, .tone-row [data-op=edit]').count(), 0);
  await page.click('#dockToggle');
  await page.fill('#scriptText', '照旧');
  await page.fill('#listen-speed', '0.8');
  await page.click('#dockToggle');
  await page.click('.tone-row[aria-current=true] .tone-more');
  await page.waitForSelector('#dialog .tone-sheet [data-op=edit]');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#dialog', { state: 'hidden' });
  await page.fill('#findTone', '早安');
  await page.click('#dockToggle');
  assert.equal(await page.inputValue('#listen-speed'), '0.8');
  await page.click('#scriptPlay');
  await page.waitForSelector(currentDownload, { state: 'attached' });
  await page.click('.tone-pick:has-text("早安")');
  assert.equal(await page.inputValue('#listen-speed'), '1.2');
  assert.equal(await page.inputValue('#listen-pitch'), '-1');
  await page.click('#dockToggle');
  await page.fill('#findTone', '');
  await page.click('.tone-pick:has-text("晚安")');
  await page.click('#dockToggle');
  assert.equal(await page.inputValue('#listen-speed'), '0.9');
  assert.equal(await page.inputValue('#scriptText'), '照旧');
  await page.fill('#listen-pitch', '4');
  assert.equal(await page.evaluate(async () => (await import('./sync.js')).dirty()), false);
  await page.click('[data-page=plans]');
  await page.waitForSelector('[data-page=plans][aria-current=page]');
  await page.click('[data-page=studio]');
  await page.click('#dockToggle');
  assert.equal(await page.inputValue('#listen-pitch'), '2');
  assert.deepEqual(await page.evaluate(() => calls.map(c => [c.path, c.body.voice_options?.speed])), [['tts/preview', .8]]);
});

test('only explicit save updates the selected shared voice, retaining untouched preferences and other voices', async t => {
  const page = await player(t);
  await page.click('[data-page=studio]');
  await page.click('.tone-pick:has-text("晚安")');
  assert.equal(await page.isVisible('#saveTuning'), false);
  await page.fill('#listen-speed', '0.8');
  assert.deepEqual(await page.locator('.tuning-save .tags span').allTextContents(), ['方案', '备用']);
  await page.click('.audition-tuning [data-reset-tuning]');
  assert.equal(await page.inputValue('#listen-speed'), '0.9');
  assert.equal(await page.isVisible('#saveTuning'), false);
  await page.fill('#listen-speed', '0.85');
  await page.click('#listen-pitch');
  await page.fill('#listen-pitch', '');
  await page.click('#saveTuning');
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  assert.ok(await page.isVisible('.tone-row[aria-current=true]:has-text("0.85×")'));
  assert.equal(await page.isVisible('#saveTuning'), false);
  await page.click('.tone-pick:has-text("早安")');
  await page.click('.tone-pick:has-text("晚安")');
  assert.equal(await page.inputValue('#listen-speed'), '0.85');
  assert.equal(await page.inputValue('#listen-pitch'), '');
  const requests = await page.evaluate(() => calls);
  assert.deepEqual(requests.map(c => c.path), ['config/save']);
  assert.deepEqual(requests[0].body.voice_presets.map(v => [v.id, v.speed, v.volume, v.pitch]),
    [['one', .85, 7, 0], ['two', 1.2, 7, -1]]);
});

test('library auditions share current tuning, history keeps its original take, leaving clears tuning', async t => {
  const page = await player(t);
  await page.click('[data-page=library]');
  await page.click('[data-op=featured]');
  await page.click('.tone-pick:has-text("晓晓")');
  await page.fill('#listen-speed', '0.8');
  await page.click('#scriptPlay');
  await page.waitForSelector(currentDownload, { state: 'attached' });
  const original = await page.getAttribute(currentDownload, 'href');
  await page.click('.tone-pick:has-text("晓伊")');
  assert.equal(await page.inputValue('#listen-speed'), '0.8');
  await page.click('#scriptPlay');
  await page.waitForSelector(currentDownload, { state: 'attached' });
  await page.fill('#listen-speed', '0.75');
  await page.click('[data-replay="1"]');
  assert.equal(await page.getAttribute(currentDownload, 'href'), original);
  assert.equal(await page.inputValue('#listen-speed'), '0.75');
  assert.equal(await page.innerText('#toneDetail h3'), '晓伊');
  await page.click('[data-restore="1"]');
  assert.equal(await page.innerText('#toneDetail h3'), '晓晓');
  assert.equal(await page.inputValue('#listen-speed'), '0.8');
  await page.click('#scriptPlay:has-text("回放")');
  await page.waitForSelector(currentDownload, { state: 'attached' });
  assert.equal(await page.getAttribute(currentDownload, 'href'), original);
  await page.fill('#listen-speed', '0.7');
  await page.click('#scriptPlay');
  await page.waitForSelector(currentDownload, { state: 'attached' });
  assert.notEqual(await page.getAttribute(currentDownload, 'href'), original);
  await page.click('.tone-pick:has-text("晓伊")');
  assert.equal(await page.inputValue('#listen-speed'), '0.7');
  assert.match(await page.innerText('.take-card:nth-child(3)'), /0\.8×/);
  await page.click('[data-replay="2"]');
  assert.equal(await page.getAttribute(currentDownload, 'href'), original);
  await page.click('[data-page=studio]');
  await page.waitForSelector('[data-page=studio][aria-current=page]');
  await page.click('[data-page=library]');
  await page.click('[data-op=featured]');
  assert.equal(await page.inputValue('#listen-speed'), '');
  assert.deepEqual(await page.evaluate(() => calls.map(c => [c.path, c.body.voice_options?.voice_id, c.body.voice_options?.speed])),
    [['tts/preview', 'zh-CN-XiaoxiaoNeural', .8], ['tts/preview', 'zh-CN-XiaoyiNeural', .8],
      ['tts/preview', 'zh-CN-XiaoxiaoNeural', .7]]);
});

test('phone history restores the exact saved voice and line before an explicit tuning save', async t => {
  const page = await player(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('[data-page=studio]');
  // Both presets use Xiaoxiao. Returning to the first match would save to the wrong voice.
  await page.click('.tone-pick:has-text("早安")');
  await page.click('#dockToggle');
  assert.equal(await page.isVisible('#takeHistory'), false);
  await page.fill('#listen-speed', '0.8');
  await page.fill('#scriptText', '早上好');
  await page.click('#scriptPlay');
  await page.waitForSelector(currentDownload, { state: 'attached' });
  assert.equal(await page.locator('#showHistory, #resultDownload, #takes [data-reuse]').count(), 0);
  assert.equal(await page.locator('#auditionStage a[download]').count(), 1);
  assert.ok(await page.isVisible('#takeHistory'));
  await page.click('.tone-pick:has-text("晚安")');
  assert.equal(await page.inputValue('#listen-speed'), '0.9');
  await page.fill('#scriptText', '今晚早点休息');
  await page.click('#dockToggle');
  assert.ok(await page.isVisible('#auditionStage .preview-wave'));
  await page.click('#dockToggle');
  await page.click('[data-restore="0"]');
  await page.waitForSelector('.tone-row[aria-current=true]:has-text("早安")');
  assert.equal(await page.getAttribute('#dockToggle', 'aria-expanded'), 'true');
  assert.ok(await page.isVisible('#listen-speed'));
  assert.equal(await page.inputValue('#listen-speed'), '0.8');
  assert.equal(await page.inputValue('#scriptText'), '早上好');
  await page.click('#saveTuning');
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  const requests = await page.evaluate(() => calls);
  assert.deepEqual(requests.map(c => c.path), ['tts/preview', 'config/save']);
  assert.equal(requests[0].body.text, '早上好');
  assert.deepEqual(requests[1].body.voice_presets.map(v => [v.id, v.speed, v.pitch]),
    [['one', .9, 2], ['two', .8, -1]]);
});

test('deleting the last saved voice leaves its take available to tune and add as new', async t => {
  const page = await player(t, true);
  await page.click('[data-page=studio]');
  await page.fill('#listen-speed', '0.81');
  await page.click('#scriptPlay');
  await page.waitForSelector(currentDownload, { state: 'attached' });
  await page.click('#toneDetail [data-op=delete]');
  await page.click('#dialog [data-a=ok]');
  await page.waitForSelector('#toneRows .catalog-empty');
  await page.click('[data-restore="0"]');
  assert.equal(await page.locator('#toneRows .tone-row, #saveTuning').count(), 0);
  assert.equal(await page.inputValue('#listen-speed'), '0.81');
  assert.equal(await page.innerText('#scriptPlay'), '回放');
  await page.fill('#listen-speed', '0.95');
  await page.click('#toneDetail .tone-info [data-op=edit]');
  assert.equal(await page.inputValue('#speed'), '0.95');
  assert.equal(await page.inputValue('#voiceId'), 'zh-CN-XiaoxiaoNeural');
  await page.click('#saveVoice');
  await page.waitForFunction(() => calls.filter(c => c.path === 'config/save').length === 2);
  const calls = await page.evaluate(() => window.calls);
  assert.deepEqual(calls.map(c => c.path), ['tts/preview', 'config/save', 'config/save']);
  const added = calls.at(-1).body.voice_presets;
  assert.equal(added.length, 1);
  assert.notEqual(added[0].id, 'one');
  assert.equal(added[0].speed, .95);
});

test('scrolling ten takes keeps the script, tuning and playback controls in place on desktop and phone', async t => {
  const page = await player(t);
  await page.setViewportSize({ width: 1250, height: 860 });
  await page.click('[data-page=studio]');
  for (let i = 1; i <= 10; i++) {
    await page.fill('#scriptText', '第' + i + '句');
    await page.click('#scriptPlay');
    await page.waitForSelector(currentDownload, { state: 'attached' });
  }
  await page.waitForSelector('#scriptPlay:has-text("回放")');
  const list = page.locator('#takes');
  const positions = index => page.evaluate(index => {
    const visible = selector => {
      const el = document.querySelector(selector);
      const { x, y, width, height } = el.getBoundingClientRect();
      if (!el.contains(document.elementFromPoint(x + width / 2, y + height / 2))) throw Error(selector + ' is obscured');
      return [x, y];
    };
    visible(`#takes [data-restore="${index}"]`);
    return ['#scriptText', '#listen-speed', '#listen-volume', '#listen-pitch', '#scriptPlay'].map(visible);
  }, index);
  async function scrollHistory() {
    await list.evaluate(el => { el.scrollTop = 0; });
    const { x, y, width, height } = await list.boundingBox();
    // The play button lifts on hover. Measure with the pointer over the list both times.
    await page.mouse.move(x + width / 2, y + height / 2);
    const before = await positions(0);
    await page.mouse.wheel(0, 800);
    await page.waitForFunction(() => {
      const el = document.getElementById('takes');
      return el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
    });
    assert.deepEqual(await positions(9), before);
  }
  await scrollHistory();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#dockToggle');
  await scrollHistory();
  await page.click('#takes [data-replay="9"]');
  await page.waitForSelector('#takes [data-replay="9"][aria-current=true]');
  await page.click('#takes [data-restore="9"]');
  assert.equal(await page.inputValue('#scriptText'), '第1句');
  await positions(9);
  await page.fill('#listen-speed', '0.85');
  await page.click('#saveTuning');
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });

  await page.click('[data-page=library]');
  await page.click('[data-op=featured]');
  await page.click('.tone-pick:has-text("晓晓")');
  if (await page.isHidden('#scriptText')) await page.click('#dockToggle');
  await scrollHistory();
  await page.setViewportSize({ width: 1250, height: 860 });
  await scrollHistory();
});
