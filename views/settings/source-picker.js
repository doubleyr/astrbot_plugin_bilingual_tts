import { dialog, esc, help, icon, opt } from './components.js';
import { cloneProtocol, remoteSovits, controlsFor, usesText } from './models.js';
import { buildCatalog, cloneChoice, recordingFor } from './tones.js';
import { directories, directoryVersion, supportsDiscovery } from './voice-directory.js';
import { mountOnline } from './online-tones.js';
import { importRecording, mountCloudVoice } from './recording-forms.js';
import { saveTranscript } from './library-actions.js';
import { connectionChecks, state, viewState } from './store.js';

const lower = text => text.trim().toLowerCase();
const shortName = name => name?.split(' · ')[0];

// Keep aliases searchable without guessing language or gender from their names.
function choices(service) {
  if (!service) return [];
  const catalog = buildCatalog([service], directories);
  return Array.from(catalog.byKey.values()).filter(t => t.service?.key === service.key).map(t => {
    const names = [...new Set([
      t.name, ...t.presets.map(p => p.name), t.online?.name, t.builtin?.name, shortName(t.builtin?.name),
    ].filter(Boolean))];
    const terms = [...names, t.id, t.builtin?.tag, t.builtin?.meta, t.online?.language, ...t.languages, t.gender];
    return {
      id: t.id, names, search: terms.join(' ').toLowerCase(), builtin: t.builtin,
      temporary: !!t.online && !t.builtin && !t.presets.length && !t.family.length,
    };
  });
}

function sourceFields(service, path) {
  const canClone = ['instant', 'cloud'].includes(service?.profile.cloning);
  const localPath = !path && service?.protocol === 'gpt_sovits';
  return `<div class="source-label">
    <span class="gather"><label for="voiceId">${path ? '服务端参考音频路径' : '源音色'}</label>${help('tone')}</span>
    <div class="segments" id="toneMode" ${canClone ? '' : 'hidden'}>
      <button type="button" data-kind="id">${localPath ? '音频路径' : '音色 ID'}</button>
      <button type="button" data-kind="clip">克隆音色</button>
    </div>
  </div>
  <div class="source-picker">
    <div class="source-input">
      <input id="voiceId" type="text" autocomplete="off" maxlength="200" ${service ? '' : 'disabled'}
        ${path ? '' : 'role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="sourceList"'}
        aria-describedby="sourceStatus" placeholder="${path || localPath ? '填写 GPT-SoVITS 服务器上的音频路径' : '输入音色 ID 或搜索音色名称'}">
      <button type="button" id="sourceToggle" class="icon" aria-label="展开音色列表" ${service && !path ? '' : 'hidden'}>${icon('down')}</button>
    </div>
    <small id="sourceStatus" role="status"></small>
    <button type="button" class="link" id="useTypedId" hidden>按输入内容使用 ID</button>
    <div id="sourceMenu" hidden>
      <div id="sourceGroups" role="group" aria-label="音色分类"></div>
      <div id="sourceList" role="listbox" aria-label="可选音色"></div>
      <div class="source-actions">
        ${service && service.protocol !== 'gpt_sovits' ? '<button class="link" type="button" id="toneDefault">服务默认</button>' : ''}
        ${supportsDiscovery(service?.protocol) ? `<button type="button" class="link" id="sourceOnline">${icon('search')}在线搜索</button>` : ''}
      </div>
    </div>
    ${!service ? '<button type="button" class="link" id="sourceConnect"></button>' : ''}
    ${service?.protocol === 'volcengine' ? '<small>使用克隆音色时，填写火山控制台的 S_ 开头 Speaker ID，选择 seed-icl-2.0 模型。</small>' : ''}
  </div>
  <div id="recordingField" hidden>
    <div class="select-wrap"><select id="voiceRecording" aria-label="选择克隆音色"></select>${icon('down')}</div>
    <div id="recordingOptions"></div>
  </div>`;
}

export function mountSource(root, { draft, service, hasConnections, saved }) {
  const path = remoteSovits(controlsFor(draft));
  root.innerHTML = sourceFields(service, path);
  const get = selector => root.querySelector(selector);
  const input = get('#voiceId'), menu = get('#sourceMenu'), list = get('#sourceList');
  const toggle = get('#sourceToggle'), status = get('#sourceStatus'), manual = get('#useTypedId');
  const select = get('#voiceRecording'), options = get('#recordingOptions');
  const page = root.closest('.studio-page');
  const version = () => directoryVersion(service?.key);
  let knownVersion = version();
  const items = () => state.library.filter(t => t.mime);
  let rows = choices(service), shown = [], active = -1;
  let clipId = path ? '' : recordingFor(draft) || draft.picker?.clipId || '';
  let clips = !path && ['instant', 'cloud'].includes(service?.profile.cloning) && (draft.picker?.clips ?? !!clipId);
  const texts = draft.picker?.texts || new Map();
  const protocol = cloneProtocol(draft);
  let disposeCloud;
  if (clipId && draft.sample_id && !texts.has(clipId) && (saved || draft.sample_text != null)) texts.set(clipId, draft.sample_text || '');
  let source = draft.picker?.source || {
    text: draft.voice_id || '', id: draft.voice_id || '', version: draft.onlineVersion,
    useDefault: !path && !!draft.use_default_tone, missing: !!draft.tone_missing,
  };
  // The connection settings can explicitly detach the previous tone.
  if (draft.tone_missing && !source.unresolved && !source.missing) {
    source = { text: '', id: '', missing: true };
    clips = false;
    clipId = '';
  }
  if (path) source = { id: draft.voice_id || '', text: draft.voice_id || '' };
  let before, composing = false;
  const notify = () => root.dispatchEvent(new Event('input', { bubbles: true }));
  const temporary = row => row?.temporary ? version() : undefined;
  const matches = (row, value) => row.names.find(n => lower(n) === value);
  const groups = [...new Set(rows.map(row => row.builtin?.tag).filter(Boolean))];
  const featured = rows.some(row => row.builtin?.featured);
  let group = featured ? '精选' : '全部';
  const groupBox = get('#sourceGroups');
  groupBox.innerHTML = [...(featured ? ['精选'] : []), '全部', ...groups].map(name =>
    `<button type="button" data-group="${esc(name)}">${esc(name)}</button>`).join('');

  function showStatus() {
    const name = source.name || rows.find(row => row.id === source.id)?.names[0];
    status.textContent = !service ? '请先选择语音服务' :
      path ? '仅读取 GPT-SoVITS 服务器上的文件。' :
      source.useDefault ? '使用服务默认音色' :
      source.expired ? '连接已变化，请重新选择在线音色。' :
      source.missing ? '原音色不可用，请重新选择。' :
      source.unresolved ? '请选择对应音色，或确认使用输入的 ID。' :
      !source.id ? '' : name && !source.manual ? '已匹配 · ' + name + ' · ' + source.id :
      '将使用此 ID · ' + source.id;
    manual.hidden = !source.unresolved;
    input.setAttribute('aria-invalid', String(!!(source.unresolved || source.missing)));
  }

  function highlight(index) {
    list.children[active]?.classList.remove('focused');
    active = index;
    const node = list.children[active];
    if (!node) return input.removeAttribute('aria-activedescendant');
    node.classList.add('focused');
    input.setAttribute('aria-activedescendant', node.id);
    node.scrollIntoView({ block: 'nearest' });
  }
  function render(search) {
    const query = search ? lower(input.value) : '';
    const exact = rows.filter(row => row.id === input.value.trim());
    const named = query ? rows.filter(row => matches(row, query)) : [];
    const terms = query.split(/\s+/);
    const filtered = query ? rows.filter(row => terms.every(term => row.search.includes(term))) : rows.filter(row =>
      group === '全部' || (group === '精选' ? !row.builtin || row.builtin.featured : row.builtin?.tag === group));
    shown = query ? [...new Set([...exact, ...named, ...filtered])] : filtered;
    if (search) {
      // Only a full ID or an unambiguous name resolves automatically. A raw ID
      // explicitly typed by the user remains independent of a temporary result.
      const hit = exact[0] || (named.length === 1 && named[0]);
      const unresolved = !hit && !!query && shown.length > 0;
      source = {
        text: input.value, unresolved, id: unresolved ? '' : hit?.id || input.value.trim(),
        version: !exact.length ? temporary(hit) : undefined,
        name: hit && (matches(hit, query) || hit.names[0]),
      };
      showStatus();
    }
    groupBox.hidden = !!query || !groups.length;
    for (const button of groupBox.children)
      button.setAttribute('aria-pressed', String(button.dataset.group === group));
    list.innerHTML = shown.map((row, index) => {
      const label = (query && matches(row, query)) || row.names[0];
      return `<button type="button" role="option" tabindex="-1" id="sourceOption${index}"
        aria-selected="${source.id === row.id}" data-index="${index}">
        <strong>${esc(label)}</strong><small>${esc(row.id)}</small></button>`;
    }).join('') || '<small>没有匹配的音色</small>';
    highlight(-1);
    list.scrollTop = 0;
  }
  function expand(search = false) {
    if (menu.hidden) {
      before = source;
      rows = choices(service);
      menu.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      toggle.setAttribute('aria-label', '收起音色列表');
      viewState.pickerBack = revert;
    }
    render(search);
  }
  function close() {
    if (viewState.pickerBack === revert) viewState.pickerBack = null;
    if (menu.hidden) return;
    menu.hidden = true;
    toggle.setAttribute('aria-label', '展开音色列表');
    input.setAttribute('aria-expanded', 'false');
    highlight(-1);
  }
  function revert() {
    const changed = source !== before;
    source = before;
    close();
    paint();
    input.focus({ preventScroll: true });
    if (changed) notify();
  }
  function use(next) {
    const changed = clips || next.id !== source.id || !!next.useDefault !== !!source.useDefault ||
      !!source.unresolved || !!source.missing;
    source = { text: next.id, ...next };
    clips = false;
    close();
    paint();
    input.focus({ preventScroll: true });
    if (changed) notify();
  }
  function choose(row) {
    use({ id: row.id, name: row.names[0], version: temporary(row) });
  }
  toggle.onclick = () => {
    if (menu.hidden) expand(!!source.unresolved);
    else close();
    input.focus({ preventScroll: true });
  };
  groupBox.onclick = e => {
    const name = e.target.dataset.group;
    if (!name) return;
    group = name;
    render(false);
    input.focus({ preventScroll: true });
  };
  list.onclick = e => {
    const node = e.target.closest('[data-index]');
    if (node) choose(shown[node.dataset.index]);
  };
  manual.onclick = () => use({ id: input.value.trim(), manual: true });
  if (get('#toneDefault')) get('#toneDefault').onclick = () => use({ id: '', useDefault: true });
  input.addEventListener('compositionstart', () => { composing = true; });
  function type() {
    if (path) source = { id: input.value.trim(), text: input.value };
    else expand(true);
    notify();
  }
  input.addEventListener('compositionend', () => { composing = false; type(); });
  input.oninput = e => {
    e.stopPropagation();
    if (!composing && !e.isComposing) type();
  };
  input.onkeydown = e => {
    if (composing || e.isComposing || e.keyCode === 229 || path) return;
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      if (menu.hidden) expand();
      if (shown.length) highlight(e.key === 'ArrowDown' ? (active + 1) % shown.length :
        active <= 0 ? shown.length - 1 : active - 1);
    } else if (e.key === 'Enter' && !menu.hidden) {
      e.preventDefault();
      if (active >= 0) choose(shown[active]);
      else if (!source.unresolved) close();
    }
  };
  root.onkeydown = e => {
    if (!menu.hidden && e.key === 'Escape' && !composing && !e.isComposing) {
      e.preventDefault();
      revert();
    }
  };
  // Collapse after click dispatch so tapping controls below the in-flow list
  // cannot shift the target between pointerdown and pointerup.
  function outside(event) {
    if (!root.contains(event.target)) close();
  }
  dialog.addEventListener('click', outside);
  if (get('#sourceConnect')) {
    get('#sourceConnect').textContent = hasConnections ? '选择语音服务' : '添加语音服务';
    get('#sourceConnect').onclick = () => dialog.querySelector('#model').click();
  }

  if (get('#sourceOnline')) get('#sourceOnline').onclick = () => {
    const body = page.parentElement, footer = dialog.querySelector('.action');
    const offset = body.scrollTop;
    const host = document.createElement('div');
    host.id = 'editorOnline';
    body.append(host);
    close();
    page.hidden = footer.hidden = true;
    body.scrollTop = 0;
    function restore(key, item) {
      host.remove();
      if (!root.isConnected) return;
      page.hidden = footer.hidden = false;
      rows = choices(service);
      if (item && key === service.key) {
        const row = rows.find(row => row.id === item.voice);
        use({ id: item.voice, name: item.name, version: row ? temporary(row) : version() });
      }
      viewState.desk?.refreshHost?.();
      input.focus({ preventScroll: true });
      body.scrollTop = offset;
    }
    mountOnline(host, {
      services: [service], source: service.key, editor: true,
      cancel: restore, choose: restore,
    });
    host.querySelector('#toneSearch').focus({ preventScroll: true });
  };

  function changeClip(id) {
    clipId = id;
    clips = true;
    close();
    paint();
    notify();
  }
  select.oninput = event => event.stopPropagation();
  select.onchange = () => {
    if (select.value !== 'import') return changeClip(select.value);
    select.value = clipId;
    importRecording({ changed: paint, done(clip) {
      if (root.isConnected && items().some(t => t.id === clip.id)) changeClip(clip.id);
    } });
  };
  get('#toneMode').onclick = e => {
    if (!e.target.dataset.kind || clips === (e.target.dataset.kind === 'clip')) return;
    clips = !clips;
    close();
    paint();
    notify();
  };
  function recordingLabel(clip) {
    const file = clip.duration ? clip.duration + ' 秒' : clip.size ? Math.ceil(clip.size / 1024) + ' KB' : '';
    const label = usesText(protocol) && texts.has(clip.id)
      ? (texts.get(clip.id).trim() ? '即时克隆' : '待填原文')
      : cloneChoice(clip, service).label;
    return [clip.name, file, label].filter(Boolean).join(' · ');
  }
  function recordingOptions(clip) {
    const instant = service.profile.cloning === 'instant';
    if (!instant) {
      disposeCloud = mountCloudVoice({
        container: options, voice: { ...service.ref, id: draft.id }, recording: clip,
        done(item) {
          if (!root.isConnected || item.source !== service.key || clip.id !== clipId) return;
          rows = choices(service);
          use({ id: item.voice, name: item.name });
        },
      });
      return;
    }
    const required = usesText(protocol);
    const allowText = required || protocol === 'gpt_sovits';
    options.innerHTML = `<small>合成时会将录音${required ? '和原文' : ''}发送至「${esc(service.name)}」。</small>
      ${allowText ? `<label class="field">录音原文${required ? '（必填）' : '（可选）'}
        <textarea id="voiceTranscript" rows="3" maxlength="2000" placeholder="填写这段录音的内容"></textarea>
      </label><div class="source-actions">
        <small role="status">仅用于当前声音</small>
        <button type="button" class="link" id="saveToRecording">保存到录音</button>
      </div>` : ''}`;
    if (!allowText) return;
    const area = get('#voiceTranscript'), save = get('#saveToRecording');
    const note = options.querySelector('[role=status]');
    area.value = texts.get(clip.id) ?? clip.transcript ?? '';
    area.oninput = () => {
      texts.set(clip.id, area.value);
      select.selectedOptions[0].textContent = recordingLabel(clip);
      note.textContent = '仅用于当前声音';
    };
    save.onclick = async () => {
      if (viewState.libraryBusy) return;
      const value = area.value;
      dialog.inert = save.disabled = true;
      note.textContent = '保存中…';
      try {
        await saveTranscript(clip.id, value);
        note.textContent = area.value === value ? '已保存到录音' : '仅用于当前声音';
      } catch (error) {
        note.textContent = error.message || '原文保存失败，请重试。';
      } finally {
        dialog.inert = save.disabled = false;
      }
    };
  }

  function checkConnection() {
    if (!root.isConnected) return;
    if (knownVersion !== version()) {
      close();
      knownVersion = version();
      rows = choices(service);
    }
    if (source.version == null || source.version === version()) return;
    // A preset saved since the initial selection is no longer temporary.
    if (state.library.some(t => t.source === service?.key && t.voice === source.id)) {
      source = { ...source, version: undefined };
      return;
    }
    source = { text: '', id: '', expired: true, missing: true };
    input.value = '';
    showStatus();
    if (!clips) notify();
  }
  function paint() {
    disposeCloud?.();
    disposeCloud = null;
    options.replaceChildren();
    get('.source-picker').hidden = clips;
    get('#recordingField').hidden = !clips;
    get('label').htmlFor = clips ? select.id : input.id;
    for (const button of get('#toneMode').children) {
      const current = clips === (button.dataset.kind === 'clip');
      button.classList.toggle('on', current);
      button.setAttribute('aria-pressed', String(current));
    }
    input.value = source.text;
    showStatus();
    if (!clips) return;
    const available = items();
    const selected = available.find(t => t.id === clipId);
    select.innerHTML = opt('', clipId && !selected ? '录音不可用，请重新选择' : '选择已有录音', !selected) +
      available.map(clip => opt(clip.id, recordingLabel(clip), clip === selected)).join('') +
      opt('import', '＋ 导入录音', false);
    if (selected) recordingOptions(selected);
  }
  checkConnection();
  paint();
  connectionChecks.add(checkConnection);
  return {
    read() {
      const sample = clips && service.profile.cloning === 'instant' && select.value;
      const valid = clips || source.version == null || source.version === version();
      return {
        voice_id: clips || !valid ? '' : source.id,
        sample_id: sample || '', sample_text: sample ? get('#voiceTranscript')?.value.trim() || '' : '',
        use_default_tone: !clips && !!source.useDefault,
        tone_missing: !clips && (!valid || !!(source.unresolved || source.missing)),
        onlineVersion: !clips ? source.version : undefined,
      };
    },
    snapshot: () => ({ source, clips, clipId, texts }),
    get issue() {
      if (clips && !select.value) return '请先选择可用录音。';
      if (clips && service.profile.cloning === 'cloud') return '请先创建云端音色，或改用已有音色 ID。';
      if (!clips && (source.unresolved || source.expired)) return status.textContent;
      return '';
    },
    dispose() {
      close();
      disposeCloud?.();
      disposeCloud = null;
      dialog.removeEventListener('click', outside);
      connectionChecks.delete(checkConnection);
    },
  };
}
