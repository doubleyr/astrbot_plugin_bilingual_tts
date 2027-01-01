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
      else if (body.action === 'favorite' && body.favorite === false)
        window.items = items.filter(item => item.source !== body.source || item.voice !== body.voice);
      else if (body.action === 'transcript') items.find(item => item.id === body.id).transcript = body.text;
      else throw Error(body.action);
      return { items: structuredClone(items) };
    },
  };
}

async function library(t, withHost = false) {
  const page = await openSettings(t, fixture, false, config => {
    Object.assign(config.config.custom_tts_models[0], { protocol: 'fish_audio', model: 's1' });
    if (withHost) config.tts_providers = [
      { id: 'host', label: '托管', protocol: 'fish_audio', model: 's1', revision: 'A' },
    ];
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

test('cross-tab favorites use only matching connections and notice revision-only changes', async t => {
  const page = await library(t, true);
  await page.click('.tone-tabs [data-op=favorites]');
  await page.evaluate(() => {
    items.unshift(
      { source: 'm:direct', voice: 'private', name: '直连收藏', favorite: true, favorite_revision: 'plans' },
      { source: 'p:host', voice: 'private', name: '托管收藏', favorite: true, favorite_revision: 'A' },
      { source: 'p:host', voice: 'revoked', name: '连接已失效的收藏', favorite: true, favorite_stale: true },
    );
    visibility(60_000);
  });
  async function checkBlocked(name) {
    await page.click(`.tone-pick:has-text("${name}")`);
    assert.equal(await page.locator('#toneDetail :is(#scriptPlay, [data-op=edit]):enabled').count(), 0);
  }
  await checkBlocked('连接已失效的收藏');
  for (const name of ['直连收藏', '托管收藏']) {
    await page.click(`.tone-pick:has-text("${name}")`);
    assert.ok(await page.isVisible('#toneDetail .tone-info [data-op=edit]:enabled'));
    await page.click('#scriptPlay');
    await page.waitForFunction(() => !!window.finishPreview);
    await page.evaluate(() => { finishPreview(); delete window.finishPreview; });
    await page.waitForSelector('#scriptPlay:has-text("暂停")');
  }
  // End playback so a visible return applies the new index immediately.
  await page.fill('#scriptText', '保留这句台词');
  await page.evaluate(() => {
    items[0].favorite_revision = 'other';
    items[1].favorite_revision = 'B';
    visibility(60_000);
  });
  await page.waitForSelector('#scriptPlay:enabled', { state: 'hidden' });
  await checkBlocked('直连收藏');
  await checkBlocked('托管收藏');
  await page.click('.tone-row:has-text("托管收藏") .tone-star[aria-pressed=true]');
  await page.waitForSelector('.tone-row:has-text("托管收藏")', { state: 'detached' });
  assert.ok(await page.isVisible('.tone-row:has-text("直连收藏") .tone-star[aria-pressed=true]'));
  assert.deepEqual(await page.evaluate(() => calls.map(({ endpoint, body }) => {
    if (endpoint !== 'tts/preview') return body.action;
    return body.custom_tts_model ? [body.custom_tts_model.id, body.voice_options.voice_id, body.config_revision]
      : [body.tts_provider_id, body.voice_options.voice_id, body.voice_options.host_revision];
  })), ['list', ['direct', 'private', 'plans'], ['host', 'private', 'A'], 'list', 'favorite']);
});

test('concurrent reads coalesce and a late snapshot never replaces a manual write', async t => {
  const page = await library(t);
  await page.evaluate(() => {
    window.holdList = true;
    visibility(60_000);
    visibility(60_000);
    // Another tab's star appears first in the write response, not the pending list.
    items.push({ source: 'm:direct', voice: 'new', name: '同步收藏', favorite: true, favorite_revision: 'plans' });
  });
  await page.click('[data-op=manual]');
  await page.fill('#manualId', 'local-id');
  await page.click('#dialog [data-a=ok]');
  await page.waitForSelector('#toneDetail h3:has-text("local-id")');
  await page.evaluate(() => { finishList(); visibility(59_999); });
  assert.equal(await page.isVisible('#libraryUpdate'), false);
  assert.match(await page.innerText('#toneRows'), /local-id/);
  await page.click('.tone-tabs [data-op=favorites]');
  await page.click('.tone-pick:has-text("同步收藏")');
  assert.ok(await page.isVisible('#scriptPlay:enabled'));
  assert.ok(await page.isVisible('#toneDetail .tone-info [data-op=edit]:enabled'));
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
