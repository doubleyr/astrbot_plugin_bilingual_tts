const pages = { plans: '语音方案', studio: '我的声音', library: '音色库', general: '运行诊断', about: '关于' };
export let state;
export function loadState(data) {
  state = data;
  syncState.confirmedEnable = data.enabled;
  viewState.libraryCheckedAt = Date.now();
}
// A persona and a session may share a name. Keep their IDs in separate maps.
export const targetIndex = {
  next: 0,
  personas: new Map(),
  sessions: new Map(),
};
export const syncState = {
  baseline: undefined,
  savedModels: new Map(),
  saving: false,
  revision: undefined,
  conflict: false,
  deleting: false,
  allowReload: false,
  failed: false,
  confirmedEnable: null,
  pendingVoiceSave: null,
};
export const viewState = {
  page: '',
  dialogBack: undefined,
  initialVoiceId: undefined,
  dockExpanded: false,
  refreshServices: null,
  libraryCheckedAt: 0,
  checkLibraryConnection: null,
  transcriptDirty: false,
  audition: null,
  desk: null,
  generation: 0,
};

// Both routes share the same player, editor and service manager.
export const isStudio = page => page === 'studio' || page === 'library';
export { pages };
