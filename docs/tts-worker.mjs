const routes = [
  ['fishaudio', 'api.fish.audio', /^(GET \/model(\/[\w-]+)?|POST \/v1\/tts)$/, 'authorization', 'model'],
  ['openai', 'api.openai.com', /^(GET \/v1\/models|POST \/v1\/audio\/(speech|voices|voice_consents))$/, 'authorization'],
  ['elevenlabs', 'api.elevenlabs.io', /^(GET \/v1\/(models|shared-voices)|GET \/v2\/voices|POST \/v1\/(voices\/add(\/[\w-]+\/[\w-]+)?|text-to-speech\/[\w.-]+))$/, 'xi-api-key'],
  ['gemini', 'generativelanguage.googleapis.com', /^(GET \/v1beta\/(models|voices)|POST \/v1beta\/models\/[\w.-]+:generateContent)$/, 'x-goog-api-key'],
  ['minimax', 'api.minimax.io', /^POST \/v1\/(t2a_v2|get_voice|files\/upload|voice_clone)$/, 'authorization'],
  ['azure', 'tts.speech.microsoft.com', /^(GET \/cognitiveservices\/voices\/list|POST \/cognitiveservices\/v1)$/, 'ocp-apim-subscription-key', 'x-microsoft-outputformat']
];

// Restrict sample sources to known vendor hosts and storage paths.
// Never accept an arbitrary destination, including via an upstream redirect.
function sampleAllowed(service, raw, fishR2Host) {
  if (typeof raw !== 'string' || raw.length > 2048 || !URL.canParse(raw)) return false;
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return false;
  const { hostname, pathname } = url;
  if (service === 'fishaudio') {
    return hostname === 'platform.r2.fish.audio' || hostname === 'public-platform.r2.fish.audio' ||
      hostname === 'cdn.fish.audio' ||
      // Bucket names alone don't identify the owner of a shared R2 host.
      (hostname === fishR2Host && /^[a-f0-9]{32}(?:\.eu)?\.r2\.cloudflarestorage\.com$/.test(hostname) &&
       /^\/fish-platform-data\/tasks?\//.test(pathname));
  }
  return service === 'elevenlabs' && (hostname === 'cdn.elevenlabs.io' ||
    (hostname === 'storage.googleapis.com' && pathname.startsWith('/eleven-public-prod/')));
}

async function sampleResponse(service, raw, fishR2Host) {
  if (!sampleAllowed(service, raw, fishR2Host)) return new Response('Invalid sample', { status: 400 });
  const response = await fetch(raw, { redirect: 'manual' });
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || 'application/octet-stream';
  if (!response.ok || !(type.startsWith('audio/') || ['application/octet-stream', 'binary/octet-stream'].includes(type))) {
    return new Response('Sample unavailable', { status: 502 });
  }
  return new Response(response.body, { headers: {
    'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store'
  } });
}

// The API and its audio storage do not share a hostname. Preserve signed URLs verbatim.
async function relayCatalog(response, service, prefix, fishR2Host) {
  if (response.status !== 200 || !response.body) return response;
  const limit = 4 * 1024 * 1024;
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) return new Response('Catalog too large', { status: 502 });
    chunks.push(chunk);
  }
  const data = await new Response(new Blob(chunks)).json();
  const sample = raw => sampleAllowed(service, raw, fishR2Host)
    ? prefix + '/__tts_sample?url=' + encodeURIComponent(raw) : raw;
  if (service === 'fishaudio') {
    for (const item of Array.isArray(data?.items) ? data.items : [data]) {
      for (const row of Array.isArray(item?.samples) ? item.samples : []) {
        if (row?.audio) row.audio = sample(row.audio);
      }
    }
  } else {
    for (const row of Array.isArray(data?.voices) ? data.voices : []) {
      if (row?.preview_url) row.preview_url = sample(row.preview_url);
    }
  }
  return Response.json(data, { headers: { 'cache-control': 'private, no-store' } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const method = request.method;
    if (method === 'GET' && url.pathname === '/') {
      return new Response('TTS Worker OK');
    }
    const missing = () => new Response('Not found', { status: 404 });
    const parts = url.pathname.slice(1).split('/');
    const service = parts.shift();
    const route = routes.find(r => r[0] === service);
    if (!route) return missing();
    let [, host, allowed, key, extra] = route;
    if (service === 'azure') {
      const region = parts.shift() || '';
      if (!/^[a-z][a-z0-9]{1,39}$/.test(region)) return missing();
      host = region + '.' + host;
    }
    let path = '/' + parts.join('/');
    if (service === 'openai' && path === '/v1/realtime') {
      if (method !== 'GET' || url.protocol !== 'https:' || url.search !== '?model=gpt-realtime-2.1-mini' ||
          request.headers.get('upgrade')?.toLowerCase() !== 'websocket' ||
          request.headers.has('sec-websocket-protocol')) return missing();
      const authorization = request.headers.get(key);
      if (!/^Bearer [^\s,]+$/i.test(authorization || '')) return new Response('Missing API key', { status: 401 });
      // Workers handles the WebSocket handshake. Return the upgraded response untouched.
      const response = await fetch('https://' + host + path + url.search, {
        headers: { authorization, upgrade: 'websocket' }, redirect: 'manual'
      });
      if (response.status === 101 && response.webSocket) return response;
      return new Response('WebSocket upgrade failed', { status: response.status >= 400 ? response.status : 502 });
    }
    const fishR2Host = String(env?.FISH_R2_HOST || '').trim().toLowerCase();
    if (method === 'GET' && path === '/__tts_sample' && ['fishaudio', 'elevenlabs'].includes(service)) {
      return sampleResponse(service, url.searchParams.get('url'), fishR2Host);
    }
    if (service === 'openai' && /^\/v1\/(voices|voice_consents)$/.test(path)) {
      path = path.replace('/v1/', '/v1/audio/');
    }
    if (!allowed.test(method + ' ' + path)) return missing();
    const headers = new Headers();
    for (const name of ['content-type', 'accept', key, extra]) {
      if (name && request.headers.has(name)) headers.set(name, request.headers.get(name));
    }
    if (!headers.get(key)) return new Response('Missing API key', { status: 401 });
    const target = new URL('https://' + host + path);
    if (method === 'GET' && /\/(model|shared-voices|voices)$/.test(path)) {
      target.search = url.search;
    } else if (service === 'elevenlabs' && url.searchParams.has('output_format')) {
      target.searchParams.set('output_format', url.searchParams.get('output_format'));
    }
    const response = await fetch(target, {
      method, headers, body: request.body, redirect: 'manual'
    });
    if (response.status >= 300 && response.status < 400) {
      return new Response('Unexpected redirect', { status: 502 });
    }
    if (method === 'GET' && (service === 'fishaudio' ||
        (service === 'elevenlabs' && ['/v1/shared-voices', '/v2/voices'].includes(path)))) {
      return relayCatalog(response, service, url.origin + '/' + service, fishR2Host);
    }
    return response;
  }
};
