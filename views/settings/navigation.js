import { $, dialog, dismiss, finish, ok, popup, updateBackTop } from './components.js';
import { pages, state, syncState, viewState } from './store.js';
import { updateNotices } from './sync.js';
import { displayVoice, guardVoice } from './studio.js';
import { endSample } from './player.js';
import { sourceKey } from './models.js';
import { clonePage } from './library.js';
import { drop } from './drag.js';
function showPage() {
  const id = location.hash.replace(/^#\/?/, '');
  const nextPage = Object.hasOwn(pages, id) ? id : 'plans';
  if (viewState.page === nextPage) return;
  const manager = $('#cloneManager');
  if (manager?.dataset.busy === 'true') {
    location.replace('#/' + viewState.page);
    return;
  }
  if (viewState.page === 'cloning' && viewState.toneVisit?.changed && nextPage !== viewState.toneVisit.page) {
    location.replace('#/cloning');
    if (!dialog.open) {
      popup(
        '放弃未保存的声音草稿？',
        `<p>返回${pages[viewState.toneVisit.page]}可以继续编辑。前往${pages[nextPage]}会放弃草稿。</p>`,
        ok('放弃并前往')
      );
      finish(() => {
        viewState.toneVisit = null;
        location.hash = '/' + nextPage;
      });
    }
    return;
  }
  $('#tonePicker')?.close();
  $('#cloneManager')?.dispatchEvent(new Event('dispose'));
  if (viewState.page === 'studio' && dialog.open) {
    // Keep supplier dialogs and their captured drafts together on browser Back.
    location.replace('#/studio');
    dismiss();
    return;
  }
  if (viewState.page === 'studio' && viewState.desk?.changed && !viewState.toneVisit) {
    location.replace('#/studio');
    guardVoice(() => {
      location.hash = '/' + nextPage;
    });
    return;
  }
  if (viewState.page === 'studio') {
    viewState.studioAdding = false;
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
  if (viewState.page === 'cloning')
    clonePage(viewState.toneVisit?.source || sourceKey(state.voices[state.test.voice]));
  for (const key of Object.keys(pages)) {
    $('#' + key).hidden = key !== viewState.page;
    const tab = $('[data-page="' + key + '"]');
    if (key === viewState.page) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  }
  document.title = '更好的TTS · ' + pages[viewState.page];
  if (viewState.page === 'studio') displayVoice();
  else {
    $('#previewSlot').replaceChildren();
    $('#auditionStage').replaceChildren();
  }
  if (viewState.toneVisit && viewState.page !== 'cloning') {
    const visit = viewState.toneVisit;
    viewState.toneVisit = null;
    if (visit.page === viewState.page) visit.resume();
  }
  window.scrollTo(0, 0);
  updateBackTop();
}
window.addEventListener('hashchange', () => {
  if (syncState.baseline) showPage();
});

export { showPage };
