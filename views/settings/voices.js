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
import { addPlan, controlPlan, refresh } from './plans.js';
import { editVoice } from './editor.js';
import { status, tuning } from './tone-details.js';
import { $, action, confirmRemoval, dialog, esc, getPlan, icon, ok, openSet, popup, wave } from './components.js';

function deleteVoice(i, back) {
  const users = voiceUsers(i);
  const remove = () => {
    const [removed] = state.voices.splice(i, 1);
    for (const plan of state.plans) {
      if (plan.voice === i) plan.voice = -1;
      else if (plan.voice > i) plan.voice--;
    }
    users.forEach(refresh);
    viewState.desk = null;
    if (viewState.initialVoiceId === removed.id) viewState.initialVoiceId = state.voices[0]?.id;
    flushChanges();
  };
  confirmRemoval('声音', state.voices[i].name, users, remove, back);
}

function assignVoice(plan, index) {
  if (plan.voice === index) return;
  plan.voice = index;
  refresh(plan);
  flushChanges();
}

export function openPlan(id, voiceIndex) {
  const plan = getPlan(id);
  if (!plan && id !== 'new') return;
  if (plan && voiceIndex !== undefined) assignVoice(plan, voiceIndex);
  dialog.close();
  window.addEventListener('hashchange', () => {
    if (viewState.page !== 'plans') return;
    if (!plan) return addPlan(null, voiceIndex);
    if (!openSet.has(plan.id)) controlPlan(plan);
    const node = $('#list [data-id="' + plan.id + '"]');
    node?.querySelector('.fold')?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: 'start' });
  }, { once: true });
  location.hash = '/plans';
}

export function choosePlan(row) {
  popup('用于方案', `<div class="plan-picker">
    <div><strong>${esc(row.name)}</strong><small>${esc([row.service.name, tuning(row)].filter(Boolean).join(' · '))}</small></div>
    ${state.plans.map(plan =>
      `<label><input type="radio" name="targetPlan" data-bind="${plan.id}">
        <span class="fill"><strong>${esc(plan.name)}</strong>
          <small>当前声音 · ${esc(state.voices[plan.voice]?.name || '未选声音')}</small></span>
        <small>${status(plan)}</small></label>`).join('')}
    <label><input type="radio" name="targetPlan" data-bind="new">新建语音方案</label>
  </div>`, ok('选择方案'));
  const confirm = dialog.querySelector('[data-a=ok]');
  confirm.disabled = true;
  const picker = dialog.querySelector('.plan-picker');
  picker.onchange = e => {
    const id = e.target.dataset.bind;
    const plan = getPlan(id);
    confirm.disabled = false;
    confirm.textContent = plan ? (plan.voice === row.index ? '查看方案' : '应用到方案') : '继续新建方案';
    confirm.onclick = () => openPlan(id, row.index);
  };
  if (!state.plans.length) picker.querySelector('input').click();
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
      assignVoice(p, n);
      dialog.close();
    };
    row.querySelector('[data-a=modify]').onclick = () => editVoice(p, n, null, back);
    row.querySelector('[data-a=removeItem]').onclick = () => deleteVoice(n, back);
  });
}

export { deleteVoice, chooseSound };
