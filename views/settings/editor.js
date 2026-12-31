import { impact } from './bindings.js';
import { mountSource } from './source-picker.js';
import { singleLine } from './preview-audio.js';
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
  audioValues,
  controlsFor,
  effectiveProfile,
  isCosy,
  modelFor,
  modelUsers,
  needsTone,
  playbackVolume,
  protocols,
  providerFor,
  remoteSovits,
  sharedModel,
  sourceKey,
  uid,
  voiceUsers,
  volumeRange,
} from './models.js';
import { state, syncState, viewState } from './store.js';
import { flushChanges } from './sync.js';
import { refresh } from './plans.js';
import { guardVoice, selectSavedVoice } from './studio.js';
import { mountAudition } from './audition.js';
import { cloneChoice, extraDisabled, toneServices } from './tones.js';
import { endSample } from './player.js';
import { detachConnection } from './voices.js';
import { audioFields, bindAudio } from './audio.js';
import { editHost, editModel, openConnectionPicker, serviceEntries } from './connections.js';
function editVoice(p, i, draft, back) {
  const inLibrary = viewState.page === 'studio';
  const root = dialog;
  const v = draft ||
    state.voices[i] || { id: uid(), name: '', active_custom_tts_id: '', tts_provider_id: '', voice_id: '' };
  const m = modelFor(v), controls = controlsFor(v);
  const serverPath = remoteSovits(controls);
  const original = state.voices[i];
  const line = v.line || { ...singleLine() };
  const users = original ? voiceUsers(i) : [];

  const profile = effectiveProfile(v);
  const min = profile?.speed_min ?? 0.25;
  const max = profile?.speed_max ?? 2;
  const volumeSupported = !!profile?.volume;
  const [volumeMin, volumeMax] = volumeRange(profile);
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
      : `<small>${missing ? (m ? '原协议暂不支持，点右侧编辑重选协议或换服务。' : '请重选语音服务') : current ? esc(sharedModel(v) || '默认模型') + ' · ' + count + ' 个声音共用' + (host ? ' · AstrBot 托管' : '') : '无 API 可用免费免 Key 的 Edge TTS。'}</small>`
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
    const raw = id === 'volume' ? playbackVolume(profile, v.volume) : v[id];
    const cur = raw === '' || raw == null || !Number.isFinite(Number(raw)) ? def : Number(raw);
    const display = cur === def ? '' : cur;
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
  const extraSchema = controls ? state.extraSchemas?.[controls.protocol] || [] : [];
  const activeFmt = audioValues(profile, v)?.format || '';
  const unsupported = (spec, fmt) => extraDisabled(spec, profile, sharedModel(v), fmt);
  const vExtra = v.extra && typeof v.extra === 'object' ? v.extra : {};
  const renderExtraField = (spec) => {
    const dis = unsupported(spec, activeFmt);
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
   ${numeric('音量', 'volume', volumeMin, volumeMax, '.1', 'dB')}
   ${numeric('音调', 'pitch', -12, 12, 1, '')}
  </div>` : '<small>当前模型不可调语速、音量、音调。</small>'}
  <details class="extra-params voice-format">
    <summary>音频格式<small></small></summary>
    ${audioFields(profile, v)}
  </details>
  ${extraSection ? `<details class="extra-params voice-advanced">
    <summary>高级设置<small></small></summary>
    <div class="voice-options-extra">${extraSection}</div>
  </details>` : ''}
 </div>`
    : '';
  const fields = `<section class="voice-fields">${impact('受影响的方案', users)}
    <div class="tuner-group">
    ${field('声音名称', 'voice-name', v.name, 255)}
    ${source}
    <div class="voice-identity"></div></div>
  </section>
  <section class="voice-tuning">
    <div class="source-label"><strong>个性化调音</strong>
      ${controls ? `<button type="button" class="link" id="resetTuning">${icon('reset')}恢复默认</button>` : ''}
    </div>
    ${params || '<small>选择服务后可设置音频参数。</small>'}
    <div class="listen-editor"></div></section>`;
  const leave = () => {
    viewState.desk?.dispose?.();
    viewState.desk = null;
    if (back) back();
    else dialog.close();
  };
  popup(
    i == null ? '创建声音' : '调音',
    `<div class="studio-page">${fields}</div>` + errorBox,
    '<small id="voiceState"></small>' + ok(!original && p ? '添加并选用' : '保存声音'),
    () => {
      if (viewState.libraryBusy) return;
      const close = viewState.assetBack || viewState.onlineBack || viewState.pickerBack;
      if (close) return close();
      guardVoice(leave);
    }
  );
  const nameField = $('#voice-name');
  const save = dialog.querySelector('.action [data-a=ok]');
  if (inLibrary) save.id = 'saveVoice';
  dialog.querySelector('.action [data-a=cancel]').onclick = event => {
    event.stopPropagation();
    if (!viewState.libraryBusy) leave();
  };
  let resetAudio = !!v.resetAudio;
  if (controls) {
    bindAudio(root, profile, v);
    const fmtEl = root.querySelector('#audioFormat');
    const rate = $('#sampleRate');
    const syncFormatExtras = () => {
      const curFmt = fmtEl.value;
      const label = rate.selectedOptions[0].textContent.split(' · ')[0];
      root.querySelector('.voice-format small').textContent = curFmt.toUpperCase() + ' · ' + label;
      root.querySelectorAll('.extra-field[data-only-format]').forEach((box) => {
        const reqFmt = box.dataset.onlyFormat;
        const spec = extraSchema.find((s) => s.key === box.querySelector('[data-extra]')?.dataset.extra);
        const dis = spec ? unsupported(spec, curFmt) : curFmt !== reqFmt;
        box.setAttribute('aria-disabled', String(dis));
        const inp = box.querySelector('[data-extra]');
        if (inp) inp.disabled = dis;
        const tag = box.querySelector('.extra-dis-tag');
        if (tag) tag.hidden = !dis;
      });
    };
    root.querySelector('.voice-format').addEventListener('input', syncFormatExtras);
    syncFormatExtras();
    $('#resetTuning').onclick = () => {
      resetAudio = true;
      for (const input of root.querySelectorAll('.numeric input')) {
        input.value = '';
        input.oninput();
      }
      const defaults = audioValues(profile, {});
      fmtEl.value = defaults.format;
      fmtEl.oninput();
      rate.value = String(defaults.sample_rate);
      rate.dispatchEvent(new Event('input', { bubbles: true }));
    };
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
  $('#voice-name').placeholder = '留空使用' + numbered('声音', state.voices, state.voices[i]);
  const service = toneServices(connections).find(s => s.key === current);
  const picker = mountSource(root.querySelector('.voice-identity'), {
    service, draft: v, hasConnections: !!connections.length, saved: !!original,
  });
  const readExtra = (preferences = false) => {
    const out = {};
    root.querySelectorAll('[data-extra]').forEach((el) => {
      if (el.disabled && !preferences) return;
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
      advanced.querySelector('summary small').textContent = count ? '已设 ' + count + ' 项' : '全部默认';
    };
    advanced.addEventListener('input', describe);
    root.querySelector('.voice-format').addEventListener('input', describe);
    describe();
  }
  const read = () => ({
    ...v,
    name: $('#voice-name').value,
    ...(controls
      ? {
          pitch: profile.pitch ? $('#pitch')?.value : undefined,
          ...picker.read(),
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
    if (!profile) return voice;
    // A hidden service option remains a preference even if the effective
    // format or model temporarily prevents using it for playback.
    const extra = readExtra(true);
    if (Object.keys(extra).length) voice.extra = extra;
    if (!saved || sourceKey(saved) !== sourceKey(voice)) return voice;
    const effective = audioValues(profile, saved);
    if (!resetAudio && voice.format === effective.format && voice.sample_rate === effective.sample_rate) {
      for (const key of ['format', 'sample_rate']) {
        if (saved[key] != null) voice[key] = saved[key];
        else if (host) delete voice[key];
      }
    }
    for (const key of ['speed', 'volume', 'pitch'])
      if (!profile[key] && saved[key] != null) voice[key] = saved[key];
    // The editor shows the playable level. A rename must not overwrite an older preference.
    if (profile.volume && saved.volume != null && Number(voice.volume) === playbackVolume(profile, saved.volume))
      voice.volume = saved.volume;
    return voice;
  }
  const readDraft = () => ({
    ...retainPreferences(read(), v), picker: picker.snapshot(), line, resetAudio,
  });
  const resume = (d) => editVoice(p, i, d, back);
  const initial = viewState.desk?.id === v.id ? viewState.desk.initial : original || v;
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
      normExtra(o.extra),
    ]);
  };
  // Each service owns its tuning, source selection and unsent transcript drafts.
  const choose = (d, key, model) => {
    const drafts = d.drafts || new Map();
    drafts.set(sourceKey(d), {
      picker: d.picker, line: d.line, onlineVersion: d.onlineVersion, resetAudio: d.resetAudio,
      tone_missing: d.tone_missing,
      use_default_tone: d.use_default_tone,
      pitch: d.pitch,
      voice_id: d.voice_id,
      sample_id: d.sample_id,
      sample_text: d.sample_text,
      format: d.format,
      sample_rate: d.sample_rate,
      speed: d.speed,
      volume: d.volume,
      extra: d.extra ? { ...d.extra } : {},
    });
    const recording = d.picker?.clips && state.library.find(t => t.mime && t.id === d.picker.clipId);
    const next = toneServices(serviceEntries()).find(s => s.key === key);
    const choice = recording && next && cloneChoice(recording, next);
    const carry = choice?.tone || (choice?.kind === 'cloud' && { picker: { clipId: recording.id, clips: true } });
    resume({
      ...d,
      drafts,
      picker: undefined, onlineVersion: undefined, resetAudio: false, line: { ...line },
      tone_missing: false,
      use_default_tone: false,
      sample_id: '',
      sample_text: '',
      pitch: undefined,
      format: undefined,
      sample_rate: undefined,
      extra: {},
      voice_id: '', speed: undefined, volume: undefined,
      ...(drafts.get(key) || carry),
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
    const draft = readDraft();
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
      const d = readDraft();
      editHost(host, d, () => resume(d));
    };
  }
  if (m) {
    root.querySelector('[data-a=modify]').onclick = () => {
      const d = readDraft();
      editModel(
        m,
        () => resume(d),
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
    if (picker.issue) return warn(picker.issue);
    if (serverPath && (d.sample_id || !d.voice_id.trim())) return warn('请填写 GPT-SoVITS 服务端参考音频路径。');
    if (d.sample_id && profile.cloning !== 'instant')
      return warn(profile.cloning === 'cloud' ? '请重新选择音色或先创建云端音色' : '当前语音服务不支持参考音频克隆');
    if (d.sample_id && (isCosy(d) || controls.protocol === 'fish_audio') && !d.sample_text)
      return warn('请填写录音原文。');
    if (needsTone(d)) return warn('尚未选择有效音色。');
    if (profile.speed && !$('#speed').checkValidity()) return warn('语速范围为 ' + min + ' 到 ' + max + '，最多两位小数');
    if (volumeSupported && !$('#volume').checkValidity())
      return warn(`音量范围为 ${volumeMin} 到 ${volumeMax} dB，最多一位小数`);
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
      voice_id: d.voice_id.trim(),
      ...(!saving && d.onlineVersion != null ? { onlineVersion: d.onlineVersion } : {}),
      ...(d.use_default_tone ? { use_default_tone: true } : {}),
      ...(d.sample_id
        ? { sample_id: d.sample_id, ...(d.sample_text ? { sample_text: d.sample_text } : {}) }
        : {}),
      ...(profile.pitch && d.pitch ? { pitch: Number(d.pitch) } : {}),
      format: d.format,
      sample_rate: d.sample_rate,
      ...(profile.speed && d.speed !== '' ? { speed: Number(d.speed) } : {}),
      ...(volumeSupported && d.volume !== '' ? { volume: Number(d.volume) } : {}),
      ...(d.extra && Object.keys(d.extra).length ? { extra: d.extra } : {}),
    };
    return saving ? retainPreferences(voice, state.voices[i]) : voice;
  };
  viewState.audition = mountAudition($('.listen-editor'), { draft: read, buildVoice, line });
  const resetPreview = event => {
    if (event.target !== nameField && !event.target.closest('.listen-editor'))
      viewState.audition?.refreshDraft();
  };
  root.querySelector('.studio-page').oninput = resetPreview;
  const changed = () => i == null || signature(readDraft()) !== signature(initial) || !!root.querySelector(':invalid');
  const commit = () => {
    if (viewState.libraryBusy || $('#editorOnline')) return false;
    if (!changed()) return;
    const voice = buildVoice(true);
    if (!voice) return false;
    const index = i ?? state.voices.length;
    state.voices[index] = voice;
    if (!original && p) p.voice = index;
    voiceUsers(index).forEach(refresh);
    picker.dispose();
    viewState.desk = null;
    viewState.studioAdding = false;
    if (inLibrary) syncState.pendingVoiceSave = voice;
    endSample();
    state.test.voice = index;
    if (inLibrary) selectSavedVoice(voice.id);
    flushChanges();
  };
  viewState.desk = { id: v.id, isNew: i == null, initial, commit, dispose: picker.dispose };
  if (host) viewState.desk.refreshHost = () => {
    const live = providerFor(v);
    if (nameField.isConnected && !$('#editorOnline') && !viewState.libraryBusy && (
      live?.model !== host.model || live?.protocol !== host.protocol || live?.default_voice !== host.default_voice
    )) resume(readDraft());
  };
  const update = e => {
    if (e?.target.closest('.listen-editor')) return;
    viewState.desk.changed = changed();
    $('#error').textContent = '';
    $('#voiceState').textContent = viewState.desk.changed ? '未保存' : '';
    save.disabled = !controls || !viewState.desk.changed;
  };
  const form = root.querySelector('.studio-page');
  form.addEventListener('input', update);
  form.addEventListener('change', update);
  update();
  finish(commit);
}

export { editVoice };
