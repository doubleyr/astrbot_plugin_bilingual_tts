import { esc, icon, opt } from './components.js';
import { modelFor, providerFor, sameKeyTarget } from './models.js';
import { state, syncState, viewState } from './store.js';
import { directories, directoryConflict, discover, HostedToneExpired, liveHostedProvider } from './voice-directory.js';
import { toneMetadata } from './tone-metadata.js';
import { builtinVoicesFor } from './presets.js';
import { mountSample, samplePlayer } from './tone-details.js';
import { toneAction } from './tone-action.js';

const PAGE_SIZE = 5;
const DISCOVERY_CFG = {
  fish_audio: {
    btnLabel: '搜索',
    placeholder: '关键词或 32 位音色 ID',
    hint: '搜社区/官方/我的音色，或直接输 32 位 ID 反查。',
    scopes: [
      ['public', '公开社区'],
      ['licensed', '官方授权'],
      ['self', '我的音色'],
      ['lookup', '按 ID 反查'],
    ],
    langs: [
      ['', '不限语种'],
      ['zh', '中文 (zh)'],
      ['ja', '日语 (ja)'],
      ['en', '英语 (en)'],
      ['ko', '韩语 (ko)'],
      ['yue', '粤语 (yue)'],
    ],
    sorts: [
      ['score', '综合热度'],
      ['task_count', '调用最多'],
      ['created_at', '最新创建'],
    ],
  },
  elevenlabs: {
    btnLabel: '搜索',
    placeholder: '音色名称或风格词',
    hint: '搜公共库并加入账号，或在「我的账号库」查看已有音色。',
    scopes: [
      ['shared', '公共语音库'],
      ['featured', '官方精选'],
      ['account', '我的账号库'],
    ],
    langs: [
      ['', '不限语种'],
      ['zh', '中文 (zh)'],
      ['ja', '日语 (ja)'],
      ['en', '英语 (en)'],
      ['ko', '韩语 (ko)'],
    ],
    genders: [
      ['', '不限性别'],
      ['female', '女声'],
      ['male', '男声'],
    ],
    sorts: [
      ['trending', '热门趋势'],
      ['usage_character_count_1y', '年调用量'],
      ['created_date', '最新上线'],
      ['cloned_by_count', '收藏最多'],
    ],
  },
  gemini: {
    btnLabel: '搜索',
    placeholder: '英文名称或风格词',
    hint: '拉取 2,000+ 扩展音色（无样音，选用后试听）。',
    scopes: [
      ['prebuilt', '扩展预置库'],
      ['all', '含自定义音色'],
    ],
    langs: [
      ['', '不限语种'],
      ['zh-CN', '中文 (zh-CN)'],
      ['ja-JP', '日语 (ja-JP)'],
      ['en-US', '美式 (en-US)'],
      ['en-GB', '英式 (en-GB)'],
      ['ko-KR', '韩语 (ko-KR)'],
    ],
    genders: [
      ['', '不限性别'],
      ['female', '女声'],
      ['male', '男声'],
      ['neutral', '中性'],
    ],
  },
  minimax: {
    btnLabel: '拉取列表',
    placeholder: '输入关键词筛选',
    hint: '拉取当前账号全部系统及克隆音色，不合成语音。',
    clientFilter: true,
    scopes: [
      ['all', '全部（系统+克隆）'],
      ['system', '仅系统音色'],
      ['cloning', '仅克隆/设计'],
    ],
  },
  edge_tts: {
    btnLabel: '拉取全量',
    placeholder: '关键词或语言码（如 fr / de / zh）',
    hint: '免费免 Key，拉取在线音色。',
    clientFilter: true,
    localLangFilter: [
      ['', '全部语种'],
      ['zh', '中文 (zh)'],
      ['ja', '日语 (ja)'],
      ['en', '英语 (en)'],
      ['ko', '韩语 (ko)'],
      ['multi', '多语种'],
    ],
  },
};

export const supportsDiscovery = protocol => Object.hasOwn(DISCOVERY_CFG, protocol);

const filter = (id, label, items) => !items ? '' :
  `<div class="select-wrap"><select id="${id}" aria-label="${label}">${items.map(([value, name]) =>
    opt(value, name, false)).join('')}</select>${icon('down')}</div>`;

// Online discovery only. Saved tones and recordings are edited in the main catalog.
export function searchOnline({ services, source, keyword = '', results, choose, onInvalidate }) {
  const { box, q, submit, msg, request } = toneAction({
    title: '在线搜索', confirm: '选用音色', cancel: '返回本地', inline: true,
    className: 'online-search', conflict: () => invalidate(true),
    content: `<div class="online-query">
      ${filter('librarySource', '语音服务', services.map(s => [s.key, s.name]))}
      <input type="search" id="toneSearch" aria-label="在线搜索关键词" maxlength="200" autocomplete="off">
      <button class="btn" id="onlineSearchBtn"></button>
    </div><div class="online-controls"></div><div id="toneList"></div><div id="toneSelected" hidden></div>`,
  });
  const search = q('#toneSearch'), load = q('#onlineSearchBtn'), controls = q('.online-controls');
  const selector = q('#librarySource'), list = q('#toneList'), detail = q('#toneSelected');
  let service, config, hostRevision, firstPage, next, selected, disposeSample, presets;
  let sequence = 0, items = [], shown = [], buffered = false, loading = false, error = '';
  const published = new Set();
  // Saving an ID locally says nothing about ElevenLabs membership. Remember successful
  // adds in this panel, including the account ID when it differs from the public one.
  const joined = new Map();
  const sharedKey = item => JSON.stringify([service.key, hostRevision, item.public_owner_id, item.voice]);
  const joinedVoice = item => item.can_add && joined.get(sharedKey(item));
  submit.id = 'toneApply';
  submit.onclick = () => {
    if (!selected) return;
    if (changed()) return invalidate();
    choose(service.key, selected.voice, selected);
    box.close();
  };
  box.addEventListener('close', () => disposeSample?.());
  const changed = () => hostRevision !== providerFor(service.ref)?.revision;
  viewState.checkLibraryConnection = (removed, expiredSource) => {
    if (changed() || expiredSource === service.key) invalidate();
    else if (removed) onInvalidate();
  };

  function select(item) {
    disposeSample?.();
    const voice = item && joinedVoice(item);
    if (voice && voice !== item.voice) item = { ...item, voice };
    selected = item;
    submit.disabled = !item;
    detail.hidden = !item;
    const join = item?.can_add ? `<button type="button" class="link online-add-account" ${voice ? 'disabled' : ''}>
      ${voice ? '已加入 ElevenLabs 账号' : '加入 ElevenLabs 账号并保存'}</button>` : '';
    detail.innerHTML = item ? `<div><strong class="cut">${esc(item.name || item.voice)}</strong>
      <small class="cut" title="${esc(item.voice)}">${esc(item.voice)}</small>${join}</div>
      ${item.preview_url ? samplePlayer(false) : ''}` : '';
    if (join) q('.online-add-account').onclick = () => save(item);
    disposeSample = item?.preview_url ? mountSample(detail, { name: item.name, preview: item.preview_url, service }) : null;
  }

  function resetPages() {
    items = [];
    shown = [];
    published.clear();
    buffered = false;
    firstPage = next = null;
  }
  function reset() {
    sequence++;
    loading = false;
    resetPages();
    search.value = error = msg.textContent = '';
    select(null);
  }
  function invalidate(configConflict = false) {
    const replaced = changed();
    // Direct services share a config revision. A conflict on B may mean A's
    // credentials changed. Hosted discovery uses a per-provider revision.
    if (configConflict) {
      for (const key of directories.keys()) if (key.startsWith('m:')) directories.delete(key);
    }
    directories.delete(service.key);
    reset();
    error = replaced ? '托管服务已变更，请刷新页面后重新选择。' : directoryConflict;
    render();
    onInvalidate();
  }
  function switchService() {
    reset();
    service = services.find(s => s.key === selector.value);
    hostRevision = providerFor(service.ref)?.revision;
    config = DISCOVERY_CFG[service.protocol];
    // Client-filtered directories can omit language and gender, especially MiniMax.
    presets = new Map(config.clientFilter
      ? builtinVoicesFor(service.protocol, service.model, service.base).map(t => [t.voice, t]) : []);
    search.placeholder = config.placeholder;
    controls.innerHTML = filter('onlineScope', '检索范围', config.scopes) +
      filter('onlineLang', '语种筛选', config.langs) + filter('onlineLocalLang', '语种筛选', config.localLangFilter) +
      filter('onlineGender', '性别筛选', config.genders) + filter('onlineSort', '排序方式', config.sorts);
    render();
  }

  const value = id => q('#' + id)?.value || '';
  async function query(append = false) {
    if (changed()) return invalidate();
    const token = ++sequence;
    const live = () => box.open && box.isConnected && token === sequence;
    const body = append ? { ...firstPage, ...next } : {
      action: 'discover', source: service.key, query: config.clientFilter ? '' : search.value.trim(),
      scope: value('onlineScope') || 'all', language: value('onlineLang'), gender: value('onlineGender'),
      sort: value('onlineSort'), page_size: PAGE_SIZE,
    };
    if (service.key.startsWith('p:')) body.host_revision = hostRevision;
    if (!append) {
      if (service.protocol === 'elevenlabs' && body.scope !== 'account') body.page = 0;
      if (service.protocol === 'fish_audio') body.page = 1;
      resetPages();
    }
    loading = true;
    msg.textContent = error = '';
    render(append);
    try {
      const model = modelFor(service.ref);
      if (model) {
        const saved = JSON.parse(syncState.baseline).custom_tts_models.find(m => m.id === model.id);
        if (!saved || model.api_key || !!saved.has_api_key !== !!model.has_api_key || !sameKeyTarget(saved, model) ||
            saved.model !== model.model || (saved.proxy || '') !== (model.proxy || ''))
          throw Error('请先保存语音服务，再查询在线音色。');
      }
      const data = await discover(body);
      if (!live()) return;
      if (data?.conflict) return invalidate(service.key.startsWith('m:'));
      if (changed()) return invalidate();
      if (!Array.isArray(data?.items) || data.error) throw Error(data?.error || '在线查询失败');
      if (!append) firstPage = body;
      const ids = new Set(items.map(t => t.voice));
      for (const item of data.items) if (item.voice && !ids.has(item.voice)) {
        items.push(item);
        ids.add(item.voice);
      }
      next = data.has_more && (data.next_page_token
        ? data.next_page_token !== body.page_token && { page_token: data.next_page_token }
        : data.next_page != null && data.next_page !== body.page && { page: data.next_page });
      showResults(shown.length + PAGE_SIZE);
    } catch (e) {
      if (live()) error = e.message || '查询失败，请检查连接。';
    } finally {
      if (live()) {
        loading = false;
        render(append);
      }
    }
  }

  function showResults(limit = PAGE_SIZE) {
    // Edge and MiniMax return a full catalog. Keep only the rows the user
    // has seen across filters on this response in the local directory.
    const language = value('onlineLocalLang');
    const term = search.value.trim().toLowerCase();
    const matches = !config.clientFilter ? items : items.filter(item => {
      if (language && !(language === 'multi' ? item.voice.includes('Multilingual') :
        item.language?.toLowerCase().startsWith(language))) return false;
      if (!term) return true;
      const meta = toneMetadata(service.protocol, presets.get(item.voice), item);
      return [item.name, item.voice, item.tag, item.desc, item.language, ...meta.languages, meta.gender]
        .join(' ').toLowerCase().includes(term);
    });
    buffered = matches.length > limit;
    shown = matches.slice(0, limit);
    for (const item of shown) published.add(item);
    results(service.key, [...published], hostRevision);
  }
  function filterLocal() {
    if (config.clientFilter && firstPage) {
      showResults();
      render();
    }
  }
  function render(keepScroll = false) {
    load.disabled = loading;
    load.textContent = loading ? '查询中…' : config.clientFilter && firstPage ? '刷新' : config.btnLabel;
    const top = keepScroll ? list.scrollTop : 0;
    const saved = new Set(state.library.filter(t => t.source === service.key).map(t => t.voice));
    const rows = shown.map((item, i) => {
      const joinedId = joinedVoice(item), active = selected?.voice === (joinedId || item.voice);
      const done = saved.has(item.voice);
      const sub = [item.voice, item.desc, item.author].filter(Boolean).join(' · ');
      const action = done ? '已保存' : '保存到音色库';
      // A cloud write belongs in the selected voice's details, away from row navigation.
      const localSave = item.can_add ? '' : `<button class="icon online-save-preset"
        title="${action}" aria-label="${action}" ${done || loading ? 'disabled' : ''}>
        ${icon(done ? 'check' : 'plus')}</button>`;
      return `<div class="option-row online-row ${active ? 'selected' : ''}" data-index="${i}">
        <button class="option-main" aria-pressed="${active}"><span class="option-copy">
          <strong class="cut">${esc(item.name || item.voice)}</strong>
          <small class="cut" title="${esc(sub)}">${esc(sub)}</small></span>
          ${item.can_add ? icon(joinedId ? 'check' : 'right') : ''}</button>${localSave}</div>`;
    });
    if (error) rows.push(`<small class="tone-empty tone-error" role="alert">${esc(error)}</small>`);
    if (!rows.length) rows.push(`<small class="tone-empty">${loading ? '正在查询…'
      : firstPage ? '没有匹配的在线音色' : esc(config.hint)}</small>`);
    if (buffered || next) rows.push(`<button class="link online-more" ${loading ? 'disabled' : ''}>加载更多</button>`);
    list.innerHTML = rows.join('');
    list.scrollTop = top;
  }

  function save(item) {
    if (changed()) return invalidate();
    const body = { action: item.can_add ? 'add_shared' : 'preset', source: service.key, voice: item.voice, name: item.name };
    if (item.can_add) body.public_owner_id = item.public_owner_id;
    const hosted = service.key.startsWith('p:');
    if (hosted) body.host_revision = hostRevision;
    else if (!item.can_add) body.config_revision = syncState.revision.body;
    const origin = directories.get(service.key)?.origin;
    if (hosted && !item.can_add && (!hostRevision || origin?.hostRevision !== hostRevision)) return invalidate();
    const checkPreset = async () => {
      try {
        await liveHostedProvider(service.ref, origin);
      } catch (error) {
        if (error instanceof HostedToneExpired) invalidate();
        throw error;
      }
    };
    request(body, result => {
      if (!item.can_add && result.target_changed) return invalidate();
      if (item.can_add && !result.voice) throw Error('未返回音色 ID');
      if (result.target_changed || changed()) {
        invalidate();
        msg.textContent = '连接已变更，未选用。请核对原服务返回的音色 ID。';
        const copy = document.createElement('input');
        copy.readOnly = true;
        copy.value = result.voice || item.voice;
        copy.onclick = () => copy.select();
        msg.append(copy);
        return;
      }
      const voice = result.voice || item.voice;
      if (item.can_add) joined.set(sharedKey(item), voice);
      select(item);
      msg.textContent = result.unsaved ? '已加入 ElevenLabs 账号，本地保存失败。音色 ID 为 ' + voice
        : item.can_add ? '已加入 ElevenLabs 账号并保存到音色库。' : '已保存到音色库。';
      render(true);
    }, hosted && !item.can_add ? checkPreset : undefined);
  }
  list.onclick = e => {
    if (e.target.closest('.online-more')) {
      if (!buffered) return query(true);
      showResults(shown.length + PAGE_SIZE);
      return render(true);
    }
    const row = e.target.closest('.online-row');
    if (!row) return;
    const item = shown[row.dataset.index];
    if (e.target.closest('.online-save-preset')) return save(item);
    if (e.target.closest('.option-main') && item !== selected) {
      msg.textContent = '';
      select(item);
      render(true);
    }
  };
  controls.onchange = e => {
    if (e.target.id === 'onlineLocalLang') return filterLocal();
    if (service.protocol === 'elevenlabs') q('#onlineSort').parentElement.hidden = value('onlineScope') === 'account';
    if (loading || firstPage) query();
  };
  search.oninput = filterLocal;
  search.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) load.click(); };
  load.onclick = () => query();
  selector.onchange = switchService;
  selector.value = source;
  switchService();
  search.value = keyword;
  query();
  search.focus();
  return box;
}
