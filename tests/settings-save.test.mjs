import assert from 'node:assert/strict';
import test from 'node:test';
import { loadState, state, syncState } from '../views/settings/store.js';

globalThis.window ??= {};
const bridge = window.AstrBotPluginView ??= {};
globalThis.matchMedia = () => ({ matches: false });
globalThis.document = { querySelector: () => ({ dataset: {}, addEventListener() {}, scrollIntoView() {} }) };
const { dirty, flushChanges, retryChanges, snapshot } = await import('../views/settings/sync.js');

function setup() {
  loadState({ enabled: false, plans: [], models: [], voices: [], test: {}, hostModels: new Map() });
  const revision = { body: 'plans', access: 'off' };
  Object.assign(syncState, { revision, baseline: snapshot(), failed: false, conflict: false });
  const server = { config: { enable: false }, revision };
  const sent = [];
  bridge.apiPost = async (path, body) => {
    assert.equal(path, 'config/save');
    assert.deepEqual(body.revision, server.revision);
    sent.push(body.enable);
    server.last_save_id = body.save_id;
    server.config.enable = body.enable;
    server.revision = { ...revision, access: body.enable ? 'on' : 'off' };
    throw Error('reply lost');
  };
  bridge.apiGet = async () => server;
  return { server, sent };
}

test('a lost reply can be confirmed without sending a second save', async () => {
  const { sent } = setup();
  state.enabled = true;
  await flushChanges();
  assert.deepEqual(sent, [true]);
  assert.equal(dirty(), false);
  assert.equal(syncState.revision.access, 'on');
});

test('reverting offline must still undo a save that reached the server', async () => {
  const { server, sent } = setup();
  bridge.apiGet = async () => { throw Error('offline'); };
  state.enabled = true;
  await flushChanges();
  state.enabled = false;
  assert.ok(dirty());
  bridge.apiGet = async () => server;
  await retryChanges();
  assert.deepEqual(sent, [true, false]);
  assert.equal(server.config.enable, false);
  assert.equal(dirty(), false);
});

test('a different administrator’s change is never acknowledged as our own', async () => {
  const { server, sent } = setup();
  bridge.apiGet = async () => ({ ...server, last_save_id: 'another-editor' });
  state.enabled = true;
  await flushChanges();
  await retryChanges();
  assert.ok(syncState.conflict);
  assert.ok(dirty());
  assert.deepEqual(sent, [true]);
});

test('an unchanged GET cannot retire an unconfirmed write until the server cancels it', async () => {
  const { server } = setup();
  let original, cancelled, offline = true;
  bridge.apiPost = async (_, body) => {
    if (!body.cancel_save_id) {
      original = body;
      throw Error('bridge timed out before the request arrived');
    }
    if (offline) throw Error('lost cancellation');
    cancelled = body.cancel_save_id;
    return { saved: false, cancelled };
  };
  state.enabled = true;
  await flushChanges();
  state.enabled = false;
  await retryChanges();
  assert.ok(dirty());
  assert.ok(syncState.failed);
  offline = false;
  await retryChanges();
  assert.equal(cancelled, original.save_id);
  assert.equal(dirty(), false);
  assert.equal(server.config.enable, false);
});

test('a commit between GET and cancellation is acknowledged and then undone', async () => {
  const { server } = setup();
  let original;
  const requests = [];
  bridge.apiPost = async (_, body) => {
    requests.push(body);
    if (body.enable) {
      original = body;
      throw Error('timeout');
    }
    if (body.cancel_save_id) {
      assert.equal(body.cancel_save_id, original.save_id);
      state.enabled = false;
      server.config.enable = true;
      server.revision = { ...server.revision, access: 'on' };
    } else {
      assert.equal(body.disable_only, true);
      assert.equal(body.revision.access, 'on');
      server.config.enable = false;
      server.revision = { ...server.revision, access: 'off' };
    }
    return { saved: true, revision: server.revision, access: { ...server.config } };
  };
  state.enabled = true;
  await flushChanges();
  assert.equal(requests.length, 3);
  assert.equal(dirty(), false);
  assert.equal(server.config.enable, false);
});

test('disable independently, then save newer edits without a flush loop', async () => {
  setup();
  state.enabled = true;
  state.voices = [{ id: 'v', tts_provider_id: 'host', format: 'mp3', sample_rate: 22050 }];
  syncState.baseline = snapshot();
  syncState.revision.access = 'on';
  const calls = [];
  bridge.apiPost = async (_, body) => {
    calls.push(body);
    if (calls.length > 2) throw Error('unexpected flush');
    return {
      saved: true, revision: { body: 'plans', access: 'off' }, access: { enable: false },
      hosted_audio: [{ id: 'v', tts_provider_id: 'host', format: 'wav', sample_rate: 0 }],
    };
  };
  state.enabled = false;
  state.voices[0].name = 'updated';
  await flushChanges();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].disable_only, true);
  assert.equal(calls[0].voice_presets, undefined);
  assert.equal(calls[1].voice_presets[0].name, 'updated');
  assert.equal(calls[1].revision.access, 'off');
  assert.equal(state.voices[0].sample_rate, 0);
  assert.equal(dirty(), false);
});

test('a hosted format receipt does not overwrite a more recent edit', async () => {
  setup();
  state.voices = [{ id: 'v', tts_provider_id: 'host', format: 'mp3', sample_rate: 22050 }];
  const rates = [];
  bridge.apiPost = async (_, body) => {
    rates.push(body.voice_presets[0].sample_rate);
    if (rates.length > 2) throw Error('unexpected flush');
    if (rates.length === 1) state.voices[0].sample_rate = 24000;
    return {
      saved: true, revision: syncState.revision, access: { enable: false },
      hosted_audio: [{ id: 'v', tts_provider_id: 'host', format: 'wav', sample_rate: rates.length === 1 ? 0 : 24000 }],
    };
  };
  await flushChanges();
  assert.deepEqual(rates, [22050, 24000]);
  assert.equal(state.voices[0].sample_rate, 24000);
  assert.equal(dirty(), false);
});
