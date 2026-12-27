import { matchesVoice, toneName, voiceSearch } from './voice-search.js';
import { state, viewState } from './store.js';
import {
  connectionName,
  controlsFor,
  impactedPlans,
  modelFor,
  modelUsers,
  providerFor,
  sourceKey,
  syncModels,
  uid,
  voiceDefaults,
  voiceUsers,
} from './models.js';
import { flushChanges } from './sync.js';
import { refresh } from './plans.js';
import { editVoice } from './editor.js';
import { displayVoice, renderShelf } from './studio.js';
import { endSample } from './player.js';
import { $, confirmRemoval, dialog, esc, icon, optionRow, popup, wave } from './components.js';
function detachConnection(model, draft) {
  const affected = modelUsers(model);
  state.models = state.models.filter((m) => m.id !== model.id);
  draft?.drafts?.delete('m:' + model.id);
  const targets = [...affected, ...(draft ? [draft] : [])];
  for (const v of targets) {
    if (v.active_custom_tts_id !== model.id) continue;
    v.active_custom_tts_id = '';
    v.voice_id = '';
    for (const k of ['sample_id', 'sample_text', 'tone_missing', 'use_default_tone', 'format', 'sample_rate', 'speed', 'volume', 'model_id']) delete v[k];
  }
  syncModels();
  renderShelf();
  impactedPlans(affected).forEach(refresh);
  flushChanges();
}
function deleteVoice(i, back, after = back) {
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
      viewState.studioAdding = false;
    } else if (state.test.voice > i) {
      state.test.voice--;
    }
    displayVoice();
    flushChanges();
  };
  confirmRemoval('声音', state.voices[i].name, users, remove, back, after);
}
function addFromSource(p, v, back) {
  const m = modelFor(v);
  if (!m && !providerFor(v)) return editVoice(p, undefined, null, back);
  editVoice(
    p,
    undefined,
    {
      id: uid(),
      name: '',
      active_custom_tts_id: m?.id || '',
      tts_provider_id: m ? '' : v.tts_provider_id,
      model_id: v.model_id,
      voice_id: '',
      ...(m ? voiceDefaults(m) : {}),
    },
    back
  );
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
    const title = m ? connectionName(m) : v.model;
    return `<section class="voice-group">
   <div class="source-label"><strong class="cut" title="${esc(title)}">${esc(title)}</strong>
   </div>
   ${indices
     .map((i) => {
       const voice = state.voices[i];
       const sub = controlsFor(voice) ? toneName(voice) : '需选语音服务';
       return optionRow('voice', i, selected === i, wave(i), voice.name, sub);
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
    btn.onclick = () => {
      p.voice = n;
      refresh(p);
      flushChanges();
      dialog.close();
    };
    const edit = row.querySelector('[data-a=modify]');
    edit.title = '为当前方案调音 · ' + state.voices[n].name;
    edit.setAttribute('aria-label', edit.title);
    edit.onclick = () => editVoice(p, n, null, back);
    row.querySelector('[data-a=removeItem]').onclick = () => deleteVoice(n, back);
  });
}

export { detachConnection, deleteVoice, addFromSource, chooseSound };
