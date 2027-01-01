import { bounded, bridge } from './bridge.js';
import { $, message } from './components.js';
import { showConflict } from './sync.js';
import { directories, discardOnlineDirectory, setLibrary } from './voice-directory.js';
import { playbackActive } from './player.js';
import { state, syncState, viewState } from './store.js';

// The initial config and every library write already contain the local index.
// Never fetch recordings or contact a voice provider to refresh this list.
const interval = 60_000;
let panel, reading, pending;

function sameIndex(items) {
  const fields = [
    'id', 'name', 'source', 'voice', 'mime', 'size', 'transcript', 'favorite', 'favorite_revision', 'favorite_stale',
  ];
  return items.length === state.library.length &&
    items.every((item, i) => fields.every(key => item[key] === state.library[i][key]));
}

function showUpdate() {
  if (panel) panel.button.hidden = !pending;
}

// A star is local. Only adding an online ID needs a connection check.
// Removing the marker stays possible even if the service is gone.
export async function toggleFavorite(row, button) {
  const { clip, id: voice, name, onlineOrigin: origin } = row;
  const favorite = !row.favorite;
  const source = row.service?.key || row.source;
  const target = clip ? { id: clip.id } : { source, voice, name: name || voice };
  const body = { action: 'favorite', favorite, ...target };
  if (favorite && origin) {
    if (directories.get(source)?.origin !== origin) return message('在线音色已失效，请重新搜索。');
    if (source.startsWith('p:')) body.host_revision = origin.hostRevision || '';
    else body.config_revision = syncState.revision.body;
  }
  button.disabled = true;
  const before = state.library;
  try {
    const result = await bounded(bridge.apiPost('library', body));
    if (result?.conflict || result?.target_changed) {
      if (origin) discardOnlineDirectory(row.service.ref, origin);
      if (result.conflict) showConflict();
      return message('语音服务已变更，请重新搜索音色。');
    }
    if (!result?.items || result.error) throw Error(result?.error || '未收到收藏结果');
    // A second star or a recording write may already have updated the index.
    // In that case, merge only this marker, never restore older entries.
    if (state.library === before) libraryWritten(result.items);
    else {
      const match = item => clip ? item.id === clip.id : item.source === source && item.voice === voice;
      const items = state.library.filter(item => item.id || !match(item));
      const local = items.find(match);
      if (local) local.favorite = favorite;
      else if (favorite && !clip) {
        const star = result.items.find(match);
        if (star && !star.id) items.push(star);
      }
      libraryWritten(items);
    }
    panel?.refresh();
  } catch (err) {
    message(err.message || '收藏更新失败，请重试。');
  } finally {
    button.disabled = false;
  }
}

export function libraryWritten(items) {
  if (!Array.isArray(items)) throw Error('未收到音色库列表。');
  reading = pending = null;
  setLibrary(items);
  viewState.libraryCheckedAt = Date.now();
  $('#libraryWarning').hidden = true;
  showUpdate();
}

const editing = () => viewState.transcriptDirty || viewState.desk?.changed || $('dialog[open], #toneAction');

function applyUpdate(manual = false) {
  if (!pending || !panel || document.hidden) return;
  if (editing()) {
    if (manual) message('请先完成当前编辑或关闭面板，再更新音色库。');
    return;
  }
  const preservePlayback = playbackActive();
  if (preservePlayback && !manual) return;
  const previous = state.library;
  setLibrary(pending);
  // The selected recording may have been removed on another device. The
  // catalog can decline the merge while its player still owns that recording.
  if (panel.refresh({ preservePlayback }) === false) state.library = previous;
  else pending = null;
  showUpdate();
}

async function checkLibrary() {
  const now = Date.now();
  if (!panel || document.hidden || reading || now - viewState.libraryCheckedAt < interval) return;
  viewState.libraryCheckedAt = now;
  const token = {};
  reading = token;
  let result;
  try {
    result = await bounded(bridge.apiPost('library', { action: 'list' }));
  } catch {
    result = null;
  }
  if (reading !== token) return; // A newer write superseded this read.
  reading = null;
  if (result?.error || !Array.isArray(result?.items) ||
      !result.items.every(item => item && (item.mime ? item.id : item.source && item.voice))) {
    $('#libraryWarning').hidden = false;
    return;
  }
  $('#libraryWarning').hidden = true;
  pending = sameIndex(result.items) ? null : result.items;
  showUpdate();
  applyUpdate();
}

export function unbindLibraryRefresh() {
  panel = null;
}

export function bindLibraryRefresh(refresh) {
  const button = $('#libraryUpdate');
  if (!button || viewState.page !== 'library') return unbindLibraryRefresh();
  const entering = !panel;
  panel = { button, refresh };
  button.textContent = '音色库有更新';
  button.title = '应用最新列表';
  button.onclick = () => applyUpdate(true);
  showUpdate();
  if (entering) checkLibrary();
}

document.addEventListener('visibilitychange', checkLibrary);
