// Run with node --test tests/preview-audio.test.mjs (Node 22.7+).
import assert from 'node:assert/strict';
import test from 'node:test';

const bridge = {};
globalThis.window = { AstrBotPluginView: bridge };
const { previewAudio } = await import('../views/settings/preview-audio.js');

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
