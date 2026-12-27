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
