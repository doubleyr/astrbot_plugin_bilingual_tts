import { matchesVoice, toneName, voiceSearch } from './voice-search.js';
import { state, viewState } from './store.js';
import {
  connectionName,
  controlsFor,
  modelFor,
  needsTone,
  sourceKey,
  serviceLabel,
  voiceUsers,
} from './models.js';
import { flushChanges } from './sync.js';
import { refresh } from './plans.js';
import { editVoice } from './editor.js';
import { endSample } from './player.js';
import { $, action, confirmRemoval, dialog, esc, icon, popup, wave } from './components.js';

function deleteVoice(i, back) {
  const users = voiceUsers(i);
  const remove = () => {
    state.voices.splice(i, 1);
    for (const plan of state.plans) {
      if (plan.voice === i) plan.voice = -1;
      else if (plan.voice > i) plan.voice--;
    }
    users.forEach(refresh);
    viewState.desk = null;
    if (state.test.voice === i) {
      endSample();
      state.test.voice = state.voices.length ? 0 : -1;
    } else if (state.test.voice > i) {
      state.test.voice--;
    }
    flushChanges();
  };
  confirmRemoval('声音', state.voices[i].name, users, remove, back);
}
function chooseSound(p) {
  const selected = p.voice;
  const back = () => chooseSound(p);
  const groups = new Map();
  state.voices.forEach((v, i) => {
    const k = sourceKey(v);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  });
  const rows = Array.from(groups.values(), (indices) => {
    const first = indices[0],
      v = state.voices[first],
      m = modelFor(v);
    const title = m ? connectionName(m) : serviceLabel(v);
    return `<section class="voice-group">
   <div class="source-label"><strong class="cut" title="${esc(title)}">${esc(title)}</strong>
   </div>
   ${indices
     .map((i) => {
       const voice = state.voices[i];
       const sub = controlsFor(voice) ? toneName(voice) : '需选语音服务';
       return `<div class="option-row ${selected === i ? 'selected' : ''}">
         <button class="option-main" data-voice="${i}" aria-pressed="${selected === i}">
           ${wave(i)}<span class="option-copy"><strong class="cut">${esc(voice.name)}</strong><small class="cut">${esc(sub)}</small></span>
         </button>
         <div class="option-tools">${action('modify', 'pen', '试听与调音 · ' + voice.name)}
           ${action('removeItem', 'bin', '删除声音「' + voice.name + '」')}</div>
       </div>`;
     })
     .join('')}</section>`;
  });
  popup(
    '选择声音',
    rows.length ? voiceSearch + rows.join('') + '<small class="empty-library" hidden>没有匹配的声音</small>' : '<small class="empty-library">还没有声音，添加后即可选用。</small>',
    `<button class="btn primary" id="create">${icon('plus')}添加声音</button>`
  );
  const search = dialog.querySelector('.voice-search');
  if (search) search.oninput = () => {
    const term = search.value.trim().toLowerCase();
    dialog.querySelectorAll('[data-voice]').forEach(btn => {
      btn.parentElement.hidden = !matchesVoice(state.voices[Number(btn.dataset.voice)], term);
    });
    dialog.querySelectorAll('.voice-group').forEach(group => {
      group.hidden = !group.querySelector('.option-row:not([hidden])');
    });
    dialog.querySelector('.empty-library').hidden = !!dialog.querySelector('.voice-group:not([hidden])');
  };
  $('#create').onclick = () => editVoice(p, undefined, null, back);
  dialog.querySelectorAll('[data-voice]').forEach((btn) => {
    const n = Number(btn.dataset.voice),
      row = btn.parentElement;
    const voice = state.voices[n];
    // Legacy GPT-SoVITS voices can still be repaired with the adjacent edit button.
    btn.disabled = controlsFor(voice)?.protocol === 'gpt_sovits' && needsTone(voice);
    btn.onclick = () => {
      p.voice = n;
      refresh(p);
      flushChanges();
      dialog.close();
    };
    row.querySelector('[data-a=modify]').onclick = () => editVoice(p, n, null, back);
    row.querySelector('[data-a=removeItem]').onclick = () => deleteVoice(n, back);
  });
}

export { deleteVoice, chooseSound };
