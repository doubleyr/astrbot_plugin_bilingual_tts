const assert = require('node:assert/strict');
const test = require('node:test');
const { openSettings } = require('./settings-fixture.cjs');

async function search(t, protocol, keyword, pages) {
  const page = await openSettings(t, config => {
    window.calls = [];
    window.AstrBotPluginView = {
      ready: async () => {},
      apiGet: async () => structuredClone(config),
      apiPost: async (endpoint, body) => {
        if (endpoint !== 'library') throw Error(endpoint);
        if (body.action === 'list') return { items: config.library };
        calls.push(structuredClone(body));
        if (body.action === 'discover') {
          const response = config.pages.shift();
          if (response.wait) await new Promise(resolve => { window.finishPage = resolve; });
          return response;
        }
        if (body.action === 'add_shared') {
          if (body.voice === 'other') return { voice: 'account-id', unsaved: true };
          return { voice: body.voice, items: config.library };
        }
        throw Error(body.action);
      },
    };
  }, false, config => {
    Object.assign(config.config.custom_tts_models[0], { protocol, model: 'model' });
    config.config.custom_tts_models.push({ id: 'second', name: '其他服务', protocol: 'fish_audio', model: 'model' });
    for (const key of [protocol, 'fish_audio']) config.audio_profiles[key] = { formats: ['mp3'], rates: [0] };
    config.pages = pages;
    config.library = [{ id: 'saved', source: 'm:direct', name: '本地已存', voice: 'public' }];
  });
  await page.click('[data-page=studio]');
  await page.focus('#findTone');
  if (keyword) await page.fill('#findTone', keyword);
  await page.selectOption('#onlineSource', 'm:direct');
  await page.click('[data-op=online]');
  await page.waitForSelector('.online-row');
  assert.equal(await page.inputValue('#toneSearch'), keyword);
  return page;
}

const directory = page => page.evaluate(async () =>
  (await import('./voice-directory.js')).directories.get('m:direct').items.map(t => t.voice));

for (const protocol of ['edge_tts', 'minimax']) {
  test(protocol + ' filters the full response before publishing results five at a time', async t => {
    const matches = Array.from({ length: 12 }, (_, i) => ({
      voice: 'id-' + i, name: '旁白' + i, language: i === 11 ? 'en-US' : 'zh-CN',
    }));
    const items = [{ voice: 'unrelated', name: '新闻' }, matches[0], ...matches];
    const page = await search(t, protocol, '旁白', [{ items }]);
    for (const count of [5, 10, 12]) {
      if (count > 5) await page.click('.online-more');
      assert.equal(await page.locator('.online-row').count(), count);
      assert.deepEqual(await directory(page), matches.slice(0, count).map(t => t.voice));
    }
    assert.equal(await page.locator('.online-more').count(), 0);
    await page.fill('#toneSearch', '');
    assert.equal(await page.locator('.online-row').count(), 5);
    if (protocol === 'edge_tts') await page.selectOption('#onlineLocalLang', 'en');
    else await page.fill('#toneSearch', '旁白11');
    assert.deepEqual(await page.locator('.online-row strong').allTextContents(), ['旁白11']);
    assert.deepEqual(await directory(page), [...matches.map(t => t.voice), 'unrelated']);
    assert.deepEqual(await page.evaluate(() => calls.map(c => [c.source, c.query])), [['m:direct', '']]);
  });
}

test('token pages deduplicate IDs and a late page cannot populate a different service', async t => {
  const items = Array.from({ length: 6 }, (_, i) => ({ voice: 'voice-' + i }));
  const page = await search(t, 'gemini', 'soft', [
    { items: items.slice(0, 5), has_more: true, next_page_token: 'next' },
    { items: items.slice(4), has_more: true, next_page_token: 'late' },
    { items: [{ voice: 'stale' }], wait: true },
    { items: [{ voice: 'fish' }] },
  ]);
  await page.click('.online-more');
  await page.waitForSelector('.online-row:nth-child(6)');
  const expected = items.map(t => t.voice);
  assert.deepEqual(await directory(page), expected);
  await page.click('.online-more');
  await page.waitForFunction(() => !!window.finishPage);
  await page.selectOption('#librarySource', 'm:second');
  await page.evaluate(() => finishPage());
  assert.equal(await page.locator('.online-row').count(), 0);
  assert.equal(await page.inputValue('#toneSearch'), '');
  assert.deepEqual(await page.evaluate(() => calls.map(c => [c.query, c.page_size, c.page_token || ''])),
    [['soft', 5, ''], ['soft', 5, 'next'], ['soft', 5, 'late']]);
  await page.click('#onlineSearchBtn');
  await page.waitForSelector('.online-row:has-text("fish")');
  assert.deepEqual(await page.evaluate(() => calls.slice(3).map(c => [c.source, c.page, c.page_size])),
    [['m:second', 1, 5]]);
  assert.deepEqual(await directory(page), expected);
});

test('only pending connection changes for the selected service block discovery', async t => {
  const page = await search(t, 'gemini', 'soft', [
    { items: [{ voice: 'initial' }] }, { items: [{ voice: 'fresh' }] },
  ]);
  for (const change of [{ proxy: 'https://proxy.invalid' }, { model: 'other' }]) {
    await page.evaluate(async change => {
      const { state } = await import('./store.js');
      Object.assign(state.models[0], { proxy: '', model: 'model' }, change);
    }, change);
    await page.click('#onlineSearchBtn');
    await page.waitForSelector('.tone-error:has-text("请先保存语音服务")');
  }
  assert.equal(await page.evaluate(() => calls.length), 1);
  await page.evaluate(async () => {
    const { state } = await import('./store.js');
    state.models[0].model = 'model';
    state.models[1].model = 'pending';
  });
  await page.click('#onlineSearchBtn');
  await page.waitForSelector('.online-row:has-text("fresh")');
  assert.equal(await page.evaluate(() => calls.length), 2);
});

test('a local ID never blocks an explicit ElevenLabs add or causes a repeat cloud write', async t => {
  const shared = { items: ['public', 'other'].map(voice => ({ voice, can_add: true, public_owner_id: 'owner' })) };
  const page = await search(t, 'elevenlabs', '', [shared, shared, { items: [{ voice: 'public' }] }]);
  const add = page.locator('.online-add-account');
  assert.equal(await add.count(), 0);
  await page.click('.online-row:first-child .option-main');
  assert.equal(await add.innerText(), '加入 ElevenLabs 账号并保存');
  assert.equal(await add.isEnabled(), true);
  await add.click();
  await page.waitForSelector('.online-add-account:disabled');
  await page.click('.online-row:last-child .option-main');
  await add.click();
  await page.waitForSelector('.tone-msg:has-text("本地保存失败")');
  assert.equal(await page.innerText('#toneSelected small'), 'account-id');
  await page.click('#onlineSearchBtn');
  await page.waitForSelector('#onlineSearchBtn:enabled');
  assert.equal(await add.isDisabled(), true);
  await page.click('.online-row:first-child .option-main');
  assert.equal(await add.isDisabled(), true);
  await page.click('.online-row:last-child .option-main');
  assert.equal(await page.innerText('#toneSelected small'), 'account-id');
  await page.selectOption('#onlineScope', 'account');
  await page.waitForSelector('.online-save-preset:disabled');
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.action === 'add_shared')
    .map(c => [c.source, c.public_owner_id, c.voice])), [
    ['m:direct', 'owner', 'public'], ['m:direct', 'owner', 'other'],
  ]);
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.action === 'discover')
    .map(c => [c.scope, c.page ?? null, c.page_size])), [['shared', 0, 5], ['shared', 0, 5], ['account', null, 5]]);
});
