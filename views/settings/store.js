// Original text drafts stay in this tab only. They never go into browser storage.
const textDrafts = new Map();
const pages = { plans: '语音方案', studio: '声音库', cloning: '音色管理', general: '设置' };
export let state;
export function loadState(data) {
  state = data;
}
export const targetIndex = {
  next: undefined,
  people: undefined,
  labels: undefined,
  keys: undefined,
  details: undefined,
};
export const syncState = {
  baseline: undefined,
  saving: false,
  revision: undefined,
  legacyLists: undefined,
  legacyTargets: undefined,
  reviewLists: false,
  conflict: false,
  deleting: false,
  allowReload: false,
  savedSettings: undefined,
  requestedSettings: undefined,
  savingSettings: false,
  failed: false,
  retrySettings: false,
  pendingVoiceSave: null,
};
export const viewState = {
  page: '',
  toneVisit: null,
  dialogBack: undefined,
  studioScrollY: null,
  studioScrollRaf: 0,
  speaking: null,
  studioAdding: false,
  desk: null,
  generation: 0,
};

export { textDrafts, pages };
