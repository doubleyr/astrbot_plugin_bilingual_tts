// The same editor is used from a plan and the library. All requests stay in memory.
const assert = require('node:assert/strict');
const test = require('node:test');
const { openSettings } = require('./settings-fixture.cjs');

async function editor(t, prepare, adding = false) {
  const page = await openSettings(t, (config, { saveResult }) => {
    return {
      apiPost: async (path, body) => {
        calls.push({ path, body: structuredClone(body) });
        if (path !== 'config/save') throw Error(path);
        return saveResult();
      },
    };
  }, false, data => {
    const model = data.config.custom_tts_models[0];
    Object.assign(model, { protocol: 'fish_audio', model: 's1' });
    data.config.custom_tts_models.push({ ...model, id: 'other', name: '服务乙' });
    data.audio_profiles.fish_audio = {
      formats: ['wav', 'mp3'], rates: [24000, 48000], speed: true, pitch: true, volume: true, cloning: 'instant', transcript: 'required',
    };
    data.extra_schemas = { fish_audio: [{ key: 'bit_rate', label: '码率', type: 'int', only_format: 'wav' }] };
    data.library = [
      { id: 'a', name: '日常', source: 'm:direct', voice: 'ID-A' },
      { id: 'b', name: '日常', source: 'm:direct', voice: 'ID-B' },
      { id: 'c', name: '日常', source: 'm:other', voice: 'ID-C' },
      { id: 'first', name: '原声', mime: 'audio/wav' },
      { id: 'second', name: '原声二', mime: 'audio/wav', transcript: '已有原文' },
    ];
    prepare?.(data);
  });
  if (adding) {
    await page.click('[data-page=studio]');
    await page.click('#studioHead [data-op=create]');
  } else await page.click('[data-a=audition]');
  return page;
}

test('a blank voice starts with service choices and offers only supported tone sources', async t => {
  const page = await editor(t, data => {
    Object.assign(data.config.custom_tts_models[1], { protocol: 'edge_tts', model: '' });
    data.audio_profiles.edge_tts = { formats: ['mp3'], rates: [0], cloning: 'none', speed: true };
  }, true);
  await page.setViewportSize({ width: 320, height: 640 });
  assert.equal(await page.locator('#voiceId, #voice-name, #editorDock, #saveVoice').count(), 0);
  assert.equal(await page.locator('.voice-services [data-conn]').count(), 2);
  await page.click('[data-conn="m:other"]');
  assert.ok(await page.isVisible('#voiceId'));
  assert.equal(await page.isVisible('#toneMode'), false);
  assert.ok(await page.isVisible('#editorDock'));
  await page.fill('#voice-name', '小声说话');
  await page.fill('#voiceId', 'my-id');
  await page.click('#model');
  await page.click('[data-conn="m:direct"]');
  assert.ok(await page.isVisible('#toneMode [data-kind=clip]'));
  assert.equal(await page.inputValue('#voice-name'), '小声说话');
  assert.equal(await page.inputValue('#voiceId'), '');
  await page.click('#editorDock');
  const format = page.locator('.voice-advanced summary');
  await format.scrollIntoViewIfNeeded();
  const before = await format.boundingBox();
  await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2);
  assert.deepEqual(await format.boundingBox(), before);
  assert.ok(await page.isVisible('#audioFormat'));
  await page.click('#editorDock');
  await page.click('#model');
  await page.click('[data-conn="m:other"]');
  assert.equal(await page.inputValue('#voiceId'), 'my-id');
  assert.deepEqual(await page.evaluate(() => calls), []);
});

test('saved voice fields and tuning scroll together while save remains reachable', async t => {
  const page = await openSettings(t, () => ({}));
  await page.setViewportSize({ width: 360, height: 640 });
  await page.click('[data-page=studio]');
  await page.click('.tone-row .tone-more');
  await page.click('#dialog [data-op=edit]');
  const body = page.locator('#dialog .dialog-body');
  const disclosure = page.locator('#editorDock');
  const save = page.locator('#saveVoice');
  const button = await save.boundingBox();
  const start = await disclosure.boundingBox();
  assert.ok(start.y >= (await page.locator('.voice-fields').boundingBox()).y);
  assert.ok((await page.locator('#editorTuning').boundingBox()).y >= start.y + start.height);
  await body.evaluate(el => { el.scrollTop = el.scrollHeight; });
  assert.ok((await disclosure.boundingBox()).y < start.y);
  const play = await page.locator('#play').boundingBox();
  assert.ok(play.y + play.height <= button.y);
  assert.deepEqual(await save.boundingBox(), button);
  await body.evaluate(el => { el.scrollTop = 0; });
  assert.deepEqual(await disclosure.boundingBox(), start);
  assert.deepEqual(await page.evaluate(() => calls), []);
});

test('an incompatible recording can be replaced by an ID without an unavailable clone option', async t => {
  const page = await editor(t, data => {
    data.audio_profiles.fish_audio.cloning = 'none';
    Object.assign(data.routing.voice_presets[0], { voice_id: '', sample_id: 'first', sample_text: '原文' });
  });
  await page.waitForSelector('#voiceId');
  assert.equal(await page.isVisible('#toneMode'), false);
  assert.match(await page.innerText('#sourceStatus'), /不支持原录音/);
  assert.deepEqual(await page.evaluate(() => calls), []);
  await page.fill('#voiceId', 'replacement');
  await page.click('#dialog [data-a=ok]');
  await page.waitForFunction(() => calls.length === 1);
  const [voice] = await page.evaluate(() => calls[0].body.voice_presets);
  assert.equal(voice.voice_id, 'replacement');
  assert.equal(voice.sample_id, undefined);
  assert.equal(voice.sample_text, undefined);
});

test('editor suggestions are scoped to the service and require an explicit selection', async t => {
  const page = await editor(t);
  await page.fill('#voiceId', '日常');
  assert.deepEqual(await page.locator('#knownTones small').allTextContents(), ['ID-A', 'ID-B']);
  await page.press('#voiceId', 'Escape');
  assert.equal(await page.isVisible('#knownTones'), false);
  assert.equal(await page.inputValue('#voiceId'), '日常');
  await page.fill('#voiceId', 'id-');
  await page.press('#voiceId', 'ArrowDown');
  await page.press('#voiceId', 'ArrowDown');
  await page.press('#voiceId', 'Enter');
  assert.equal(await page.inputValue('#voiceId'), 'ID-B');
  await page.click('.tone-input .icon');
  await page.click('#knownTones [role=option]:has-text("ID-A")');
  assert.equal(await page.inputValue('#voiceId'), 'ID-A');
  // A host or key change can invalidate the online choice before click.
  await page.evaluate(async () => {
    const { directories } = await import('./voice-directory.js');
    directories.set('m:direct', { items: [{ voice: 'old-result', name: '在线音色' }] });
  });
  await page.click('.tone-input .icon');
  await page.evaluate(async () => (await import('./voice-directory.js')).directories.delete('m:direct'));
  await page.click('#knownTones [role=option]:has-text("在线音色")');
  assert.equal(await page.inputValue('#voiceId'), 'ID-A');
  assert.equal(await page.isVisible('#knownTones'), true);
  await page.click('#toneMode [data-kind=clip]');
  assert.equal(await page.isVisible('#voiceRecording'), true);
  await page.click('#toneMode [data-kind=id]');
  await page.fill('#speed', '1.4');
  await page.click('.voice-advanced summary');
  await page.fill('#extra-bit_rate', '64');
  await page.selectOption('#audioFormat', 'mp3');
  await page.selectOption('#sampleRate', '48000');
  await page.click('#resetTuning');
  assert.equal(await page.inputValue('#speed'), '');
  assert.equal(await page.inputValue('#audioFormat'), 'mp3');
  assert.equal(await page.inputValue('#extra-bit_rate'), '64');
  assert.equal(await page.inputValue('#sampleRate'), '48000');
  assert.equal(await page.inputValue('#voiceId'), 'ID-A');
  assert.deepEqual(await page.evaluate(() => calls), []);
});

test('Realtime limits the displayed and previewed speed without replacing the saved preference on rename', async t => {
  const page = await openSettings(t, (config, { saveResult, wav }) => ({
    apiPost: async (path, body) => {
      calls.push({ path, body: structuredClone(body) });
      if (path === 'tts/preview') return { mime: 'audio/wav', audio_base64: wav() };
      if (path === 'config/save') return saveResult();
      throw Error(path);
    },
  }), false, data => {
    data.config.custom_tts_models[0].model = 'gpt-realtime-2.1-mini';
    data.audio_overrides.push({ protocol: 'openai', pattern: '^gpt-realtime', values: { formats: ['wav'], speed_max: 1.5 } });
    Object.assign(data.routing.voice_presets[0], { voice_id: 'alloy', speed: 1.8 });
  });
  await page.click('[data-page=studio]');
  assert.match(await page.innerText('.tone-row .row-caption'), /1\.5×/);
  assert.match(await page.innerText('#toneDetail .voice-values'), /1\.5×/);
  assert.equal(await page.inputValue('#listen-speed'), '1.5');
  await page.click('#toneDetail [data-op=edit]');
  assert.equal(await page.inputValue('#speed'), '1.5');
  assert.ok(await page.isDisabled('#saveVoice'));
  await page.click('#play');
  await page.waitForSelector('#download[href]');
  await page.fill('#voice-name', '改名');
  await page.click('#saveVoice');
  await page.waitForSelector('#sync[data-state=saved]', { state: 'attached' });
  await page.click('#toneDetail [data-op=edit]');
  await page.fill('#speed', '1.25');
  await page.click('#saveVoice');
  await page.waitForFunction(() => calls.length === 3);
  assert.deepEqual(await page.evaluate(() => calls.map(({ path, body }) =>
    [path, body.voice_options?.speed ?? body.voice_presets[0].speed])),
    [['tts/preview', 1.5], ['config/save', 1.8], ['config/save', 1.25]]);
});

test('tuning defaults sit at the midpoint while pointer and keyboard keep the real units', async t => {
  const page = await editor(t, data => {
    Object.assign(data.audio_profiles.fish_audio, { speed_min: 0.7, speed_max: 1.2, volume_max: 6 });
  });
  const range = id => page.locator('[data-range=' + id + ']');
  async function check(id, value, fraction) {
    assert.equal(await range(id).inputValue(), String(value));
    const pos = await range(id).evaluate(el => {
      const wrap = el.parentElement;
      const thumb = getComputedStyle(wrap, '::after');
      return (parseFloat(thumb.left) - 9) / (wrap.clientWidth - 18);
    });
    assert.ok(Math.abs(pos - fraction) < 0.005, id + ': ' + pos);
  }
  for (const [id, value] of [['speed', 1], ['volume', 0], ['pitch', 0]]) {
    await check(id, value, 0.5);
  }
  await page.fill('#speed', '0.85');
  await check('speed', 0.85, 0.25);
  await page.fill('#speed', '1.10');
  await check('speed', 1.1, 0.75);
  await range('speed').press('ArrowRight');
  assert.equal(await page.inputValue('#speed'), '1.11');
  await page.click('[data-reset=speed]');
  await check('speed', 1, 0.5);
  await range('volume').press('ArrowLeft');
  assert.equal(await page.inputValue('#volume'), '-0.1');
  await range('volume').press('ArrowRight');
  await check('volume', 0, 0.5);

  await page.setViewportSize({ width: 320, height: 640 });
  await range('volume').scrollIntoViewIfNeeded();
  const { x, y, width, height } = await range('volume').boundingBox();
  const move = position => page.mouse.move(x + 9 + position * (width - 18), y + height / 2);
  await move(0.5);
  await page.mouse.down();
  await move(0.25);
  await check('volume', -10, 0.25);
  await move(0.51);
  await check('volume', 0, 0.5);
  await move(0.75);
  await page.mouse.up();
  await check('volume', 3, 0.75);
  await range('pitch').press('Home');
  await check('pitch', -12, 0);
  await range('speed').press('End');
  await check('speed', 1.2, 1);

  await page.click('.voice-advanced summary');
  await page.fill('#extra-bit_rate', '96');
  await page.selectOption('#sampleRate', '48000');
  await page.click('#resetTuning');
  await check('speed', 1, 0.5);
  await check('volume', 0, 0.5);
  await check('pitch', 0, 0.5);
  await page.click('#dialog [data-a=ok]');
  await page.waitForFunction(() => calls.length === 1);
  const [voice] = await page.evaluate(() => calls[0].body.voice_presets);
  assert.deepEqual([voice.speed, voice.volume, voice.pitch ?? 0], [1, 0, 0]);
  assert.deepEqual([voice.format, voice.sample_rate, voice.extra], ['wav', 48000, { bit_rate: 96 }]);
});

test('switching source preserves each draft and only the active recording is saved', async t => {
  const page = await editor(t);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.fill('#voiceId', 'typed-id');
  await page.click('#toneMode [data-kind=clip]');
  await page.click('#model');
  await page.click('#dialog .dialog-title [data-a=cancel]');
  assert.equal(await page.isVisible('#voiceRecording'), true);
  await page.selectOption('#voiceRecording', 'first');
  await page.click('#dialog [data-a=ok]');
  assert.match(await page.innerText('#error'), /原文/);
  await page.fill('#voiceTranscript', '这是原文');
  await page.selectOption('#voiceRecording', 'second');
  assert.equal(await page.inputValue('#voiceTranscript'), '已有原文');
  await page.selectOption('#voiceRecording', 'first');
  await page.click('#toneMode [data-kind=id]');
  assert.equal(await page.inputValue('#voiceId'), 'typed-id');
  await page.click('#model');
  await page.click('[data-conn="m:other"]');
  assert.equal(await page.inputValue('#voiceId'), '');
  await page.click('#model');
  await page.click('[data-conn="m:direct"]');
  await page.click('#toneMode [data-kind=clip]');
  assert.equal(await page.inputValue('#voiceRecording'), 'first');
  assert.equal(await page.inputValue('#voiceTranscript'), '这是原文');
  assert.ok(await page.locator('#dialog .dialog-body').evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.deepEqual(await page.evaluate(() => calls), []);
  await page.click('#dialog [data-a=ok]');
  await page.waitForFunction(() => calls.length === 1);
  const [voice] = await page.evaluate(() => calls[0].body.voice_presets);
  assert.deepEqual([voice.sample_id, voice.sample_text, voice.voice_id], ['first', '这是原文', '']);
});

test('empty recording picker offers an upload and switching back preserves the service default', async t => {
  const page = await editor(t, data => { data.library = []; });
  await page.click('#toneDefault');
  await page.click('#toneMode [data-kind=clip]');
  assert.ok(await page.isDisabled('#voiceRecording'));
  assert.equal(await page.isVisible('#voiceRecording'), false);
  assert.ok(await page.isVisible('#importClip'));
  await page.click('#toneMode [data-kind=id]');
  assert.match(await page.innerText('#sourceStatus'), /服务默认/);
  assert.deepEqual(await page.evaluate(() => calls), []);
  await page.click('#dialog [data-a=ok]');
  await page.waitForFunction(() => calls.length === 1);
  const [voice] = await page.evaluate(() => calls[0].body.voice_presets);
  assert.equal(voice.use_default_tone, true);
  assert.equal(voice.voice_id, '');
  assert.equal(voice.sample_id, undefined);
});
