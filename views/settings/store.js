// Original text drafts stay in this tab only. They never go into browser storage.
const textDrafts = new Map();
const pages = { plans: '语音方案', studio: '声音库', general: '运行诊断', about: '关于' };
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
  conflict: false,
  deleting: false,
  allowReload: false,
  failed: false,
  pendingVoiceSave: null,
};
export const viewState = {
  page: '',
  dialogBack: undefined,
  studioScrollY: null,
  studioScrollRaf: 0,
  speaking: null,
  studioAdding: false,
  rosterExpanded: false,
  dockExpanded: false,
  exprFineTuneOpen: false,
  syncDock: null,
  exprController: null,
  aboutTarget: '',
  desk: null,
  generation: 0,
};

export { textDrafts, pages };
