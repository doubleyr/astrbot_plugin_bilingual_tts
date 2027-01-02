// The panel runs against a local, simulated AstrBot API. No provider calls.
const assert = require('node:assert/strict');
const test = require('node:test');
const { openPanel } = require('./settings-fixture.cjs');

async function openDiagnostics(t, mobile = false, view = 'records') {
  const config = {
    version: 'test', revision: { body: 'same', access: 'on' },
    config: { config_version: 4, enable: true, custom_tts_models: [], tts_concurrency: 3 },
    routing: { voice_rules: [], rule_template: {}, voice_plans: [], voice_presets: [] },
    audio_profiles: {}, audio_overrides: [], preview_samples: { 日语: 'テスト' }, tts_providers: [],
    personas: [], sessions: [{ umo: 'native:GroupMessage:123', name: '工作群' }], users: [],
  };
  const page = await openPanel(t, config, (config, { saveResult }) => {
    const recent = ['sent', 'score', 'score', 'unknown', 'long', 'synthesis', 'pending'].map((status, i) => ({
      status, content_enabled: i === 3, id: 9 - i, at: Date.now() - i * 10000, ms: i ? 32 : 2205,
      chat: i ? '朋友群' : 'native:GroupMessage:123', bot: '机器人', persona: '助手', plan: '历史方案',
      preset: 'one', preset_name: '小雪', mode: 'simple', output: 'text_then_voice', tier: '日常',
      steps: [
        { stage: 'decision', status: 'eligible', at: 1, threshold: 3 },
        { stage: 'mode', status: 'simple', at: 2, score: i === 1 ? 2 : null },
      ],
    }));
    recent[0].steps.push({ stage: 'synthesis', status: 'ready', at: 2050, ms: 2000 });
    recent[0].steps.push({ stage: 'send', status: 'receipt', at: 2205, message_id: '123' });
    recent[3].content = { body: '隐私正文' };
    recent[4].steps.push({ stage: 'clean', status: 'changed', at: 4, before: 211, after: 156, max_length: 100 });
    recent[5].steps.push({ stage: 'delivery', status: 'synthesis', at: 7, detail: '鉴权失败，请检查密钥。' });
    recent[6].chat = '<img src=x onerror="window.leaked=true">' + 'A'.repeat(150);
    const data = {
      recent, counts: { sent: 1 }, debug: false,
      environment: { ffmpeg: true, silk: false, warnings: ['缺少 SILK 编码器。'] },
    };
    window.snapshot = data;
    window.saves = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async s => { window.copied = s; } } });
    HTMLAnchorElement.prototype.click = async function () {
      if (this.download.endsWith('.txt')) {
        window.savedTurn = { name: this.download, text: await (await fetch(this.href)).text() };
        return;
      }
      window.downloads = (window.downloads || 0) + 1;
      window.downloaded = await (await fetch(this.href)).json();
    };
    return {
      apiGet: async path => structuredClone(path === 'diagnostics' ? data : config),
      apiPost: async (path, body) => {
        if (path === 'config/save') {
          saves.push(body);
          return saveResult();
        }
        if (path !== 'diagnostics') throw Error(path);
        if (body.clear) data.recent = [];
        if ('debug' in body) {
          data.debug = body.debug;
          if (body.debug) throw Error('模拟回执丢失');
        }
        return structuredClone(data);
      },
    };
  }, {
    hash: '#/general',
    ...(mobile ? { viewport: { width: 320, height: 700 }, colorScheme: 'dark' } : {}),
  });
  await page.waitForSelector('.run-overview');
  if (view === 'records') await page.click('[data-view=records]');
  return page;
}

async function applyFilters(page, filters) {
  await page.click('[data-filter-toggle]');
  for (const [key, value] of Object.entries(filters))
    await page.selectOption(`[data-filter="${key}"]`, value);
  await page.click('[data-done]');
}

test('the dashboard opens first and switching views preserves separate scopes and open records', async t => {
  const page = await openDiagnostics(t, true, 'dashboard');
  const dashboard = page.locator('[data-view=dashboard]');
  const records = page.locator('[data-view=records]');
  assert.equal(await dashboard.getAttribute('aria-pressed'), 'true');
  assert.equal(await records.getAttribute('aria-pressed'), 'false');
  for (const panel of ['.run-overview', '.rating-bars', '.turn-latency'])
    assert.ok(await page.isVisible(panel), panel);
  assert.ok(await page.isHidden('.runtime ol'));
  assert.ok(await page.isHidden('[data-map-toggle]'));
  assert.ok(await page.isHidden('.logFilters'));
  assert.doesNotMatch(await page.innerText('.runtime'), /隐私正文/);
  for (const width of [320, 390, 1024]) {
    await page.setViewportSize({ width, height: 760 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll('.run-overview, .rating-bars, .turn-latency')]
        .every(el => el.scrollWidth <= el.clientWidth + 1)));
  }
  await page.setViewportSize({ width: 390, height: 760 });
  assert.ok(await page.isHidden('[data-export]'));
  await page.click('[data-filter-toggle]');
  assert.deepEqual((await page.locator('.logFilters [data-filter]').evaluateAll(
    fields => fields.map(field => field.dataset.filter))).sort(), ['bot', 'chat', 'plan']);
  await page.selectOption('[data-filter=chat]', '朋友群');
  assert.equal(await page.innerText('.outcome-ring strong'), '7');
  await page.click('[data-done]');
  assert.equal(await page.innerText('.outcome-ring strong'), '5');
  await records.click();
  assert.equal(await records.getAttribute('aria-pressed'), 'true');
  assert.equal(await dashboard.getAttribute('aria-pressed'), 'false');
  assert.ok(await page.isVisible('[data-map-toggle]'));
  assert.ok(await page.isHidden('.run-overview'));
  assert.ok(await page.isHidden('.rating-bars'));
  assert.ok(await page.isVisible('[data-export]'));
  assert.equal(await page.locator('.runtime li').count(), 7);
  await applyFilters(page, { chat: 'native:GroupMessage:123' });
  assert.equal(await page.locator('.runtime li').count(), 1);
  await page.locator('.runtime li summary').first().click();
  const expanded = page.locator('.runtime li > details[open] .turn-flow');
  await expanded.waitFor();
  await dashboard.click();
  assert.ok(await expanded.isHidden());
  assert.equal(await page.innerText('.outcome-ring strong'), '5');
  await records.click();
  assert.ok(await expanded.isVisible());
  assert.equal(await page.innerText('.runtime li > details[open] .turn-time small'), '#9');
  await page.click('[aria-label=刷新运行诊断]');
  assert.equal(await page.locator('.runtime li').count(), 1);
  await dashboard.click();
  assert.equal(await page.innerText('.outcome-ring strong'), '5');
});

test('record filters are a draft until applied and content means recorded data, not the debug flag', async t => {
  const page = await openDiagnostics(t, true);
  await page.evaluate(() => {
    snapshot.recent[0].content_enabled = true;
    snapshot.recent[0].content = {};
  });
  await page.click('[aria-label=刷新运行诊断]');
  const turns = page.locator('.runtime li .turn-time small');
  await page.click('[data-filter-toggle]');
  await page.selectOption('[data-filter=content]', 'yes');
  assert.match(await page.innerText('[data-done]'), /查看 1 条记录/);
  assert.equal(await turns.count(), 7);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.click('[data-done]');
  assert.deepEqual(await turns.allTextContents(), ['#6']);
  assert.doesNotMatch(await page.innerText('.runtime'), /隐私正文/);
  await page.click('[data-filter-toggle]');
  await page.click('[data-reset]');
  assert.equal(await page.inputValue('[data-filter=content]'), '');
  assert.match(await page.innerText('[data-done]'), /查看 7 条记录/);
  await page.click('[data-cancel]');
  assert.deepEqual(await turns.allTextContents(), ['#6']);
  await page.click('[data-filter-toggle]');
  assert.equal(await page.inputValue('[data-filter=content]'), 'yes');
  await page.selectOption('[data-filter=content]', 'no');
  await page.keyboard.press('Escape');
  assert.ok(await page.isHidden('.logFilters'));
  assert.deepEqual(await turns.allTextContents(), ['#6']);
  await applyFilters(page, { content: 'no' });
  assert.deepEqual(await turns.allTextContents(), ['#9', '#8', '#7', '#5', '#4', '#3']);
  await page.click('[data-filter-toggle]');
  await page.click('[data-reset]');
  await page.click('[data-done]');
  assert.equal(await turns.count(), 7);
});

test('turn list shows evidence and result first, with expandable detail and scoped export', async t => {
  const page = await openDiagnostics(t);
  const rows = page.locator('.runtime li');
  assert.equal(await rows.count(), 7);
  assert.equal(await page.isHidden('.runtime .runtimeValues'), true);
  assert.equal(await page.isHidden('.runtime input[type=number]'), true);
  assert.equal(await page.locator('.runtime pre').count(), 0);
  const first = await rows.first().innerText();
  for (const part of ['工作群', '助手', '历史方案', '小雪', '已取得语音消息编号', '合成 2.00 秒'])
    assert.ok(first.includes(part), part);
  await page.click('[data-filter-toggle]');
  assert.match(await page.innerText('[data-filter=chat]'), /工作群.*native:GroupMessage:123/);
  await page.click('[data-cancel]');
  assert.match(await rows.nth(1).innerText(), /未达到「日常」/);
  assert.match(await rows.nth(2).innerText(), /没有提供有效评分/);
  assert.match(await rows.nth(3).innerText(), /没有重发/);
  assert.match(await rows.nth(4).innerText(), /156 字.*100 字/);
  assert.match(await rows.nth(5).innerText(), /鉴权失败/);
  assert.match(await rows.nth(6).innerText(), /处理中/);
  assert.equal(await page.locator('.runtime img').count(), 0);
  assert.ok(!await page.evaluate(() => window.leaked));
  assert.doesNotMatch(await page.innerText('.runtime'), /隐私正文/);
  await page.click('[data-quick="group-skipped"]');
  assert.equal(await rows.count(), 1);
  await rows.first().locator('summary').click();
  await rows.first().locator('[data-copy-turn]').click();
  const copied = await page.evaluate(() => window.copied);
  assert.match(copied, /文字在前/);
  assert.match(copied, /门槛 3[\s\S]*评分 2/);
  await page.click('[data-export]');
  await page.waitForFunction(() => window.downloaded);
  assert.deepEqual(await page.evaluate(() => window.downloaded.recent.map(r => r.id)), [8]);
  await page.click('[aria-label=刷新运行诊断]');
  assert.equal(await rows.count(), 1);
  await applyFilters(page, { status: 'unknown' });
  assert.equal(await page.isVisible('[data-sensitive]'), true);
  await rows.first().locator('summary').click();
  await rows.first().locator('.turn-flow').waitFor();
  assert.equal(await rows.first().locator('pre').isVisible(), false);
  await rows.first().locator('.turn-log summary').click();
  assert.match(await rows.first().locator('pre').innerText(), /隐私正文/);
  await page.click('[data-quick=""]');
  await page.click('[data-export]');
  await page.waitForFunction(() => window.downloaded.recent.length === 7);
  assert.equal(await page.evaluate(() => window.downloaded.counts.sent), 1);
  assert.deepEqual(await page.evaluate(() => downloaded.latency), {
    text: { count: 0 }, voice: { count: 1, median: 2205, p95: 2205 },
  });
});

test('probability follows submission in the details and misses count as pre-synthesis skips', async t => {
  const page = await openDiagnostics(t);
  await page.evaluate(() => {
    snapshot.decisions = { eligible: 3 };
    snapshot.skips = { probability: 2 };
    snapshot.recent = [0, 37, 100].map((probability, i) => ({
      ...snapshot.recent[i], tier: '', status: i === 2 ? 'sent' : 'probability',
      steps: [
        { stage: 'decision', status: 'eligible', probability, at: 0 },
        { stage: 'model', status: 'returned', at: 11 },
        { stage: 'mode', status: 'simple', at: 12 },
        { stage: 'probability', status: i === 2 ? 'selected' : 'missed', draw: i === 1 ? 0.7 : null, at: 12 },
        i === 2 ? { stage: 'send', status: 'receipt', at: 30 } : { stage: 'skip', status: 'probability', at: 12 },
      ],
    }));
  });
  await page.click('[aria-label=刷新运行诊断]');
  const rows = page.locator('.runtime li');
  await rows.first().getByText(/已收到台词.*0%/).waitFor();
  const details = [];
  for (const row of await rows.all()) {
    await row.locator('summary').click();
    details.push(await row.locator('pre').textContent());
  }
  assert.match(details[0], /发声概率 0%[\s\S]*简单模式[\s\S]*概率判断\s+未通过/);
  assert.match(details[1], /发声概率 37%[\s\S]*概率判断\s+未通过\s+抽样值 0\.7000[\s\S]*跳过\s+发声概率未命中/);
  assert.match(details[2], /发声概率 100%[\s\S]*简单模式[\s\S]*概率判断\s+通过/);
  assert.doesNotMatch(details[0] + details[2], /抽样值/);
  await page.click('[data-view=dashboard]');
  await page.click('[data-panel=stats] summary');
  const stats = page.locator('.distributions .dist');
  assert.doesNotMatch(await stats.first().innerText(), /未命中/);
  assert.match(await stats.last().innerText(), /发声概率未命中\s*2/);
});

async function probabilityDashboard(t, mixed = false) {
  const page = await openDiagnostics(t, true, 'dashboard');
  await page.evaluate(mixed => {
    const [base, smart] = snapshot.recent;
    const turn = (id, probability, status) => {
      const steps = [{ stage: 'decision', status: 'eligible', at: 0, probability }];
      if (status === 'no_tool') steps.push({ stage: 'skip', status, at: 1 });
      else if (status !== 'pending') {
        const missed = status === 'probability';
        steps.push({ stage: 'mode', status: 'tool', at: 1 },
          { stage: 'probability', status: missed ? 'missed' : 'selected', at: 2 });
        if (missed) steps.push({ stage: 'skip', status, at: 2 });
        if (status === 'synthesis') steps.push({ stage: 'synthesis', status: 'failed', at: 3 });
        if (status === 'sent') steps.push({ stage: 'send', status: 'receipt', at: 4 });
      }
      return { ...base, id, steps, status, mode: 'tool', tier: '', chat: '概率组' };
    };
    snapshot.recent = [
      turn(8, 100, 'sent'), turn(7, 35, 'synthesis'), turn(6, 35, 'probability'),
      turn(5, 35, 'probability'), turn(4, 0, 'probability'), turn(3, 0, 'probability'),
      turn(2, 35, 'no_tool'), turn(1, 35, 'pending'),
    ];
    if (mixed) snapshot.recent.push({ ...smart, id: 9, chat: '评分组' });
  }, mixed);
  await page.click('[data-refresh]');
  await page.waitForSelector(mixed ? '[data-decision=smart]' : '[data-panel=probability]');
  return page;
}

test('probability counts link to the exact draws including zero, certainty and later failures', async t => {
  const page = await probabilityDashboard(t);
  assert.ok(await page.isHidden('[data-panel=scores]'));
  assert.ok(await page.isHidden('[data-decision=probability]'));
  assert.match(await page.innerText('[data-rate]'), /33\.3%/);
  const ids = () => page.locator('.runtime li .turn-time small').allTextContents();
  for (const [outcome, expected] of [
    ['selected', ['#8', '#7']], ['missed', ['#6', '#5', '#4', '#3']],
    ['participated', ['#8', '#7', '#6', '#5', '#4', '#3']], ['missing', ['#2']],
  ]) {
    await page.click(`[data-chance="${outcome}"]`);
    assert.deepEqual(await ids(), expected);
    await page.click('.runtime [data-back]');
  }
  await page.click('[data-probability="35"]');
  assert.deepEqual(await ids(), ['#7', '#6', '#5']);
  await page.click('[data-export]');
  await page.waitForFunction(() => window.downloaded);
  assert.deepEqual(await page.evaluate(() => downloaded.recent.map(row => row.id)), [7, 6, 5]);
  await page.evaluate(() => { snapshot.recent = snapshot.recent.filter(row => row.id === 8 || row.id <= 2); });
  await page.click('[data-export]');
  await page.waitForSelector('.runtime [role=status]:has-text("未导出")');
  assert.equal(await page.evaluate(() => downloads), 1);
  assert.deepEqual(await ids(), []);
});

test('probability groups expand on mobile and link to the same draws as the records filter', async t => {
  const page = await probabilityDashboard(t);
  await page.evaluate(() => { snapshot.recent[1].steps[0].probability = 80; });
  await page.click('[data-refresh]');
  const more = page.locator('.chance-more summary');
  await more.waitFor();
  assert.ok(await page.isHidden('[data-probability="100"]'));
  await more.click();
  await page.click('[data-probability="100"]');
  const ids = () => page.locator('.runtime li .turn-time small').allTextContents();
  assert.deepEqual(await ids(), ['#8']);
  await page.click('.runtime [data-back]');
  await page.click('[data-probability="0"]');
  assert.deepEqual(await ids(), ['#4', '#3']);
  await applyFilters(page, { rating: 'chance-100' });
  assert.deepEqual(await ids(), ['#8']);
  await applyFilters(page, { rating: 'chance-other' });
  assert.deepEqual(await ids(), ['#1']);
});

test('mixed judgment tabs follow dashboard scope and preserve the choice across refresh and record inspection', async t => {
  const page = await probabilityDashboard(t, true);
  const active = async mode => {
    assert.equal(await page.getAttribute('[data-decision=smart]', 'aria-pressed'), String(mode === 'smart'));
    assert.equal(await page.getAttribute('[data-decision=probability]', 'aria-pressed'), String(mode === 'probability'));
    assert.equal(await page.isVisible('[data-panel=scores]'), mode === 'smart');
    assert.equal(await page.isVisible('[data-panel=probability]'), mode === 'probability');
  };
  await active('smart');
  await page.click('[data-view=records]');
  await applyFilters(page, { chat: '评分组' });
  await page.click('[data-view=dashboard]');
  await page.setViewportSize({ width: 390, height: 760 });
  const overview = await page.innerText('.outcome-chart');
  const timing = await page.innerText('.turn-latency');
  await page.click('[data-decision=probability]');
  await active('probability');
  for (const width of [320, 390, 1024]) {
    await page.setViewportSize({ width, height: 760 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll('[data-panel=probability], [data-decision], [data-probability]')]
        .every(el => el.scrollWidth <= el.clientWidth + 1)));
  }
  await page.setViewportSize({ width: 390, height: 760 });
  assert.equal(await page.innerText('.outcome-chart'), overview);
  assert.equal(await page.innerText('.turn-latency'), timing);
  await page.click('[data-refresh]');
  await page.waitForSelector('[data-refresh]:enabled');
  await active('probability');
  await page.click('[data-chance=selected]');
  assert.equal(await page.locator('.runtime li').count(), 2);
  await page.click('.runtime [data-back]');
  await active('probability');
  await applyFilters(page, { chat: '评分组' });
  assert.ok(await page.isVisible('[data-panel=scores]'));
  assert.ok(await page.isHidden('[data-decision=smart]'));
  assert.ok(await page.isHidden('[data-panel=probability]'));
  await page.click('[data-remove=chat]');
  await active('probability');
  await page.click('[data-decision=smart]');
  await active('smart');
  await page.click('[data-view=records]');
  assert.deepEqual(await page.locator('.runtime li .turn-time small').allTextContents(), ['#9']);
  assert.equal(await page.evaluate(() => saves.length), 0);
});

test('probability with missing or pending submissions distinguishes no draws from zero hits', async t => {
  const page = await probabilityDashboard(t);
  await page.evaluate(() => { snapshot.recent = snapshot.recent.filter(row => row.id <= 2); });
  await page.click('[data-refresh]');
  await page.waitForSelector('[data-rate]:has-text("—")');
  assert.doesNotMatch(await page.innerText('[data-panel=probability]'), /NaN|Infinity/);
  await page.click('[data-chance=missing]');
  assert.deepEqual(await page.locator('.runtime li .turn-time small').allTextContents(), ['#2']);
  await page.click('.runtime [data-back]');
  await page.evaluate(() => {
    const row = snapshot.recent[1];
    row.status = 'probability';
    row.steps.push({ stage: 'mode', status: 'tool', at: 1 },
      { stage: 'probability', status: 'missed', at: 2 }, { stage: 'skip', status: 'probability', at: 2 });
  });
  await page.click('[data-refresh]');
  await page.waitForSelector('[data-rate]:has-text("0%")');
  await page.click('[data-chance=missed]');
  assert.deepEqual(await page.locator('.runtime li .turn-time small').allTextContents(), ['#1']);
  await page.click('.runtime [data-back]');
  await page.evaluate(() => { snapshot.recent = []; });
  await page.click('[data-refresh]');
  await page.waitForSelector('[data-panel=probability]', { state: 'hidden' });
  assert.ok(await page.isHidden('[data-panel=scores]'));
  assert.ok(await page.isHidden('[data-decision=smart]'));
});

test('timing, callback gaps and quote provenance stay accurate on mobile and through filtering', async t => {
  const page = await openDiagnostics(t, true);
  await page.evaluate(() => {
    const base = snapshot.recent[0];
    snapshot.recent = [
      { ...base, id: 12, chat: '朋友群', status: 'no_tool', ms: 4000, steps: [
        { stage: 'quote', status: 'matched', source_turn: 10, at: 0 },
        { stage: 'body', status: 'returned', parts: 1, required: 1, at: 1200, complete: true, ms: 400 },
        { stage: 'body', status: 'confirmed', at: 4000, ms: 3200 },
      ] },
      { ...base, id: 10, status: 'sent', ms: 7200, steps: [
        { stage: 'send', status: 'receipt', at: 2300 },
        { stage: 'body', status: 'returned', at: 3800, complete: true },
      ] },
    ];
  });
  await page.click('[aria-label=刷新运行诊断]');
  await page.waitForSelector('.turn-reference');
  const rows = page.locator('.runtime li');
  assert.match(await rows.first().innerText(), /引用了第 10 轮语音[\s\S]*文字 1.20 秒/);
  assert.doesNotMatch(await rows.first().innerText(), /3\.20 秒|4\.00 秒/);
  assert.match(await rows.last().innerText(), /语音 2.30 秒[\s\S]*文字 3.80 秒/);
  await rows.first().locator('summary').click();
  await rows.first().locator('[data-copy-turn]').click();
  assert.match(await page.evaluate(() => window.copied),
    /记录时长 4.00 秒[\s\S]*引用了第 10 轮语音[\s\S]*距文字接口返回 2.80 秒/);
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.runtime li, .runtime pre')]
    .every(el => el.scrollWidth <= el.clientWidth + 1)));
  await page.click('[data-view=dashboard]');
  assert.ok(await page.isVisible('.turn-latency'));
  const cells = () => page.locator('.turn-latency td').allTextContents();
  assert.deepEqual(await cells(), ['2', '2.50 秒', '3.80 秒', '1', '2.30 秒', '2.30 秒']);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    [...document.querySelectorAll('.turn-latency')]
      .every(el => el.scrollWidth <= el.clientWidth + 1)));
  await applyFilters(page, { chat: '朋友群' });
  assert.deepEqual(await cells(), ['1', '1.20 秒', '1.20 秒', '0', '—', '—']);
  await page.click('[data-view=records]');
  assert.equal(await rows.count(), 2);
  await page.click('[data-quick="group-text"]');
  await page.click('[data-export]');
  await page.waitForFunction(() => window.downloaded);
  assert.deepEqual(await page.evaluate(() => downloaded.recent.map(r => r.id)), [12]);
  assert.equal(await page.evaluate(() => downloaded.recent[0].steps[0].source_turn), 10);
  assert.deepEqual(await page.evaluate(() => downloaded.latency), {
    text: { count: 1, median: 1200, p95: 1200 }, voice: { count: 0 },
  });
  await page.click('[data-quick=""]');
  await page.click('[data-export]');
  // The click is counted before the mock finishes reading the new JSON.
  await page.waitForFunction(() => window.downloaded?.recent.length === 2);
  assert.equal(await page.evaluate(() => window.downloads), 2);
  assert.deepEqual(await page.evaluate(() => downloaded.latency), {
    text: { count: 2, median: 2500, p95: 3800 }, voice: { count: 1, median: 2300, p95: 2300 },
  });
});

test('mobile copy uses a user gesture and falls back to the selected turn after clipboard denial', async t => {
  const page = await openDiagnostics(t, true);
  const rows = page.locator('.runtime li > details');
  const first = rows.first(), other = rows.nth(3);
  await page.evaluate(() => {
    window.attempts = [];
    navigator.clipboard.writeText = async text => {
      attempts.push(['writeText', navigator.userActivation.isActive, text]);
      if (window.deny) throw new DOMException('blocked', 'NotAllowedError');
    };
    document.execCommand = command => {
      const input = document.activeElement;
      input.dispatchEvent(new ClipboardEvent(command, { bubbles: true }));
      attempts.push([command, navigator.userActivation.isActive, input.readOnly,
        input.value.slice(input.selectionStart, input.selectionEnd)]);
      return true;
    };
  });
  await first.locator('summary').click();
  await first.getByRole('button', { name: '复制本轮' }).click();
  await first.getByText('已复制', { exact: true }).waitFor();
  const text = await first.locator('pre').textContent();
  assert.match(text, /^#9 [\s\S]*消息编号 123/);
  assert.doesNotMatch(text, /隐私正文/);
  assert.deepEqual(await page.evaluate(() => attempts), [['writeText', true, text]]);
  await page.evaluate(() => { window.deny = true; });
  await other.locator('summary').click();
  await other.getByRole('button', { name: '复制本轮' }).click();
  await other.getByText('已复制', { exact: true }).waitFor();
  const privateText = await other.locator('pre').textContent();
  assert.match(privateText, /^#6 [\s\S]*隐私正文$/);
  assert.deepEqual(await page.evaluate(() => attempts.slice(1)),
    [['writeText', true, privateText], ['copy', true, true, privateText]]);
  assert.equal(await page.locator('.runtime textarea:visible').count(), 0);
});

test('a delayed clipboard denial cannot overwrite a newer copy or claim success on retry', async t => {
  const page = await openDiagnostics(t, true);
  await page.evaluate(() => {
    navigator.clipboard.writeText = text => text.startsWith('#6 ')
      ? new Promise((_, reject) => { window.denyOldCopy = reject; })
      : Promise.resolve();
    document.execCommand = () => { window.usedLegacy = true; return false; };
  });
  const rows = page.locator('.runtime li > details');
  const first = rows.first(), old = rows.nth(3);
  await old.locator('summary').click();
  await old.locator('[data-copy-turn]').click();
  await first.locator('summary').click();
  await first.locator('[data-copy-turn]').click();
  await first.getByText('已复制', { exact: true }).waitFor();
  await page.evaluate(() => denyOldCopy(new Error('late denial')));
  assert.equal(await page.evaluate(() => window.usedLegacy), undefined);
  assert.equal(await old.locator('textarea').count(), 0);
  await page.evaluate(() => { navigator.clipboard.writeText = undefined; });
  await first.locator('[data-copy-turn]').click();
  await first.locator('textarea').waitFor();
  assert.doesNotMatch(await page.innerText('.runtime'), /已复制/);
});

test('manual copy and cut supersede a pending private turn copy', async t => {
  const page = await openDiagnostics(t);
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => new Promise((_, reject) => {
      window.deny = () => reject(new Error('late denial'));
    });
    window.actions = [];
    for (const type of ['copy', 'cut']) document.addEventListener(type, event => {
      event.preventDefault(); // Keep the test off the system clipboard.
      actions.push(type);
    });
  });
  const rows = page.locator('.runtime li > details');
  const first = rows.first(), old = rows.nth(3);
  await first.locator('summary').click();
  await first.locator('.turn-log summary').click();
  await old.locator('summary').click();
  await old.locator('[data-copy-turn]').click();
  await first.locator('pre').evaluate(pre => getSelection().selectAllChildren(pre));
  await page.keyboard.press('Control+c');
  assert.deepEqual(await page.evaluate(() => actions), ['copy']);
  await page.evaluate(() => deny());
  assert.deepEqual(await page.evaluate(() => actions), ['copy']);
  assert.equal(await old.locator('textarea').count(), 0);
  assert.doesNotMatch(await page.innerText('.runtime'), /已复制/);

  await old.locator('[data-copy-turn]').click();
  await page.evaluate(() => {
    const field = document.createElement('input');
    field.value = '手动剪切';
    document.body.append(field);
    field.select();
  });
  await page.keyboard.press('Control+x');
  assert.deepEqual(await page.evaluate(() => actions), ['copy', 'cut']);
  await page.evaluate(() => deny());
  assert.deepEqual(await page.evaluate(() => actions), ['copy', 'cut']);
  assert.equal(await old.locator('textarea').count(), 0);
  assert.doesNotMatch(await page.innerText('.runtime'), /已复制/);
});

test('mobile copy failure exposes the full selected turn for manual copy and text download', async t => {
  const page = await openDiagnostics(t, true);
  await page.evaluate(() => {
    navigator.clipboard.writeText = undefined;
    document.execCommand = command => { window.command = command; return false; };
    snapshot.recent[3].content = { body: '隐私正文\n' + '长'.repeat(9000), script: '原台词', spoken: '最后一行' };
  });
  await page.click('[aria-label=刷新运行诊断]');
  await applyFilters(page, { status: 'unknown' });
  const row = page.locator('.runtime li > details');
  await row.locator('summary').click();
  const text = await row.locator('pre').textContent();
  assert.match(text, /^#6 [\s\S]*隐私正文\n长{9000}[\s\S]*最后一行$/);
  assert.doesNotMatch(text, /消息编号 123/);
  await row.getByRole('button', { name: '复制本轮' }).click();
  const input = row.locator('textarea[readonly]');
  await input.waitFor();
  assert.equal(await page.evaluate(() => window.command), 'copy');
  assert.doesNotMatch(await page.innerText('.runtime'), /已复制/);
  assert.equal(await input.inputValue(), text);
  await input.evaluate(el => el.setSelectionRange(0, 0));
  await input.click();
  assert.deepEqual(await input.evaluate(el => [el.selectionStart, el.selectionEnd]), [0, text.length]);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await row.getByRole('button', { name: '保存本轮' }).click();
  await page.waitForFunction(() => window.savedTurn);
  assert.equal(await page.evaluate(() => savedTurn.text), text);
  assert.equal(await page.evaluate(() => window.downloads), undefined);
});

test('small screens, privacy recovery and advanced controls remain separate from browsing', async t => {
  const page = await openDiagnostics(t, true, 'dashboard');
  for (const panel of ['stats', 'environment', 'settings'])
    await page.click(`[data-panel=${panel}] summary`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.click('[data-view=records]');
  await page.locator('.runtime li summary').last().click();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.runtime ol,.runtime li,.runtime pre')]
    .every(el => el.scrollWidth <= el.clientWidth + 1)));
  await page.click('[data-view=dashboard]');
  assert.ok(await page.isVisible('.env-warning'));
  assert.equal(await page.isChecked('.logDebug input'), false);
  await page.check('.logDebug input');
  await page.waitForSelector('[data-panel=settings][open] b');
  assert.equal(await page.isChecked('.logDebug input'), true);
  assert.equal(await page.evaluate(() => saves.length), 0);
  await page.fill('.logLimit input', '7');
  await page.press('.logLimit input', 'Tab');
  await page.waitForFunction(() => saves.length === 1);
  assert.equal(await page.evaluate(() => saves[0].tts_concurrency), 7);
  await page.click('[data-clear]');
  await page.waitForSelector('.runtime li summary', { state: 'detached' });
  await page.click('[data-view=records]');
  assert.match(await page.innerText('.runtime ol'), /还没有/);
  await page.click('[data-page=plans]');
  await page.click('[data-page=general]');
  await page.waitForSelector('.runtime ol', { state: 'attached' });
  assert.ok(await page.isVisible('.run-overview'));
  assert.equal(await page.isVisible('.logLimit input'), false);
  assert.match(await page.innerText('.runtime'), /正在记录正文/);
});

test('export refreshes text-only rows, preserving the selection even if it no longer matches', async t => {
  const page = await openDiagnostics(t, true, 'dashboard');
  const rows = page.locator('.runtime li');
  await page.click('[data-panel=settings] summary');
  await page.check('.logDebug input');
  await page.waitForSelector('[data-panel=settings][open] b');
  await page.evaluate(() => {
    const turn = {
      ...snapshot.recent[0], status: 'no_tool', mode: 'tool',
      steps: [{ stage: 'decision', status: 'eligible', threshold: 3, at: 0 },
        { stage: 'skip', status: 'no_tool', at: 10 }],
    };
    snapshot.recent.unshift(
      { ...turn, id: 12, content_enabled: true, content: { body: '只有文字' } },
      { ...turn, id: 11, content_enabled: true, content: {} },
      { ...turn, id: 10, content_enabled: false }
    );
  });
  await page.click('[data-view=records]');
  await page.click('[data-export]');
  await page.waitForFunction(() => window.downloaded?.recent.length === 10);
  assert.deepEqual(await page.evaluate(() => downloaded.recent.slice(0, 3).map(r => r.content_enabled)), [true, true, false]);
  await page.click('[data-quick="group-text"]');
  assert.equal(await rows.count(), 3);
  assert.match(await rows.first().innerText(), /已记录正文[\s\S]*仅文字.*无评分/);
  assert.match(await rows.nth(1).innerText(), /记录已开，暂无内容/);
  assert.match(await rows.nth(2).innerText(), /本轮未开启记录/);
  assert.doesNotMatch(await page.innerText('.runtime ol'), /只有文字/);
  await page.click('[data-view=dashboard]');
  await page.uncheck('.logDebug input');
  await page.waitForSelector('[data-panel=settings] b', { state: 'detached' });
  assert.ok(await page.isVisible('[data-sensitive]'));
  await page.click('[data-view=records]');
  await rows.first().locator('summary').click();
  await rows.first().locator('[data-copy-turn]').click();
  assert.match(await page.evaluate(() => window.copied), /已记录正文[\s\S]*正文  只有文字/);
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.runtime ol,.runtime li,.runtime pre')]
    .every(el => el.scrollWidth <= el.clientWidth + 1)));
  await applyFilters(page, { chat: 'native:GroupMessage:123' });
  await page.evaluate(() => {
    snapshot.recent.unshift({ ...snapshot.recent[2], id: 13 }, { ...snapshot.recent[0], id: 14, chat: '其他' });
  });
  await page.click('[data-export]');
  await page.waitForFunction(() => window.downloaded.recent.length === 4);
  assert.deepEqual(await page.evaluate(() => downloaded.recent.map(r => r.id)), [13, 12, 11, 10]);
  assert.deepEqual(await page.evaluate(() => Object.keys(downloaded).sort()), ['latency', 'recent']);
  assert.deepEqual(await page.evaluate(() => downloaded.latency), { text: { count: 0 }, voice: { count: 0 } });
  await page.evaluate(() => { snapshot.recent = snapshot.recent.filter(row => row.chat === '朋友群'); });
  await page.click('[data-export]');
  await page.waitForSelector('.runtime [role=status]:has-text("未导出")');
  assert.equal(await page.getAttribute('[data-quick="group-text"]', 'aria-pressed'), 'true');
  await page.click('[data-filter-toggle]');
  assert.equal(await page.inputValue('[data-filter=chat]'), 'native:GroupMessage:123');
  assert.match(await page.innerText('[data-filter=chat]'), /无匹配/);
  await page.click('[data-cancel]');
  assert.equal(await page.locator('.runtime li summary').count(), 0);
  assert.equal(await page.evaluate(() => window.downloads), 2);
});

test('failed or abandoned export never downloads a stale or unrelated snapshot', async t => {
  const page = await openDiagnostics(t);
  await page.evaluate(() => {
    const bridge = window.AstrBotPluginView;
    const get = bridge.apiGet;
    bridge.apiGet = async path => {
      if (path !== 'diagnostics') return get(path);
      if (!window.delay) throw Error('offline');
      await new Promise(resolve => { window.release = resolve; });
      return get(path);
    };
  });
  await page.click('[data-export]');
  await page.waitForSelector('.runtime [role=status]:has-text("无法导出")');
  assert.equal(await page.evaluate(() => window.downloads), undefined);
  await page.evaluate(() => { window.delay = true; });
  await page.click('[data-export]');
  assert.ok(await page.isDisabled('[aria-label=刷新运行诊断]'));
  await page.click('[data-page=plans]');
  await page.waitForSelector('.runtimeBody [data-export]', { state: 'detached' });
  await page.click('[data-page=general]');
  await page.waitForSelector('#general');
  await page.evaluate(() => window.release());
  await page.waitForSelector('.runtime li summary', { state: 'attached' });
  assert.ok(await page.isVisible('.run-overview'));
  assert.equal(await page.evaluate(() => window.downloads), undefined);
});

test('recent turns open the right filtered record on a narrow screen and clear on no matches', async t => {
  const page = await openDiagnostics(t, true);
  await page.evaluate(() => {
    const base = snapshot.recent[0];
    snapshot.recent = Array.from({ length: 14 }, (_, i) => ({
      ...base, id: 24 - i, at: base.at - i * 10000,
      chat: i % 2 ? '朋友群' : base.chat, status: i % 2 ? 'unknown' : 'sent',
    }));
  });
  await page.click('[aria-label=刷新运行诊断]');
  await page.click('[data-map-toggle]');
  await page.waitForSelector('.turn-strip [data-turn-id="24"]');
  const turns = () => page.locator('.turn-strip button[data-turn-id]').evaluateAll(
    buttons => buttons.map(b => Number(b.dataset.turnId)));
  assert.deepEqual(await turns(), Array.from({ length: 12 }, (_, i) => 13 + i));
  await applyFilters(page, { chat: 'native:GroupMessage:123' });
  assert.deepEqual(await turns(), [12, 14, 16, 18, 20, 22, 24]);
  await page.click('.turn-strip [data-turn-id="14"]');
  const selected = page.locator('.runtime li > details[data-index="5"][open]');
  await selected.locator('.turn-flow').waitFor();
  assert.match(await selected.locator(':scope > summary').innerText(), /#14\b/);
  assert.equal(await selected.locator('.turn-flow > *').count(), 5);
  await page.waitForFunction(() => {
    const rect = document.querySelector('.runtime li > details[open] > summary').getBoundingClientRect();
    return rect.top < innerHeight && rect.bottom > 0;
  });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.evaluate(() => { snapshot.recent = snapshot.recent.filter(r => r.chat === '朋友群'); });
  await page.click('[aria-label=刷新运行诊断]');
  await page.waitForSelector('.turn-strip [data-turn-id]', { state: 'detached' });
  assert.deepEqual(await turns(), []);
  assert.equal(await page.locator('.runtime li > details').count(), 0);
});

test('overlapping text and synthesis spans use the greater of the record length and last event', async t => {
  const page = await openDiagnostics(t);
  await page.evaluate(() => {
    snapshot.recent = [1500, 4000].map((ms, i) => ({
      ...snapshot.recent[i], id: 12 - i, status: 'sent', output: 'text_async_voice', ms,
      steps: [
        { stage: 'decision', status: 'eligible', threshold: 3, at: 0 },
        { stage: 'mode', status: 'simple', score: 4, at: 250 },
        { stage: 'body', status: 'returned', complete: true, at: 900, ms: 400 },
        { stage: 'synthesis', status: 'ready', at: 1250, ms: 1000 },
        { stage: 'send', status: 'receipt', at: 2000 },
      ],
    }));
  });
  await page.click('[aria-label=刷新运行诊断]');
  await page.click('[data-map-toggle]');
  await page.waitForSelector('.turn-strip [data-turn-id="12"]');
  for (const [index, scale] of [1, 0.5].entries()) {
    const row = page.locator('.runtime li > details[data-index]').nth(index);
    await row.locator(':scope > summary').click();
    const spans = row.locator('.turn-spans [data-span]');
    for (const [label, left, width] of [['合成', 12.5, 50], ['400 ms', 25, 20]]) {
      const bar = spans.filter({ hasText: label }).locator('i');
      assert.deepEqual(await bar.evaluate(el => [el.style.left, el.style.width]),
        [left * scale + '%', width * scale + '%']);
    }
  }
});

test('score totals use each recorded threshold and open the same turns for review and export', async t => {
  const page = await openDiagnostics(t, true, 'dashboard');
  await page.evaluate(() => {
    const base = snapshot.recent[0];
    const turn = (id, score, threshold, status) => ({
      ...base, id, status, steps: [
        { stage: 'decision', at: 0, status: 'eligible', threshold },
        { stage: 'mode', status: 'simple', at: 1, score },
      ],
    });
    snapshot.recent = [
      turn(16, 5, 4, 'synthesis'), turn(15, 3, 3, 'sent'),
      turn(14, 3, 4, 'score'), turn(13, 1, 3, 'score'), turn(12, null, 3, 'score'),
      { ...base, id: 11, chat: '概率组', status: 'probability', steps: [
        { stage: 'decision', status: 'eligible', at: 0, probability: 0 },
        { stage: 'mode', status: 'simple', at: 1, score: 5 },
      ] },
      { ...base, id: 10, status: 'disabled', steps: [{ stage: 'decision', status: 'disabled', at: 0 }] },
    ];
  });
  await page.click('[aria-label=刷新运行诊断]');
  await page.waitForSelector('.score-summary:has-text("有效 4 轮")');
  const bars = () => page.locator('.rating-bars [data-rating]').evaluateAll(items => items.map(item =>
    [Number(item.dataset.rating), Number(item.querySelector('b').textContent)]));
  const ids = () => page.locator('.runtime li .turn-time small').allTextContents();
  assert.ok(await page.isVisible('.rating-bars'));
  assert.deepEqual(await bars(), [[1, 1], [2, 0], [3, 2], [4, 0], [5, 1]]);
  assert.doesNotMatch(await page.innerText('[data-panel=scores]'), /预计/);
  assert.equal(await page.locator('.score-table').count(), 0);
  assert.match(await page.innerText('[data-met=passed]'), /达标[^0-9]*2/);
  assert.match(await page.innerText('[data-met=failed]'), /未达标[^0-9]*2/);
  assert.match(await page.innerText('.score-summary'), /评分无效 1 轮/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.click('[data-rating="3"]');
  assert.deepEqual(await ids(), ['#15', '#14']);
  await page.click('.runtime [data-back]');
  await page.click('[data-met=failed]');
  assert.deepEqual(await ids(), ['#14', '#13']);
  await page.click('[data-view=dashboard]');
  await page.click('[data-met=passed]');
  assert.deepEqual(await ids(), ['#16', '#15']);
  await page.evaluate(() => snapshot.recent.shift());
  await page.click('[data-export]');
  await page.waitForFunction(() => window.downloaded);
  assert.deepEqual(await page.evaluate(() => downloaded.recent.map(r => r.id)), [15]);
  await page.click('.runtime [data-back]');
  assert.deepEqual(await bars(), [[1, 1], [2, 0], [3, 2], [4, 0], [5, 0]]);
  assert.match(await page.innerText('[data-met=passed]'), /达标[^0-9]*1/);
  assert.match(await page.innerText('[data-met=failed]'), /未达标[^0-9]*2/);
  await applyFilters(page, { chat: '概率组' });
  assert.ok(await page.isHidden('[data-panel=scores]'));
  assert.deepEqual(await bars(), []);
  await page.click('[data-view=records]');
  assert.equal((await ids()).length, 6);
  await applyFilters(page, { rating: 'failed' });
  assert.deepEqual(await ids(), ['#14', '#13']);
  await applyFilters(page, { rating: '3' });
  assert.deepEqual(await ids(), ['#15', '#14']);
  await applyFilters(page, { rating: 'low' });
  assert.deepEqual(await ids(), ['#13']);
});

test('a later tool submission moves only the resumed turn into both in-progress filters', async t => {
  const page = await openDiagnostics(t);
  await page.evaluate(() => {
    const waiting = { ...snapshot.recent[0], id: 11, mode: 'tool', status: 'unfinished', steps: [
      { stage: 'decision', status: 'eligible', threshold: 3, at: 0 },
      { stage: 'mode', status: 'unfinished', at: 10 },
    ] };
    snapshot.recent = [{ ...waiting, id: 12, steps: [
      ...waiting.steps,
      { stage: 'mode', status: 'tool', score: 4, at: 20 },
      { stage: 'clean', status: 'unchanged', before: 3, after: 3, at: 21 },
      { stage: 'synthesis', status: 'started', at: 23 },
    ] }, waiting];
  });
  await page.click('[aria-label=刷新运行诊断]');
  await page.click('[data-map-toggle]');
  await page.waitForSelector('.turn-strip [data-turn-id="12"]');
  const rows = page.locator('.runtime li > details > summary');
  assert.match(await rows.first().innerText(), /处理中[\s\S]*正在合成语音/);
  for (const [group, status, id, flow] of [
    ['group-progress', 'pending', '12', /已调用语音工具[\s\S]*合成中/],
    ['group-attention', 'unfinished', '11', /提交未完成/],
  ]) {
    await page.click(`[data-quick="${group}"]`);
    assert.deepEqual(await rows.locator('.turn-time small').allTextContents(), ['#' + id]);
    await applyFilters(page, { status });
    assert.deepEqual(await rows.locator('.turn-time small').allTextContents(), ['#' + id]);
    await page.click(`.turn-strip [data-turn-id="${id}"]`);
    assert.match(await page.innerText('.runtime li > details[open] .turn-flow'), flow);
  }
});

test('short tool turns count as missing scripts only when already empty before cleaning', async t => {
  const page = await openDiagnostics(t, false, 'dashboard');
  await page.evaluate(() => {
    const base = { ...snapshot.recent[0], mode: 'tool', status: 'short' };
    const submitted = [
      { stage: 'decision', status: 'eligible', threshold: 3, at: 0 },
      { stage: 'mode', status: 'tool', score: 4, at: 10 },
    ];
    const skip = { stage: 'skip', status: 'short', at: 12 };
    snapshot.recent = [
      { ...base, id: 12, chat: '空台词', steps: [...submitted, skip] },
      { ...base, id: 11, chat: '清洗后为空', steps: [...submitted,
        { stage: 'clean', status: 'changed', before: 3, after: 0, at: 11 }, skip] },
    ];
  });
  await page.click('[aria-label=刷新运行诊断]');
  await applyFilters(page, { chat: '空台词' });
  const panel = page.locator('[data-panel=scores]');
  assert.match(await panel.locator('.score-summary').innerText(), /有效 0 轮.*漏交台词 1 轮/);
  assert.equal(await panel.locator('[data-rating]').count(), 0);
  await applyFilters(page, { chat: '清洗后为空' });
  assert.match(await panel.locator('.score-summary').innerText(), /有效 1 轮.*漏交台词 0 轮/);
  assert.equal(await panel.locator('[data-rating="4"] b').innerText(), '1');
  assert.match(await panel.locator('[data-met=passed]').innerText(), /达标[^0-9]*1/);
});

test('tapping a visible reply twice at the same point leaves the list in place', async t => {
  const page = await openDiagnostics(t, true);
  const rows = page.locator('.runtime ol li');
  const record = rows.nth(1);
  const arrow = record.locator('.turn-more');
  const box = await arrow.boundingBox();
  for (const open of [true, false]) {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    if (open) await record.locator('.turn-detail').waitFor();
    assert.equal(await record.locator('.turn-extra').isVisible(), open);
    assert.deepEqual(await arrow.boundingBox(), box);
  }
  const next = rows.nth(4).locator('.turn-more');
  await next.evaluate(el => window.scrollBy(0, el.getBoundingClientRect().bottom - innerHeight + 18));
  await page.waitForSelector('#backTop');
  assert.ok(await next.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  }));
});

test('mobile tool shortcut, sticky header and collapse keep the selected turn in reach', async t => {
  const page = await openDiagnostics(t, true, 'dashboard');
  await page.evaluate(() => {
    const base = snapshot.recent[0];
    snapshot.recent = [4, 3, 2, 1].map(id => {
      const missed = id === 1 || id === 4;
      return { ...base, id, mode: 'tool', status: missed ? 'no_tool' : 'sent',
        request_tool: 'listed', agent_tool: id === 1 ? 'missing' : 'listed',
        steps: [base.steps[0], { stage: 'model', status: 'returned', at: 1100, ms: 1100 },
          missed ? { stage: 'skip', status: 'no_tool', at: 1102 }
            : { stage: 'mode', status: 'tool', at: 1102, score: id + 1 },
          { stage: 'body', status: 'returned', at: 1500, ms: 300, complete: true },
          { stage: 'body', status: 'confirmed', at: 1502 }],
      };
    });
  });
  await page.click('[aria-label=刷新运行诊断]');
  const rows = page.locator('.runtime li');
  const shortcut = page.locator('[data-no-tool]:visible');
  await shortcut.waitFor();
  assert.match(await shortcut.innerText(), /未调用语音工具 2 轮/);
  assert.ok(await page.isHidden('.logFilters'));
  assert.equal(await page.innerText('.outcome-ring strong'), '4');
  assert.match(await page.innerText('.score-summary'), /有效 2 轮.*漏交台词 2 轮/);
  await shortcut.click();
  assert.ok(await page.isVisible('.runtime ol'));
  assert.deepEqual(await rows.locator('.turn-time small').allTextContents(), ['#4', '#1']);
  await page.click('[data-filter-toggle]');
  assert.equal(await page.inputValue('[data-filter=status]'), 'no_tool');
  await page.click('[data-cancel]');
  await page.click('[data-export]');
  await page.waitForFunction(() => window.downloaded);
  assert.deepEqual(await page.evaluate(() => downloaded.recent.map(r => r.id)), [4, 1]);
  await page.click('[data-map-toggle]');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 680 });
    await page.click('[data-turn-id="1"]');
    const item = rows.last();
    await item.locator('.tool-evidence').waitFor();
    assert.match(await item.innerText(), /准备请求时在列，启动运行器时未在列/);
    assert.match(await item.innerText(), /工具权限/);
    assert.ok(await page.evaluate(() => {
      const list = document.querySelector('.runtime ol');
      const row = list.lastElementChild.getBoundingClientRect();
      return list.scrollHeight <= list.clientHeight + 1 && row.top >= document.querySelector('header').getBoundingClientRect().bottom &&
        document.documentElement.scrollWidth <= innerWidth;
    }));
    await item.locator('[data-copy-turn]').click();
    assert.match(await page.evaluate(() => copied), /语音工具 +准备请求时在列，启动运行器时未在列/);
    await item.locator('[data-collapse]').click();
    assert.equal(await item.locator('details[open]').count(), 0);
    assert.ok(await item.locator('summary').first().evaluate(el => document.activeElement === el));
  }
  await page.click('[data-remove="status"]');
  assert.equal(await rows.count(), 4);
  assert.ok(await shortcut.isVisible());
  await page.click('[data-turn-id="4"]');
  assert.match(await rows.first().innerText(), /无法确认模型是否收到/);
});

test('loading older turns on mobile keeps scores and export scoped to all matches', async t => {
  const page = await openDiagnostics(t, true);
  await page.evaluate(() => {
    const base = snapshot.recent[0];
    snapshot.recent = Array.from({ length: 26 }, (_, i) => ({
      ...base, id: 26 - i, chat: i === 25 ? '其他' : base.chat,
      steps: [base.steps[0], { stage: 'mode', status: 'simple', score: 4, at: 1 }],
    }));
  });
  await page.click('[aria-label=刷新运行诊断]');
  await applyFilters(page, { chat: 'native:GroupMessage:123' });
  const rows = page.locator('.runtime li');
  const more = page.locator('[data-more]');
  assert.equal(await rows.count(), 12);
  await page.click('[data-view=dashboard]');
  assert.match(await page.innerText('.score-summary'), /有效 26 轮/);
  await applyFilters(page, { chat: 'native:GroupMessage:123' });
  assert.match(await page.innerText('.score-summary'), /有效 25 轮/);
  await page.click('[data-view=records]');
  assert.match(await more.innerText(), /剩余 13 轮/);
  await more.click();
  assert.equal(await rows.count(), 24);
  await more.click();
  assert.ok(await more.isHidden());
  assert.equal(await rows.count(), 25);
  await rows.last().locator('summary').click();
  await rows.last().locator('[data-copy-turn]').click();
  assert.match(await page.evaluate(() => copied), /^#2\b/);
  await page.click('[aria-label=刷新运行诊断]');
  await more.waitFor();
  assert.equal(await rows.count(), 12);
  await page.click('[data-export]');
  await page.waitForFunction(() => window.downloaded);
  assert.deepEqual(await page.evaluate(() => downloaded.recent.map(r => r.id)), Array.from({ length: 25 }, (_, i) => 26 - i));
});

test('recorded text needs an explicit tap and is readable without opening the raw log', async t => {
  const page = await openDiagnostics(t, true);
  await page.evaluate(() => {
    snapshot.recent[0].content_enabled = true;
    snapshot.recent[0].content = {
      body: '<b>只作文本</b>\n' + 'a'.repeat(4000), script: '晚安。', spoken: '晚安。',
    };
  });
  await page.click('[aria-label=刷新运行诊断]');
  const first = page.locator('.runtime li').first();
  const summary = first.locator('details[data-index] > summary');
  await summary.click();
  const text = first.locator('.turn-text');
  await text.waitFor();
  assert.doesNotMatch(await first.innerText(), /只作文本|晚安/);
  await text.locator('summary').click();
  assert.equal(await text.locator('b').count(), 0);
  assert.match(await text.innerText(), /<b>只作文本<\/b>[\s\S]*晚安。[\s\S]*同原台词/);
  assert.ok(await first.locator('pre').isHidden());
  for (const width of [320, 390, 844]) {
    await page.setViewportSize({ width, height: width === 844 ? 390 : 700 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
      getComputedStyle(document.querySelector('.runtime ol')).overflowY === 'visible'));
  }
  await first.locator('[data-collapse]').click();
  await first.locator('.turn-text:not([open])').waitFor({ state: 'attached' });
  await summary.click();
  assert.ok(await text.locator('dd').first().isHidden());
  assert.doesNotMatch(await first.innerText(), /只作文本|晚安/);
});

test('mobile turn controls follow filtered records across batches and stop at each end', async t => {
  const page = await openDiagnostics(t, true);
  await page.evaluate(() => {
    const base = snapshot.recent[0];
    snapshot.recent = Array.from({ length: 15 }, (_, i) => ({
      ...base, id: 15 - i, chat: i === 12 ? '其他会话' : base.chat,
    }));
  });
  await page.click('[aria-label=刷新运行诊断]');
  await applyFilters(page, { chat: 'native:GroupMessage:123' });
  const rows = page.locator('.runtime li > details[data-index]');
  const open = page.locator('.runtime li > details[data-index][open]');
  const nav = open.locator('.turn-nav');
  async function checkTurn(id) {
    await nav.waitFor();
    assert.deepEqual(await open.locator('.turn-time small').allTextContents(), ['#' + id]);
    assert.equal(await nav.locator('[data-newer]').isDisabled(), id === 15);
    assert.equal(await nav.locator('[data-older]').isDisabled(), id === 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  assert.equal(await rows.count(), 12);
  const expand = rows.first().locator('.turn-more');
  const box = await expand.boundingBox();
  assert.ok(box.width >= 44 && box.height >= 44);
  await expand.click();
  await checkTurn(15);
  await open.locator('[data-collapse]').click();
  await rows.nth(11).locator(':scope > summary').click();
  await checkTurn(4);
  await nav.locator('[data-older]').click();
  await checkTurn(2);
  assert.equal(await rows.count(), 14);
  await nav.locator('[data-older]').click();
  await checkTurn(1);
  await nav.locator('[data-newer]').click();
  await checkTurn(2);
  await nav.locator('[data-newer]').click();
  await checkTurn(4);
});

test('chart selection carries the dashboard scope without replacing the saved records filter', async t => {
  const page = await openDiagnostics(t, true, 'dashboard');
  const ring = page.locator('.outcome-ring');
  const total = ring.locator('strong');
  const ids = () => page.locator('.runtime li .turn-time small').allTextContents();
  const key = page.locator('[data-outcome=group-attention]');
  assert.equal(await total.innerText(), '7');
  assert.ok(await ring.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight));
  assert.match(await ring.evaluate(el => getComputedStyle(el).backgroundImage), /conic-gradient/);
  assert.equal(await key.locator('strong').innerText(), '3');
  await page.click('[data-view=records]');
  await applyFilters(page, { status: 'pending' });
  assert.deepEqual(await ids(), ['#3']);
  await page.click('[data-view=dashboard]');
  await applyFilters(page, { chat: '朋友群' });
  assert.equal(await total.innerText(), '5');
  await key.click();
  assert.ok(await page.isVisible('.runtime ol'));
  assert.ok(await ring.isHidden());
  assert.equal(await page.getAttribute('[data-quick="group-attention"]', 'aria-pressed'), 'true');
  assert.deepEqual(await ids(), ['#7', '#6', '#5']);
  await page.click('[data-export]');
  await page.waitForFunction(() => window.downloaded);
  assert.deepEqual(await page.evaluate(() => downloaded.recent.map(r => r.id)), [7, 6, 5]);
  await page.click('[data-quick=""]');
  assert.deepEqual(await ids(), ['#8', '#7', '#6', '#5', '#4']);
  await page.click('[data-remove=chat]');
  assert.equal((await ids()).length, 7);
  await page.click('.runtime [data-back]');
  assert.equal(await total.innerText(), '5');
  await page.click('[data-view=records]');
  assert.deepEqual(await ids(), ['#3']);
  await page.click('[data-view=dashboard]');
  await key.click();
  assert.deepEqual(await ids(), ['#7', '#6', '#5']);
  await page.click('[data-view=dashboard]');
  await applyFilters(page, { chat: 'native:GroupMessage:123' });
  assert.equal(await total.innerText(), '1');
  assert.equal(await page.locator('[data-outcome=group-returned] small').innerText(), '100%');
  assert.match(await ring.evaluate(el => getComputedStyle(el).backgroundImage), /conic-gradient/);
  await page.click('[data-remove=chat]');
  assert.equal(await total.innerText(), '7');
  await page.evaluate(() => { snapshot.recent = []; });
  await page.click('[aria-label=刷新运行诊断]');
  await page.waitForSelector('.outcome-keys button', { state: 'detached' });
  assert.equal(await total.innerText(), '0');
  assert.doesNotMatch(await page.innerText('.run-overview'), /NaN|Infinity/);
  await page.click('[data-view=records]');
  assert.ok(await page.isDisabled('[data-map-toggle]'));
});

test('changing bot only clears incompatible conversation and plan drafts after an explicit edit', async t => {
  const page = await openDiagnostics(t, true, 'dashboard');
  await page.evaluate(() => {
    const base = snapshot.recent[0];
    snapshot.recent = [
      { ...base, id: 1, bot: 'A', chat: '群一', plan: '甲' },
      { ...base, id: 2, bot: 'A', chat: '群二', plan: '乙' },
      { ...base, id: 3, bot: 'B', chat: '群三', plan: '丙' },
    ];
  });
  await page.click('[data-refresh]');
  const choices = key => page.locator(`[data-filter=${key}] option`).evaluateAll(nodes => nodes.map(el => el.value));
  await page.click('[data-filter-toggle]');
  await page.selectOption('[data-filter=bot]', 'A');
  assert.deepEqual(await choices('chat'), ['', '群一', '群二']);
  await page.selectOption('[data-filter=chat]', '群二');
  assert.deepEqual(await choices('plan'), ['', '乙']);
  await page.selectOption('[data-filter=plan]', '乙');
  await page.click('[data-done]');
  assert.equal(await page.innerText('.outcome-ring strong'), '1');
  await page.click('[data-filter-toggle]');
  await page.selectOption('[data-filter=bot]', 'B');
  assert.deepEqual(await choices('chat'), ['', '群三']);
  assert.deepEqual(await choices('plan'), ['', '丙']);
  assert.equal(await page.inputValue('[data-filter=plan]'), '');
  await page.click('[data-cancel]');
  await page.click('[data-outcome=group-returned]');
  assert.equal(await page.innerText('.runtime li .turn-time small'), '#2');
  await page.click('[data-back]');
  await page.click('[data-view=records]');
  assert.equal(await page.locator('.runtime li').count(), 3);
});

test('temporary score records preserve the original batch, open turn and scroll position', async t => {
  const page = await openDiagnostics(t);
  await page.evaluate(() => {
    const [base, low] = snapshot.recent;
    snapshot.recent = Array.from({ length: 30 }, (_, id) => ({ ...(id === 0 ? low : base), id }));
  });
  await page.click('[data-refresh]');
  await page.click('[data-map-toggle]');
  await page.locator('.runtime li summary').nth(11).click();
  await page.waitForSelector('.runtime li .turn-flow');
  const list = page.locator('.runtime ol');
  const offset = await list.evaluate(el => el.scrollTop = 230);
  await page.click('[data-view=dashboard]');
  await page.click('[data-met=failed]');
  assert.equal(await page.locator('.runtime li').count(), 1);
  assert.ok(await page.isHidden('.recent-turns'));
  await page.click('[data-back]');
  await page.click('[data-view=records]');
  assert.equal(await page.locator('.runtime li').count(), 30);
  assert.equal(await page.innerText('.runtime li > details[open] .turn-time small'), '#11');
  assert.equal(await page.getAttribute('[data-turn-id="11"]', 'aria-expanded'), 'true');
  assert.equal(await list.evaluate(el => el.scrollTop), offset);
});
