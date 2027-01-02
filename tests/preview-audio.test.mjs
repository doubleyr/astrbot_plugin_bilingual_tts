// Run with node --test tests/preview-audio.test.mjs (Node 22.7+).
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadState } from '../views/settings/store.js';

globalThis.window ??= {};
const bridge = window.AstrBotPluginView ??= {};
const { canReplay, requestPreview, hostedPreviewVoice, invalidateServicePreviews } = await import('../views/settings/preview-audio.js');

const valid = () => true;
function directPreview(line, models = [{ id: 'direct' }], audioProfiles = {}) {
  loadState({ test: line, models, audioProfiles });
  return voice => requestPreview({ active_custom_tts_id: models[0].id, ...voice }, line, { valid });
}

function mockPreview() {
  const calls = [];
  bridge.apiPost = async (route, body) => {
    assert.equal(route, 'tts/preview');
    calls.push(body.text);
    return { audio_base64: 'YQ==' };
  };
  return calls;
}

test('sound changes take effect, renaming and switching back to A do not resynthesize', async () => {
  const calls = mockPreview();
  const preview = directPreview({ text: '台词' });
  const play = (id, speed, name) => preview({ voice_id: id, speed, name });
  const a = await play('A', 1, '原名');
  assert.notEqual(await play('B', 1), a);
  assert.equal(await play('A', 1, '改名'), a);
  assert.notEqual(await play('A', 1.1), a);
  assert.equal(calls.length, 3);
});

test('an empty response or a failed request can be retried', async () => {
  const play = directPreview({ text: '重试' });
  bridge.apiPost = async () => ({});
  await assert.rejects(play(), /未收到音频/);
  bridge.apiPost = async () => { throw Error('offline'); };
  await assert.rejects(play(), /offline/);
  const calls = mockPreview();
  await play();
  assert.deepEqual(calls, ['重试']);
});

test('changing credentials invalidates only the matching service in the shared draft', async () => {
  const calls = mockPreview();
  const draft = { text: '你好' };
  const models = [];
  const preview = directPreview(draft, models);
  const play = (id, key = '', edits) => {
    models[0] = { id, api_key: key, has_api_key: !key, ...edits };
    return preview();
  };
  const first = play('a', 'temporary');
  assert.equal(await play('a'), await first);
  assert.equal(await play('a', '', { name: '改名', proxy: '' }), await first);
  const other = await play('b');
  invalidateServicePreviews('a');
  assert.ok(draft.takes.includes(await first));
  assert.doesNotMatch(JSON.stringify(draft.takes), /temporary|api_key/);
  assert.equal(await play('b'), other);
  assert.notEqual(await play('a', 'replacement'), await first);
  assert.equal(calls.length, 3);
});

test('direct takes separate endpoints and models but ignore display names and option order', async () => {
  const calls = mockPreview();
  const row = { text: '同一句' };
  const models = [];
  const preview = directPreview(row, models, { openai: {} });
  const model = { id: 'one', model: 'tts-1', protocol: 'openai', base_url: 'https://one.invalid' };
  const play = (service, extra = { a: 1, b: 2 }) => {
    models[0] = service;
    return preview({ voice_id: 'alloy', extra });
  };
  const first = await play(model);
  assert.equal(await play({ name: '改名', ...model }, { b: 2, a: 1 }), first);
  for (const edit of [{ id: 'two' }, { model: 'tts-1-hd' }, { base_url: 'https://two.invalid' }])
    assert.notEqual(await play({ ...model, ...edit }), first);
  assert.equal(calls.length, 4);
  assert.equal(row.takes.length, 4);
});

test('the cache uses actual voice options and clone data, independent of the voice name and id', async () => {
  const calls = mockPreview();
  const preview = directPreview({ text: '同一句' });
  const play = overrides => preview({ id: 'one', sample_id: 'clip', sample_text: '原文', ...overrides });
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
  const preview = directPreview(row, models, {
    dashscope: { volume: true, volume_max: 6, volume_scale: 50 },
    minimax: { volume: true, volume_scale: 100 },
    azure: { volume: true },
  });
  const calls = [];
  bridge.apiPost = async (_, body) => {
    calls.push(body.voice_options.volume);
    return { audio_base64: 'YQ==' };
  };
  const voice = (volume, id = 'dashscope') => ({ active_custom_tts_id: id, volume });
  const play = (db, id) => preview(voice(db, id));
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

test('a hosted replay is local even after a remote change, and a stale click cannot synthesize', async () => {
  const host = { id: 'shared', protocol: 'openai', model: 'tts-1', revision: 'old' };
  const line = { text: '这句只合成一次' };
  const voice = { tts_provider_id: host.id, voice_id: 'alloy', speed: 1, format: 'mp3', sample_rate: 0,
    extra: { first: 'a', second: 2 } };
  const hostModels = new Map();
  loadState({ providers: [host], models: [], voices: [], hostModels,
    audioProfiles: { openai: { formats: ['mp3'], rates: [0], speed: true } } });
  const requests = [];
  bridge.apiGet = async () => {
    requests.push('config');
    return { tts_providers: [{ ...host, revision: 'new' }] };
  };
  bridge.apiPost = async (route, body) => {
    requests.push([route, body.voice_options.host_revision]);
    return { audio_base64: 'YQ==' };
  };
  const play = (draft, options) => requestPreview(draft, line, { valid, ...options });
  const replay = draft => play(draft, { replayOnly: true });
  assert.equal(canReplay(voice, line), false);
  await assert.rejects(replay(voice), /回放已失效/);
  assert.deepEqual(requests, []);
  const take = await play(voice);
  const same = { ...voice, speed: '1', extra: { second: 2, first: 'a' } };
  assert.equal(canReplay(same, line), true);
  assert.equal(await replay(same), take);
  for (const changed of [{ voice_id: 'nova' }, { speed: 1.2 }, { extra: {} }]) {
    assert.equal(canReplay({ ...voice, ...changed }, line), false);
    await assert.rejects(replay({ ...voice, ...changed }), /回放已失效/);
  }
  hostModels.set(host.id, 'tts-1-hd');
  await assert.rejects(replay(voice), /回放已失效/);
  hostModels.clear();
  line.text = '不同的台词';
  await assert.rejects(replay(voice), /回放已失效/);
  line.text = '这句只合成一次';
  assert.equal(await replay(voice), take);
  assert.deepEqual(requests, ['config', ['tts/preview', 'new']]);
});

test('a failed retake after host rotation preserves the earlier recording in a full cache', async () => {
  const host = { id: 'shared', protocol: 'openai', model: 'tts-1', revision: 'first' };
  const voice = { tts_provider_id: host.id, voice_id: 'alloy' };
  const line = { text: '原文' };
  loadState({ providers: [host], models: [], voices: [], hostModels: new Map(),
    audioProfiles: { openai: { formats: ['mp3'], rates: [0] } } });
  let revision = host.revision;
  bridge.apiGet = async () => ({ tts_providers: [{ ...host, revision }] });
  bridge.apiPost = async (_, body) => {
    if (body.voice_options.host_revision === 'new') throw Error('offline');
    return { audio_base64: 'YQ==' };
  };
  const play = (draft, options) => requestPreview(draft, line, { valid, ...options });
  const first = await play(voice);
  for (let i = 0; i < 9; i++) await play({ ...voice, voice_id: 'voice-' + i });
  revision = 'new';
  await assert.rejects(play(voice, { force: true }), /offline/);
  assert.equal(await play(voice, { replayOnly: true }), first);
  assert.equal(line.takes.length, 10);
});

test('an unversioned hosted take permits explicit playback but rechecks for a new synthesis', async () => {
  const host = { id: 'shared', protocol: 'openai', model: 'tts-1' };
  const voice = { tts_provider_id: host.id, voice_id: 'alloy' };
  const line = { text: '原文' };
  loadState({ providers: [host], models: [], voices: [], hostModels: new Map(),
    audioProfiles: { openai: { formats: ['mp3'], rates: [0] } } });
  const calls = mockPreview();
  let checks = 0;
  bridge.apiGet = async () => {
    checks++;
    return { tts_providers: [host] };
  };
  const play = options => requestPreview(voice, line, { valid, ...options });
  const first = await play();
  assert.equal(canReplay(voice, line), true);
  assert.equal(await play({ replayOnly: true }), first);
  assert.equal(checks, 1);
  assert.notEqual(await play({ force: true }), first);
  assert.equal(checks, 2);
  assert.deepEqual(calls, ['原文', '原文']);
});

test('temporary hosted IDs require their original directory and revision, including confirmed retakes', async t => {
  const { directories } = await import('../views/settings/voice-directory.js');
  const { rememberOnlineOrigin } = await import('../views/settings/tones.js');
  const host = { id: 'private', protocol: 'fish_audio', model: 's1', revision: 'A' };
  const origin = { hostRevision: 'A' };
  const source = 'p:' + host.id;
  directories.set(source, { origin, items: [] });
  t.after(() => directories.delete(source));
  loadState({ providers: [host], models: [], hostModels: new Map(), voices: [],
    audioProfiles: { fish_audio: { formats: ['mp3'], rates: [0] } } });
  const voice = rememberOnlineOrigin({ tts_provider_id: host.id, voice_id: 'private-A' }, origin);
  const row = { text: '试听' };
  const calls = mockPreview();
  const play = options => requestPreview(voice, row, { valid, ...options });
  let live = host;
  bridge.apiGet = async () => ({ tts_providers: live ? [live] : [] });
  const take = await play();
  for (live of [{ ...host, revision: 'B' }, { ...host, revision: '' }, { ...host, protocol: 'elevenlabs' }, null]) {
    await assert.rejects(play({ force: true }), /临时在线音色已失效/);
    assert.equal(await play({ replayOnly: true }), take);
  }
  live = host;
  directories.set(source, { origin: { hostRevision: 'A' }, items: [] });
  await assert.rejects(play({ force: true }), /临时在线音色已失效/);
  assert.deepEqual(calls, ['试听']);
  assert.equal(row.takes.length, 1);
});

test('cloud IDs survive hosted key rotation while cached takes still use the live revision', async () => {
  const service = { id: 'host', protocol: 'elevenlabs', model: 'model', revision: 'first' };
  loadState({ providers: [service], models: [], hostModels: new Map(), voices: [],
    audioProfiles: { elevenlabs: { formats: ['mp3'], rates: [0], cloning: 'cloud' } } });
  const row = { text: '试听' };
  const calls = [];
  bridge.apiPost = async (_, body) => {
    calls.push([body.voice_options.voice_id, body.voice_options.host_revision]);
    return { audio_base64: 'YQ==' };
  };
  for (const revision of ['first', 'first', 'rotated']) {
    bridge.apiGet = async () => ({ tts_providers: [{ ...service, revision }] });
    await requestPreview({ tts_provider_id: 'host', voice_id: 'cloud' }, row, { valid });
  }
  assert.deepEqual(calls, [['cloud', 'first'], ['cloud', 'rotated']]);
  assert.equal(row.takes.length, 2);
});

test('Realtime hosted previews use the live speed range and restore an untouched preference after a model change', async () => {
  const realtime = 'gpt-realtime-2.1-mini';
  const provider = { id: 'host', protocol: 'openai', model: 'tts-1' };
  const saved = { id: 'one', tts_provider_id: 'host', speed: 1.8 };
  loadState({ providers: [provider], models: [], hostModels: new Map(), voices: [saved],
    audioProfiles: { openai: { formats: ['mp3'], rates: [0], speed: true } },
    audioOverrides: [{ protocol: 'openai', pattern: /^gpt-realtime/, values: { formats: ['wav'], speed_max: 1.5 } }],
  });
  let live = realtime;
  bridge.apiGet = async () => ({ tts_providers: [{ ...provider, model: live }] });
  const speeds = [];
  bridge.apiPost = async (_, body) => {
    speeds.push(body.voice_options.speed);
    return { audio_base64: 'YQ==' };
  };
  const play = speed => requestPreview({ ...saved, speed }, { text: '试听' }, { valid });
  assert.match((await play(1.8)).summary, /1\.5×/);
  provider.model = realtime;
  live = 'tts-1';
  assert.match((await play(1.5)).summary, /1\.8×/);
  await play(1.2);
  assert.deepEqual(speeds, [1.5, 1.8, 1.2]);
  assert.equal(saved.speed, 1.8);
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
  const play = volume => requestPreview({ ...draft, volume }, row, { valid });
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

test('cancellation blocks synthesis after host lookup and ignores a late audio result', async () => {
  const host = { id: 'host', protocol: 'openai', model: 'tts-1', revision: 'live' };
  const draft = { tts_provider_id: host.id, voice_id: 'someone' };
  const line = { text: '试听' };
  loadState({ providers: [host], models: [], hostModels: new Map(), voices: [], audioOverrides: [],
    audioProfiles: { openai: { formats: ['mp3'], rates: [0] } },
  });
  let valid = true;
  const play = () => requestPreview(draft, line, { valid: () => valid });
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
  assert.deepEqual(calls, ['试听']);
  assert.deepEqual(line.takes, []);
});
