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
export const viewState = {
  page: '',
  dialogBack: undefined,
  restoreDialogVoice: null,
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
