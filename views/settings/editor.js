import {
  $,
  action,
  confirmRemoval,
  dialog,
  errorBox,
  esc,
  field,
  finish,
  icon,
  mobile,
  numbered,
  ok,
  opt,
  popup,
} from './components.js';
import {
  connectionName,
  controlsFor,
  isCosy,
  modelFor,
  modelUsers,
  needsTone,
  providerFor,
  sharedModel,
  sourceKey,
  syncModels,
  toneName,
  uid,
  voiceDefaults,
  voiceUsers,
} from './models.js';
import { state, syncState, viewState } from './store.js';
import { flushChanges } from './sync.js';
import { refresh } from './plans.js';
import { bindStudio, displayVoice, renderShelf, studioPanel } from './studio.js';
import { endSample } from './player.js';
import { addFromSource, deleteVoice, detachConnection } from './voices.js';
import { pickTone } from './tones.js';
import { editHost, editModel, openConnectionPicker } from './connections.js';
function editVoice(p, i, draft, back) {
  const inline = viewState.page === 'studio';
  const keepY = inline ? (viewState.studioScrollY !== null ? viewState.studioScrollY : window.scrollY) : 0;
  if (inline) {
    viewState.studioScrollY = null;
    endSample();
    if (dialog.open) {
      dialog.close();
      dialog.replaceChildren();
    }
  }
  const root = inline ? $('#previewSlot') : dialog;
  const v = draft ||
    state.voices[i] || { id: uid(), name: '', active_custom_tts_id: '', tts_provider_id: '', voice_id: '' };
  const m = modelFor(v),
    controls = controlsFor(v),
    used = voiceUsers(i).length;

  const min = controls?.protocol === 'minimax' ? 0.5 : 0.25;
  const volumeSupported = ['fish_audio', 'minimax'].includes(controls?.protocol);
  const current = sourceKey(v);
  const missing = current && !controls;
  const connections = [
    ...state.models.map((model) => ({ key: 'm:' + model.id, name: connectionName(model), model })),
    ...state.providers.filter((o) => o.protocol).map((o) => ({ key: 'p:' + o.id, name: o.label || o.id })),
  ];
  const count = state.voices.filter((o) => sourceKey(o) === current).length;
  const host = providerFor(v);
  const currentObj = connections.find((o) => o.key === current);
  const currentLabel = missing
    ? (v.tts_provider_id || '原连接') + '（未找到）'
    : currentObj?.name || '请选择供应商';
  const source = `<div class="field connection">
  <div class="source-label"><label>供应商</label><button type="button" id="addModel" class="link">${icon('plus')}接入新 API</button></div>
  <div class="sound">
   <button type="button" class="select fill ${!current ? 'unfilled' : ''}" id="model" aria-haspopup="dialog">
    <span class="miniwave">${icon(m ? 'server' : 'layers')}</span>
    <span class="cut">${esc(currentLabel)}</span>
    ${current && !missing ? `<small>${esc(sharedModel(v) || '')}</small>` : ''}
    ${icon('down')}
   </button>
   ${m ? action('modify', 'pen', '编辑共享连接') : host ? action('modify', 'pen', '设置供应商模型') : ''}
  </div>
  ${
    !current && connections.length
      ? `<small>复用 API 地址和 Key</small><div class="quick-api">${connections
          .slice(0, 4)
          .map((o, n) => `<button type="button" class="cut" data-api="${n}">${esc(o.name)}</button>`)
          .join('')}</div>`
      : `<small>${missing ? '请重新选择供应商' : current ? esc(sharedModel(v) || '默认模型') + ' · ' + count + ' 个声音共用连接' + (host ? ' · AstrBot 后台托管' : '') : '还没有可用的连接，请先接入 API。'}</small>`
  }
 </div>`;

  // Speed uses a piece-wise linear slider [-100..100] so default 1x sits at exact 50% center!
  const speedToPos = (val) => {
    const x = Math.max(min, Math.min(2, Number(val)));
    return x <= 1 ? ((x - min) / (1 - min) - 1) * 100 : (x - 1) * 100;
  };
  const posToSpeed = (pos) => {
    const p = Number(pos);
    const raw = p <= 0 ? min + ((1 - min) * (p + 100)) / 100 : 1 + p / 100;
    return Math.round(raw * 100) / 100;
  };
  const snapMap = {
    speed: { def: 1, tol: 4, sym: true },
    volume: { def: 0, tol: 1, sym: false },
    pitch: { def: 0, tol: 0, sym: false },
  };
  const numeric = (label, id, lo, hi, step, unit) => {
    const cfg = snapMap[id],
      def = cfg.def;
    const raw = v[id];
    const cur = raw === '' || raw == null || !Number.isFinite(Number(raw)) ? def : Number(raw);
    const sMin = cfg.sym ? -100 : lo,
      sMax = cfg.sym ? 100 : hi,
      sStep = cfg.sym ? 0.5 : step;
    const sVal = cfg.sym ? speedToPos(cur) : cur;
    const pct = cfg.sym ? '50.00' : (((def - lo) / (hi - lo)) * 100).toFixed(2);
    const valPct = (((sVal - sMin) / (sMax - sMin)) * 100).toFixed(2);
    const atDef = Math.abs(cur - def) < 1e-6;
    return `<div class="field parameter">
   <div class="param-head">
    <div class="gather"><label for="${id}">${label}</label>
     <button type="button" class="snap-reset" title="恢复默认" aria-label="恢复${label}默认值" data-reset="${id}" data-def="${def}" ${atDef ? 'hidden' : ''}>恢复默认</button>
    </div>
    <span class="numeric"><input id="${id}" type="number" ${m ? 'required' : ''} step="${step}" min="${lo}" max="${hi}" placeholder="${def}" value="${esc(!m && (raw === '' || raw == null) ? '' : cur)}"><small>${unit}</small></span>
   </div>
   <div class="slider-wrap ${atDef ? 'at-default' : ''}" style="--def:${pct}%;--val:${valPct}%">
    <span class="snap-tick" aria-hidden="true" title="默认值 ${def}${unit}"></span>
    <input class="slider" type="range" aria-label="调节${label}" data-range="${id}" min="${sMin}" max="${sMax}" step="${sStep}" value="${esc(sVal)}">
   </div>
  </div>`;
  };
  const params = controls
    ? `<div id="direct">
  <div class="voice-params">
   ${numeric('语速', 'speed', min, 2, '.01', '×')}
   ${volumeSupported ? numeric('音量', 'volume', -20, 20, '.1', 'dB') : ''}
   ${controls.protocol === 'minimax' ? numeric('音调', 'pitch', -12, 12, 1, '') : ''}
  </div>
  ${
    controls.protocol === 'minimax'
      ? `<label class="field">情绪<div class="select-wrap"><select id="emotion">${['', 'happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm'].map((val, n) => opt(val, ['自动', '开心', '悲伤', '生气', '害怕', '厌恶', '惊讶', '平静'][n], v.emotion === val)).join('')}</select>${icon('down')}</div></label>`
      : controls.protocol === 'openai' && sharedModel(v).startsWith('tts-1')
        ? ''
        : field('情绪或风格', 'emotion', v.emotion, 120)
  }
  ${controls.protocol === 'mimo' ? '<small>MiMo 通过提示词调整语速。</small>' : ''}
 </div>`
    : '';
  const fields = `<section class="voice-fields">
 <div class="tuner-group">${source}
 <div class="voice-identity">${field('声音名称', 'voice-name', v.name, 255)}
 <div class="field"><label for="toneSelect">音色</label>
    <button class="select" type="button" id="toneSelect" aria-haspopup="dialog" ${controls ? '' : 'disabled'}><span class="cut"></span>${icon('down')}</button></div></div></div>
 ${
   controls
     ? `<div class="tuner-divider"></div><div class="tuner-group">${params}
 <small class="tune-note">工具模式可在保存的语速上微调 ±15%。手动指定的情绪保持固定。</small></div>`
     : ''
 }
 ${used ? '<small class="usage">保存后会同步到 ' + used + ' 个方案</small>' : ''}</section>`;
  if (inline) {
    $('#auditionStage').innerHTML = studioPanel(true, { name: v.name, isNew: i == null });
    root.innerHTML = `<div class="tuner-head">
    <strong class="tuner-title cut">${i == null ? '新建临时声音' : '调音参数'}</strong>
    <div class="gather tuner-status"><small id="voiceState"></small>
    <button type="button" class="link" id="resetVoice">${i == null ? '放弃' : '还原'}</button></div>
   </div>
   <div class="tuner-body">${fields}${errorBox}</div>
   <div class="voice-actions">
    ${i == null ? '<button type="button" id="continueVoice" class="link">保存并继续新建</button>' : '<button type="button" id="deleteVoice" class="btn danger-ghost">' + icon('bin') + '删除声音</button>'}
    <button type="button" id="saveVoice" class="btn primary">${icon('save')}保存声音</button>
   </div>`;
    root.style.minHeight = '';
    if (keepY > 0) {
      window.scrollTo(0, keepY);
      cancelAnimationFrame(viewState.studioScrollRaf);
      viewState.studioScrollRaf = requestAnimationFrame(() => {
        if (viewState.page === 'studio' && !dialog.open) window.scrollTo(0, keepY);
      });
    }
    $('#resetVoice').onclick = () => {
      if (i == null) viewState.studioAdding = false;
      viewState.desk = null;
      displayVoice();
    };
    if ($('#deleteVoice')) $('#deleteVoice').onclick = () => deleteVoice(i, () => dialog.close());
    $('#another').hidden = i == null;
  } else {
    popup(
      i == null ? '添加声音' : '试听与调音',
      `<div class="studio-page">${fields}${studioPanel(false)}</div>` + errorBox,
      ok(p ? '添加并选用' : '保存声音'),
      back
    );
  }
  root.querySelectorAll('[data-range]').forEach((slider) => {
    const id = slider.dataset.range,
      input = $('#' + id),
      wrap = slider.parentElement;
    const resetBtn = root.querySelector(`[data-reset="${id}"]`);
    const cfg = snapMap[id];
    const sMin = Number(slider.min),
      sMax = Number(slider.max);
    const syncSnap = (val) => {
      const num = val === '' || val == null || !Number.isFinite(Number(val)) ? cfg.def : Number(val);
      const sCur = cfg.sym ? speedToPos(num) : Math.max(sMin, Math.min(sMax, num));
      const vp = Math.max(0, Math.min(100, ((sCur - sMin) / (sMax - sMin)) * 100)).toFixed(2);
      wrap.style.setProperty('--val', vp + '%');
      const atDef = Math.abs(num - cfg.def) < 1e-6;
      wrap.classList.toggle('at-default', atDef);
      if (resetBtn) resetBtn.hidden = atDef;
    };
    slider.oninput = () => {
      if (cfg.sym) {
        let pos = Number(slider.value);
        if (Math.abs(pos) <= cfg.tol) {
          pos = 0;
          slider.value = '0';
        }
        const val = posToSpeed(pos);
        input.value = String(val);
        syncSnap(val);
      } else {
        let val = Number(slider.value);
        if (cfg.tol && Math.abs(val - cfg.def) <= cfg.tol) {
          val = cfg.def;
          slider.value = String(val);
        }
        input.value = String(val);
        syncSnap(val);
      }
    };
    input.oninput = () => {
      const num = input.value === '' || !Number.isFinite(Number(input.value)) ? cfg.def : Number(input.value);
      slider.value = String(cfg.sym ? speedToPos(num) : num);
      syncSnap(num);
    };
    if (resetBtn)
      resetBtn.onclick = () => {
        slider.value = String(cfg.sym ? 0 : cfg.def);
        input.value = String(cfg.def);
        syncSnap(cfg.def);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      };
  });
  if ($('#emotion')?.tagName === 'INPUT') $('#emotion').placeholder = '留空由模型决定';
  $('#voice-name').placeholder = '留空使用' + numbered('声音', state.voices, state.voices[i]);
  let missingTone = !!v.tone_missing,
    toneId = v.voice_id || '',
    sampleId = v.sample_id || '',
    sampleText = v.sample_text || '';
  const toneButton = $('#toneSelect');
  const paintTone = () => {
    const value = toneName({ ...v, tone_missing: missingTone, voice_id: toneId, sample_id: sampleId });
    toneButton.querySelector('span').textContent =
      value || (controls ? '选择音色 · 当前使用默认值' : '请先选择供应商');
    toneButton.classList.toggle('empty-tone', !value);
  };
  toneButton.addEventListener('refreshlabel', paintTone);
  paintTone();
  toneButton.onclick = () => {
    endSample();
    const draft = read();
    const scrollY = window.scrollY;
    pickTone(
      draft,
      (voice, sample, text) => {
        toneId = voice;
        sampleId = sample;
        sampleText = text;
        missingTone = false;
        paintTone();
        toneButton.dispatchEvent(new Event('input', { bubbles: true }));
      },
      () => {
        viewState.studioAdding = inline && i == null;
        if (inline) {
          viewState.desk = { id: draft.id, initial };
          $('#previewSlot').hidden = false;
          renderShelf();
        }
        if (inline) viewState.studioScrollY = scrollY;
        resume(draft);
      }
    );
  };
  const read = () => ({
    ...v,
    name: $('#voice-name').value,
    ...(controls
      ? {
          emotion: $('#emotion')?.value || '',
          pitch: $('#pitch')?.value,
          tone_missing: missingTone,
          voice_id: toneId,
          sample_id: sampleId,
          sample_text: sampleText,
          speed: $('#speed').value,
          volume: $('#volume')?.value,
        }
      : {}),
  });
  const resume = (d) => editVoice(p, i, d, back);
  const initial = inline && viewState.desk?.id === v.id ? viewState.desk.initial : state.voices[i] || v;
  const normNum = (val, def) => {
    if (val === '' || val == null) return String(def);
    const n = Number(val);
    return Number.isFinite(n) ? String(n) : String(val);
  };
  const signature = (o) => {
    const c = controlsFor(o),
      volOk = ['fish_audio', 'minimax'].includes(c?.protocol),
      isMini = c?.protocol === 'minimax';
    return JSON.stringify([
      String(o.name ?? '').trim(),
      sourceKey(o),
      !!o.tone_missing,
      String(o.voice_id ?? '').trim(),
      o.sample_id || '',
      o.sample_text || '',
      c ? normNum(o.speed, 1) : '',
      volOk ? normNum(o.volume, 0) : '',
      isMini ? normNum(o.pitch, 0) : '',
      c && !(c.protocol === 'openai' && sharedModel(o).startsWith('tts-1'))
        ? String(o.emotion ?? '').trim()
        : '',
    ]);
  };
  // 在同一份编辑草稿中，切换模型再返回时恢复该模型的音色参数。
  const choose = (d, key, model) => {
    const drafts = d.drafts || new Map();
    drafts.set(current, {
      tone_missing: d.tone_missing,
      emotion: d.emotion,
      pitch: d.pitch,
      model_id: d.model_id,
      voice_id: d.voice_id,
      sample_id: d.sample_id,
      sample_text: d.sample_text,
      speed: d.speed,
      volume: d.volume,
    });
    const defaults = model ? voiceDefaults(model) : { voice_id: '', speed: undefined, volume: undefined };
    resume({
      ...d,
      drafts,
      tone_missing: false,
      sample_id: '',
      sample_text: '',
      emotion: '',
      pitch: undefined,
      model_id: undefined,
      ...defaults,
      ...drafts.get(key),
      active_custom_tts_id: model?.id || '',
      tts_provider_id: key.startsWith('p:') ? key.slice(2) : '',
    });
  };
  const chooseConnection = (d) => {
    openConnectionPicker({
      current,
      onSelect: (key, cm) => {
        if (inline) dialog.close();
        choose(d, key, cm);
      },
      onAdd: () =>
        editModel(
          null,
          (model) => choose(d, 'm:' + model.id, model),
          () => chooseConnection(d)
        ),
      onEditModel: (cm) =>
        editModel(
          cm,
          () => chooseConnection(d),
          () => chooseConnection(d)
        ),
      onDeleteModel: (cm) =>
        confirmRemoval(
          '连接',
          cm.name,
          modelUsers(cm),
          () => detachConnection(cm, d),
          () => chooseConnection(d)
        ),
      onEditHost: (ch) => editHost(ch, d, () => chooseConnection(d)),
      back: () => resume(d),
    });
  };
  $('#model').onclick = () => chooseConnection(read());
  root.querySelectorAll('[data-api]').forEach(
    (btn) =>
      (btn.onclick = () => {
        const { key, model } = connections[btn.dataset.api];
        choose(read(), key, model);
        if (!mobile.matches) $('#voice-name').focus({ preventScroll: true });
      })
  );
  $('#addModel').onclick = () => {
    const d = read();
    editModel(
      null,
      (model) => choose(d, 'm:' + model.id, model),
      () => resume(d)
    );
  };
  if (host) {
    root.querySelector('[data-a=modify]').onclick = () => {
      const d = read();
      editHost(host, d, () => resume(d));
    };
  }
  if (m) {
    root.querySelector('[data-a=modify]').onclick = () => {
      const d = read();
      editModel(
        m,
        () => resume({ ...d, volume: d.volume ?? 0 }),
        () => resume(d)
      );
    };
  }
  const buildVoice = (saving = false) => {
    const warn = (reason) => {
      $('#error').textContent = reason;
      if (saving) $('#error').scrollIntoView({ block: 'nearest' });
      return false;
    };
    const d = read();
    if (!controls) return warn('请选择供应商或接入新 API');
    if (needsTone(d)) return warn('参考音频不可用，请重新选择音色或明确使用默认音色。');
    if (d.sample_id && !isCosy(d) && !['mimo', 'fish_audio'].includes(controls.protocol))
      return warn('请重新选择音色或先创建云端音色');
    if (d.sample_id && (isCosy(d) || controls.protocol === 'fish_audio') && !d.sample_text)
      return warn('请前往音色管理补充原文后重新选用');
    if (!$('#speed').checkValidity()) return warn('语速范围为 ' + min + ' 到 2，最多两位小数');
    if (volumeSupported && !$('#volume').checkValidity())
      return warn('音量范围为 -20 到 20 dB，最多一位小数');
    if ($('#pitch') && !$('#pitch').checkValidity()) return warn('音调应为 -12 到 12 的整数');
    $('#error').textContent = '';
    return {
      id: d.id,
      name: d.name.trim() || numbered('声音', state.voices, state.voices[i]),
      active_custom_tts_id: m ? m.id : '',
      tts_provider_id: m ? '' : d.tts_provider_id,
      voice_id: controls ? d.voice_id.trim() : '',
      ...(d.sample_id
        ? { sample_id: d.sample_id, ...(d.sample_text ? { sample_text: d.sample_text } : {}) }
        : {}),
      ...(!m && d.model_id && !state.hostModels.has(d.tts_provider_id) ? { model_id: d.model_id } : {}),
      ...(d.emotion.trim() ? { emotion: d.emotion.trim() } : {}),
      ...(d.pitch ? { pitch: Number(d.pitch) } : {}),
      ...(controls && d.speed !== '' ? { speed: Number(d.speed) } : {}),
      ...(volumeSupported && d.volume !== '' ? { volume: Number(d.volume) } : {}),
    };
  };
  bindStudio(buildVoice, read);
  $('#play').disabled = !controls;
  if (!controls) $('#playerNote').textContent = '选择供应商后即可试听。';
  const commit = () => {
    const voice = buildVoice(true);
    if (!voice) return false;
    const index = i ?? state.voices.length;
    state.voices[index] = voice;
    syncModels();
    if (p) p.voice = index;
    voiceUsers(index).forEach(refresh);
    viewState.desk = null;
    viewState.studioAdding = false;
    if (inline) syncState.pendingVoiceSave = voice;
    endSample();
    state.test.voice = index;
    displayVoice();
    flushChanges();
    if (back && i != null) {
      back();
      return false;
    }
  };
  if (inline) {
    viewState.desk = { id: v.id, i, initial, commit, changed: false };
    const update = () => {
      viewState.desk.changed = signature(read()) !== signature(initial) || !!root.querySelector(':invalid');
      if ($('#firstPlan'))
        $('#firstPlan').hidden = !!(
          state.plans.length ||
          i == null ||
          viewState.desk.changed ||
          syncState.failed ||
          syncState.saving ||
          !controls ||
          needsTone(v)
        );
      $('#error').textContent = '';
      $('#voiceState').textContent = i == null ? '未保存' : viewState.desk.changed ? '未保存' : '';
      $('#voiceState').classList.toggle('unsaved', i == null || viewState.desk.changed);
      if ($('#stageVoiceName'))
        $('#stageVoiceName').textContent =
          $('#voice-name').value.trim() || (i == null ? '临时新声音' : '未命名声音');
      if ($('#stageBadge')) {
        $('#stageBadge').hidden = i != null && !viewState.desk.changed;
        $('#stageBadge').textContent = i == null ? '临时 · 未保存' : '已修改 · 未保存';
      }
      $('#resetVoice').hidden = i != null && !viewState.desk.changed;
      $('#saveVoice').disabled = !controls || (!viewState.desk.changed && i != null);
      if ($('#continueVoice')) $('#continueVoice').disabled = !controls;
    };
    root.querySelector('.voice-fields').oninput = update;
    $('#saveVoice').onclick = commit;
    update();
  } else finish(commit);
  if ($('#continueVoice'))
    $('#continueVoice').onclick = () => {
      if (commit() === false) return;
      const added = state.voices[state.test.voice];
      viewState.studioAdding = true;
      addFromSource(null, added, back);
      const note = document.createElement('small');
      note.className = 'added-note';
      note.setAttribute('role', 'status');
      note.textContent = '已添加「' + added.name + '」，可继续添加同一供应商的声音。';
      $('#previewSlot .connection').after(note);
      $('#voice-name').focus({ preventScroll: true });
    };
}

export { editVoice };
