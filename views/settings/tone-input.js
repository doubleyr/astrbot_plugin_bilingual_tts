import { esc, icon } from './components.js';
import { state } from './store.js';
import { buildCatalog } from './tones.js';
import { directories } from './voice-directory.js';

export function toneInput(path) {
  return `<div class="tone-input">
    <input id="voiceId" type="text" maxlength="200" autocomplete="off" spellcheck="false"
      placeholder="${path ? '填写 GPT-SoVITS 服务器上的音频路径' : '输入音色 ID 或搜索音色名称'}"
      ${path ? '' : 'role="combobox" aria-label="音色 ID" aria-controls="knownTones" aria-expanded="false" aria-autocomplete="list"'}>
    ${path ? '' : `<button type="button" class="icon" aria-label="选择已有音色" aria-controls="knownTones" hidden>${icon('down')}</button>
      <div id="knownTones" role="listbox" aria-label="可用音色" hidden></div>`}
  </div>`;
}

// Only explicit selection replaces the typed ID. Names can be ambiguous or
// happen to match a different service ID, and IDs are case-sensitive.
export function bindToneInput(input, service) {
  const known = new Map();
  if (!service || !input.hasAttribute('role')) return () => undefined;
  const box = input.parentElement;
  const browse = box.querySelector('button');
  const list = box.querySelector('[role=listbox]');
  let options = [], index = -1, snapshot, library;
  // A connection update can replace the online directory while this form
  // stays open. Never apply a stale suggestion or replace a manually typed ID.
  function refresh() {
    const items = directories.get(service.key)?.items || null;
    if (snapshot === items && library === state.library) return;
    library = state.library;
    snapshot = items;
    known.clear();
    for (const row of buildCatalog([service], directories).byKey.values())
      if (row.id && !row.missing) known.set(row.id, row);
    browse.hidden = !known.size;
  }
  refresh();
  function close() {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    index = -1;
  }
  function show(query = '') {
    close();
    refresh();
    options = Array.from(known.values()).filter(row =>
      !query || [row.name, row.id, row.info].some(text => text.toLowerCase().includes(query)));
    if (!options.length) return;
    list.innerHTML = options.map(({ id, name }, i) =>
      `<button type="button" role="option" tabindex="-1" id="toneOption${i}" data-option="${i}" aria-selected="${id === input.value}" title="${esc(id)}">
        <span class="cut">${esc(name)}</span>${id === name ? '' : `<small class="cut">${esc(id)}</small>`}</button>`
    ).join('');
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    list.scrollTop = 0;
  }
  function pick(i) {
    refresh();
    if (!known.has(options[i].id)) return show();
    input.value = options[i].id;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus({ preventScroll: true });
    input.setSelectionRange(0, 0);
  }
  browse.onclick = () => {
    input.focus({ preventScroll: true });
    if (list.hidden) show();
    else close();
  };
  // Closing on blur changes the centered dialog's height between pointerdown
  // and click. Wait for the click so the adjacent control still receives it.
  box.closest('.studio-page').addEventListener('click', e => {
    if (!e.composedPath().includes(box)) close();
  });
  list.onmousedown = e => { if (e.target.closest('[data-option]')) e.preventDefault(); };
  list.onclick = e => {
    const button = e.target.closest('[data-option]');
    if (button) pick(button.dataset.option);
  };
  input.onclick = () => { if (list.hidden) show(); };
  input.addEventListener('input', () => {
    refresh();
    const id = input.value.trim();
    if (known.has(id)) close();
    else show(id.toLowerCase());
  });
  box.onkeydown = e => {
    if (e.isComposing) return;
    if (!list.hidden && e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.target !== input) return;
    if (e.key === 'Tab') return close();
    if (!list.hidden && e.key === 'Enter') {
      e.preventDefault();
      if (index >= 0 || options.length === 1) pick(Math.max(0, index));
      else close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    if (list.hidden) show();
    if (list.hidden) return;
    list.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
    index = Math.max(0, Math.min(options.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)));
    const option = list.children[index];
    input.setAttribute('aria-activedescendant', option.id);
    option.setAttribute('aria-selected', 'true');
    option.scrollIntoView({ block: 'nearest' });
  };
  return id => {
    refresh();
    return known.get(id);
  };
}
