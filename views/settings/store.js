// Original text drafts stay in this tab only. They never go into browser storage.
const textDrafts = new Map();
const pages = { plans: '语音方案', studio: '声音库', general: '运行诊断', about: '关于' };
export let state;
export function loadState(data) {
  state = data;
  syncState.confirmedEnable = data.enabled;
}
// A persona and a session may share a name. Keep their IDs in separate maps.
export const targetIndex = {
  next: 0,
  personas: new Map(),
  sessions: new Map(),
};
export const syncState = {
  baseline: undefined,
  saving: false,
  revision: undefined,
  conflict: false,
  deleting: false,
  allowReload: false,
  failed: false,
  confirmedEnable: null,
  pendingVoiceSave: null,
};
// A service update can affect the draft, a directory and an open asset form.
export const connectionChecks = new Set();
export const viewState = {
  page: '',
  dialogBack: undefined,
  dockExpanded: false,
  refreshServices: null,
  refreshTones: null,
  pickerBack: null,
  onlineBack: null,
  assetBack: null,
  libraryBusy: false,
  audition: null,
  desk: null,
  generation: 0,
};

export { textDrafts, pages };
