import { bounded, bridge } from './bridge.js';
import { message } from './components.js';
import { state, syncState, viewState } from './store.js';

// Keep search results, the first-page query and the current online choice in this tab only.
export const directories = new Map();
export const directoryConflict = '设置已变更，请刷新页面后重新选择语音服务。';

export function discover(query) {
  // Use the latest confirmed revision even when replaying a cached query after a key change.
  const body = query.source.startsWith('m:') ? { ...query, config_revision: syncState.revision.body } : query;
  return bounded(bridge.apiPost('library', body), 28000);
}

export function resetDirectory(source, protocol, reuseQuery = false) {
  const previous = directories.get(source)?.query;
  // Never replay a private library search or ID lookup automatically.
  const isPublic = ['public', 'licensed', 'shared', 'featured', 'prebuilt', 'system'].includes(previous?.scope);
  // Fish also treats a bare reference ID in the public search box as an exact lookup.
  const byId = protocol === 'fish_audio' && /^[0-9a-f]{32}$/i.test(previous?.query);
  const query = (reuseQuery && isPublic && !byId && previous) ||
    { action: 'discover', source, ...(protocol === 'minimax' ? { scope: 'system' } : {}) };
  directories.set(source, { query, items: [] });
}

export async function refreshDirectory(source) {
  const entry = directories.get(source);
  if (!entry?.query) return;
  try {
    const result = await discover(entry.query);
    // A new edit, deletion or manual search supersedes the request.
    if (directories.get(source) !== entry) return;
    if (result?.conflict) {
      directories.delete(source);
      return message(directoryConflict);
    }
    if (result?.error || !Array.isArray(result?.items)) throw Error();
    entry.items = result.items;
  } catch {
    if (directories.get(source) === entry) message('在线音色刷新失败，可在「在线搜索」重新查询。');
    return;
  }
  viewState.refreshTones?.(source);
}

export function updateProviders(providers) {
  if (!Array.isArray(providers)) return;
  const previous = state.providers || [];
  state.providers = providers;
  viewState.checkLibraryConnection?.();
  for (const old of previous) {
    const source = 'p:' + old.id;
    const cached = directories.get(source);
    if (!cached) continue;
    const live = providers.find(p => p.id === old.id);
    if (!live || live.protocol !== old.protocol || !live.revision) directories.delete(source);
    else if (live.revision !== old.revision) {
      if (!cached.query) {
        directories.delete(source);
        continue;
      }
      // A host revision can also mean a new endpoint. Never forward old search text to it.
      resetDirectory(source, live.protocol);
      directories.get(source).query.host_revision = live.revision;
      refreshDirectory(source);
    }
  }
}
