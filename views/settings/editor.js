import { editScope } from './bindings.js';
import { toneName } from './voice-search.js';
import {
  $,
  action,
  confirmRemoval,
  dialog,
  errorBox,
  esc,
  field,
  finish,
  help,
  icon,
  mobile,
  numbered,
  ok,
  opt,
  popup,
} from './components.js';
import {
  audioValues,
  controlsFor,
  effectiveProfile,
  isCosy,
  modelFor,
  modelUsers,
  needsTone,
  protocols,
  providerFor,
  sharedModel,
  sourceKey,
  syncModels,
  uid,
  voiceDefaults,
  voiceUsers,
} from './models.js';
import { state, syncState, viewState } from './store.js';
import { copyOrigin, flushChanges, updateFirstPlan } from './sync.js';
import { refresh } from './plans.js';
import { bindStudio, displayVoice, guardVoice, renderShelf, studioPanel } from './studio.js';
import { endSample } from './player.js';
import { addFromSource, deleteVoice, detachConnection } from './voices.js';
import { openLibrary } from './library.js';
import { audioFields, bindAudio } from './audio.js';
import { editHost, editModel, openConnectionPicker, serviceEntries } from './connections.js';
function editVoice(p, i, draft, back) {
  const inline = viewState.page === 'studio';
  viewState.restoreDialogVoice = null;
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
  const m = modelFor(v), controls = controlsFor(v);
  const original = state.voices[i];
  const scope = editScope(p, original, original ? voiceUsers(i) : [], {
    kind: '声音', rows: state.voices,
  });

  const profile = effectiveProfile(v);
  const min = profile?.speed_min ?? 0.25;
  const max = profile?.speed_max ?? 2;
  const volumeSupported = !!profile?.volume;
  const current = sourceKey(v);
  const missing = current && !controls;
  const connections = serviceEntries();
  const count = state.voices.filter((o) => sourceKey(o) === current).length;
  const host = providerFor(v);
  const currentObj = connections.find((o) => o.key === current);
  const currentLabel = missing
    ? m ? m.name + '（需重选协议）' : (v.tts_provider_id || '原服务') + '（未找到）'
    : currentObj?.name || (connections.length ? '请选择语音服务' : '添加语音服务');
  const source = `<div class="field connection">
  <div class="source-label"><label>语音服务</label></div>
  <div class="sound">
   <button type="button" class="select fill ${!current ? 'unfilled' : ''}" id="model" aria-haspopup="dialog">
    <span class="miniwave">${icon(m ? 'server' : 'layers')}</span>
    <span class="cut">${esc(currentLabel)}</span>
    ${icon('down')}
   </button>
   ${m ? action('modify', 'pen', '编辑语音服务') : host ? action('modify', 'pen', '设置语音服务模型') : ''}
  </div>
  ${
    !current && connections.length
      ? `<small>选用已有语音服务</small><div class="quick-api">${connections
          .slice(0, 4)
          .map((o, n) => `<button type="button" class="cut" data-api="${n}">${esc(o.name)}</button>`)
          .join('')}</div>`
      : `<small>${missing ? (m ? '原协议暂不支持。点右侧编辑按钮选择协议，或改用其他服务。' : '请重新选择语音服务') : current ? esc(sharedModel(v) || '默认模型') + ' · ' + count + ' 个声音共用' + (host ? ' · AstrBot 后台托管' : '') : '首次使用可选免费的 Edge TTS，无需填写密钥。'}</small>`
  }
 </div>`;

  // Speed uses a piece-wise linear slider [-100..100] so default 1x sits at exact 50% center!
  const speedToPos = (val) => {
    const x = Math.max(min, Math.min(max, Number(val)));
    if (x <= 1) return min >= 1 ? 0 : ((x - min) / (1 - min) - 1) * 100;
    return max <= 1 ? 0 : ((x - 1) / (max - 1)) * 100;
  };
  const posToSpeed = (pos) => {
    const p = Number(pos);
    const raw = p <= 0 ? min + ((1 - min) * (p + 100)) / 100 : 1 + ((max - 1) * p) / 100;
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
    if (!profile[id]) return '';
    const raw = v[id];
    const cur = raw === '' || raw == null || !Number.isFinite(Number(raw)) ? def : Number(raw);
    const display = cur === def ? '' : cur;
    if (!inline) return `<label class="field plan-num">${label}
      <span class="numeric"><input id="${id}" type="number" inputmode="decimal"
        min="${lo}" max="${hi}" step="${step}"
        placeholder="${def}" value="${esc(display)}"><small>${unit}</small></span>
    </label>`;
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
     <button type="button" class="snap-reset" title="恢复默认" aria-label="恢复${label}默认值" data-reset="${id}"  data-def="${def}" ${atDef ? 'hidden' : ''}>${icon('reset')}</button>
    </div>
    <span class="numeric"><input id="${id}" type="number"  inputmode="decimal" step="${step}" min="${lo}" max="${hi}" placeholder="${def}" value="${esc(display)}"><small>${unit}</small></span>
   </div>
   <div class="slider-wrap ${atDef ? 'at-default' : ''}" style="--def:${pct}%;--val:${valPct}%">
    <span class="snap-tick" aria-hidden="true" title="默认值 ${def}${unit}"></span>
    <input class="slider" type="range" aria-label="调节${label}" data-range="${id}"  min="${sMin}" max="${sMax}" step="${sStep}" value="${esc(sVal)}">
   </div>
  </div>`;
  };
  // A provider-specific fixed value on an existing voice remains editable.
  const fixedEmotion = String(v.emotion || '').trim();
  const fixedControl = fixedEmotion
    ? `<div class="field">
        <div class="param-head"><label for="fixedEmotion">服务固定语气</label>
          <button type="button" class="link" id="releaseEmotion">清除</button></div>
        <textarea id="fixedEmotion" rows="2" maxlength="120">${esc(fixedEmotion)}</textarea>
        <small>${profile?.emotion ? '按当前服务要求填写。' : '当前模型不支持此参数。'}清空并保存后恢复服务默认值。</small>
      </div>` : '';
  const extraSchema = controls ? state.extraSchemas?.[controls.protocol] || [] : [];
  const activeModelLow = String(sharedModel(v) || '').trim().toLowerCase();
  const activeFmt = audioValues(profile, v)?.format || '';
  const extraDisabled = (spec, fmt) => {
    if (
      spec.non_qwen3 &&
      controls?.protocol === 'dashscope' &&
      activeModelLow.startsWith('qwen') &&
      !activeModelLow.startsWith('qwen-audio')
    )
      return true;
    if (spec.only_models && !spec.only_models.includes(activeModelLow)) return true;
    if (spec.only_prefixes && !spec.only_prefixes.some((pf) => activeModelLow.startsWith(pf))) return true;
    if (spec.exclude_prefixes && spec.exclude_prefixes.some((pf) => activeModelLow.startsWith(pf))) return true;
    if (spec.only_format && fmt !== spec.only_format) return true;
    return false;
  };
  const vExtra = v.extra && typeof v.extra === 'object' ? v.extra : {};
  const renderExtraField = (spec) => {
    const dis = extraDisabled(spec, activeFmt);
    const val = vExtra[spec.key] ?? '';
    const id = 'extra-' + spec.key;
    const fmtAttr = spec.only_format ? ` data-only-format="${esc(spec.only_format)}"` : '';
    const head = `<div class="param-head"><div class="gather"><label for="${id}">${esc(spec.label)}</label><small class="extra-dis-tag"${dis ? '' : ' hidden'}>不支持</small></div></div>`;
    let ctrl = '';
    if (spec.type === 'bool') {
      const sv = val === true ? 'true' : val === false ? 'false' : '';
      ctrl = `<div class="select-wrap"><select id="${id}" data-extra="${esc(spec.key)}" data-extra-type="bool" ${dis ? 'disabled' : ''}>${opt('', '默认', sv === '')}${opt('true', '开启', sv === 'true')}${opt('false', '关闭', sv === 'false')}</select>${icon('down')}</div>`;
    } else if (spec.type === 'select') {
      ctrl = `<div class="select-wrap"><select id="${id}" data-extra="${esc(spec.key)}" data-extra-type="select" ${dis ? 'disabled' : ''}>${(spec.options || []).map(([ov, ol]) => opt(ov, ol, String(val) === ov)).join('')}</select>${icon('down')}</div>`;
    } else if (spec.type === 'textarea') {
      ctrl = `<textarea id="${id}" rows="2" maxlength="${spec.max_len || 1000}" data-extra="${esc(spec.key)}" data-extra-type="text" placeholder="${esc(spec.placeholder || '')}" ${dis ? 'disabled' : ''}>${esc(val)}</textarea>`;
    } else if (spec.type === 'int' || spec.type === 'float') {
      ctrl = `<input id="${id}" type="number" data-extra="${esc(spec.key)}" data-extra-type="${spec.type}" ${spec.min != null ? `min="${spec.min}"` : ''} ${spec.max != null ? `max="${spec.max}"` : ''} step="${spec.step ?? (spec.type === 'int' ? '1' : '0.01')}" placeholder="${esc(spec.placeholder || '')}" value="${esc(val)}" ${dis ? 'disabled' : ''}>`;
    } else {
      ctrl = `<input id="${id}" type="text" maxlength="${spec.max_len || 500}" data-extra="${esc(spec.key)}" data-extra-type="text" placeholder="${esc(spec.placeholder || '')}" value="${esc(val)}" ${dis ? 'disabled' : ''}>`;
    }
    return `<div class="field extra-field${spec.type === 'textarea' || spec.full ? ' full' : ''}" aria-disabled="${dis}"${fmtAttr}>${head}${ctrl}${spec.hint ? `<small>${esc(spec.hint)}</small>` : ''}</div>`;
  };
  const extraSection = extraSchema.length
    ? `<div class="protocol-options"><div class="gather"><strong>${esc(protocols[controls.protocol] || controls.protocol)} 参数</strong>
      <small class="extra-badge"></small></div>
      <div class="extra-grid">${extraSchema.map(renderExtraField).join('')}</div></div>`
    : '';
  const params = controls
    ? `<div id="direct">
  ${profile.speed || profile.volume || profile.pitch ? `<div class="voice-params">
   ${numeric('语速', 'speed', min, max, '.01', '×')}
   ${numeric('音量', 'volume', -20, 20, '.1', 'dB')}
   ${numeric('音调', 'pitch', -12, 12, 1, '')}
  </div>` : '<small>当前模型使用固定语速、音量和音调。</small>'}
  ${inline ? '<div id="phonePreview"></div>' : ''}
  <details class="extra-params voice-advanced">
    <summary>高级设置<small></small></summary>
    <div class="voice-options-extra">
     ${fixedControl}
     ${audioFields(profile, v)}
     ${extraSection}
    </div>
  </details>
 </div>`
    : '';
  const fields = `<section class="voice-fields">${scope.note}
 <div class="tuner-group">
 ${inline ? `<div class="field voice-switch"><label for="switchVoice">切换声音</label>
   <div class="sound">
    <button type="button" id="switchVoice" class="select fill" aria-haspopup="dialog" aria-controls="studioPicker"><span class="cut"></span>${icon('down')}</button>
    <input id="voice-name" aria-label="声音名称" maxlength="255" value="${esc(v.name || '')}" hidden>
    <button type="button" id="renameVoice" class="icon" aria-label="修改声音名称" title="修改声音名称">${icon('pen')}</button>
   </div></div>` : field('声音名称', 'voice-name', v.name, 255)}
 ${source}
 <div class="voice-identity">
 <div class="field"><div class="gather"><label for="toneSelect">音色</label>${help('tone')}</div>
    <button class="select" type="button" id="toneSelect" aria-haspopup="dialog" ${controls ? '' : 'disabled'}><span class="cut"></span>${icon('down')}</button></div></div></div>
 ${
   controls
     ? `<div class="tuner-divider"></div><div class="tuner-group">${params}</div>`
     : ''
 }
 </section>`;
  if (inline) {
    viewState.audition?.dispose();
    viewState.audition = null;
    viewState.syncDock = null;
    $('#auditionStage').innerHTML = studioPanel(true, { name: v.name, isNew: i == null });
    root.innerHTML = `<div class="tuner-head">
    <strong class="tuner-title cut">${i == null ? '新建临时声音' : '调音参数'}</strong>
    <div class="gather tuner-status"><small id="voiceState"></small>
    <button type="button" class="link" id="resetVoice">${i == null ? '放弃' : '还原'}</button></div>
   </div>
   <div class="tuner-body">${fields}${errorBox}</div>
   <div class="voice-actions">
    ${i == null ? '<button type="button" id="continueVoice" class="link">保存并继续新建</button>' : '<button type="button" id="deleteVoice" class="btn danger-ghost">' + icon('bin') + '删除声音</button>'}
    <button type="button" class="icon" id="tunerTop" aria-label="回顶试听" title="回顶试听">${icon('up')}</button>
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
    $('#tunerTop').onclick = () => $('#backTop').click();
    $('#resetVoice').onclick = () => {
      if (i == null) {
        guardVoice(() => {
          viewState.studioAdding = false;
          viewState.desk = null;
          displayVoice();
        });
        return;
      }
      viewState.desk = null;
      displayVoice();
    };
    if ($('#deleteVoice')) $('#deleteVoice').onclick = () => {
      const d = readDraft();
      deleteVoice(i, () => resume(d), () => dialog.close());
    };
    $('#another').hidden = i == null;
  } else {
    popup(
      i == null ? '添加声音' : '试听与调音',
      `<div class="studio-page">${fields}${studioPanel(false)}</div>` + errorBox,
      ok(p ? (original ? '保存到当前方案' : '添加并选用') : '保存声音'),
      back
    );
  }
  if (controls) {
    bindAudio(root, profile, v);
    const fmtEl = root.querySelector('#audioFormat');
    const syncFormatExtras = () => {
      const curFmt = fmtEl?.value || '';
      root.querySelectorAll('.extra-field[data-only-format]').forEach((box) => {
        const reqFmt = box.dataset.onlyFormat;
        const spec = extraSchema.find((s) => s.key === box.querySelector('[data-extra]')?.dataset.extra);
        const dis = spec ? extraDisabled(spec, curFmt) : curFmt !== reqFmt;
        box.setAttribute('aria-disabled', String(dis));
        const inp = box.querySelector('[data-extra]');
        if (inp) inp.disabled = dis;
        const tag = box.querySelector('.extra-dis-tag');
        if (tag) tag.hidden = !dis;
      });
    };
    if (fmtEl) fmtEl.addEventListener('input', syncFormatExtras);
    syncFormatExtras();
  }
  for (const [id, { def }] of Object.entries(snapMap)) {
    const input = root.querySelector('#' + id);
    if (input) input.onblur = () => {
      if (input.valueAsNumber === def) input.value = '';
    };
  }
  root.querySelectorAll('[data-range]').forEach((slider) => {
    if (slider.disabled) return;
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
        if (wrap.hasAttribute('data-held') && Math.abs(pos) <= cfg.tol) {
          pos = 0;
          slider.value = '0';
        }
        const val = posToSpeed(pos);
        input.value = Number(val) === cfg.def ? '' : String(val);
        syncSnap(val);
      } else {
        let val = Number(slider.value);
        if (wrap.hasAttribute('data-held') && cfg.tol && Math.abs(val - cfg.def) <= cfg.tol) {
          val = cfg.def;
          slider.value = String(val);
        }
        input.value = Number(val) === cfg.def ? '' : String(val);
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
        input.value = '';
        syncSnap(cfg.def);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      };
  });
  const release = root.querySelector('#releaseEmotion');
  if (release) release.onclick = () => {
    const input = root.querySelector('#fixedEmotion');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  $('#voice-name').placeholder = '留空使用' + numbered('声音', state.voices, state.voices[i]);
  let useDefault = !!v.use_default_tone,
    missingTone = !!v.tone_missing,
    toneId = v.voice_id || '',
    sampleId = v.sample_id || '',
    sampleText = v.sample_text || '';
  const toneButton = $('#toneSelect');
  const paintTone = () => {
    const value = toneName({ ...v, use_default_tone: useDefault, tone_missing: missingTone, voice_id: toneId, sample_id: sampleId });
    toneButton.querySelector('span').textContent =
      controls ? value : '请先选择语音服务';
    toneButton.classList.toggle('empty-tone', !controls || (!useDefault && !toneId && !sampleId));
  };
  toneButton.addEventListener('refreshlabel', paintTone);
  paintTone();
  function applyTone(voice, sample, text) {
    useDefault = !voice && !sample;
    toneId = voice;
    sampleId = sample;
    sampleText = text;
    missingTone = false;
    paintTone();
    toneButton.dispatchEvent(new Event('input', { bubbles: true }));
  }
  toneButton.onclick = () => {
    endSample();
    const draft = read();
    openLibrary({source: sourceKey(draft), draft, apply: applyTone});
  };
  toneButton.addEventListener('missing', () => {
    useDefault = false;
    missingTone = true;
    sampleId = sampleText = toneId = '';
    paintTone();
    toneButton.dispatchEvent(new Event('input', { bubbles: true }));
  });
  if (inline) {
    const name = $('#voice-name'), pick = $('#switchVoice'), pen = $('#renameVoice');
    let before;
    function finishName() {
      name.hidden = true;
      pick.hidden = false;
      pen.setAttribute('aria-pressed', 'false');
    }
    pick.onclick = () => $('#quickVoice').click();
    pen.onmousedown = e => e.preventDefault();
    pen.onclick = () => {
      if (!name.hidden) return name.blur();
      before = name.value;
      pick.hidden = true;
      name.hidden = false;
      pen.setAttribute('aria-pressed', 'true');
      name.focus({ preventScroll: true });
      name.select();
    };
    name.onblur = finishName;
    name.onkeydown = e => {
      if (e.isComposing || !['Enter', 'Escape'].includes(e.key)) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        name.value = before;
        name.dispatchEvent(new Event('input', { bubbles: true }));
      }
      name.blur();
      pick.focus({ preventScroll: true });
    };
  }
  const readExtra = () => {
    const out = {};
    root.querySelectorAll('[data-extra]').forEach((el) => {
      if (el.disabled) return;
      const key = el.dataset.extra;
      const kind = el.dataset.extraType;
      const raw = el.value;
      if (raw === '' || raw == null) return;
      if (kind === 'bool') {
        if (raw === 'true' || raw === 'false') out[key] = raw === 'true';
      } else if (kind === 'int' || kind === 'float') {
        const num = Number(raw);
        if (Number.isFinite(num)) out[key] = num;
        else out[key] = raw;
      } else {
        const s = raw.trim();
        if (s) out[key] = s;
      }
    });
    return out;
  };
  const advanced = root.querySelector('.voice-advanced');
  if (advanced) {
    const describe = () => {
      const count = Object.keys(readExtra()).length;
      const badge = advanced.querySelector('.extra-badge');
      if (badge) badge.textContent = count ? '已设 ' + count + ' 项' : '全部默认';
      advanced.querySelector('summary small').textContent = [
        (advanced.querySelector('#audioFormat')?.value || activeFmt).toUpperCase(),
        advanced.querySelector('#fixedEmotion')?.value.trim() && '固定语气',
        count && '自定义参数',
      ].filter(Boolean).join(' · ');
    };
    advanced.addEventListener('input', describe);
    describe();
  }
  const read = () => ({
    ...v,
    name: $('#voice-name').value,
    ...(controls
      ? {
          emotion: root.querySelector('#fixedEmotion')?.value.trim() || '',
          pitch: profile.pitch ? $('#pitch')?.value : undefined,
          tone_missing: missingTone,
          use_default_tone: useDefault,
          voice_id: toneId,
          sample_id: sampleId,
          sample_text: sampleText,
          speed: profile.speed ? ($('#speed').value || '1') : undefined,
          volume: profile.volume ? ($('#volume').value || '0') : undefined,
          format: $('#audioFormat').value,
          sample_rate: Number($('#sampleRate').value),
          extra: readExtra(),
        }
      : {}),
  });
  // A fixed format or disabled slider is an effective playback value.
  // Keep its original preference when moving the draft between dialogs.
  function retainPreferences(voice, saved) {
    if (!profile || !saved || sourceKey(saved) !== sourceKey(voice)) return voice;
    // A disabled protocol option still belongs to this service. It must not
    // make an untouched form dirty or disappear on a rename.
    for (const el of root.querySelectorAll('[data-extra]:disabled')) {
      const key = el.dataset.extra;
      if (saved.extra?.[key] != null) (voice.extra ??= {})[key] = saved.extra[key];
    }
    const effective = audioValues(profile, saved);
    if (voice.format === effective.format && voice.sample_rate === effective.sample_rate) {
      for (const key of ['format', 'sample_rate']) {
        if (saved[key] != null) voice[key] = saved[key];
        else if (host) delete voice[key];
      }
    }
    for (const key of ['speed', 'volume', 'pitch'])
      if (!profile[key] && saved[key] != null) voice[key] = saved[key];
    return voice;
  }
  const readDraft = () => retainPreferences(read(), v);
  const resume = (d) => editVoice(p, i, d, back);
  const connectionDraft = () => {
    const d = readDraft();
    // Service dialogs replace the controls. A guide link may leave the entire
    // dialog stack, so keep a direct way to reconstruct this exact draft.
    if (inline) viewState.desk.restoreDraft = () => resume(d);
    else viewState.restoreDialogVoice = () => resume(d);
    return d;
  };
  const initial = inline && viewState.desk?.id === v.id ? viewState.desk.initial : original || v;
  const normNum = (val, def) => {
    if (val === '' || val == null) return String(def);
    const n = Number(val);
    return Number.isFinite(n) ? String(n) : String(val);
  };
  const normExtra = (ex) => {
    if (!ex || typeof ex !== 'object') return {};
    const keys = Object.keys(ex).filter((k) => ex[k] !== '' && ex[k] !== undefined).sort();
    const res = {};
    for (const k of keys) res[k] = typeof ex[k] === 'string' ? ex[k].trim() : ex[k];
    return res;
  };
  const signature = (o) => {
    const caps = effectiveProfile(o);
    return JSON.stringify([
      String(o.name ?? '').trim(),
      sourceKey(o),
      !!o.tone_missing,
      !!o.use_default_tone,
      String(o.voice_id ?? '').trim(),
      o.sample_id || '',
      o.sample_text || '',
      audioValues(caps, o),
      caps?.speed ? normNum(o.speed, 1) : '',
      caps?.volume ? normNum(o.volume, 0) : '',
      caps?.pitch ? normNum(o.pitch, 0) : '',
      String(o.emotion ?? '').trim(),
      normExtra(o.extra),
    ]);
  };
  // 在同一份编辑草稿中，切换模型再返回时恢复该模型的音色参数。
  const choose = (d, key, model) => {
    const drafts = d.drafts || new Map();
    drafts.set(sourceKey(d), {
      tone_missing: d.tone_missing,
      use_default_tone: d.use_default_tone,
      emotion: d.emotion,
      pitch: d.pitch,
      model_id: d.model_id,
      voice_id: d.voice_id,
      sample_id: d.sample_id,
      sample_text: d.sample_text,
      format: d.format,
      sample_rate: d.sample_rate,
      speed: d.speed,
      volume: d.volume,
      extra: d.extra ? { ...d.extra } : {},
    });
    const defaults = model ? voiceDefaults(model) : { voice_id: '', speed: undefined, volume: undefined };
    resume({
      ...d,
      drafts,
      tone_missing: false,
      use_default_tone: false,
      sample_id: '',
      sample_text: '',
      emotion: '',
      pitch: undefined,
      model_id: undefined,
      format: undefined,
      sample_rate: undefined,
      extra: {},
      ...defaults,
      ...drafts.get(key),
      active_custom_tts_id: model?.id || '',
      tts_provider_id: key.startsWith('p:') ? key.slice(2) : '',
    });
  };
  const addConnection = (d, cancel) =>
    editModel(null, model => choose(d, 'm:' + model.id, model), cancel, d);
  const chooseConnection = (d) => {
    openConnectionPicker({
      current: sourceKey(d),
      onSelect: (key, cm) => {
        if (inline) dialog.close();
        choose(d, key, cm);
      },
      onAdd: () => addConnection(d, () => chooseConnection(d)),
      onEditModel: (cm) =>
        editModel(
          cm,
          () => chooseConnection(d),
          () => chooseConnection(d),
          d
        ),
      onDeleteModel: (cm) =>
        confirmRemoval(
          '语音服务',
          cm.name,
          modelUsers(cm),
          () => detachConnection(cm, d),
          () => chooseConnection(d)
        ),
      onEditHost: (ch) => editHost(ch, d, () => chooseConnection(d)),
      back: () => resume(d),
    });
  };
  $('#model').onclick = () => {
    const draft = connectionDraft();
    if (connections.length) chooseConnection(draft);
    else addConnection(draft, () => resume(draft));
  };
  root.querySelectorAll('[data-api]').forEach(
    (btn) =>
      (btn.onclick = () => {
        const { key, model } = connections[btn.dataset.api];
        choose(readDraft(), key, model);
        if (!mobile.matches) $('#voice-name').focus({ preventScroll: true });
      })
  );
  if (host) {
    root.querySelector('[data-a=modify]').onclick = () => {
      const d = connectionDraft();
      editHost(host, d, () => resume(d));
    };
  }
  if (m) {
    root.querySelector('[data-a=modify]').onclick = () => {
      const d = connectionDraft();
      editModel(
        m,
        () => resume({ ...d, volume: d.volume ?? 0 }),
        () => resume(d),
        d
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
    if (!controls) return warn('请先选择或添加语音服务');
    if (needsTone(d)) return warn('尚未选择有效音色。');
    if (d.sample_id && profile.cloning !== 'instant')
      return warn(profile.cloning === 'cloud' ? '请重新选择音色或先创建云端音色' : '当前语音服务不支持参考音频克隆');
    if (d.sample_id && (isCosy(d) || controls.protocol === 'fish_audio') && !d.sample_text)
      return warn('请前往音色管理补充原文后重新选用');
    if (profile.speed && !$('#speed').checkValidity()) return warn('语速范围为 ' + min + ' 到 ' + max + '，最多两位小数');
    if (volumeSupported && !$('#volume').checkValidity())
      return warn('音量范围为 -20 到 20 dB，最多一位小数');
    if (profile.pitch && $('#pitch') && !$('#pitch').checkValidity()) return warn('音调应为 -12 到 12 的整数');
    for (const el of root.querySelectorAll('[data-extra]')) {
      if (!el.disabled && !el.checkValidity()) {
        root.querySelector('.voice-advanced').open = true;
        const spec = extraSchema.find((s) => s.key === el.dataset.extra);
        return warn('请检查高级参数「' + (spec?.label || el.dataset.extra) + '」的取值范围');
      }
    }
    $('#error').textContent = '';
    const voice = {
      id: d.id,
      name: d.name.trim() || numbered('声音', state.voices, state.voices[i]),
      active_custom_tts_id: m ? m.id : '',
      tts_provider_id: m ? '' : d.tts_provider_id,
      voice_id: controls ? d.voice_id.trim() : '',
      ...(d.use_default_tone ? { use_default_tone: true } : {}),
      ...(d.sample_id
        ? { sample_id: d.sample_id, ...(d.sample_text ? { sample_text: d.sample_text } : {}) }
        : {}),
      ...(!m && d.model_id && !state.hostModels.has(d.tts_provider_id) ? { model_id: d.model_id } : {}),
      ...(d.emotion.trim() ? { emotion: d.emotion.trim() } : {}),
      ...(profile.pitch && d.pitch ? { pitch: Number(d.pitch) } : {}),
      format: d.format,
      sample_rate: d.sample_rate,
      ...(profile.speed && d.speed !== '' ? { speed: Number(d.speed) } : {}),
      ...(volumeSupported && d.volume !== '' ? { volume: Number(d.volume) } : {}),
      ...(d.extra && Object.keys(d.extra).length ? { extra: d.extra } : {}),
    };
    return saving ? retainPreferences(voice, state.voices[i]) : voice;
  };
  bindStudio(buildVoice, read);
  const changed = () => i == null || signature(readDraft()) !== signature(initial) || !!root.querySelector(':invalid');
  const commit = () => {
    if (!changed()) return;
    const voice = buildVoice(true);
    if (!voice) return false;
    if (original) Object.assign(voice, scope.identity(voice.name));
    if (original && sourceKey(voice) === sourceKey(original)) {
      // A model may temporarily hide previously accepted tuning. Only
      // reference the source when its saved preferences are needed.
      const fmt = audioValues(profile, original);
      const adapted = (original.format && original.format !== fmt.format) ||
        (original.sample_rate != null && original.sample_rate !== fmt.sample_rate) ||
        ['speed', 'volume'].some(k => !profile[k] && original[k] != null);
      const source = scope.fork ? copyOrigin(original) : original.copy_from_id;
      if (source && (voice.tts_provider_id || adapted)) voice.copy_from_id = source;
    }
    const index = scope.fork || !original ? state.voices.length : i;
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
  };
  if (inline) {
    viewState.desk = { id: v.id, i, isNew: i == null, initial, commit, read, applyTone, changed: i == null };
    if (host) viewState.desk.refreshHost = () => {
      const live = providerFor(v);
      if (!dialog.open && root.isConnected && (
        live?.model !== host.model || live?.protocol !== host.protocol || live?.default_voice !== host.default_voice
      )) resume(viewState.desk.changed ? readDraft() : v);
    };
    const update = () => {
      viewState.desk.changed = changed();
      updateFirstPlan();
      $('#error').textContent = '';
      $('#voiceState').textContent = i == null ? '未保存' : viewState.desk.changed ? '未保存' : '';
      $('#voiceState').classList.toggle('unsaved', i == null || viewState.desk.changed);
      if ($('#stageVoiceName'))
        $('#stageVoiceName').textContent =
          $('#voice-name').value.trim() || (i == null ? '临时新声音' : '未命名声音');
      $('#switchVoice .cut').textContent = $('#stageVoiceName').textContent;
      if ($('#stageBadge')) {
        $('#stageBadge').hidden = i != null && !viewState.desk.changed;
        $('#stageBadge').textContent = i == null ? '临时 · 未保存' : '已修改 · 未保存';
      }
      $('#resetVoice').hidden = i != null && !viewState.desk.changed;
      $('#saveVoice').disabled = !controls || (!viewState.desk.changed && i != null);
      if ($('#continueVoice')) $('#continueVoice').disabled = !controls;
      viewState.syncDock?.();
    };
    viewState.desk.update = update;
    const vf = root.querySelector('.voice-fields');
    vf.oninput = vf.onchange = (e) => {
      if (!e.target.closest('#phonePreview')) update();
    };
    $('#saveVoice').onclick = commit;
    update();
  } else {
    finish(commit);
    return {
      isNew: i == null,
      changed: changed(),
      commit,
    };
  }
  if ($('#continueVoice'))
    $('#continueVoice').onclick = () => {
      if (commit() === false) return;
      const added = state.voices[state.test.voice];
      viewState.studioAdding = true;
      renderShelf();
      addFromSource(null, added, back);
      const note = document.createElement('small');
      note.className = 'added-note';
      note.setAttribute('role', 'status');
      note.textContent = '已添加「' + added.name + '」，可继续添加同一语音服务的声音。';
      $('#previewSlot .connection').after(note);
      $('#renameVoice').click();
    };
}

export { editVoice };
