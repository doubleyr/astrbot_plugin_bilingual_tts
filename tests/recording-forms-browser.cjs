const assert = require('node:assert/strict');
const test = require('node:test');
const { openSettings } = require('./settings-fixture.cjs');

function bridge(config) {
  const audio = btoa(atob('UklGRiTuAgBXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQDuAgA=') + '\0'.repeat(192000));
  const items = config.library;
  window.calls = [];
  window.AstrBotPluginView = {
    ready: async () => {},
    apiGet: async () => structuredClone(config),
    apiPost: async (path, body) => {
      calls.push({ ...body, path });
      if (path !== 'library') throw Error(path);
      const { action, id } = body;
      const receipt = id => ({ id, items: structuredClone(items) });
      if (action === 'upload') {
        items.unshift({ id: 'new', name: body.name, mime: 'audio/wav', size: atob(body.audio).length });
        return receipt('new');
      }
      if (action === 'transcript') {
        if (calls.filter(c => c.action === action).length === 1) return { error: '写入失败' };
        items.find(t => t.id === id).transcript = body.text;
        return receipt(id);
      }
      if (action === 'list') {
        const previous = receipt();
        if (window.holdList) await new Promise(resolve => { window.listReady = resolve; });
        return previous;
      }
      if (action === 'rename') {
        items.find(item => item.id === id).name = body.name;
        return receipt(id);
      }
      if (action === 'delete') {
        if (id !== 'clip') {
          items.splice(items.findIndex(t => t.id === id), 1);
          return receipt(id);
        }
        const n = calls.filter(c => c.action === action).length;
        if (n === 1) return { error: '无法保存声音设置，录音已保留。' };
        if (n === 2) return { delete_failed: true, detached: true, revision: { body: 'detached', access: 'on' } };
        items.splice(items.findIndex(t => t.id === id), 1);
        return receipt(id);
      }
      if (action === 'read') {
        if (window.hold) await new Promise(resolve => { window.resume = resolve; });
        return { audio, mime: 'audio/wav' };
      }
      if (action === 'clone') {
        if (window.unknown) throw Error('等待超时，请重试');
        return { voice: 'cloud-1', unsaved: true };
      }
      if (action === 'preset') {
        items.unshift({ ...body, id: 'saved' });
        return receipt('saved');
      }
      throw Error(action);
    },
  };
}

async function recordings(t, protocol) {
  const page = await openSettings(t, bridge, false, config => {
    config.library = [];
    if (!protocol) {
      config.config.custom_tts_models = [];
      config.routing.voice_presets = [];
      config.routing.voice_plans = [];
      return;
    }
    config.library.push({ id: 'clip', name: '原声', mime: 'audio/wav' });
    Object.assign(config.config.custom_tts_models[0], { protocol, model: protocol + '-model' });
    config.audio_profiles[protocol] = {
      formats: ['mp3'], rates: [0], cloning: protocol === 'fish_audio' ? 'instant' : 'cloud',
    };
    if (protocol === 'fish_audio') {
      config.routing.voice_presets[0] = {
        id: 'one', name: '原声音', active_custom_tts_id: 'direct', voice_id: '',
        sample_id: 'clip', sample_text: '原文', speed: 1.2,
      };
      config.routing.voice_plans[0].name = '关联方案';
    }
  });
  await page.click('[data-page=studio]');
  await page.click('[data-op=recordings]');
  return page;
}

test('without services an import stays local until submitted, then retries just the transcript and can clear it', async t => {
  const page = await recordings(t);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.click('[data-op=upload]');
  const file = {
    name: 'clip.wav', mimeType: 'audio/wav',
    buffer: Buffer.from('UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==', 'base64'),
  };
  for (const [name, size] of [['bad.zip', 30], ['empty.wav', 0], ['large.wav', 4194305]]) {
    await page.evaluate(([name, size]) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(size)], name));
      const input = document.querySelector('#clipInput');
      input.files = data.files;
      input.dispatchEvent(new Event('change'));
    }, [name, size]);
    await page.waitForSelector('#assetMessage:has-text("4 MiB")');
    assert.ok(await page.isDisabled('#uploadClip'));
  }
  await page.setInputFiles('#clipInput', file);
  assert.match(await page.getAttribute('#assetForm audio', 'src'), /^blob:/);
  assert.equal(await page.evaluate(() => calls.length), 0);
  await page.fill('#clipName', '录音一');
  await page.fill('#clipTranscript', '第一次');
  await page.click('#uploadClip');
  await page.waitForSelector('#assetMessage:has-text("录音已上传，原文未保存")');
  await page.fill('#clipTranscript', '第二次');
  await page.click('#uploadClip');
  await page.click('#toneRows [data-op=details]');
  assert.match(await page.innerText('.tone-sheet'), /第二次/);
  await page.click('.tone-sheet [data-op=transcript]');
  assert.equal(await page.inputValue('#referenceText'), '第二次');
  await page.fill('#referenceText', '');
  await page.click('#editOK');
  await page.waitForSelector('.tone-sheet .transcript:has-text("未填写")');
  assert.deepEqual(await page.evaluate(() => calls.map(c => [c.action, c.id, c.text])),
    [['upload', undefined, undefined], ['transcript', 'new', '第一次'], ['transcript', 'new', '第二次'],
      ['transcript', 'new', '']]);
});

test('partial deletion adopts detached references and retries with the returned revision', async t => {
  const page = await recordings(t, 'fish_audio');
  await page.click('#toneDetail [data-asset] summary');
  await page.click('#toneDetail [data-op=remove]');
  const summary = await page.innerText('#assetForm');
  assert.match(summary, /原声音/);
  assert.match(summary, /关联方案/);
  const saved = () => page.evaluate(async () => {
    const { state, syncState } = await import('./store.js');
    const { snapshot } = await import('./sync.js');
    return [state.library.length, state.voices[0], state.plans[0].voice, syncState.baseline === snapshot()];
  });
  const initial = await saved();
  await page.click('#editOK');
  await page.waitForSelector('#assetMessage:has-text("录音已保留")');
  assert.deepEqual(await saved(), initial);
  await page.click('#editOK');
  await page.waitForSelector('#assetMessage:has-text("引用已解除，录音仍在")');
  const detached = { ...initial[1], tone_missing: true };
  delete detached.sample_id;
  delete detached.sample_text;
  assert.deepEqual(await saved(), [1, detached, 0, true]);
  await page.click('#editOK');
  await page.waitForSelector('#assetForm', { state: 'detached' });
  assert.deepEqual(await saved(), [0, detached, 0, true]);
  assert.deepEqual(await page.evaluate(() => calls.map(c => [c.action, c.revision?.body])),
    [['delete', 'plans'], ['delete', 'plans'], ['list', undefined], ['delete', 'detached']]);
});

test('a cloud write is exclusive, exposes its remote ID and retries only local preset storage', async t => {
  const page = await recordings(t, 'elevenlabs');
  await page.click('#toneDetail [data-op=manage]');
  await page.check('#elNoise');
  await page.fill('#cloneName', '云端一');
  await page.evaluate(() => {
    window.hold = true;
    document.querySelector('#cloudCreate').click();
    document.querySelector('#cloudCreate').click();
  });
  await page.waitForFunction(() => !!window.resume);
  await page.keyboard.press('Escape');
  assert.ok(await page.isVisible('#cloudCreate'));
  await page.evaluate(() => resume());
  await page.waitForSelector('#saveReturnedId');
  assert.equal(await page.inputValue('#cloudMessage input'), 'cloud-1');
  await page.click('#saveReturnedId');
  await page.waitForSelector('#toneDetail h3:has-text("云端一")');
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.action)), ['read', 'clone', 'preset']);
  assert.ok(await page.evaluate(() => calls[1].remove_background_noise));
  assert.equal(await page.evaluate(() => calls[2].voice), 'cloud-1');
});

test('OpenAI checks consent locally and an unknown creation result never repeats automatically', async t => {
  const page = await recordings(t, 'openai');
  await page.click('#toneDetail [data-op=manage]');
  await page.click('#cloudCreate');
  await page.waitForSelector('#cloudMessage:has-text("声明")');
  assert.equal(await page.evaluate(() => calls.length), 0);
  await page.fill('#consentId', 'consent_1');
  await page.evaluate(() => { window.unknown = true; });
  await page.click('#cloudCreate');
  await page.waitForSelector('#cloudMessage:has-text("避免重复创建")');
  assert.equal(await page.isVisible('#cloudCreate'), false);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.action)), ['read', 'clone']);
  assert.equal(await page.evaluate(() => calls[1].consent), 'consent_1');
});

test('orphan aliases remain individually editable and a stale list cannot restore a removed preset', async t => {
  const page = await openSettings(t, bridge, false, config => {
    config.config.custom_tts_models = [];
    config.routing.voice_presets = [];
    config.routing.voice_plans = [];
    config.library = [
      { id: 'first', source: 'm:old', name: '原名', voice: 'same' },
      { id: 'second', source: 'm:old', name: '另一个名字', voice: 'same' },
      { id: 'third', source: 'p:old', name: '另一个服务', voice: 'same' },
    ];
  });
  await page.click('[data-page=studio]');
  await page.click('#filterTones');
  await page.click('[data-filter=source][value=orphan]');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.tone-row').count(), 2);
  assert.equal(await page.locator('.tone-row [data-op=edit]').count(), 0);
  assert.ok(await page.isVisible('#toneDetail [data-op=copyId]'));
  assert.equal(await page.isVisible('#scriptPlay'), false);
  await page.fill('#findTone', '另一个名字');
  assert.equal(await page.locator('.tone-row').count(), 1);
  const second = page.locator('#toneDetail [data-asset=second]');
  await second.locator('summary').click();
  await second.locator('[data-op=rename]').click();
  assert.equal(await page.inputValue('#assetName'), '另一个名字');
  await page.fill('#assetName', '别名');
  await page.click('#editOK');
  await page.waitForSelector('#toneDetail .asset-line:has-text("别名")');
  await page.evaluate(async () => {
    window.holdList = true;
    const { reloadLibrary } = await import('./library-actions.js');
    window.stale = reloadLibrary();
  });
  await second.locator('summary').click();
  await second.locator('[data-op=remove]').click();
  await page.click('#editOK');
  await page.waitForSelector('#assetForm', { state: 'detached' });
  assert.deepEqual(await page.evaluate(async () => {
    listReady();
    await stale;
    const { state } = await import('./store.js');
    return state.library.map(item => [item.id, item.name]);
  }), [['first', '原名'], ['third', '另一个服务']]);
  assert.deepEqual(await page.evaluate(() => calls.map(c => [c.action, c.id])),
    [['rename', 'second'], ['list', undefined], ['delete', 'second']]);
});

test('a connection change during the local duration check prevents the remote write', async t => {
  const page = await recordings(t, 'elevenlabs');
  await page.click('#toneDetail [data-op=manage]');
  await page.evaluate(() => { window.hold = true; });
  await page.click('#cloudCreate');
  await page.waitForFunction(() => !!window.resume);
  await page.evaluate(async () => {
    const { invalidateDirectory } = await import('./voice-directory.js');
    invalidateDirectory('m:direct');
    resume();
  });
  await page.waitForSelector('#assetForm:not([inert]) #cloudCreate:disabled');
  assert.match(await page.innerText('#cloudMessage'), /已变更/);
  assert.deepEqual(await page.evaluate(() => calls.map(c => c.action)), ['read']);
  await page.click('#assetCancel');
  assert.ok(await page.isVisible('#toneDetail [data-op=manage]'));
});
