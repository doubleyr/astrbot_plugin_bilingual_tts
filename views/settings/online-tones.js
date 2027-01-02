import { $, dialog, icon, opt } from './components.js';
import { modelFor, providerFor } from './models.js';
import {
  clearDirectDirectories, directConnectionReady, directories, directoryConflict, directoryOrigin, discover,
} from './voice-directory.js';
import { matchesMetadata, toneMetadata } from './tone-metadata.js';
import { builtinIndex } from './presets.js';
import { retainSamples, toneKey } from './tones.js';
import { createPages } from './online-pages.js';
import { openFilters, tabs } from './tone-filters.js';
import { button } from './tone-details.js';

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
const pageLength = 10;
const view = tabs.online;
let directory, searchTimer;

// Fish accepts repeated language parameters, matching any listed code.
const fishLanguages = {
  中文: 'zh,zh-CN,zh-TW,zh-HK,yue,yue-HK', 粤语: 'yue,zh-HK,yue-HK',
  英语: 'en,en-US,en-GB,en-AU', 日语: 'ja,ja-JP', 韩语: 'ko,ko-KR',
};

function controls(id, label, items, selected) {
  return !items ? '' : `<div class="select-wrap"><select id="${id}" aria-label="${label}">
    ${items.map(([value, name]) => opt(value, name, selected === value)).join('')}</select>${icon('down')}</div>`;
}

// Scopes such as a private provider directory only apply to a single service.
function onlineControls(active) {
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
  return directConnectionReady(model);
}

function queryFor(service) {
  const { protocol, key } = service;
  const cfg = sources[protocol];
  const { language, gender } = view.filters;
  const scope = view.service === key && view.scope || cfg.scopes?.[0][0] || 'all';
  const sort = scope !== 'account' && (view.service === key && view.sort || cfg.sorts?.[0][0]);
  const query = cfg.full ? '' : view.query;
  const body = { action: 'discover', source: key, query, scope, sort: sort || '', language: '', gender: '' };
  if (!cfg.full) {
    // Gemini matches an exact locale and ElevenLabs can exclude secondary
    // verified languages. Apply the language filter locally to each page.
    if (protocol === 'fish_audio') body.language = fishLanguages[language] || '';
    else body.gender = ({ 男声: 'male', 女声: 'female' })[gender] || '';
  }
  if (protocol === 'fish_audio') body.page = 1;
  if (protocol === 'elevenlabs' && scope !== 'account') body.page = 0;
  if (key.startsWith('p:')) body.host_revision = providerFor(service.ref)?.revision;
  return body;
}

// A cursor, a provider sample, and a private ID are valid only for the
// directory which supplied them. Never repopulate a discarded directory.
function openDirectory(active, render, refresh) {
  const filters = { ...view.filters };
  const term = view.query.toLowerCase();
  const requests = new Map();
  for (const service of active) {
    const { key } = service;
    const body = queryFor(service);
    const origin = directoryOrigin(key, body.host_revision);
    requests.set(key, { origin, body });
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
      if (sources[protocol].full && Array.isArray(data?.items) && !data.error)
        origin.full = { items: data.items, scope: body.scope };
      return data;
    },
    accept(service, item) {
      const { protocol } = service;
      const localSearch = sources[protocol].full && term;
      if (!localSearch && !filters.language && !filters.gender) return true;
      const meta = toneMetadata(protocol, builtinIndex(service).get(item.voice), item);
      if (!matchesMetadata(meta, filters)) return false;
      return !localSearch ||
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
      if (!$('#onlineControls') || dialog.open || $('#toneAction')) return;
      const connectionChanged = directory.stale;
      if (changed || connectionChanged) refresh({ connectionChanged });
      else if (!pages.loading && pages.rows.length) renderPager(pages.rows.length);
      else render();
    },
  });
  return {
    pages,
    get rows() {
      return this.stale ? pages.rows.filter(({ service }) => valid(service.key)) : pages.rows;
    },
    get errors() {
      return active.flatMap(s => {
        const error = valid(s.key) ? pages.errors.get(s.key) : directoryConflict;
        return error ? [s.name + ' · ' + error] : [];
      });
    },
    get stale() { return active.some(s => !valid(s.key)); },
    hasSource: key => requests.has(key),
  };
}

export function pauseSearch() {
  clearTimeout(searchTimer);
  directory?.pages.pause();
}

export function onlineEmpty() {
  const { pages, stale, errors } = directory;
  if (pages.loading) return '<strong>正在查询音色…</strong>';
  if (stale) return '<strong>服务连接已变更</strong>' + button('search', 'search', '重新搜索');
  if (pages.interrupted || errors.length) return '<strong>查询未完成</strong>' + button('search', 'search', '重新搜索');
  if (pages.hasMore) return '<strong>这批音色没有匹配项</strong><small>可继续加载或调整筛选条件</small>';
  return '<strong>没有匹配的在线音色</strong>' + button('reset', 'reset', '清除筛选');
}

export function onlinePageFor(source, voice) {
  const index = directory.rows.findIndex(({ service, item }) => service.key === source && item.voice === voice);
  return Math.floor(index / pageLength);
}

export function onlinePage(catalog) {
  const rows = directory.rows;
  view.page = Math.min(view.page, Math.max(0, Math.ceil(rows.length / pageLength) - 1));
  renderPager(rows.length);
  const start = view.page * pageLength;
  return rows.slice(start, start + pageLength)
    .map(({ service, item }) => catalog.byKey.get(toneKey(service.key, item.voice))).filter(Boolean);
}

function renderPager(total) {
  const pager = $('#tonePager');
  const { pages, errors, stale } = directory;
  const page = view.page;
  const more = (page + 1) * pageLength < total;
  const pending = pages.loading;
  $('#toneRows').setAttribute('aria-busy', String(pending));
  const status = $('#onlineStatus');
  status.hidden = !errors.length;
  status.textContent = errors.join(' / ');
  status.title = status.textContent;
  pager.hidden = !total && (!pages.hasMore || pages.interrupted);
  pager.querySelector('[data-op=prev]').disabled = !page;
  pager.querySelector('span').textContent = '第 ' + (page + 1) + ' 页';
  const next = pager.querySelector('[data-op=next]');
  next.disabled = !more && (!pages.hasMore || pending || stale);
  const partial = total < (page + 1) * pageLength;
  next.textContent = !more && pending ? '加载中…' : partial && pages.hasMore ? '继续加载' : '下一页';
}

export function bindOnlineSearch(services, render, refresh) {
  const find = $('#findTone');
  function start(reuse = false) {
    clearTimeout(searchTimer);
    const active = services.filter(s => !view.filters.source || view.filters.source === s.key);
    $('#onlineControls').innerHTML = onlineControls(active);
    // A changed connection always waits for a manual search.
    if (reuse && directory && (directory.stale || active.every(s => directory.hasSource(s.key)))) return render();
    directory?.pages.pause();
    view.query = find.value.trim();
    view.page = view.scroll = 0;
    directory = openDirectory(active, render, refresh);
    if (active.length) directory.pages.more();
    else render();
  }

  async function changePage(direction) {
    clearTimeout(searchTimer);
    find.value = view.query;
    const current = directory;
    const target = Math.max(0, view.page + direction);
    const offset = target * pageLength;
    if (offset >= current.rows.length) {
      if (!current.pages.hasMore || current.pages.loading) return;
      // A sparse batch fills its current page before it can advance.
      const full = offset === current.rows.length;
      const completed = await current.pages.more();
      if (!completed || !full || current !== directory || !find.isConnected ||
          view.page !== target - 1 || find.value.trim() !== view.query || offset >= current.rows.length) return;
    }
    view.page = target;
    view.scroll = 0;
    render();
  }

  function filter(trigger) {
    clearTimeout(searchTimer);
    openFilters('online', view, services, trigger, () => start());
    // Confirmation submits the draft and filters together. Dismissal restores the visible query.
    $('#toneFilters').addEventListener('close', () => { find.value = view.query; }, { once: true });
  }

  // The input is a draft until submitted. Keep the cached query and page
  // together when the user switches categories before the delay expires.
  let composing = false;
  function queueSearch(event) {
    clearTimeout(searchTimer);
    if (composing || event.isComposing || find.value.trim() === view.query) return;
    const stale = directory.stale;
    searchTimer = setTimeout(() => {
      if (!find.isConnected || dialog.open || $('#toneAction')) return;
      // Never send a pending keyword to a replacement connection.
      if (!stale && directory.stale) {
        find.value = view.query;
        return;
      }
      start();
    }, 500);
  }
  find.addEventListener('compositionstart', () => { composing = true; clearTimeout(searchTimer); });
  find.addEventListener('compositionend', e => { composing = false; queueSearch(e); });
  find.oninput = queueSearch;
  find.onkeydown = e => {
    if (e.key !== 'Enter' || e.isComposing || composing || e.keyCode === 229) return;
    e.preventDefault();
    if (e.repeat || (directory.pages.loading && !directory.stale && find.value.trim() === view.query)) return;
    start();
  };
  $('#onlineControls').onchange = e => {
    if (e.target.id === 'onlineScope') view.scope = e.target.value;
    else view.sort = e.target.value;
    start();
  };
  start(true);
  return { start, changePage, filter };
}
