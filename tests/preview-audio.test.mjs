// Run with node --test tests/preview-audio.test.mjs (Node 22.7+).
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadState } from '../views/settings/store.js';

globalThis.window ??= {};
const bridge = window.AstrBotPluginView ??= {};
const { previewAudio, invalidateServicePreviews } = await import('../views/settings/preview-audio.js');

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
  const play = (row, text) => previewAudio(row, '中文', { text });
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
  const play = (id, speed, name) => previewAudio(row, '中文', {
    text: '台词', voice_draft: { voice_id: id, name }, expression_test: { speed }, play: true,
  });
  const a = await play('A', 1, '原名');
  assert.notEqual(await play('B', 1), a);
  assert.equal(await play('A', 1, '改名'), a);
  assert.notEqual(await play('A', 1.1), a);
  assert.equal(calls.length, 3);
});

test('an empty response or a failed request can be retried', async () => {
  const row = {};
  const play = () => previewAudio(row, '中文', { text: '重试' });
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
  const play = (owner, id, key = '', edits) => previewAudio(owner, '中文', {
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
      await previewAudio(row, '中文', { text: '真的', expression_test: { emotion: index } });
  assert.equal(calls.length, 3);
});
