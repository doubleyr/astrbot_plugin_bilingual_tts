import { $, dialog, dismiss, updateBackTop } from './components.js';
import { pages, syncState, viewState } from './store.js';
import { updateNotices } from './sync.js';
import { displayVoice, guardVoice } from './studio.js';
import { endSample } from './player.js';
import { drop } from './drag.js';
function showPage() {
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
    guardVoice(() => {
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
  }
  cancelAnimationFrame(viewState.studioScrollRaf);
  viewState.studioScrollY = null;
  if ($('#previewSlot')) $('#previewSlot').style.minHeight = '';
  viewState.desk = null;
  drop(true);
  endSample();
  if (dialog.open) dialog.close();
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
  if (viewState.page === 'studio') displayVoice();
  else {
    $('#previewSlot').replaceChildren();
    $('#auditionStage').replaceChildren();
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
