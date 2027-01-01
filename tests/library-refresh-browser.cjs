const assert = require('node:assert/strict');
const test = require('node:test');
const { openSettings } = require('./settings-fixture.cjs');

function fixture(config) {
  let now = Date.now();
  Date.now = () => now;
  window.advance = ms => { now += ms; };
  window.visibility = (ms = 0, hidden = false) => {
    advance(ms);
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  window.items = config.library;
  window.calls = [];
  // Only explicit play actions get twelve seconds of silent WAV.
  const audio = () => btoa(atob('UklGRiTuAgBXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQDuAgA=') + '\0'.repeat(192000));
  window.AstrBotPluginView = {
    ready: async () => {},
    apiGet: async () => structuredClone(config),
    apiPost: async (endpoint, body) => {
      calls.push({ endpoint, body: structuredClone(body) });
      if (endpoint === 'tts/preview') {
        await new Promise(resolve => { window.finishPreview = resolve; });
        return { audio_base64: audio(), mime: 'audio/wav' };
      }
      if (endpoint !== 'library') throw Error(endpoint);
      if (body.action === 'read') return { audio: audio(), mime: 'audio/wav' };
      if (body.action === 'list') {
        const snapshot = structuredClone(items);
        if (window.holdList) await new Promise(resolve => { window.finishList = resolve; });
        if (window.failList) throw Error('offline');
        return { items: snapshot };
      }
      if (body.action === 'preset') items.unshift({ ...body, id: 'saved' });
      else if (body.action === 'transcript') items.find(item => item.id === body.id).transcript = body.text;
      else throw Error(body.action);
      return { items: structuredClone(items) };
    },
  };
}

async function library(t) {
  const page = await openSettings(t, fixture, false, config => {
    Object.assign(config.config.custom_tts_models[0], { protocol: 'fish_audio', model: 's1' });
    config.audio_profiles.fish_audio = { formats: ['mp3'], rates: [0], cloning: 'instant' };
    config.library = [
      { id: 'one', source: 'm:direct', voice: 'a', name: '原音色' },
      { id: 'clip', mime: 'audio/wav', name: '原录音', transcript: '原文' },
    ];
  });
  await page.click('[data-page=library]');
  await page.click('.tone-tabs [data-op=custom]');
  await page.click('.tone-pick:has-text("原音色")');
  return page;
}

test('config seeds the library, and only a visible return after a minute reads the local index', async t => {
  const page = await library(t);
  await page.evaluate(() => visibility(59_999));
  await page.click('[data-page=studio]');
  await page.waitForSelector('[data-page=studio][aria-current=page]');
  await page.evaluate(() => {
    visibility(1);
    items.unshift({ id: 'two', source: 'm:direct', voice: 'b', name: '新音色' });
  });
  assert.deepEqual(await page.evaluate(() => calls), []);
  await page.click('[data-page=library]');
  await page.click('.tone-tabs [data-op=custom]');
  await page.waitForSelector('#toneRows :text("新音色")');
  await page.fill('#findTone', '音色');
  await page.fill('#scriptText', '保留这句台词');
  await page.evaluate(() => {
    visibility(59_999);
    visibility(1, true);
    items[0].name = '改名音色';
  });
  const list = { endpoint: 'library', body: { action: 'list' } };
  assert.deepEqual(await page.evaluate(() => calls), [list]);
  await page.evaluate(() => visibility());
  await page.waitForSelector('#toneRows :text("改名音色")');
  assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '原音色');
  assert.equal(await page.inputValue('#findTone'), '音色');
  assert.equal(await page.inputValue('#scriptText'), '保留这句台词');
  await page.evaluate(() => { window.failList = true; visibility(60_000); });
  await page.waitForSelector('#libraryWarning');
  assert.match(await page.innerText('#toneRows'), /改名音色/);
  await page.evaluate(() => { window.failList = false; visibility(59_999); });
  assert.deepEqual(await page.evaluate(() => calls), [list, list, list]);
  await page.evaluate(() => visibility(1));
  await page.waitForSelector('#libraryWarning', { state: 'hidden' });
  assert.deepEqual(await page.evaluate(() => calls), [list, list, list, list]);
});

test('concurrent reads coalesce and a late snapshot never replaces a manual write', async t => {
  const page = await library(t);
  await page.evaluate(() => { window.holdList = true; visibility(60_000); visibility(60_000); });
  await page.click('[data-op=manual]');
  await page.fill('#manualId', 'local-id');
  await page.click('#dialog [data-a=ok]');
  await page.waitForSelector('#toneDetail h3:has-text("local-id")');
  await page.evaluate(() => { finishList(); visibility(59_999); });
  assert.equal(await page.isVisible('#libraryUpdate'), false);
  assert.match(await page.innerText('#toneRows'), /local-id/);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['list', 'preset']);
});

test('a pending preview and playing audio survive manual updates without a second synthesis', async t => {
  const page = await library(t);
  await page.fill('#scriptText', '台词不变');
  await page.click('#scriptPlay');
  await page.waitForFunction(() => !!window.finishPreview);
  await page.evaluate(() => {
    items.push({ id: 'two', source: 'm:direct', voice: 'b', name: '新音色' });
    visibility(60_000);
  });
  await page.waitForSelector('#libraryUpdate');
  assert.doesNotMatch(await page.innerText('#toneRows'), /新音色/);
  await page.click('#libraryUpdate');
  assert.match(await page.innerText('#toneRows'), /新音色/);
  await page.evaluate(() => finishPreview());
  await page.waitForSelector('#scriptPlay:has-text("暂停")');
  await page.evaluate(() => { items.at(-1).name = '再次改名'; visibility(60_000); });
  await page.click('#libraryUpdate');
  assert.match(await page.innerText('#toneRows'), /再次改名/);
  assert.match(await page.innerText('#scriptPlay'), /暂停/);
  assert.equal(await page.inputValue('#scriptText'), '台词不变');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action || c.endpoint)),
    ['tts/preview', 'list', 'list']);
});

test('a paused recording keeps its seek position and defers removal until the user switches', async t => {
  const page = await library(t);
  await page.click('.tone-pick:has-text("原录音")');
  const play = page.locator('#toneDetail [data-op=sample]');
  await play.click();
  await page.waitForSelector('#toneDetail [data-op=sample]:has-text("暂停")');
  await play.click();
  const seek = page.locator('#toneDetail .sample-player input:enabled');
  await seek.evaluate(input => {
    input.value = '300';
    input.dispatchEvent(new Event('input'));
  });
  await page.evaluate(() => {
    items.unshift({ id: 'new', mime: 'audio/wav', name: '新录音' });
    visibility(60_000);
  });
  await page.waitForSelector('#libraryUpdate');
  assert.doesNotMatch(await page.innerText('#toneRows'), /新录音/);
  await page.click('#libraryUpdate');
  assert.match(await page.innerText('#toneRows'), /新录音/);
  assert.equal(await page.innerText('.tone-row[aria-current=true] strong'), '原录音');
  assert.equal(await seek.inputValue(), '300');
  await page.evaluate(() => { items.pop(); visibility(60_000); });
  await page.click('#libraryUpdate');
  assert.ok(await page.isVisible('#libraryUpdate'));
  assert.equal(await seek.inputValue(), '300');
  await play.click();
  await page.waitForSelector('#toneDetail [data-op=sample]:has-text("暂停")');
  await page.click('.tone-pick:has-text("新录音")');
  await page.click('#libraryUpdate');
  assert.doesNotMatch(await page.innerText('#toneRows'), /原录音/);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['read', 'list', 'list']);
});

test('a dirty transcript blocks automatic merging and its successful write supersedes the prompt', async t => {
  const page = await library(t);
  await page.click('.tone-pick:has-text("原录音")');
  await page.click('#toneDetail [data-op=transcript]');
  await page.fill('#referenceText', '正在修改的原文');
  await page.evaluate(() => {
    items.unshift({ id: 'new', mime: 'audio/wav', name: '新录音' });
    visibility(60_000);
  });
  await page.waitForSelector('#libraryUpdate');
  assert.doesNotMatch(await page.innerText('#toneRows'), /新录音/);
  assert.equal(await page.inputValue('#referenceText'), '正在修改的原文');
  await page.click('#saveText');
  await page.waitForSelector('#toneRows :text("新录音")');
  assert.equal(await page.isVisible('#libraryUpdate'), false);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.body.action)), ['list', 'transcript']);
});
