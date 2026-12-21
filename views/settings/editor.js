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
  connectionName,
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
  toneName,
  uid,
  voiceDefaults,
  voiceUsers,
} from './models.js';
import { state, syncState, viewState } from './store.js';
import { flushChanges } from './sync.js';
import { refresh } from './plans.js';
import { bindStudio, displayVoice, guardVoice, renderShelf, studioPanel } from './studio.js';
import { endSample } from './player.js';
import { addFromSource, deleteVoice, detachConnection } from './voices.js';
import { openLibrary } from './library.js';
import { audioFields, audioValues, bindAudio } from './audio.js';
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

  const profile = effectiveProfile(v);
  const min = profile?.speed_min ?? 0.25;
  const max = profile?.speed_max ?? 2;
  const volumeSupported = !!profile?.volume;
  const emotionSupported = profile?.emotion !== false;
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
    ? (v.tts_provider_id || '原服务') + '（未找到）'
    : currentObj?.name || '请选择语音服务';
  const source = `<div class="field connection">
  <div class="source-label"><label>语音服务</label><button type="button" id="addModel" class="link">${icon('plus')}添加语音服务</button></div>
  <div class="sound">
   <button type="button" class="select fill ${!current ? 'unfilled' : ''}" id="model" aria-haspopup="dialog">
    <span class="miniwave">${icon(m ? 'server' : 'layers')}</span>
    <span class="cut">${esc(currentLabel)}</span>
    ${current && !missing ? `<small>${esc(sharedModel(v) || '')}</small>` : ''}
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
      : `<small>${missing ? '请重新选择语音服务' : current ? esc(sharedModel(v) || '默认模型') + ' · ' + count + ' 个声音共用' + (host ? ' · AstrBot 后台托管' : '') : '请先添加语音服务。'}</small>`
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
    const disabled = !profile[id];
    const raw = disabled ? def : v[id];
    const cur = raw === '' || raw == null || !Number.isFinite(Number(raw)) ? def : Number(raw);
    const sMin = cfg.sym ? -100 : lo,
      sMax = cfg.sym ? 100 : hi,
      sStep = cfg.sym ? 0.5 : step;
    const sVal = cfg.sym ? speedToPos(cur) : cur;
    const pct = cfg.sym ? '50.00' : (((def - lo) / (hi - lo)) * 100).toFixed(2);
    const valPct = (((sVal - sMin) / (sMax - sMin)) * 100).toFixed(2);
    const atDef = Math.abs(cur - def) < 1e-6;
    return `<div class="field parameter" aria-disabled="${disabled}">
   <div class="param-head">
    <div class="gather"><label for="${id}">${label}</label>${disabled ? '<small>不支持</small>' : ''}
     <button type="button" class="snap-reset" title="恢复默认" aria-label="恢复${label}默认值" ${disabled ? 'disabled' : ''} data-reset="${id}"  data-def="${def}" ${atDef ? 'hidden' : ''}>恢复默认</button>
    </div>
    <span class="numeric"><input id="${id}" ${disabled ? 'disabled' : ''} type="number"  ${m && !disabled ? 'required' : ''} step="${step}" min="${lo}" max="${hi}" placeholder="${def}" value="${esc(!m && (raw === '' || raw == null) ? '' : cur)}"><small>${unit}</small></span>
   </div>
   <div class="slider-wrap ${atDef ? 'at-default' : ''}" style="--def:${pct}%;--val:${valPct}%">
    <span class="snap-tick" aria-hidden="true" title="默认值 ${def}${unit}"></span>
    <input class="slider" type="range" aria-label="调节${label}" ${disabled ? 'disabled' : ''} data-range="${id}"  min="${sMin}" max="${sMax}" step="${sStep}" value="${esc(sVal)}">
   </div>
  </div>`;
  };
  const isStepLegacy =
    controls?.protocol === 'stepfun' && !String(sharedModel(v) || '').toLowerCase().startsWith('stepaudio-');
  const emotionField = !emotionSupported
    ? `<div class="field parameter" aria-disabled="true">
   <div class="param-head"><div class="gather"><label for="emotion">情绪或风格</label><small>不支持</small></div></div>
   <input id="emotion" disabled placeholder="当前语音服务或模型不支持" value="">
  </div>`
    : controls?.protocol === 'minimax'
      ? `<label class="field">情绪<div class="select-wrap"><select id="emotion">${['', 'happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm'].map((val, n) => opt(val, ['自动', '开心', '悲伤', '生气', '害怕', '厌恶', '惊讶', '平静'][n], v.emotion === val)).join('')}</select>${icon('down')}</div></label>`
      : isStepLegacy
        ? `<label class="field">情绪<div class="select-wrap"><select id="emotion">${['', '高兴', '生气', '悲伤', '惊讶', '恐惧', '厌恶', '平静'].map((val, n) => opt(val, ['自动', '高兴', '生气', '悲伤', '惊讶', '恐惧', '厌恶', '平静'][n], v.emotion === val)).join('')}</select>${icon('down')}</div></label>`
        : field('情绪或风格', 'emotion', v.emotion, 120);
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
  const filledExtraCount = extraSchema.filter(
    (sp) => !extraDisabled(sp, activeFmt) && vExtra[sp.key] !== undefined && vExtra[sp.key] !== ''
  ).length;
  const renderExtraField = (spec) => {
    const dis = extraDisabled(spec, activeFmt);
    const val = dis ? '' : (vExtra[spec.key] ?? '');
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
    ? `<details class="extra-params" ${filledExtraCount ? 'open' : ''}>
   <summary><span>高级协议参数 · ${esc(protocols[controls.protocol] || controls.protocol)}</span><small class="extra-badge">${filledExtraCount ? '已设 ' + filledExtraCount + ' 项' : '全部默认'}</small></summary>
   <div class="extra-grid">${extraSchema.map(renderExtraField).join('')}</div>
  </details>`
    : '';
  const params = controls
    ? `<div id="direct">
  <div class="voice-params">
   ${numeric('语速', 'speed', min, max, '.01', '×')}
   ${numeric('音量', 'volume', -20, 20, '.1', 'dB')}
   ${numeric('音调', 'pitch', -12, 12, 1, '')}
  </div>
  ${emotionField}
  ${audioFields(profile, v)}
  ${extraSection}
 </div>`
    : '';
  const fields = `<section class="voice-fields">
 <div class="tuner-group">${source}
 <div class="voice-identity">${field('声音名称', 'voice-name', v.name, 255)}
 <div class="field"><div class="gather"><label for="toneSelect">参考音频或音色 ID</label>${help('tone')}</div>
    <button class="select" type="button" id="toneSelect" aria-haspopup="dialog" ${controls ? '' : 'disabled'}><span class="cut"></span>${icon('down')}</button></div></div></div>
 ${
   controls
     ? `<div class="tuner-divider"></div><div class="tuner-group">${params}
 ${profile.speed ? '<small class="tune-note">工具模式可在保存的语速上微调 ±15%。手动指定的情绪保持固定。</small>' : ''}</div>`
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
        input.value = String(val);
        syncSnap(val);
      } else {
        let val = Number(slider.value);
        if (wrap.hasAttribute('data-held') && cfg.tol && Math.abs(val - cfg.def) <= cfg.tol) {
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
  if ($('#emotion')?.tagName === 'INPUT' && emotionSupported) {
    const emoPlaceholders = {
      elevenlabs: '留空由模型决定，如 whispers、excited',
      azure: '留空由模型决定，如 cheerful、gentle、whispering',
      gemini: '留空由模型决定，如 Say cheerfully、Whisper softly',
    };
    $('#emotion').placeholder = emoPlaceholders[controls?.protocol] || '留空由模型决定';
  }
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
  const read = () => ({
    ...v,
    name: $('#voice-name').value,
    ...(controls
      ? {
          emotion: emotionSupported ? $('#emotion')?.value || '' : '',
          pitch: profile.pitch ? $('#pitch')?.value : undefined,
          tone_missing: missingTone,
          use_default_tone: useDefault,
          voice_id: toneId,
          sample_id: sampleId,
          sample_text: sampleText,
          speed: profile.speed ? $('#speed').value : undefined,
          volume: profile.volume ? $('#volume').value : undefined,
          format: $('#audioFormat').value,
          sample_rate: Number($('#sampleRate').value),
          extra: readExtra(),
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
      caps && caps.emotion !== false ? String(o.emotion ?? '').trim() : '',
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
  const chooseConnection = (d) => {
    openConnectionPicker({
      current: sourceKey(d),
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
        const spec = extraSchema.find((s) => s.key === el.dataset.extra);
        return warn('请检查高级参数「' + (spec?.label || el.dataset.extra) + '」的取值范围');
      }
    }
    $('#error').textContent = '';
    return {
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
      ...(emotionSupported && d.emotion.trim() ? { emotion: d.emotion.trim() } : {}),
      ...(profile.pitch && d.pitch ? { pitch: Number(d.pitch) } : {}),
      format: d.format,
      sample_rate: d.sample_rate,
      ...(profile.speed && d.speed !== '' ? { speed: Number(d.speed) } : {}),
      ...(volumeSupported && d.volume !== '' ? { volume: Number(d.volume) } : {}),
      ...(d.extra && Object.keys(d.extra).length ? { extra: d.extra } : {}),
    };
  };
  bindStudio(buildVoice, read);
  $('#play').disabled = !controls;
  if (!controls) $('#playerNote').textContent = '选择语音服务后即可试听。';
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
    viewState.desk = { id: v.id, i, isNew: i == null, initial, commit, read, applyTone, changed: i == null };
    const update = () => {
      viewState.desk.changed = i == null || signature(read()) !== signature(initial) || !!root.querySelector(':invalid');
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
      const badge = root.querySelector('.extra-badge');
      if (badge) {
        const cnt = Object.keys(readExtra()).length;
        badge.textContent = cnt ? '已设 ' + cnt + ' 项' : '全部默认';
      }
    };
    const vf = root.querySelector('.voice-fields');
    vf.oninput = vf.onchange = update;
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
      note.textContent = '已添加「' + added.name + '」，可继续添加同一语音服务的声音。';
      $('#previewSlot .connection').after(note);
      $('#voice-name').focus({ preventScroll: true });
    };
}

export { editVoice };
