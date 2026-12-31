import { $, dialog, dismiss, message, studio, updateBackTop } from './components.js';
import { pages, syncState, viewState } from './store.js';
import { updateNotices } from './sync.js';
import { drop } from './drag.js';
// Plan editing and diagnostics work even if a voice asset is unavailable.
export let voiceTools;
export async function loadStudio() {
  try {
    voiceTools ??= await import('./studio.js');
    return voiceTools;
  } catch {
    message('声音库加载失败。请检查网络，确认修改已保存后从侧栏重新打开设置。');
  }
}

async function showPage() {
  const id = location.hash.replace(/^#\/?/, '');
  const nextPage = Object.hasOwn(pages, id) ? id : 'plans';
  if (viewState.page === nextPage) return;
  // Browser Back unwinds the innermost task before leaving either entry point.
  const back = viewState.assetBack || viewState.pickerBack || viewState.onlineBack;
  const filter = $('#toneFilters[open]');
  if (viewState.libraryBusy || back || filter || (dialog.open &&
      (viewState.page === 'studio' || viewState.desk || viewState.dialogBack))) {
    location.replace('#/' + viewState.page);
    if (viewState.libraryBusy) return;
    if (back) back();
    else if (filter) filter.close();
    else dismiss();
    return;
  }
  if (viewState.page === 'studio') voiceTools?.closeStudio();
  viewState.desk = null;
  drop(true);
  if (viewState.page !== 'studio') voiceTools?.endSample();
  if (dialog.open) dialog.close();
  if (viewState.page === 'general') $('#general .runtimeBody').replaceChildren();
  viewState.page = nextPage;
  $('#toast').hidden = true;
  updateNotices();
  for (const key of Object.keys(pages)) {
    $('#' + key).hidden = key !== viewState.page;
    const tab = $('[data-page="' + key + '"]');
    if (key === viewState.page) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  document.title = '更好的TTS · ' + pages[viewState.page];
  if (viewState.page === 'general') $('#general .runtime button').click();
  if (viewState.page === 'studio') {
    if (!voiceTools) studio.textContent = '正在加载声音库…';
    const tools = voiceTools || await loadStudio();
    if (viewState.page !== 'studio') return;
    if (!tools) {
      studio.textContent = '未能加载声音库。请在设置保存后从侧栏重新打开。';
      return;
    }
    tools.displayVoice();
    updateNotices();
  }
  window.scrollTo(0, 0);
  updateBackTop();
}
window.addEventListener('hashchange', () => {
  if (syncState.baseline) showPage();
});

export { showPage };
