import { bounded, bridge } from './bridge.js';
import { providerFor, sameKeyTarget, sourceKey } from './models.js';
import { state, syncState, viewState } from './store.js';

// Keep search results and sample links in this tab only. A service change
// invalidates its directory without sending a search to the new connection.
export const directories = new Map();
export const directoryConflict = '设置已变更，请刷新页面后重新选择语音服务。';

// The same directory owns search results and verified stars. Key the latter
// by the row object so a replacement with the same ID needs its own check.
export function directoryOrigin(source, hostRevision) {
  if (!directories.has(source))
    directories.set(source, { items: [], origin: { hostRevision, favorites: new WeakSet() } });
  return directories.get(source).origin;
}

// Discovery and bookmarks must both ignore edits that are not saved yet.
export function directConnectionReady(model, savedModels) {
  const saved = savedModels.find(m => m.id === model.id);
  return saved && !model.api_key && !!saved.has_api_key === !!model.has_api_key && sameKeyTarget(saved, model) &&
    saved.model === model.model && (saved.proxy || '') === (model.proxy || '');
}

// Verify at application time, including updates deferred during playback.
// A response from another connection must never replace this page's revision.
export function setLibrary(items) {
  const connections = new Map();
  let saved;
  function revision(source) {
    if (source.startsWith('p:')) return state.providers.find(p => p.id === source.slice(2))?.revision;
    if (!source.startsWith('m:') || syncState.conflict) return;
    const model = state.models.find(m => m.id === source.slice(2));
    saved ??= syncState.baseline ? JSON.parse(syncState.baseline).custom_tts_models : state.models;
    if (model && directConnectionReady(model, saved)) return syncState.revision.body;
  }
  for (const item of items) {
    const { source, favorite_revision } = item;
    if (!favorite_revision || !source || item.id || !item.favorite || item.favorite_stale) continue;
    if (!connections.has(source)) connections.set(source, revision(source));
    if (favorite_revision !== connections.get(source)) continue;
    const hostRevision = source.startsWith('p:') ? favorite_revision : undefined;
    directoryOrigin(source, hostRevision).favorites.add(item);
  }
  state.library = items;
}

export class OnlineToneExpired extends Error {
  constructor(reason) {
    super(reason + '，临时在线音色已失效。请刷新页面后重新选择。');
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
    throw new OnlineToneExpired('托管服务已变更');
  if (!live || live.protocol !== provider?.protocol) throw Error('托管服务已停用或协议已变更，请刷新设置页');
  return live;
}

// A direct configuration conflict doesn't identify which connection changed.
export function clearDirectDirectories() {
  for (const key of directories.keys()) if (key.startsWith('m:')) directories.delete(key);
}

export function discardOnlineDirectory(voice, origin) {
  const key = sourceKey(voice);
  // A late check must never clear a newer directory.
  if (!origin || directories.get(key)?.origin !== origin) return;
  if (key.startsWith('m:')) clearDirectDirectories();
  else directories.delete(key);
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
