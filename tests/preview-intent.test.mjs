import assert from 'node:assert/strict';
import test from 'node:test';
import { loadState } from '../views/settings/store.js';

globalThis.window ??= {};
const bridge = window.AstrBotPluginView ??= {};
const { previewAudio, invalidateServicePreviews } = await import('../views/settings/preview-audio.js');

test('a replay cannot silently bill a service after key rotation, even for a delayed result', async () => {
  const row = {};
  loadState({ test: { single: row } });
  let calls = 0, resolve;
  bridge.apiPost = () => {
    calls++;
    return new Promise(done => { resolve = done; });
  };
  const play = options => previewAudio(row, '中文', { text: '原文', custom_tts_model: { id: 'a' } }, options);
  const pending = play();
  invalidateServicePreviews('a');
  resolve({ audio_base64: 'YQ==' });
  await assert.rejects(pending, /服务已更改/);
  await assert.rejects(play({ replayOnly: true }), /请确认/);
  assert.equal(calls, 1);
});

test('a failed manual retake keeps the last playable line for both editors', async () => {
  const single = {}, script = {};
  loadState({ test: { single, script: { rows: [script] } } });
  const play = (row, options) => previewAudio(row, '中文', { text: '原文', custom_tts_model: { id: 'a' } }, options);
  bridge.apiPost = async () => ({ audio_base64: 'YQ==' });
  const first = await play(script);
  assert.equal(await play(single), first);
  bridge.apiPost = async () => { throw Error('offline'); };
  await assert.rejects(play(single, { force: true }), /offline/);
  assert.equal(await play(single, { replayOnly: true }), first);
  bridge.apiPost = async () => ({ audio_base64: 'Yg==' });
  const next = await play(single, { force: true });
  assert.notEqual(next, first);
  assert.equal(await play(script, { replayOnly: true }), next);
});
