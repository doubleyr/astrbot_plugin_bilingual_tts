// End-to-end input events with an in-memory service directory. No network or TTS.
const assert = require('node:assert/strict');
const test = require('node:test');
const { openPanel, defaultRule, ruleTemplate } = require('./settings-fixture.cjs');

function directory(config) {
  window.calls = [];
  window.AstrBotPluginView = {
    ready: async () => {},
    apiGet: async () => structuredClone(config),
    apiPost: async (endpoint, body) => {
      calls.push({ endpoint, ...structuredClone(body) });
      if (endpoint !== 'library') throw Error(endpoint);
      if (body.action === 'preset') {
        config.library.push({ ...body, id: 'preset' });
        return { items: structuredClone(config.library) };
      }
      if (body.action === 'add_shared') return { voice: 'account-id', unsaved: true };
      if (body.action !== 'discover') throw Error(body.action);
      if (body.source === 'm:edge_tts' || body.source === 'm:minimax') return { items: [
        { name: '甲', voice: 'fr-Multilingual', language: 'fr-FR', gender: '女' },
        { name: '乙', voice: 'de', language: 'de-DE', gender: '男' },
      ] };
      if (body.source === 'm:elevenlabs') return { items: [
        { name: '社区', voice: 'shared', can_add: true, public_owner_id: 'owner' },
      ] };
      if (window.many) return { items: Array.from({ length: 60 }, (_, i) => ({
        voice: 'result-' + i, name: '结果' + i + '长名称'.repeat(6),
        preview_url: 'https://sample.invalid/' + i,
      })) };
      const items = [{ name: '候选甲', voice: 'A' }];
      if (body.page === 2 || body.page_token) return { items: [...items, { name: '候选乙', voice: 'B' }] };
      return { items, has_more: true, next_page: 2, next_page_token: body.source === 'm:gemini' ? 'next' : '' };
    },
  };
}

async function open(t, mobile = false) {
  const protocols = ['fish_audio', 'elevenlabs', 'gemini', 'minimax', 'edge_tts'];
  const page = await openPanel(t, {
    version: 'test', revision: { body: 'plans', access: 'on' },
    config: { config_version: 4, enable: true, tts_concurrency: 4, provider_models: [],
      custom_tts_models: protocols.map(protocol => ({ id: protocol, name: protocol, model: 'model', protocol,
        has_api_key: true, base_url: 'https://service.invalid' })) },
    routing: { voice_plans: [], voice_rules: [defaultRule], rule_template: ruleTemplate,
      voice_presets: [{ id: 'one', name: '原声', active_custom_tts_id: 'fish_audio', voice_id: 'original' }] },
    audio_profiles: Object.fromEntries(protocols.map(id => [id, { formats: ['mp3'], rates: [0] }])),
    audio_overrides: [], library: [], tts_providers: [], personas: [], sessions: [],
    preview_samples: { 中文: '你好', 日语: 'テスト' },
  }, directory, mobile);
  await page.click('[data-page=studio]');
  await page.waitForSelector('.tone-row');
  return page;
}

test('online filters, query scopes and page cursors stay with the originating service', async t => {
  const page = await open(t);
  await page.click('[data-op=online]');
  const service = id => page.selectOption('#onlineService', 'm:' + id);
  const query = async () => {
    await page.click('#onlineSearchBtn');
    await page.waitForSelector('.online-row');
  };
  await service('fish_audio');
  await page.selectOption('#onlineScope', 'licensed');
  await page.selectOption('#onlineSort', 'task_count');
  await page.fill('#toneSearch', '已提交');
  await page.dispatchEvent('#toneSearch', 'keydown', { key: 'Enter', isComposing: true });
  assert.equal(await page.evaluate(() => calls.length), 0);
  await page.press('#toneSearch', 'Enter');
  await page.fill('#toneSearch', 'a'.repeat(32));
  await page.click('.online-more');
  assert.deepEqual(await page.locator('.online-row strong').allTextContents(), ['候选甲', '候选乙']);
  await page.selectOption('#onlineScope', 'lookup');
  assert.equal(await page.isVisible('#onlineSort'), false);
  await service('gemini');
  await page.selectOption('#onlineScope', 'all');
  await page.selectOption('#onlineLang', 'ja-JP');
  await page.selectOption('#onlineGender', 'female');
  await query();
  await page.click('.online-more');
  await service('elevenlabs');
  await page.selectOption('#onlineScope', 'account');
  assert.equal(await page.isVisible('#onlineSort'), false);
  await query();
  for (const protocol of ['edge_tts', 'minimax']) {
    await service(protocol);
    if (protocol === 'minimax') await page.selectOption('#onlineScope', 'cloning');
    await page.fill('#toneSearch', 'fr');
    await query();
    assert.deepEqual(await page.locator('.online-row strong').allTextContents(), ['甲']);
    await page.fill('#toneSearch', '');
    if (protocol === 'edge_tts') await page.selectOption('#onlineLocalLang', 'multi');
    else await page.fill('#toneSearch', '女声');
    assert.deepEqual(await page.locator('.online-row strong').allTextContents(), ['甲']);
  }
  const calls = await page.evaluate(() => window.calls);
  assert.deepEqual(calls.map(c => [c.scope, c.query, c.page ?? c.page_token]), [
    ['licensed', '已提交', 1], ['licensed', '已提交', 2], ['lookup', 'a'.repeat(32), 1],
    ['all', '', undefined], ['all', '', 'next'], ['account', '', undefined],
    ['all', '', undefined], ['cloning', '', undefined],
  ]);
  assert.ok(calls.every(c => c.action === 'discover' && c.config_revision === 'plans'));
  assert.equal(calls[1].sort, 'task_count');
  assert.deepEqual([calls[4].language, calls[4].gender, calls[4].page_size], ['ja-JP', 'female', 30]);
});

test('a returned ElevenLabs ID can be saved without repeating the account write or picking a row', async t => {
  const page = await open(t);
  await page.click('[data-op=online]');
  await page.selectOption('#onlineService', 'm:elevenlabs');
  await page.click('#onlineSearchBtn');
  await page.dblclick('.online-add-account');
  assert.equal(await page.inputValue('.online-message input'), 'account-id');
  assert.ok(await page.isDisabled('#onlineUse'));
  await page.click('.online-message button');
  await page.click('.online-row .option-main');
  assert.equal(await page.innerText('.online-id'), 'account-id');
  await page.click('#onlineUse');
  assert.equal(await page.innerText('#toneDetail .tone-code span'), 'account-id');
  const calls = await page.evaluate(() => window.calls);
  assert.deepEqual(calls.map(c => c.action), ['discover', 'add_shared', 'preset']);
  assert.equal(calls[1].revision.body, 'plans');
  assert.equal(calls[2].voice, 'account-id');
});

async function editor(page) {
  await page.click('#myVoices');
  await page.click('.tone-row[aria-current=true] [data-op=edit]');
  await page.click('#sourceToggle');
  await page.click('#sourceOnline');
}
test('editor Enter commits a row, Escape restores the draft and composition does neither', async t => {
  const page = await open(t);
  await editor(page);
  assert.equal(await page.isVisible('#saveVoice'), false);
  assert.equal(await page.locator('#onlineService').count(), 0);
  await page.press('#toneSearch', 'Enter');
  await page.click('.online-row .option-main');
  assert.match(await page.innerText('.online-choice'), /暂无样音/);
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#voiceId'), 'original');
  await page.click('#sourceToggle');
  await page.click('#sourceOnline');
  await page.click('#onlineSearchBtn');
  await page.dispatchEvent('.online-row .option-main', 'keydown', { key: 'Enter', isComposing: true });
  assert.ok(await page.isVisible('#onlineUse'));
  await page.press('.online-row .option-main', 'Enter');
  assert.equal(await page.inputValue('#voiceId'), 'A');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.action)), ['discover', 'discover']);
});

for (const inEditor of [false, true]) {
  test('touch taps in ' + (inEditor ? 'editor' : 'library') + ' only choose the same visible result', async t => {
    const page = await open(t, true);
    await page.evaluate(() => { window.many = true; });
    if (inEditor) await editor(page);
    else {
      await page.click('[data-op=online]');
      await page.selectOption('#onlineService', 'm:fish_audio');
    }
    await page.tap('#onlineSearchBtn');
    const rows = page.locator('.online-row .option-main');
    await rows.first().tap();
    await rows.nth(1).tap();
    assert.match(await page.innerText('.online-choice strong'), /结果1长名称/);
    await page.locator('.online-results').evaluate(list => { list.scrollTop = list.scrollHeight; });
    const last = rows.last();
    await last.tap();
    for (const width of [320, 390, 740, 741, 860, 861]) {
      await page.setViewportSize({ width, height: 840 });
      await last.scrollIntoViewIfNeeded();
      for (const locator of [last, page.locator('.online-play'), page.locator('#onlineUse')]) {
        assert.ok(await locator.evaluate(el => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        }), '可点击 ' + width + 'px ' + locator);
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await last.scrollIntoViewIfNeeded();
    const box = await last.boundingBox();
    const tap = () => page.touchscreen.tap(box.x + 25, box.y + box.height / 2);
    await tap();
    await tap();
    await page.waitForSelector('.online-panel', { state: 'detached' });
    if (inEditor) assert.equal(await page.inputValue('#voiceId'), 'result-59');
    else assert.equal(await page.innerText('#toneDetail .tone-code span'), 'result-59');
    assert.deepEqual(await page.evaluate(() => calls.map(c => c.action)), ['discover']);
  });
}
