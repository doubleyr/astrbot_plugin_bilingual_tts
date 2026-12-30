// Run with node --test tests/preview-audio.test.mjs (Node 22.7+).
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadState } from '../views/settings/store.js';

globalThis.window ??= {};
const bridge = window.AstrBotPluginView ??= {};
const { canReplay, previewAudio, previewPayload, previewBatch, hostedPreviewVoice, invalidateServicePreviews } = await import('../views/settings/preview-audio.js');

function mockPreview() {
  const calls = [];
  bridge.apiPost = async (route, body) => {
    assert.equal(route, 'tts/preview');
    calls.push(body.text);
    return { audio_base64: 'YQ==' };
  };
  return calls;
}

test('concurrent requests and unchanged segments reuse the same audio', async () => {
  const calls = mockPreview();
  const first = {}, second = {};
  const play = (row, text) => previewAudio(row, { text });
  const [a, b] = await Promise.all([play(first, '一'), play(first, '一')]);
  assert.equal(a, b);
  await play(second, '二');
  first.pause = 900;
  await play(second, '改');
  assert.equal(await play(first, '一'), a);
  await play(second, '二');
  assert.deepEqual(calls, ['一', '二', '改', '二']);
});

test('sound changes take effect, renaming and switching back to A do not resynthesize', async () => {
  const calls = mockPreview();
  const row = {};
  loadState({ models: [{ id: 'direct' }] });
  const play = (id, speed, name) => previewAudio(row, previewPayload({
    active_custom_tts_id: 'direct', voice_id: id, speed, name,
  }, '台词'));
  const a = await play('A', 1, '原名');
  assert.notEqual(await play('B', 1), a);
  assert.equal(await play('A', 1, '改名'), a);
  assert.notEqual(await play('A', 1.1), a);
  assert.equal(calls.length, 3);
});

test('an empty response or a failed request can be retried', async () => {
  const row = {};
  const play = () => previewAudio(row, { text: '重试' });
  bridge.apiPost = async () => ({});
  await assert.rejects(play(), /未收到音频/);
  bridge.apiPost = async () => { throw Error('offline'); };
  await assert.rejects(play(), /offline/);
  const calls = mockPreview();
  await play();
  assert.deepEqual(calls, ['重试']);
});

test('the dialog and studio share identical previews, scoped to the current service and key', async () => {
  const calls = mockPreview();
  const dialog = {}, row = {};
  loadState({ test: dialog });
  const play = (owner, id, key = '', edits) => previewAudio(owner, {
    text: '你好', custom_tts_model: { id, api_key: key, has_api_key: !key, ...edits },
  });
  const first = play(dialog, 'a', 'temporary');
  dialog.script = { rows: [row] };
  assert.equal(await play(row, 'a'), await first);
  assert.equal(await play(row, 'a', '', { name: '改名', proxy: '' }), await first);
  const other = await play(row, 'b');
  invalidateServicePreviews('a');
  assert.equal(await play(dialog, 'b'), other);
  assert.notEqual(await play(row, 'a', 'replacement'), await first);
  assert.equal(calls.length, 3);
});

test('repeated lines with three different readings do not evict one another', async () => {
  const calls = mockPreview();
  const rows = [{}, {}, {}];
  loadState({ test: { script: { rows } } });
  for (let i = 0; i < 2; i++)
    for (const [index, row] of rows.entries())
      await previewAudio(row, { text: '真的', voice_options: { pitch: index } });
  assert.equal(calls.length, 3);
});

test('the cache uses actual voice options and clone data, independent of the voice name and id', async () => {
  const calls = mockPreview();
  const row = {};
  const voice = { id: 'one', active_custom_tts_id: 'service', sample_id: 'clip', sample_text: '原文' };
  loadState({ models: [{ id: 'service' }] });
  const play = overrides => previewAudio(row, previewPayload({ ...voice, ...overrides }, '同一句'));
  const first = await play();
  assert.equal(await play({ id: 'two', name: '副本' }), first);
  for (const edit of [{ sample_id: 'new' }, { sample_text: '新原文' }, { format: 'wav' },
    { extra: { temperature: 0.3 } }, { pitch: 2 }, { volume: -3 }]) {
    assert.notEqual(await play(edit), first);
    assert.equal(await play(), first);
  }
  assert.equal(calls.length, 7);
});

const audioOverrides = [
  { protocol: 'dashscope', pattern: /^qwen(?!-audio)/i, values: { formats: ['wav'], rates: [0], speed: false, volume: false } },
];

test('ordinary previews compare the encoded volume while sending dB to the service', async () => {
  const row = { text: '同一句' };
  const models = ['dashscope', 'minimax', 'azure'].map(protocol => ({ id: protocol, protocol }));
  loadState({ models, audioProfiles: {
    dashscope: { volume: true, volume_max: 6, volume_scale: 50 },
    minimax: { volume: true, volume_scale: 100 },
    azure: { volume: true },
  } });
  const calls = [];
  bridge.apiPost = async (_, body) => {
    calls.push(body.voice_options.volume);
    return { audio_base64: 'YQ==' };
  };
  const voice = (volume, id = 'dashscope') => ({ active_custom_tts_id: id, volume });
  const play = (db, id) => previewAudio(row, previewPayload(voice(db, id), row.text));
  const max = await play(8);
  assert.equal(await play(20), max);
  assert.equal(canReplay(voice(6), row), true);
  assert.equal(canReplay(voice(5.9), row), false);
  const low = await play(-20);
  assert.equal(await play(-19.9), low);
  assert.notEqual(await play(-19), low);
  assert.notEqual(await play(8, 'minimax'), await play(20, 'minimax'));
  assert.notEqual(await play(-20, 'azure'), await play(-19.9, 'azure'));
  assert.deepEqual(calls, [6, -20, -19, 8, 20, -20, -19.9]);
});

test('a linked private ID cannot be previewed through a replacement account in an older tab', async () => {
  const service = { id: 'host', protocol: 'elevenlabs', model: 'model', clone_target: 'old' };
  const link = { source: 'p:host', voice: 'private', recording_id: 'clip', clone_target: 'old',
    clone_protocol: 'elevenlabs', clone_model: 'model' };
  loadState({ providers: [service], models: [], hostModels: new Map(), voices: [], library: [link],
    audioProfiles: { elevenlabs: { formats: ['mp3'], rates: [0], cloning: 'cloud' } } });
  bridge.apiGet = async () => ({ tts_providers: [{ ...service, clone_target: 'new' }] });
  const calls = mockPreview();
  await assert.rejects(previewBatch({ tts_provider_id: 'host', voice_id: 'private' }, [{ text: '试听' }],
    { valid: () => true }), /托管服务已变更/);
  assert.equal(calls.length, 0);
  loadState({ models: [service], cloneTargets: { host: 'old' }, library: [{ ...link, source: 'm:host' }],
    audioProfiles: { elevenlabs: { formats: ['mp3'], rates: [0], cloning: 'cloud' } } });
  const payload = previewPayload({ active_custom_tts_id: 'host', voice_id: 'private' }, '试听');
  assert.equal(payload.voice_options.clone_target, 'old');
});

test('live hosted playback restores preferred tuning and respects explicit model choices', async () => {
  const provider = { id: 'host', protocol: 'dashscope', model: 'qwen3-tts-flash' };
  const saved = { id: 'one', tts_provider_id: 'host', format: 'opus', sample_rate: 24000, speed: 1.6, volume: 7 };
  const draft = { id: 'one', tts_provider_id: 'host', format: 'wav', sample_rate: 0 };
  const hostModels = new Map();
  loadState({ providers: [provider], models: [], hostModels, voices: [saved], audioOverrides, audioProfiles: {
    dashscope: { formats: ['mp3', 'wav', 'opus'], rates: [22050, 24000], speed: true, volume: true,
      volume_max: 6, volume_scale: 50 },
  } });
  bridge.apiGet = async () => ({ tts_providers: [{ ...provider, model: 'cosyvoice-v3-flash', revision: 'live' }] });
  const live = await hostedPreviewVoice(draft);
  assert.deepEqual(live, { ...saved, volume: 6, model_id: 'cosyvoice-v3-flash', host_revision: 'live' });
  assert.equal(saved.volume, 7);
  const calls = mockPreview();
  const row = { text: '试听' };
  const play = volume => previewBatch({ ...draft, volume }, [row], { valid: () => true });
  provider.model = 'cosyvoice-v3-flash';
  await play(-20);
  await play(-19.9);
  await play(-19);
  assert.equal(calls.length, 2);
  hostModels.set('host', 'qwen3-tts-flash');
  assert.deepEqual(await hostedPreviewVoice(draft), { ...draft, model_id: 'qwen3-tts-flash', host_revision: 'live' });
  bridge.apiGet = async () => ({ tts_providers: [] });
  await assert.rejects(hostedPreviewVoice(draft), /已停用/);
});

test('hosted auditions project partial preferences and whole fallback pairs after a host change', async () => {
  const host = { id: 'host', protocol: 'dashscope', model: 'qwen3-tts-flash' };
  const draft = { id: 'one', tts_provider_id: host.id, format: 'wav', sample_rate: 0 };
  const profiles = { dashscope: {
    formats: ['mp3', 'wav', 'opus'], rates: [22050, 24000], format_rates: { opus: [24000, 16000] },
  } };
  for (const [preference, format, sample_rate] of [
    [{ format: 'opus' }, 'opus', 24000],
    [{ sample_rate: 24000 }, 'mp3', 24000],
    [{ format: 'wav', sample_rate: 0 }, 'mp3', 22050],
    [{ format: 'wav' }, 'wav', 22050],
  ]) {
    const saved = { id: draft.id, tts_provider_id: host.id, ...preference };
    const providers = [host];
    loadState({ providers, models: [], hostModels: new Map(), voices: [saved], audioOverrides, audioProfiles: profiles });
    bridge.apiGet = async () => {
      providers[0] = { ...host, model: 'cosyvoice-v3-flash' };
      return { tts_providers: providers };
    };
    const actual = await hostedPreviewVoice(draft);
    assert.equal(actual.format, format);
    assert.equal(actual.sample_rate, sample_rate);
  }
});

test('cancelling a batch during host lookup or synthesis stops all remaining paid requests', async () => {
  const host = { id: 'host', protocol: 'openai', model: 'tts-1', revision: 'live' };
  const draft = { tts_provider_id: host.id, voice_id: 'someone' };
  const rows = [{ text: '第一段' }, { text: '第二段' }];
  loadState({ providers: [host], models: [], hostModels: new Map(), voices: [], audioOverrides: [],
    audioProfiles: { openai: { formats: ['mp3'], rates: [0] } },
  });
  let valid = true;
  const play = () => previewBatch(draft, rows, { valid: () => valid });
  const calls = mockPreview();
  bridge.apiGet = async () => {
    valid = false;
    return { tts_providers: [host] };
  };
  assert.equal(await play(), undefined);
  assert.deepEqual(calls, []);

  valid = true;
  let checks = 0;
  bridge.apiGet = async () => {
    checks++;
    return { tts_providers: [host] };
  };
  bridge.apiPost = async (_, body) => {
    calls.push(body.text);
    valid = false;
    return { audio_base64: 'YQ==' };
  };
  assert.equal(await play(), undefined);
  assert.equal(checks, 1);
  assert.deepEqual(calls, ['第一段']);
});
