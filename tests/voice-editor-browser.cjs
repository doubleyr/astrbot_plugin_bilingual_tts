// The same editor is used from a plan and the library. All requests stay in memory.
const assert = require('node:assert/strict');
const test = require('node:test');
const { openSettings } = require('./settings-fixture.cjs');

async function editor(t, prepare) {
  const page = await openSettings(t, config => {
    window.calls = [];
    window.AstrBotPluginView = {
      ready: async () => {},
      apiGet: async () => structuredClone(config),
      apiPost: async (path, body) => {
        calls.push({ path, body: structuredClone(body) });
        if (path !== 'config/save') throw Error(path);
        return { saved: true, revision: config.revision, access: { enable: true } };
      },
    };
  }, false, data => {
    const model = data.config.custom_tts_models[0];
    Object.assign(model, { protocol: 'fish_audio', model: 's1' });
    data.config.custom_tts_models.push({ ...model, id: 'other', name: '服务乙' });
    data.audio_profiles.fish_audio = {
      formats: ['wav', 'mp3'], rates: [24000, 48000], speed: true, pitch: true, volume: true, cloning: 'instant',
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
  await page.click('[data-a=audition]');
  return page;
}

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
  assert.equal(await page.inputValue('#audioFormat'), 'wav');
  assert.equal(await page.inputValue('#extra-bit_rate'), '');
  assert.equal(await page.inputValue('#sampleRate'), '24000');
  assert.equal(await page.inputValue('#voiceId'), 'ID-A');
  assert.deepEqual(await page.evaluate(() => calls), []);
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

test('empty recording picker points to the library and switching back preserves the service default', async t => {
  const page = await editor(t, data => { data.library = []; });
  await page.click('#toneDefault');
  await page.click('#toneMode [data-kind=clip]');
  assert.ok(await page.isDisabled('#voiceRecording'));
  assert.match(await page.innerText('#voiceRecording option:checked'), /声音库.*导入录音/);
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
