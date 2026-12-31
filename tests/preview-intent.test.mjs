import assert from 'node:assert/strict';
import test from 'node:test';
import { loadState } from '../views/settings/store.js';

globalThis.window ??= {};
const bridge = window.AstrBotPluginView ??= {};
const { previewAudio, clearPreviewHistory, invalidateServicePreviews } = await import('../views/settings/preview-audio.js');

test('a replay cannot silently bill a service after key rotation, even for a delayed result', async () => {
  const row = {};
  loadState({ test: row });
  let calls = 0, resolve;
  bridge.apiPost = () => {
    calls++;
    return new Promise(done => { resolve = done; });
  };
  const play = options => previewAudio(row, { text: '原文', custom_tts_model: { id: 'a' } }, options);
  const pending = play();
  invalidateServicePreviews('a');
  resolve({ audio_base64: 'YQ==' });
  await assert.rejects(pending, /服务已更改/);
  await assert.rejects(play({ replayOnly: true }), /请确认/);
  assert.equal(calls, 1);
});

test('a failed manual retake keeps the last playable line for both editors', async () => {
  const draft = {};
  loadState({ test: draft });
  const play = options => previewAudio(draft, { text: '原文', custom_tts_model: { id: 'a' } }, options);
  bridge.apiPost = async () => ({ audio_base64: 'YQ==' });
  const first = await play();
  assert.equal(await play(), first);
  bridge.apiPost = async () => { throw Error('offline'); };
  await assert.rejects(play({ force: true }), /offline/);
  assert.equal(await play({ replayOnly: true }), first);
  bridge.apiPost = async () => ({ audio_base64: 'Yg==' });
  const next = await play({ force: true });
  assert.notEqual(next, first);
  assert.equal(await play({ replayOnly: true }), next);
  assert.deepEqual(draft.takes, [next]);
});

test('the 10 most recent distinct syntheses are the entire playback cache', async () => {
  const row = {};
  let calls = 0;
  bridge.apiPost = async () => ({ audio_base64: 'YQ==', seq: ++calls });
  const play = (text, options) => previewAudio(row, { text }, options);
  const replay = text => play(text, { replayOnly: true });
  for (let i = 0; i < 10; i++) await play(String(i));
  assert.equal((await replay('0')).seq, 1);
  assert.equal((await play('1', { force: true })).seq, 11);
  assert.equal((await replay('1')).seq, 11);
  assert.equal(row.takes.length, 10);
  await play('10');
  assert.deepEqual(row.takes.map(take => take.seq), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  await assert.rejects(replay('0'), /回放已失效/);
  clearPreviewHistory(row);
  assert.deepEqual(row.takes, []);
  await assert.rejects(replay('1'), /回放已失效/);
  assert.equal(calls, 12);
});

test('history shares one decoded clip per request and releases it at the byte limit, on replacement and on clear', async t => {
  const row = {};
  const revoked = [];
  t.mock.method(URL, 'revokeObjectURL', url => revoked.push(url));
  let seq = 0;
  const makeTake = () => ({ clip: { blob: { size: 12 * 1024 * 1024 } }, url: 'blob:' + ++seq });
  bridge.apiPost = async () => ({ audio_base64: 'YQ==' });
  const play = (text, options) => previewAudio(row, { text }, { makeTake, ...options });
  const [first, same] = await Promise.all([play('一'), play('一')]);
  assert.equal(first, same);
  await play('二');
  assert.deepEqual(revoked, []);
  await play('三');
  assert.deepEqual(revoked, ['blob:1']);
  await play('二', { force: true });
  assert.deepEqual(revoked, ['blob:1', 'blob:2']);
  assert.deepEqual(row.takes.map(take => take.url), ['blob:4', 'blob:3']);
  clearPreviewHistory(row);
  assert.deepEqual(revoked, ['blob:1', 'blob:2', 'blob:4', 'blob:3']);
});

test('clearing a pending recording cannot repopulate history or remove a fresh request', async () => {
  const row = {};
  const resolvers = [];
  bridge.apiPost = () => new Promise(resolve => resolvers.push(resolve));
  const play = () => previewAudio(row, { text: '清空前' });
  const pending = play();
  clearPreviewHistory(row);
  const fresh = play();
  resolvers[0]({ audio_base64: 'YQ==' });
  await assert.rejects(pending);
  assert.deepEqual(row.takes, []);
  const shared = play();
  assert.equal(resolvers.length, 2);
  resolvers[1]({ audio_base64: 'Yg==' });
  assert.equal(await fresh, await shared);
  assert.deepEqual(row.takes, [await fresh]);
});
