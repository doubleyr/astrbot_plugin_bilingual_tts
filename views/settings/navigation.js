import { $, dialog, dismiss, message, studio, updateBackTop } from './components.js';
import { isStudio, pages, syncState, viewState } from './store.js';
import { updateNotices } from './sync.js';
import { drop } from './drag.js';
// Plan editing and diagnostics work even if a voice asset is unavailable.
export let voiceTools;
export async function loadStudio() {
  try {
    voiceTools ??= await import('./studio.js');
    return voiceTools;
  } catch {
    message('声音面板加载失败。请检查网络，确认修改已保存后从侧栏重新打开设置。');
  }
}

async function showPage() {
  const id = location.hash.replace(/^#\/?/, '');
  const nextPage = Object.hasOwn(pages, id) ? id : 'plans';
  if (viewState.page === nextPage) return;
  $('#toneFilters[open]')?.close();
  const overlay = $('#toneAction');
  if (overlay) {
    location.replace('#/' + viewState.page);
    // Browser Back must offer the same unsaved-transcript choice as the close button.
    if (overlay.dataset.busy !== 'true') overlay.querySelector('#closeToneAction')?.click();
    return;
  }
  if (isStudio(viewState.page) && dialog.open) {
    // Keep supplier dialogs and their captured drafts together on browser Back.
    location.replace('#/' + viewState.page);
    dismiss();
    return;
  }
  if (isStudio(viewState.page)) voiceTools?.closeStudio();
  viewState.desk = null;
  drop(true);
  if (!isStudio(viewState.page)) voiceTools?.endSample();
  if (dialog.open) dialog.close();
  if (viewState.page === 'general') $('#general .runtimeBody').replaceChildren();
  viewState.page = nextPage;
  $('#toast').hidden = true;
  updateNotices();
  for (const key of Object.keys(pages)) {
    if (!isStudio(key)) $('#' + key).hidden = key !== viewState.page;
    const tab = $('[data-page="' + key + '"]');
    if (key === viewState.page) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  document.title = '更好的TTS · ' + pages[viewState.page];
  if (viewState.page === 'general') $('#general .runtime button').click();
  studio.hidden = !isStudio(nextPage);
  if (!studio.hidden) {
    studio.setAttribute('aria-label', pages[nextPage]);
    if (!voiceTools) studio.textContent = '正在加载' + pages[nextPage] + '…';
    const tools = voiceTools || await loadStudio();
    if (viewState.page !== nextPage) return;
    if (!tools) {
      studio.textContent = '未能加载声音面板。请在设置保存后从侧栏重新打开。';
      return;
    }
    tools.openStudio();
    updateNotices();
  }
  window.scrollTo(0, 0);
  updateBackTop();
}
window.addEventListener('hashchange', () => {
  if (syncState.baseline) showPage();
});

export { showPage };
