import { bounded, bridge } from './bridge.js';
import { providerFor } from './models.js';
import { state, syncState, viewState } from './store.js';

// Keep search results and sample links in this tab only. A service change
// invalidates its directory without sending a search to the new connection.
export const directories = new Map();
export const directoryConflict = '设置已变更，请刷新页面后重新选择语音服务。';

export class HostedToneExpired extends Error {
  constructor() {
    super('托管服务已变更，临时在线音色已失效。请刷新页面后重新选择。');
  }
}

// The host may change without a plugin config change. A temporary ID must
// still belong to the directory that supplied it, even on the first save.
export async function liveHostedProvider(voice, origin) {
  const provider = providerFor(voice);
  const { tts_providers } = await bounded(bridge.apiGet('config', { providers_only: '1' }));
  const live = tts_providers?.find(p => p.id === voice.tts_provider_id);
  if (origin && (!live?.revision || live.revision !== origin.hostRevision ||
      live.protocol !== provider?.protocol || origin !== directories.get('p:' + voice.tts_provider_id)?.origin))
    throw new HostedToneExpired();
  if (!live || live.protocol !== provider?.protocol) throw Error('托管服务已停用或协议已变更，请刷新设置页');
  return live;
}

export function discardHostedDirectory(voice, origin) {
  const key = 'p:' + voice.tts_provider_id;
  // A late check must never clear a newer directory.
  if (!origin || directories.get(key)?.origin !== origin) return;
  directories.delete(key);
  if (viewState.checkLibraryConnection) viewState.checkLibraryConnection(true, key);
  else viewState.refreshServices?.();
}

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
