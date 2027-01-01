const assert = require('node:assert/strict');
const test = require('node:test');
const { openSettings } = require('./settings-fixture.cjs');

async function search(t, protocol, pages, secondPages) {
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
          const response = config.pages[body.source].shift();
          if (response.wait) await new Promise(resolve => { window.finishPage = resolve; });
          return structuredClone(response);
        }
        if (body.action === 'favorite') {
          const { source, voice, name, favorite } = body;
          config.library.push({ source, voice, name, favorite });
          return { items: structuredClone(config.library) };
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
    if (secondPages)
      config.config.custom_tts_models.push({ id: 'second', name: '其他服务', protocol: 'fish_audio', model: 'model' });
    for (const key of [protocol, 'fish_audio']) config.audio_profiles[key] = { formats: ['mp3'], rates: [0] };
    config.pages = { 'm:direct': pages, 'm:second': secondPages };
    config.library = [{ id: 'saved', source: 'm:direct', name: '本地已存', voice: 'public' }];
  });
  await page.click('[data-page=library]');
  await page.waitForSelector('.tone-tabs [data-op=favorites][aria-pressed=true]');
  assert.equal(await page.evaluate(() => calls.length), 0);
  await page.click('.tone-tabs [data-op=online]');
  await page.waitForSelector('#toneRows .tone-row');
  return page;
}

async function filter(page, fields) {
  await page.click('#filterTones');
  const before = await page.evaluate(() => calls.length);
  for (const [key, value] of Object.entries(fields))
    await page.click(`#toneFilters [data-filter="${key}"][value="${value}"]`);
  assert.equal(await page.evaluate(() => calls.length), before);
  await page.click('#toneFilters .primary');
}

const names = page => page.locator('#toneRows .tone-pick strong').allTextContents();
const directory = page => page.evaluate(async () =>
  (await import('./voice-directory.js')).directories.get('m:direct').items.map(t => t.voice));
const next = '#tonePager [data-op=next]';

test('leaving online search cancels pending pages and preserves the last visible page for manual continuation', async t => {
  const items = Array.from({ length: 11 }, (_, i) => ({ voice: 'item-' + i, language: 'zh' }));
  const page = await search(t, 'fish_audio', [
    { items: [{ voice: 'initial' }] },
    { wait: true, items: [{ voice: 'late', language: 'zh' }], has_more: true, next_page: 2 },
    { items: items.slice(0, 10), has_more: true, next_page: 2 },
    { wait: true, conflict: true },
    { items: items.slice(10) },
  ]);
  await page.fill('#findTone', '旁白');
  await filter(page, { language: '中文' });
  await page.waitForFunction(() => !!window.finishPage);
  await page.click('[data-page=plans]');
  await page.waitForSelector('[data-page=plans][aria-current=page]');
  await page.evaluate(() => { finishPage(); delete window.finishPage; });
  assert.deepEqual(await directory(page), ['initial']);
  assert.equal(await page.evaluate(() => calls.length), 2);

  await page.click('[data-page=library]');
  await page.click('.tone-tabs [data-op=online]');
  assert.equal(await page.inputValue('#findTone'), '旁白');
  await page.click('#toneRows [data-op=search]');
  await page.waitForFunction(() => !!window.finishPage);
  await page.click('.tone-tabs [data-op=favorites]');
  await page.click('.tone-tabs [data-op=online]');
  assert.deepEqual(await names(page), items.slice(0, 10).map(t => t.voice));
  assert.equal(await page.evaluate(() => calls.length), 4);
  await page.click(next);
  await page.waitForSelector('.tone-pick:has-text("item-10")');
  await page.evaluate(() => finishPage());
  assert.deepEqual(await directory(page), items.map(t => t.voice));
  assert.deepEqual(await page.evaluate(() => calls.slice(1).map(c => [c.query, c.language, c.page])),
    [1, 1, 2, 2].map(p => ['旁白', 'zh', p]));
});

test('online typing waits 500 ms after composition, Enter submits once, and navigation cancels drafts', async t => {
  const items = Array.from({ length: 12 }, (_, i) => ({ voice: 'voice-' + i }));
  const page = await search(t, 'fish_audio', [{ items }, { items }, { items }, { items }]);
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await page.clock.pauseAt(new Date('2026-01-01T00:00:05Z'));
  const input = page.locator('#findTone');
  const queries = () => page.evaluate(() => calls.map(c => c.query));
  assert.equal(await page.locator('.tone-search [data-op=search]').count(), 0);
  await input.fill('b');
  await page.clock.runFor(400);
  await input.dispatchEvent('compositionstart');
  await input.fill('bai');
  await input.press('Enter');
  await page.clock.runFor(600);
  await input.fill('白');
  await input.dispatchEvent('compositionend');
  await page.clock.runFor(499);
  assert.deepEqual(await queries(), ['']);
  await page.clock.runFor(1);
  assert.deepEqual(await queries(), ['', '白']);
  await input.fill('白云');
  await input.press('Enter');
  assert.deepEqual(await queries(), ['', '白', '白云']);
  await page.clock.runFor(600);
  await input.clear();
  await page.clock.runFor(500);
  assert.deepEqual(await queries(), ['', '白', '白云', '']);

  await input.fill('翻页前');
  await page.click(next);
  assert.equal(await input.inputValue(), '');
  await input.fill('切换前');
  await page.click('[data-op=custom]');
  await page.clock.runFor(600);
  await page.click('[data-op=online]');
  assert.equal(await input.inputValue(), '');
  assert.equal(await page.innerText('#tonePager span'), '第 2 页');
  assert.deepEqual(await queries(), ['', '白', '白云', '']);
});

test('all services interleave across cached pages and filters never replace the audition', async t => {
  const edge = Array.from({ length: 38 }, (_, i) => ({
    voice: 'id-' + i, name: '甲' + i, language: i === 31 ? 'fr' : i === 32 ? '' : 'zh-CN',
    gender: i < 31 ? '女' : '',
  }));
  const fish = Array.from({ length: 21 }, (_, i) => ({ voice: 'id-' + i, name: '乙' + i }));
  const page = await search(t, 'edge_tts', [{ items: edge }], [
    { items: fish.slice(0, 20), has_more: true, next_page: 2 }, { items: fish.slice(20) },
  ]);
  await page.waitForSelector('.tone-pick:has-text("乙0")');
  const pairs = offset => Array.from({ length: 5 }, (_, i) => ['甲' + (offset + i), '乙' + (offset + i)]).flat();
  assert.deepEqual(await names(page), pairs(0));
  await page.click('.tone-pick:has-text("乙1")');
  await page.fill('#scriptText', '用这句话对比');
  await page.click(next);
  await page.click('[data-op=featured]');
  await page.click('[data-op=online]');
  assert.deepEqual(await names(page), pairs(5));
  await page.click('#tonePager [data-op=prev]');
  assert.deepEqual(await names(page), pairs(0));
  for (const offset of [5, 10, 15]) {
    await page.click(next);
    assert.deepEqual(await names(page), pairs(offset));
  }
  assert.deepEqual(await page.evaluate(() => calls.map(c => [c.source, c.page_size])),
    [['m:direct', 20], ['m:second', 20]]);
  await page.click(next);
  await page.waitForSelector('.tone-pick:has-text("乙20")');
  assert.deepEqual((await names(page)).slice(0, 3), ['甲20', '乙20', '甲21']);
  await filter(page, { source: 'm:direct', language: '其他', gender: '其他' });
  assert.deepEqual(await names(page), ['甲31', '甲32']);
  assert.equal(await page.innerText('#tonePager span'), '第 1 页');
  assert.equal(await page.innerText('#toneDetail h3'), '乙1');
  assert.equal(await page.inputValue('#scriptText'), '用这句话对比');
  assert.deepEqual(await page.evaluate(() => calls.map(c => [c.source, c.page ?? null])),
    [['m:direct', null], ['m:second', 1], ['m:second', 2]]);
});

for (const protocol of ['edge_tts', 'minimax']) {
  test(protocol + ' filters its full directory locally and shows ten rows per page', async t => {
    const matches = Array.from({ length: 32 }, (_, i) => ({
      voice: 'id-' + i, name: '旁白' + i, language: i === 31 ? 'en-US' : 'zh-CN',
    }));
    const items = [{ voice: 'unrelated', name: '新闻' }, matches[0], ...matches];
    const page = await search(t, protocol, [{ items }]);
    await page.fill('#findTone', '旁白');
    await page.press('#findTone', 'Enter');
    for (const start of [0, 10, 20, 30]) {
      if (start) await page.click(next);
      assert.deepEqual(await names(page), matches.slice(start, start + 10).map(t => t.name));
    }
    assert.ok(await page.isDisabled(next));
    assert.deepEqual(await directory(page), matches.map(t => t.voice));
    if (protocol === 'edge_tts') await filter(page, { language: '英语' });
    else {
      await page.fill('#findTone', '旁白31');
      await page.press('#findTone', 'Enter');
    }
    assert.deepEqual(await names(page), ['旁白31']);
    assert.deepEqual(await page.evaluate(() => calls.map(c => [c.source, c.query])), [['m:direct', '']]);
  });
}

test('token pages deduplicate IDs and a late page cannot populate a different service', async t => {
  const items = Array.from({ length: 30 }, (_, i) => ({ voice: 'voice-' + i }));
  const page = await search(t, 'gemini', [
    { items: [{ voice: 'initial' }] },
    { items: items.slice(0, 29), has_more: true, next_page_token: 'next' },
    { items: items.slice(28), has_more: true, next_page_token: 'late' },
    { items: [{ voice: 'stale' }], wait: true },
  ], [{ items: [] }, { items: [{ voice: 'fish' }] }]);
  await page.fill('#findTone', 'soft');
  await filter(page, { source: 'm:direct' });
  const expected = items.map(t => t.voice);
  assert.deepEqual(await directory(page), expected);
  for (let i = 0; i < 3; i++) await page.click(next);
  await page.waitForFunction(() => !!window.finishPage);
  await filter(page, { source: 'm:second' });
  await page.evaluate(() => finishPage());
  assert.deepEqual(await names(page), ['fish']);
  assert.equal(await page.inputValue('#findTone'), 'soft');
  assert.deepEqual(await page.evaluate(() => calls.slice(2).map(c =>
    [c.source, c.query, c.page_size, c.page_token || c.page || null])), [
    ['m:direct', 'soft', 30, null], ['m:direct', 'soft', 30, 'next'], ['m:direct', 'soft', 30, 'late'],
    ['m:second', 'soft', 30, 1],
  ]);
  assert.deepEqual(await directory(page), expected);
});

test('continuing after a sparse batch fills the first page before advancing', async t => {
  const items = Array.from({ length: 12 }, (_, i) => ({ voice: 'item-' + i }));
  const page = await search(t, 'fish_audio', [
    { items: items.slice(0, 1), has_more: true, next_page: 2 },
    { items: [], has_more: true, next_page: 3 },
    { items: [], has_more: true, next_page: 4 },
    { items: items.slice(1) },
  ]);
  await page.waitForSelector('#toneRows[aria-busy=false]');
  assert.deepEqual(await names(page), ['item-0']);
  await page.click(next);
  await page.waitForSelector('#toneRows[aria-busy=false]');
  assert.deepEqual(await names(page), items.slice(0, 10).map(t => t.voice));
  await page.click(next);
  assert.deepEqual(await names(page), ['item-10', 'item-11']);
  assert.equal(await page.evaluate(() => calls.length), 4);
});

test('a late conflict from a superseded query cannot invalidate a newer directory', async t => {
  const page = await search(t, 'fish_audio', [
    { items: [{ voice: 'first' }] },
    { wait: true, conflict: true },
    { items: [{ voice: 'new' }] },
  ]);
  await page.fill('#findTone', 'old');
  await page.press('#findTone', 'Enter');
  await page.waitForFunction(() => !!window.finishPage);
  await page.fill('#findTone', 'new');
  await page.press('#findTone', 'Enter');
  await page.waitForSelector('#toneRows .tone-pick:has-text("new")');
  await page.evaluate(() => finishPage());
  assert.deepEqual(await directory(page), ['new']);
  assert.deepEqual(await names(page), ['new']);
});

test('only pending connection changes for the selected service block discovery', async t => {
  const page = await search(t, 'gemini', [
    { items: [{ voice: 'initial' }] }, { items: [{ voice: 'fresh' }] },
  ], [{ items: [] }]);
  for (const change of [{ proxy: 'https://proxy.invalid' }, { model: 'other' }]) {
    await page.evaluate(async change => {
      const { state } = await import('./store.js');
      Object.assign(state.models[0], { proxy: '', model: 'model' }, change);
    }, change);
    await filter(page, { source: 'm:direct' });
    await page.waitForSelector('#onlineStatus:has-text("请先保存语音服务")');
  }
  assert.equal(await page.evaluate(() => calls.length), 2);
  await page.evaluate(async () => {
    const { state } = await import('./store.js');
    state.models[0].model = 'model';
    state.models[1].model = 'pending';
  });
  await page.click('#toneRows [data-op=search]');
  await page.waitForSelector('.tone-pick:has-text("fresh")');
  assert.equal(await page.evaluate(() => calls.length), 3);
});

test('starring a public result only saves a plugin marker, even when the provider offers an account action', async t => {
  const item = { voice: 'other', name: '共享旁白', can_add: true, public_owner_id: 'owner', preview_url: 'temporary' };
  const page = await search(t, 'elevenlabs', [{ items: [item] }, { items: [] }]);
  await page.click('#toneRows .tone-star');
  await page.waitForSelector('#toneRows .tone-star[aria-pressed=true]');
  await page.press('#findTone', 'Enter');
  await page.waitForSelector('#toneRows .catalog-empty');
  await page.click('[data-op=favorites]');
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.action !== 'discover')), [{
    action: 'favorite', source: 'm:direct', voice: 'other', name: '共享旁白', favorite: true, config_revision: 'plans',
  }]);
  assert.deepEqual(await names(page), ['共享旁白']);
  // A different query removed the hit, but the connection did not change.
  await page.click('.tone-pick:has-text("共享旁白")');
  assert.ok(await page.isVisible('#scriptPlay:enabled'));
});

test('a local ID never blocks an explicit ElevenLabs add or causes a repeat cloud write', async t => {
  const shared = { items: ['public', 'other'].map(voice => ({ voice, can_add: true, public_owner_id: 'owner' })) };
  const page = await search(t, 'elevenlabs', [shared, shared, { items: [{ voice: 'public' }] }]);
  const add = page.locator('#toneDetail .online-add-account');
  assert.equal(await page.locator('#toneRows .online-add-account, .online-save-preset').count(), 0);
  await page.click('.tone-pick:has-text("本地已存")');
  await add.click();
  assert.equal(await page.evaluate(() => calls.some(c => c.action === 'add_shared')), false);
  await page.click('#confirmToneAction');
  await page.waitForSelector('.tone-tabs [data-op=custom][aria-pressed=true]');
  assert.equal(await page.innerText('#toneDetail .tone-code span'), 'public');
  await page.click('[data-op=online]');
  assert.equal(await add.count(), 0);
  await page.click('.tone-pick:has-text("other")');
  await add.click();
  await page.click('#confirmToneAction');
  await page.waitForSelector('.tone-msg:has-text("本地保存失败")');
  assert.equal(await page.inputValue('.tone-msg input'), 'account-id');
  assert.ok(await page.isDisabled('#confirmToneAction'));
  await page.click('#doneToneAction');
  await page.waitForSelector('#toneAction', { state: 'detached' });
  await page.press('#findTone', 'Enter');
  for (const name of ['本地已存', 'other']) {
    await page.click(`.tone-pick:has-text("${name}")`);
    assert.equal(await add.count(), 0);
  }
  await page.selectOption('#onlineScope', 'account');
  await page.click('.tone-pick:has-text("本地已存")');
  assert.equal(await add.count(), 0);
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.action === 'add_shared')
    .map(c => [c.source, c.public_owner_id, c.voice])), [
    ['m:direct', 'owner', 'public'], ['m:direct', 'owner', 'other'],
  ]);
  assert.deepEqual(await page.evaluate(() => calls.filter(c => c.action === 'discover')
    .map(c => [c.scope, c.page ?? null, c.page_size])), [['shared', 0, 30], ['shared', 0, 30], ['account', null, 30]]);
});
