import { icon, opt } from './components.js';
import { modelFor, providerFor } from './models.js';
import { syncState } from './store.js';
import {
  clearDirectDirectories, directConnectionReady, directories, directoryConflict, directoryOrigin, discover,
} from './voice-directory.js';
import { matchesMetadata, toneMetadata } from './tone-metadata.js';
import { builtinVoicesFor } from './presets.js';
import { retainSamples, toneKey } from './tones.js';
import { createPages } from './online-pages.js';

const sources = {
  fish_audio: {
    scopes: [['public', '公开社区'], ['licensed', '官方授权'], ['self', '我的音色'], ['lookup', '按 ID 反查']],
    sorts: [['score', '综合热度'], ['task_count', '调用最多'], ['created_at', '最新创建']],
  },
  elevenlabs: {
    scopes: [['shared', '公共语音库'], ['featured', '官方精选'], ['account', '我的账号库']],
    sorts: [['trending', '热门趋势'], ['usage_character_count_1y', '年调用量'], ['created_date', '最新上线'], ['cloned_by_count', '收藏最多']],
  },
  gemini: { scopes: [['prebuilt', '扩展预置库'], ['all', '含自定义音色']] },
  minimax: { full: true, scopes: [['all', '全部音色'], ['system', '系统音色'], ['cloning', '克隆和设计']] },
  edge_tts: { full: true },
};

export const supportsDiscovery = protocol => Object.hasOwn(sources, protocol);
export const pageLength = 10;

const locales = { 中文: 'zh', 英语: 'en', 日语: 'ja', 韩语: 'ko', 粤语: 'yue' };
const geminiLocales = { 中文: 'zh-CN', 英语: 'en-US', 日语: 'ja-JP', 韩语: 'ko-KR' };

function controls(id, label, items, selected) {
  return !items ? '' : `<div class="select-wrap"><select id="${id}" aria-label="${label}">
    ${items.map(([value, name]) => opt(value, name, selected === value)).join('')}</select>${icon('down')}</div>`;
}

// Scopes such as a private provider directory only apply to a single service.
export function onlineControls(services, view) {
  const active = services.filter(s => !view.filters.source || s.key === view.filters.source);
  const config = active.length === 1 && sources[active[0].protocol];
  const key = active.length === 1 ? active[0].key : '';
  if (view.service !== key) {
    view.service = key;
    view.scope = view.sort = '';
  }
  if (!config?.scopes) return '';
  return controls('onlineScope', '检索范围', config.scopes, view.scope) +
    (view.scope === 'account' ? '' : controls('onlineSort', '排序方式', config.sorts, view.sort));
}

function connectionReady(service) {
  const model = modelFor(service.ref);
  if (!model) return service.key.startsWith('p:') && !!providerFor(service.ref);
  return directConnectionReady(model, JSON.parse(syncState.baseline).custom_tts_models);
}

function queryFor(service, view) {
  const { protocol, key } = service;
  const cfg = sources[protocol];
  const { language, gender } = view.filters;
  const scope = view.service === key && view.scope || cfg.scopes?.[0][0] || 'all';
  const sort = scope !== 'account' && (view.service === key && view.sort || cfg.sorts?.[0][0]);
  const query = cfg.full ? '' : view.query.trim();
  const body = { action: 'discover', source: key, query, scope, sort: sort || '', language: '', gender: '' };
  if (!cfg.full) {
    body.language = (protocol === 'gemini' ? geminiLocales : locales)[language] || '';
    if (protocol !== 'fish_audio') body.gender = ({ 男声: 'male', 女声: 'female' })[gender] || '';
  }
  if (protocol === 'fish_audio') body.page = 1;
  if (protocol === 'elevenlabs' && scope !== 'account') body.page = 0;
  if (key.startsWith('p:')) body.host_revision = providerFor(service.ref)?.revision;
  return body;
}

// A cursor, a provider sample, and a private ID are valid only for the
// directory which supplied them. Never repopulate a discarded directory.
export function openDirectory(services, view, onChange) {
  const active = services.filter(s => !view.filters.source || view.filters.source === s.key);
  const filters = { ...view.filters };
  const term = view.query.trim().toLowerCase();
  const requests = new Map();
  for (const service of active) {
    const { key, protocol, model, base } = service;
    const body = queryFor(service, view);
    const origin = directoryOrigin(key, body.host_revision);
    const presets = new Map(builtinVoicesFor(protocol, model, base).map(item => [item.voice, item]));
    requests.set(key, { origin, body, presets });
  }
  const valid = key => directories.get(key)?.origin === requests.get(key).origin;
  const pages = createPages(active, {
    async fetchPage(service, cursor, pageSize, signal) {
      const { key, protocol } = service;
      const { body, origin } = requests.get(key);
      if (!valid(key)) throw Error(directoryConflict);
      if (!connectionReady(service)) throw Error('请先保存语音服务，再查询在线音色。');
      // Edge and MiniMax return entire directories. Reuse them when the
      // keyword or language changes instead of fetching the same list again.
      if (sources[protocol].full && origin.full?.scope === body.scope) return origin.full;
      const data = await discover({ ...body, ...cursor, page_size: pageSize });
      // The next batch may reuse this connection. Ignore even conflicts
      // from a batch cancelled by navigation or a new search.
      if (signal.aborted) return;
      if (!valid(key)) throw Error(directoryConflict);
      if (data?.conflict || body.host_revision !== providerFor(service.ref)?.revision) {
        if (key.startsWith('m:')) clearDirectDirectories();
        else directories.delete(key);
        throw Error(directoryConflict);
      }
      if (!Array.isArray(data?.items) || data.error) throw Error(data?.error || '在线查询失败');
      if (sources[protocol].full) origin.full = { items: data.items, scope: body.scope };
      return data;
    },
    accept(service, item) {
      const { protocol, key } = service;
      const meta = toneMetadata(protocol, requests.get(key).presets.get(item.voice), item);
      if (!matchesMetadata(meta, filters)) return false;
      return !sources[protocol].full || !term ||
        [item.name, item.voice, item.tag, item.desc, item.language, ...meta.languages, meta.gender]
          .join(' ').toLowerCase().includes(term);
    },
    onChange() {
      // Only publish the displayed batches, leaving an unrelated active
      // audition available even if it no longer matches this search.
      const groups = new Map();
      for (const { service, item } of pages.rows) {
        if (!groups.has(service.key)) groups.set(service.key, []);
        groups.get(service.key).push(item);
      }
      let changed = false;
      for (const [key, request] of requests) {
        if (!valid(key) || !groups.has(key) && (pages.loading || pages.errors.has(key))) continue;
        const items = groups.get(key) || [];
        const previous = directories.get(key);
        const selected = item => item && toneKey(key, item.voice) === view.selection;
        // Paging also reports loading and completion. Compare objects, not IDs:
        // a fresh response can replace a sample URL without changing the ID.
        if ((!previous.current || selected(previous.current)) &&
            items.length === previous.items.length && items.every((item, i) => item === previous.items[i])) continue;
        const current = [...previous.items, previous.current].find(selected);
        directories.set(key, { origin: request.origin, items, current, samples: retainSamples(key, previous, items) });
        changed = true;
      }
      onChange(changed);
    },
  });
  return {
    get rows() {
      return pages.rows.filter(({ service }) => valid(service.key))
        .map(({ service, item }) => toneKey(service.key, item.voice));
    },
    get errors() {
      return active.flatMap(s => {
        const error = valid(s.key) ? pages.errors.get(s.key) : directoryConflict;
        return error ? [s.name + ' · ' + error] : [];
      });
    },
    get stale() { return active.some(s => !valid(s.key)); },
    hasSource: key => requests.has(key),
    get loading() { return pages.loading; },
    get interrupted() { return pages.interrupted; },
    get hasMore() { return pages.hasMore; },
    more: () => pages.more(),
    pause: () => pages.pause(),
    stop: () => pages.stop(),
  };
}

// The account operation stays separate from a plugin-only star.
export function sharedVoice(row) {
  if (row.service?.protocol !== 'elevenlabs') return;
  const directory = directories.get(row.service.key);
  return directory?.items.find(item => item.voice === row.id && item.can_add &&
    !directory.origin.joined?.has(JSON.stringify([item.public_owner_id, item.voice])));
}
