import { esc, icon, opt } from './components.js';
import { connectionChecks, state, syncState, viewState } from './store.js';
import { modelFor, providerFor, sameKeyTarget } from './models.js';
import { toneMetadata } from './tone-metadata.js';
import { mountSample, watchPlayback } from './player.js';
import { libraryWrite } from './library-actions.js';
import {
  directories, directoryConflict, directoryVersion, discover, discoveryOptions, invalidateDirectory, supportsDiscovery,
} from './voice-directory.js';

function dropdown(id, label, options, selected) {
  if (!options) return '';
  return `<div class="select-wrap"><select id="${id}" aria-label="${label}">${options
    .map(([value, title]) => opt(value, title, value === selected)).join('')}</select>${icon('down')}</div>`;
}

// A stable button belongs to exactly one service, voice ID and result page.
// Commit on click after the second tap, never on pointerup (a synthetic click
// would otherwise land on whatever control took the list's place).
function bindResults(list, { pick, accept, action, signal }) {
  let down, last, double, pointer, mouseStart;
  const name = event => event.target.closest('.option-main');
  const clear = () => { down = last = double = mouseStart = null; };
  const near = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) <= 12;
  window.addEventListener('scroll', clear, { capture: true, signal });
  window.addEventListener('pointerdown', event => {
    pointer = event.pointerType;
    const row = name(event);
    if (!event.isPrimary || event.button !== 0 || !row || !list.contains(row)) return clear();
    if (pointer === 'mouse') {
      if (row !== mouseStart) clear();
      return;
    }
    mouseStart = null;
    down = event;
  }, { capture: true, signal });
  list.onpointercancel = clear;
  list.onpointermove = event => {
    if (down && (event.pointerId !== down.pointerId || !near(down, event))) clear();
  };
  list.onpointerup = event => {
    if (event.pointerType === 'mouse') return;
    if (!down || event.pointerId !== down.pointerId || !near(down, event)) return clear();
    const row = name(event);
    if (last && last.pointerType === event.pointerType && name(last) === row &&
        event.timeStamp - last.timeStamp <= 300 && near(last, event)) double = row;
    last = event;
    down = null;
  };
  list.onclick = event => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    const use = button === double;
    double = null;
    if (!name(event)) {
      clear();
      return action(button);
    }
    if (pointer === 'mouse' && event.detail === 1) mouseStart = button;
    if (use) accept(button.dataset.voice);
    else pick(button);
  };
  list.ondblclick = event => {
    if (mouseStart && mouseStart === name(event) && !event.sourceCapabilities?.firesTouchEvents)
      accept(mouseStart.dataset.voice);
  };
  list.onkeydown = event => {
    clear();
    if (event.key !== 'Enter' || !name(event)) return;
    event.preventDefault();
    if (!event.isComposing && event.keyCode !== 229 && !event.repeat) accept(name(event).dataset.voice);
  };
  return clear;
}

function localMatch(protocol, item, term, lang) {
  if (lang === 'multi' ? !item.voice.includes('Multilingual') :
    lang && !item.language?.toLowerCase().startsWith(lang)) return false;
  if (!term) return true;
  const { languages, gender } = toneMetadata(protocol, null, item);
  return [item.name, item.voice, item.tag, item.meta, item.language, item.desc, ...languages, gender]
    .join(' ').toLowerCase().includes(term);
}

// Keep the compact action bar above the visual viewport's keyboard. Reserve
// its measured height even for very long IDs, errors and an active audition.
function fitBar(panel, bar, signal) {
  const measure = () => {
    const viewport = window.visualViewport;
    const bottom = viewport ? Math.max(0, innerHeight - viewport.height - viewport.offsetTop) : 0;
    panel.style.setProperty('--online-bottom', bottom + 'px');
    panel.style.setProperty('--online-room', bar.offsetHeight + 24 + bottom + 'px');
  };
  const observer = new ResizeObserver(measure);
  observer.observe(bar);
  window.visualViewport?.addEventListener('resize', measure, { signal });
  window.visualViewport?.addEventListener('scroll', measure, { signal });
  signal.addEventListener('abort', () => observer.disconnect());
  measure();
}

export function mountOnline(root, { services, source, choose, cancel, editor = false }) {
  const available = services.filter(s => supportsDiscovery(s.protocol) && (!editor || s.key === source));
  let service = available.find(s => s.key === source) || available[0];
  const multiple = available.length > 1;
  const labels = available.map(s => [s.key,
    available.some(other => other !== s && s.name === other.name) ? s.name + ' · ' + s.key : s.name]);
  root.innerHTML = `<div class="online-panel${editor ? ' in-editor' : ''}">
    <section class="online-browser" aria-label="在线搜索">
      <div class="online-heading">
        <button type="button" class="link" id="onlineBack">${icon('left')}返回</button>
        ${multiple ? dropdown('onlineService', '语音服务', labels, service.key) :
          `<strong class="cut">${esc(service.name)}</strong>`}
      </div>
      <div class="online-search">
        <input type="search" aria-label="在线搜索音色" autocomplete="off" maxlength="100" id="toneSearch">
        <button type="button" class="btn soft" id="onlineSearchBtn">搜索</button>
      </div>
      <div class="online-filters"></div>
      <div class="online-total"><strong>在线音色</strong><small aria-live="polite"></small></div>
      <div class="online-results" tabindex="0" aria-label="在线音色列表"></div>
      <div class="online-message" role="status"></div>
    </section>
    <aside class="online-candidate" aria-label="候选音色">
      <div class="online-now"></div>
      <div class="online-choice" aria-live="polite"></div>
      <div class="online-audio"></div>
      <button type="button" class="btn primary" id="onlineUse" disabled>选用音色</button>
    </aside>
  </div>`;
  const q = selector => root.querySelector(selector);
  const panel = q('.online-panel'), bar = q('.online-candidate');
  const list = q('.online-results'), filters = q('.online-filters'), search = q('#toneSearch');
  const submit = q('#onlineSearchBtn'), use = q('#onlineUse'), notice = q('.online-message');
  const controller = new AbortController();
  const { signal } = controller;
  const live = () => !signal.aborted && panel.isConnected;
  let options, version, hostRevision, seq = 0, stale, loading, writing = false;
  let firstPage, next, count, error, candidate, sample, previous, recentWrite;
  const results = new Map();
  const adopted = new Map();
  const clearTaps = bindResults(list, { pick, accept, action, signal });
  let unwatch = watchPlayback(q('.online-now'), () => sample?.player.active);
  fitBar(panel, bar, signal);

  const valid = () => live() && version === directoryVersion(service.key) &&
    hostRevision === providerFor(service.ref)?.revision && !stale;
  function disposeSample(entry) {
    if (!entry) return;
    entry.player.dispose();
    entry.node.remove();
  }
  function clearCandidate() {
    disposeSample(previous);
    disposeSample(sample);
    previous = sample = candidate = null;
    adopted.clear();
    renderChoice();
  }
  function close(item) {
    if (signal.aborted || writing) return;
    controller.abort();
    connectionChecks.delete(checkConnection);
    if (viewState.onlineBack === back) viewState.onlineBack = null;
    unwatch();
    disposeSample(previous);
    disposeSample(sample);
    root.replaceChildren();
    if (item) choose(service.key, item);
    else cancel();
  }
  const back = () => close();
  viewState.onlineBack = back;
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || viewState.assetBack || event.defaultPrevented) return;
    event.preventDefault();
    back();
  }, { capture: true, signal });
  q('#onlineBack').onclick = back;
  connectionChecks.add(checkConnection);
  function checkConnection() {
    if (!live() || valid() || stale) return;
    stale = true;
    resetResults();
    clearCandidate();
    search.value = '';
    filters.inert = true;
    search.disabled = true;
    const returned = notice.querySelector('input')?.value;
    if (returned) receipt('连接已变更，请核对原服务返回的账号音色 ID。', returned);
    error = service.key.startsWith('m:') ? directoryConflict : '托管服务已变更，请刷新页面后重新选择。';
    renderResults();
  }
  function conflict() {
    if (!valid()) return;
    invalidateDirectory(service.key);
  }

  function selectService(target) {
    service = target;
    version = directoryVersion(service.key);
    hostRevision = providerFor(service.ref)?.revision;
    options = discoveryOptions[service.protocol];
    stale = search.disabled = filters.inert = false;
    search.value = '';
    search.placeholder = options.placeholder;
    notice.replaceChildren();
    filters.innerHTML = dropdown('onlineScope', '检索范围', options.scopes) +
      dropdown('onlineLang', '语种筛选', options.langs) +
      dropdown('onlineGender', '性别筛选', options.genders) +
      dropdown('onlineSort', '排序方式', options.sorts) +
      dropdown('onlineLocalLang', '语种筛选', options.localLangFilter);
    resetResults();
    clearCandidate();
    renderResults();
  }
  function resetResults() {
    seq++;
    results.clear();
    next = count = firstPage = null;
    loading = false;
    error = '';
  }
  if (multiple) q('#onlineService').onchange = event => {
    const target = available.find(s => s.key === event.target.value);
    if (target && target !== service) selectService(target);
  };
  filters.onchange = event => {
    if (event.target.id === 'onlineLocalLang') return renderResults();
    const scope = q('#onlineScope').value;
    if (q('#onlineSort')) q('#onlineSort').parentElement.hidden = ['lookup', 'account'].includes(scope);
    if (q('#onlineLang')) q('#onlineLang').parentElement.hidden = scope === 'lookup';
    if (firstPage || loading) request();
  };
  search.oninput = () => { if (options.clientFilter) renderResults(); };
  search.onkeydown = event => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (event.repeat) return;
    if (!options.clientFilter || !firstPage) request();
  };
  submit.onclick = () => request();
  use.onclick = () => accept();
  selectService(service);
  if (editor && matchMedia('(pointer: fine)').matches) search.focus({ preventScroll: true });
  return { close: back };

  function query() {
    const protocol = service.protocol;
    const scope = q('#onlineScope')?.value || 'all';
    const body = {
      action: 'discover', source: service.key,
      query: options.clientFilter ? '' : search.value.trim(), scope,
      language: scope === 'lookup' ? '' : q('#onlineLang')?.value || '',
      gender: q('#onlineGender')?.value || '',
      sort: ['lookup', 'account'].includes(scope) ? '' : q('#onlineSort')?.value || '',
      page_size: protocol === 'gemini' ? 30 : 20,
    };
    if (service.key.startsWith('p:')) body.host_revision = hostRevision;
    if (protocol === 'elevenlabs' && scope !== 'account') body.page = 0;
    if (protocol === 'fish_audio') body.page = 1;
    return body;
  }
  async function request(append = false) {
    if (!valid() || writing || (append && (!next || loading))) return;
    if (!append) resetResults();
    const token = ++seq;
    const source = service.key;
    // Page tokens belong to the submitted search, not any unsubmitted text.
    const body = append ? { ...firstPage, ...next } : query();
    loading = true;
    error = '';
    renderResults(append);
    try {
      const model = modelFor(service.ref);
      if (source.startsWith('m:')) {
        const saved = JSON.parse(syncState.baseline).custom_tts_models.find(item => item.id === model?.id);
        if (!model || model.protocol !== service.protocol || !saved || model.api_key ||
            !!model.has_api_key !== !!saved.has_api_key || !sameKeyTarget(saved, model))
          throw Error('请先保存语音服务，再查询在线音色。');
      } else if (!hostRevision || providerFor(service.ref)?.protocol !== service.protocol) {
        throw Error('请刷新页面后重新选择托管服务。');
      }
      // A background refresh of the old first page must not overwrite this search.
      const cache = directories.get(source);
      if (cache) directories.set(source, { ...cache });
      const result = await discover(body);
      if (!valid() || token !== seq) return;
      if (result?.conflict) return conflict();
      if (result?.error || !Array.isArray(result?.items)) throw Error(result?.error || '在线查询失败');
      for (const item of result.items) if (item.voice && !results.has(item.voice)) results.set(item.voice, item);
      if (!append) firstPage = body;
      next = !result.has_more ? null : result.next_page_token ? { page_token: result.next_page_token } :
        result.next_page != null ? { page: result.next_page } : null;
      count = result.total_is_exact && Number.isFinite(result.total) ? result.total : null;
      directories.set(source, { ...directories.get(source), items: [...results.values()], query: firstPage });
    } catch (err) {
      if (valid() && token === seq) error = err.message || '查询失败，请检查网络或密钥。';
    } finally {
      if (valid() && token === seq) {
        loading = false;
        renderResults(append);
      }
    }
  }

  function renderResults(keep = false) {
    clearTaps();
    const top = keep ? list.scrollTop : 0;
    const lang = q('#onlineLocalLang')?.value;
    const term = search.value.trim().toLowerCase();
    const rows = [...results.values()].filter(item =>
      !options.clientFilter || localMatch(service.protocol, item, term, lang));
    submit.disabled = loading || stale;
    submit.textContent = loading ? '查询中…' : firstPage && options.clientFilter ? '刷新' : options.btnLabel;
    q('.online-total small').textContent = !firstPage ? '' :
      options.clientFilter && (term || lang) ? `${rows.length} / ${results.size}${next ? '+' : ''} 项` :
      count != null ? `${rows.length} / ${count} 项` : `${rows.length}${next ? '+' : ''} 项`;
    const saved = new Set(state.library.filter(t => !t.mime && t.source === service.key).map(t => t.voice));
    const html = rows.map(item => {
      const selected = item.voice === candidate?.voice;
      const add = service.protocol === 'elevenlabs' && item.can_add && item.public_owner_id;
      const added = adopted.get(item.voice);
      const done = added || (!add && saved.has(item.voice));
      const title = add ? added ? '已加入账号' : '加入账号并存为预设' : done ? '已存为预设' : '存为预设';
      const info = [added || item.voice, item.desc, item.author].filter(Boolean).join(' · ');
      return `<div class="option-row online-row${selected ? ' selected' : ''}">
        <button type="button" class="option-main" data-voice="${esc(item.voice)}" aria-pressed="${selected}">
          <span class="option-copy"><strong class="cut">${esc(item.name || item.voice)}</strong>
            <small class="cut">${esc(info)}</small></span>
          ${item.preview_url ? icon('headphones') : ''}
        </button>
        <button type="button" data-voice="${esc(item.voice)}" class="${add ? 'link online-add-account' : 'icon online-save-preset'}"
          aria-label="${title}" title="${title}" ${done ? 'disabled' : ''}>
          ${add ? title : icon(done ? 'check' : 'bookmark')}
        </button>
      </div>`;
    });
    if (error) html.push(`<small class="tone-error">${esc(error)}</small>`);
    if (next || (error && !stale)) {
      html.push(`<button type="button" class="btn soft online-more" ${loading ? 'disabled' : ''}>
        ${loading ? '加载中…' : error ? '重试' : '加载更多'}</button>`);
    } else if (!rows.length && !error) {
      const hint = loading ? '正在查询…' : firstPage ? '没有匹配的音色，试试其他关键词或条件。' : options.hint;
      html.push(`<small class="online-empty">${esc(hint)}</small>`);
    }
    list.innerHTML = html.join('');
    list.scrollTop = top;
  }

  // Keep the other candidate playing until the user actually starts a sample.
  function showSample(item) {
    if (sample?.voice === item?.voice && sample?.url === item?.preview_url) return;
    let reuse;
    if (previous && previous.voice === item?.voice && previous.url === item?.preview_url) {
      reuse = previous;
      previous = null;
    }
    if (sample?.player.active) {
      disposeSample(previous);
      previous = sample;
      previous.node.hidden = true;
      previous.node.querySelector('button').classList.remove('online-play');
    } else disposeSample(sample);
    sample = reuse;
    if (item.preview_url) {
      if (!sample) {
        const node = document.createElement('div');
        q('.online-audio').append(node);
        const body = { action: 'preview_sample', source: service.key, url: item.preview_url };
        const player = mountSample(node, { body, name: item.name || item.voice });
        sample = { node, player, voice: item.voice, url: item.preview_url };
      }
      sample.node.hidden = false;
      sample.node.querySelector('button').classList.add('online-play');
    }
    unwatch();
    unwatch = watchPlayback(q('.online-now'), () => sample?.player.active);
  }

  function renderChoice() {
    use.disabled = !candidate;
    const choice = q('.online-choice');
    const audio = q('.online-audio');
    audio.hidden = !candidate?.preview_url;
    choice.classList.toggle('no-sample', !candidate?.preview_url);
    if (!candidate) {
      choice.innerHTML = '<small>请选择一条在线音色</small>';
      return;
    }
    const { name, voice, desc, author, tag } = candidate;
    const id = adopted.get(voice) || voice;
    const detail = [tag, desc, author].filter(Boolean).join(' · ');
    choice.innerHTML = `<strong>${esc(name || id)}</strong>
      <small class="online-id">${esc(id)}</small>
      ${detail ? `<small class="online-desc">${esc(detail)}</small>` : ''}
      ${candidate.preview_url ? '' : '<small>暂无样音</small>'}`;
    showSample(candidate);
  }
  function pick(button) {
    const item = results.get(button.dataset.voice);
    if (!item || candidate === item || !valid() || writing) return;
    candidate = item;
    // Keep the event target alive for a native mouse dblclick.
    const old = list.querySelector('.selected');
    if (old) {
      old.classList.remove('selected');
      old.querySelector('.option-main').setAttribute('aria-pressed', 'false');
    }
    button.setAttribute('aria-pressed', 'true');
    button.parentElement.classList.add('selected');
    renderChoice();
  }
  function accept(id) {
    const item = id == null ? candidate : results.get(id);
    if (!item || !valid() || writing) return;
    const added = adopted.get(item.voice);
    close(added ? { ...item, voice: added, can_add: false } : item);
  }

  function action(button) {
    if (!valid() || writing) return;
    if (button.classList.contains('online-more')) return request(!!next);
    const item = results.get(button.dataset.voice);
    if (!item || adopted.has(item.voice)) return;
    save(item, button.classList.contains('online-add-account'));
  }
  function receipt(text, id, retry) {
    notice.textContent = text;
    if (id) {
      const field = document.createElement('input');
      field.readOnly = true;
      field.value = id;
      field.setAttribute('aria-label', '账号音色 ID');
      field.onclick = () => field.select();
      notice.append(field);
    }
    if (retry) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn';
      button.textContent = '仅保存预设';
      button.onclick = retry;
      notice.append(button);
    }
  }
  async function save(item, add, retryOnly = false) {
    if (writing || !valid()) return;
    const { name, voice } = item;
    const now = performance.now();
    if (recentWrite?.voice === voice && recentWrite.source === service.key &&
        recentWrite.add === add && now - recentWrite.at < 350) return;
    recentWrite = { voice, add, source: service.key, at: now };
    writing = panel.inert = true;
    const body = { action: add ? 'add_shared' : 'preset', source: service.key, name, voice };
    if (add) {
      body.public_owner_id = item.public_owner_id;
      if (hostRevision) {
        body.host_revision = hostRevision;
        body.target_model = service.model;
      }
    }
    receipt(add ? '正在加入账号并保存预设…' : '正在保存预设…');
    let submitted = false;
    try {
      const result = await libraryWrite(body, { valid, onSubmit: () => { submitted = true; } });
      if (!live()) return;
      if (result.changed || result.target_changed || !valid()) {
        conflict();
        receipt(add && result.voice ? '已加入原账号。连接已变更，未保存或选用，请复制原服务返回的 ID。' :
          '连接已变更，请核对原服务的预设。', result.voice);
        return;
      }
      if (add) {
        if (!result.voice) throw Error('未返回账号音色 ID。');
        adopted.set(voice, result.voice);
        receipt(result.unsaved ? '已加入账号，预设保存失败。请核对账号音色 ID。' : '已加入账号并存为预设。', result.voice,
          result.unsaved ? () => save({ name, voice: result.voice }, false, true) : null);
        if (candidate?.voice === voice) renderChoice();
      } else receipt('已存为预设 · ' + (name || voice));
      renderResults(true);
    } catch (err) {
      if (err.conflict) {
        conflict();
        receipt('设置已变更，本次操作已取消。');
      } else if (retryOnly) {
        receipt(err.message || '预设保存失败。', voice, () => save(item, false, true));
      } else {
        receipt(add && submitted ? err.message.replace('请重试', '请核对结果') + ' 请先核对账号音色库，避免重复加入。' : err.message);
      }
    } finally {
      writing = panel.inert = false;
    }
  }
}
