import assert from 'node:assert/strict';
import test from 'node:test';
import relay from '../docs/tts-worker.mjs';

const base = 'https://relay.invalid';
const cdn = 'https://platform.r2.fish.audio/task/clip.mp3';
const signed = 'https://' + 'a'.repeat(32) +
  '.r2.cloudflarestorage.com/fish-platform-data/task/a%2Fb.mp3?sig=%2B+%2F%3D&v=2&v=1';
const trusted = { FISH_R2_HOST: new URL(signed).hostname };
const eleven = 'https://storage.googleapis.com/eleven-public-prod/v/clip.mp3';
const realtime = '/openai/v1/realtime?model=gpt-realtime-2.1-mini';
const handshake = { authorization: 'Bearer test', upgrade: 'websocket' };

test('OpenAI Realtime forwards only the authenticated WebSocket upgrade', async t => {
  // Node's Response constructor cannot create a Workers 101 response.
  const upgraded = { status: 101, webSocket: {} };
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    const req = new Request(url, init);
    assert.equal(req.url, 'https://api.openai.com/v1/realtime?model=gpt-realtime-2.1-mini');
    assert.equal(req.method, 'GET');
    assert.equal(req.redirect, 'manual');
    assert.deepEqual(Object.fromEntries(req.headers), handshake);
    return upgraded;
  });
  const response = await relay.fetch(new Request(base + realtime, {
    headers: { ...handshake, upgrade: 'WebSocket', cookie: 'private', origin: base,
      'sec-websocket-key': 'local', 'openai-beta': 'realtime=v1', 'content-type': 'text/plain' },
  }));
  assert.equal(response, upgraded);
  assert.equal(fetch.mock.callCount(), 1);
});

test('OpenAI Realtime rejects other routes, models, queries and protocols before forwarding', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response());
  const call = (url, headers = handshake, method = 'GET') => relay.fetch(new Request(url, { headers, method }));
  const url = base + realtime;
  for (const invalid of [
    url.replace('https:', 'http:'), url.replace('/openai/', '/gemini/'), url.replace('realtime?', 'realtime/calls?'),
    url.split('?')[0], url.replace('2.1-mini', '2.1'), url + '&model=other', url + '&call_id=test',
  ]) assert.equal((await call(invalid)).status, 404);
  assert.equal((await call(url, handshake, 'POST')).status, 404);
  assert.equal((await call(base + '/openai/v1/audio/speech', handshake, 'POST')).status, 404);
  assert.equal((await call(url, { authorization: handshake.authorization })).status, 404);
  assert.equal((await call(url, { ...handshake, upgrade: 'h2c' })).status, 404);
  assert.equal((await call(url, { ...handshake, 'sec-websocket-protocol': 'custom' })).status, 404);
  assert.equal((await call(url, { upgrade: 'websocket' })).status, 401);
  assert.equal(fetch.mock.callCount(), 0);
});

test('OpenAI Realtime never follows redirects or returns a plain HTTP success', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.redirect('https://other.invalid/'));
  const call = () => relay.fetch(new Request(base + realtime, { headers: handshake }));
  assert.equal((await call()).status, 502);
  fetch.mock.mockImplementation(async () => new Response('no socket'));
  assert.equal((await call()).status, 502);
  fetch.mock.mockImplementation(async () => new Response('upstream error', { status: 403 }));
  assert.equal((await call()).status, 403);
  assert.equal(fetch.mock.callCount(), 3);
});

for (const [route, source] of [
  ['/fishaudio/model?title=voice', cdn], ['/fishaudio/model/voice', signed],
  ['/fishaudio/model?title=public', cdn.replace('platform.', 'public-platform.')],
  ['/fishaudio/model?title=cdn', 'https://cdn.fish.audio/task/clip.mp3'],
  ['/fishaudio/model?title=dated', signed.replace('/task/', '/tasks/2026-11-01/')],
  ['/elevenlabs/v1/shared-voices?page=0', eleven], ['/elevenlabs/v2/voices?search=voice', eleven],
]) {
  test('Worker routes catalog samples through the same service ' + route, async t => {
    const fish = route.startsWith('/fishaudio/');
    const key = fish ? 'authorization' : 'xi-api-key';
    const item = fish ? { samples: [{ audio: source }] } : { preview_url: source };
    const catalog = fish ? (route.includes('/model/') ? item : { items: [item, null, { samples: {} }] }) : { voices: [item] };
    const requests = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      const req = new Request(url, init);
      requests.push(req);
      if (requests.length === 1) return Response.json(catalog);
      return new Response('audio', { headers: { 'Content-Type': 'audio/mpeg', 'Set-Cookie': 'ignored' } });
    });
    const call = url => relay.fetch(new Request(url, { headers: { [key]: 'test', cookie: 'private' } }),
      source.includes('.cloudflarestorage.com') ? trusted : {});
    const data = await (await call(base + route)).json();
    const preview = fish ? (data.items?.[0] ?? data).samples[0].audio : data.voices[0].preview_url;
    assert.equal(new URL(preview).origin, base);
    assert.equal(requests[0].url, (fish ? 'https://api.fish.audio' : 'https://api.elevenlabs.io')
      + route.slice(route.indexOf('/', 1)));
    assert.equal(requests[0].headers.get(key), 'test');
    const result = await call(preview);
    assert.equal(await result.text(), 'audio');
    assert.equal(requests.length, 2);
    assert.equal(requests[1].url, source);
    assert.equal(requests[1].redirect, 'manual');
    assert.equal(requests[1].headers.has(key), false);
    assert.equal(requests[1].headers.has('cookie'), false);
    assert.equal(result.headers.has('set-cookie'), false);
  });
}

test('Shared R2 samples require an explicit matching host at search and download', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ samples: [{ audio: signed }] }));
  const headers = { authorization: 'Bearer test' };
  for (const env of [{}, { FISH_R2_HOST: trusted.FISH_R2_HOST.replace(/^a/, 'b') }]) {
    const result = await relay.fetch(new Request(base + '/fishaudio/model/id', { headers }), env);
    assert.equal((await result.json()).samples[0].audio, signed);
    const download = new Request(base + '/fishaudio/__tts_sample?url=' + encodeURIComponent(signed));
    assert.equal((await relay.fetch(download, env)).status, 400);
  }
  assert.equal(fetch.mock.callCount(), 2);
});

test('Sample routes reject untrusted hosts, cross-service links and redirects', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.redirect('https://other.invalid/'));
  const sample = raw => relay.fetch(new Request(base + '/fishaudio/__tts_sample?url=' + encodeURIComponent(raw)), trusted);
  for (const invalid of [
    eleven, 'http://platform.r2.fish.audio/clip.mp3', 'https://platform.r2.fish.audio.other.invalid/',
    'https://public-platform.r2.fish.audio.other.invalid/', 'https://other.r2.fish.audio/',
    'https://user@platform.r2.fish.audio/', 'https://127.0.0.1/', 'https://api.fish.audio/model',
    signed.replace('fish-platform-data', 'other'), 'https://platform.r2.fish.audio:8080/',
    signed.replace('/task/', '/tasks-other/'), signed.replace('/task/', '/tasks/../../other/'),
  ]) assert.equal((await sample(invalid)).status, 400);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal((await sample(cdn)).status, 502);
  assert.equal(fetch.mock.callCount(), 1);
});

test('API authentication and synthesis stay separate from sample downloads', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), 'https://api.fish.audio/v1/tts');
    assert.equal(init.headers.get('authorization'), 'Bearer test');
    assert.equal(init.headers.get('model'), 's1');
    return new Response(init.body);
  });
  assert.equal((await relay.fetch(new Request(base + '/fishaudio/model'))).status, 401);
  const response = await relay.fetch(new Request(base + '/fishaudio/v1/tts', {
    method: 'POST', headers: { authorization: 'Bearer test', model: 's1' }, body: 'payload',
  }));
  assert.equal(await response.text(), 'payload');
  assert.equal(fetch.mock.callCount(), 1);
});
