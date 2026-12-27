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
  $('#studioPicker[open]')?.close();
  const overlay = $('#cloneManager');
  if (overlay) {
    location.replace('#/' + viewState.page);
    if (overlay.dataset.busy !== 'true') overlay.close();
    return;
  }
  if (viewState.page === 'studio' && dialog.open) {
    // Keep supplier dialogs and their captured drafts together on browser Back.
    location.replace('#/studio');
    dismiss();
    return;
  }
  if (viewState.page === 'studio' && viewState.desk?.changed) {
    const pendingAbout = viewState.aboutTarget;
    viewState.aboutTarget = '';
    location.replace('#/studio');
    voiceTools.guardVoice(() => {
      if (nextPage === 'about' && pendingAbout) viewState.aboutTarget = pendingAbout;
      location.hash = '/' + nextPage;
    });
    return;
  }
  if (viewState.page === 'studio') {
    viewState.studioAdding = false;
    viewState.dockExpanded = false;
    viewState.exprController?.dispose();
    viewState.exprController = null;
    viewState.syncDock = null;
    studio.oninput = studio.onchange = null;
    studio.replaceChildren();
  }
  cancelAnimationFrame(viewState.studioScrollRaf);
  viewState.studioScrollY = null;
  viewState.desk = null;
  drop(true);
  voiceTools?.endSample();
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
  const targetId = viewState.page === 'about' ? viewState.aboutTarget : '';
  viewState.aboutTarget = '';
  if (targetId) {
    requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent('btts:about-jump', { detail: targetId }));
    });
  } else {
    window.scrollTo(0, 0);
  }
  updateBackTop();
}
function jumpToAbout(chapterId = 'about-no-api') {
  const overlay = $('#cloneManager');
  if (overlay) {
    if (overlay.dataset.busy === 'true') return;
    overlay.close();
  }
  // Restore before close/hashchange can rebuild the studio from saved data.
  if (dialog.open && viewState.page === 'studio') viewState.desk?.restoreDraft?.();
  if (dialog.open && viewState.restoreDialogVoice) {
    const restore = viewState.restoreDialogVoice;
    viewState.restoreDialogVoice = null;
    voiceTools.guardVoice(() => jumpToAbout(chapterId), restore());
    return;
  }
  if (dialog.open) {
    dialog.close();
    dialog.replaceChildren();
  }
  if (viewState.page === 'about') {
    window.dispatchEvent(new CustomEvent('btts:about-jump', { detail: chapterId }));
    return;
  }
  viewState.aboutTarget = chapterId;
  location.hash = '#/about';
}
window.addEventListener('hashchange', () => {
  if (syncState.baseline) showPage();
});

export { showPage, jumpToAbout };
