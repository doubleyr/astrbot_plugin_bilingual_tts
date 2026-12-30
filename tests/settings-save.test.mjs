import assert from 'node:assert/strict';
import test from 'node:test';
import { loadState, state, syncState } from '../views/settings/store.js';
import { fresh, makePlan } from '../views/settings/models.js';

globalThis.window ??= {};
const bridge = window.AstrBotPluginView ??= {};
globalThis.matchMedia = () => ({ matches: false });
const planCheck = {};
globalThis.document = {
  querySelector: selector => selector === '#planCheck' ? planCheck :
    { dataset: {}, addEventListener() {}, scrollIntoView() {} },
};
const { dirty, flushChanges, retryChanges, setBaseline } = await import('../views/settings/sync.js');
const { directories, resetDirectory, updateProviders } = await import('../views/settings/voice-directory.js');

function setup() {
  loadState({ enabled: false, cfg: { tts_concurrency: 4 }, rules: [], plans: [], models: [], voices: [], test: {}, hostModels: new Map() });
  const revision = { body: 'plans', access: 'off' };
  Object.assign(syncState, { revision, failed: false, conflict: false });
  setBaseline();
  const server = { config: { config_version: 4, enable: false }, revision };
  const sent = [];
  bridge.apiPost = async (path, body) => {
    assert.equal(path, 'config/save');
    if (body.cancel_save_id) return { conflict: true };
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

test('a draft keeps its id across saves and its switch waits for the matching receipt', async () => {
  const { server } = setup();
  server.config.enable = state.enabled = true;
  state.rules = [{ id: 'default' }];
  state.voices = [{ id: 'v', speed: 1.2 }];
  setBaseline();
  const p = makePlan({
    name: '草稿', plan_id: 'new-plan', status: 'draft', personas: [], sessions: [], users: [], all_sessions: true,
    rule_id: 'default', preset_id: 'v', settings: fresh(),
  }, 1);
  state.plans.push(p);
  const calls = [];
  let acknowledge;
  bridge.apiPost = async (_, body) => {
    calls.push(body);
    if (calls.length === 2) await new Promise(resolve => { acknowledge = resolve; });
    return { saved: true, revision: syncState.revision, access: server.config };
  };
  await flushChanges();
  assert.match(planCheck.textContent, /草稿不参与匹配/);
  p.status = 'enabled';
  const launched = flushChanges();
  assert.match(planCheck.textContent, /尚未确认/);
  p.status = 'disabled';
  await flushChanges();
  assert.match(planCheck.textContent, /尚未确认/);
  acknowledge();
  await launched;
  assert.match(planCheck.textContent, /所有方案已停用/);
  assert.equal(dirty(), false);
  assert.deepEqual(calls.map(b => b.voice_plans[0].status), ['draft', 'enabled', 'disabled']);
  for (const body of calls) {
    assert.equal(body.config_version, 4);
    assert.deepEqual(Object.keys(body).sort(), [
      'config_version', 'custom_tts_models', 'enable', 'provider_models', 'revision', 'save_id',
      'tts_concurrency', 'voice_plans', 'voice_presets', 'voice_rules',
    ]);
    assert.equal(body.voice_plans[0].plan_id, p.planId);
    assert.equal(body.voice_presets[0].speed, 1.2);
  }
});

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

test('an access-only conflict cancels a pending body save before pausing', async () => {
  const { server } = setup();
  let original, cancelled;
  bridge.apiPost = async (_, body) => {
    if (body.cancel_save_id) {
      cancelled = body.cancel_save_id;
      return { conflict: true };
    }
    original = body;
    server.revision = { ...server.revision, access: 'on' };
    server.config.enable = true;
    throw Error('request still in transit');
  };
  state.voices.push({ id: 'change' });
  await flushChanges();
  assert.ok(original.save_id);
  assert.equal(cancelled, original.save_id);
  assert.ok(syncState.conflict);
  assert.ok(dirty());
  assert.equal(syncState.confirmedEnable, null);
});

test('a queued disable survives a rejected edit and its confirmation survives later failures', async () => {
  const { server } = setup();
  server.config.enable = state.enabled = true;
  setBaseline();
  syncState.revision.access = 'on';
  const requests = [];
  bridge.apiPost = async (_, body) => {
    if (body.cancel_save_id) return { saved: false, cancelled: body.cancel_save_id };
    requests.push(body.disable_only ? 'off' : 'edit');
    if (!body.disable_only) {
      state.enabled = false;
      await flushChanges();
      throw Error('invalid settings');
    }
    server.config.enable = false;
    server.revision = { body: 'plans', access: 'off' };
    return { saved: true, revision: server.revision, access: server.config };
  };
  state.voices.push({ id: 'invalid' });
  await flushChanges();
  assert.deepEqual(requests.slice(0, 2), ['edit', 'off']);
  assert.equal(syncState.confirmedEnable, false);
  assert.equal(server.config.enable, false);
  assert.equal(syncState.failed, true);
  assert.equal(dirty(), true);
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
  setBaseline();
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

test('failed or superseded key saves never refresh a directory with the wrong credentials', async t => {
  const { server } = setup();
  t.after(() => directories.clear());
  const model = { id: 'm', protocol: 'minimax', api_key: '', has_api_key: true };
  state.models = [model];
  setBaseline();
  const calls = [];
  let attempt = 0;
  bridge.apiPost = async (path, body) => {
    if (body.cancel_save_id) return { cancelled: body.cancel_save_id };
    if (path === 'library') {
      calls.push(structuredClone(body));
      return { items: [{ voice: 'new' }] };
    }
    calls.push(body.custom_tts_models[0].api_key);
    if (++attempt === 1) throw Error('save failed');
    if (attempt === 2) {
      model.api_key = 'latest';
      resetDirectory('m:m', model.protocol, true);
    }
    return { saved: true, revision: server.revision, access: server.config };
  };
  directories.set('m:m', { query: { scope: 'cloning', query: 'private' }, items: [{ voice: 'old' }] });
  model.api_key = 'first';
  resetDirectory('m:m', model.protocol, true);
  await flushChanges();
  assert.ok(syncState.failed);
  assert.deepEqual(calls, ['first']);
  assert.deepEqual(directories.get('m:m').items, []);
  await retryChanges();
  assert.deepEqual(calls, ['first', 'first', 'latest',
    { action: 'discover', source: 'm:m', scope: 'system', config_revision: server.revision.body }]);
  // The background lookup must never hold up configuration saves.
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(directories.get('m:m').items, [{ voice: 'new' }]);
  assert.equal(dirty(), false);
});

test('a public Fish search by exact ID is not repeated after changing the key', t => {
  t.after(() => directories.clear());
  directories.set('m:fish', { query: { scope: 'public', query: 'a'.repeat(32) } });
  resetDirectory('m:fish', 'fish_audio', true);
  assert.deepEqual(directories.get('m:fish'), { query: { action: 'discover', source: 'm:fish' }, items: [] });
});

test('a changed hosted connection cannot inherit search text or overwrite a newer search', async t => {
  setup();
  t.after(() => directories.clear());
  const host = { id: 'shared', protocol: 'elevenlabs', revision: 'old' };
  state.providers = [host];
  const original = { query: { scope: 'shared', query: 'private words' }, items: [{ voice: 'old' }] };
  directories.set('p:shared', original);
  directories.set('m:shared', original);
  const calls = [];
  let complete;
  bridge.apiPost = (path, body) => {
    calls.push([path, body]);
    return new Promise(resolve => { complete = resolve; });
  };
  updateProviders([{ ...host, revision: 'new' }]);
  assert.deepEqual(calls, [['library', { action: 'discover', source: 'p:shared', host_revision: 'new' }]]);
  assert.deepEqual(directories.get('p:shared').items, []);
  assert.equal(directories.get('m:shared'), original);
  directories.set('p:shared', { items: [{ voice: 'manual' }] });
  complete({ items: [{ voice: 'late' }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(directories.get('p:shared').items, [{ voice: 'manual' }]);
  updateProviders([]);
  assert.equal(directories.has('p:shared'), false);
});
