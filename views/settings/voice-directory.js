import { bounded, bridge } from './bridge.js';
import { state, syncState, viewState } from './store.js';

// Keep search results and sample links in this tab only. A service change
// invalidates its directory without sending a search to the new connection.
export const directories = new Map();
export const directoryConflict = '设置已变更，请刷新页面后重新选择语音服务。';

export function discover(query) {
  const body = query.source.startsWith('m:') ? { ...query, config_revision: syncState.revision.body } : query;
  return bounded(bridge.apiPost('library', body), 28000);
}

export function updateProviders(providers) {
  if (!Array.isArray(providers)) return;
  const previous = state.providers || [];
  state.providers = providers;
  const previousSize = directories.size;
  for (const old of previous) {
    const source = 'p:' + old.id;
    if (!directories.has(source)) continue;
    const live = providers.find(p => p.id === old.id);
    if (!live?.revision || live.protocol !== old.protocol || live.revision !== old.revision)
      directories.delete(source);
  }
  // The inline search and the audition beside it can use different providers.
  // Both must see the updated directory when they check their selections.
  viewState.checkLibraryConnection?.(directories.size !== previousSize);
}
