import { impact } from './bindings.js';
import {
  $,
  action,
  confirmRemoval,
  dialog,
  errorBox,
  esc,
  field,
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
  cloneProtocol,
  usesText,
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
import { isStudio, state, syncState, viewState } from './store.js';
import { flushChanges } from './sync.js';
import { refresh } from './plans.js';
import { tabs } from './tone-filters.js';
import { mountAudition } from './audition.js';
import {
  cloneChoice, extraDisabled, onlineOriginFor, recordingFor, rememberOnlineOrigin, serviceRef, toneKey, toneServices,
} from './tones.js';
import { directories, discardOnlineDirectory, liveHostedProvider, OnlineToneExpired } from './voice-directory.js';
import { bindToneInput, toneInput } from './tone-input.js';
import { endSample } from './player.js';
import { audioFields, bindAudio } from './audio.js';
import { bindTuning, tuningFields } from './tuning.js';
import { createClone, importRecording } from './recordings.js';
import { detachConnection, editHost, editModel, openConnectionPicker, serviceEntries, serviceInfo } from './connections.js';

// A blank voice needs a service before we can offer tone sources or a player.
// Leave imported voices, repairs and existing drafts in the full editor.
function startVoice(connections, draft, resume, back) {
  const rows = connections.map((entry, index) => {
    const { supported, current, summary } = serviceInfo(entry);
    const provider = entry.model || entry.host;
    const profile = effectiveProfile(serviceRef(entry));
    const input = remoteSovits(provider) ? '服务端录音路径' :
      { instant: '即时克隆', cloud: '云端克隆' }[profile?.cloning] || '音色 ID';
    const model = entry.name === protocols[provider.protocol] ? current : summary;
    const details = [model, supported && input].filter(Boolean).join(' · ');
    return `<button type="button" class="option-main" data-api="${index}" data-conn="${esc(entry.key)}"
      ${!supported && entry.host ? 'disabled' : ''}>
      <span class="tile ${entry.host ? 'hosted' : ''}">${icon(entry.host ? 'layers' : 'server')}</span>
      <span class="option-copy"><strong class="cut">${esc(entry.name)}</strong>
        <small class="cut">${esc(details)}</small></span>${icon('right')}</button>`;
  });
  popup('添加声音', `<section class="voice-services">
    ${rows.length ? '<strong>选择语音服务</strong>' + rows.join('') :
      '<strong>先添加一个语音服务</strong><small>Edge TTS 免费，无需密钥。</small>'}
    </section>`, `<button class="btn ${rows.length ? 'soft' : 'primary'}" type="button" id="model">
      ${icon('plus')}添加语音服务</button>`, back);
  const setup = model => editModel(model, saved => resume({ ...draft, active_custom_tts_id: saved.id }),
    () => resume(draft), draft);
  $('#model').onclick = () => setup(null);
  dialog.querySelectorAll('[data-api]').forEach(btn => {
    const entry = connections[btn.dataset.api];
    btn.onclick = () => {
      const ref = serviceRef(entry);
      if (entry.model && !controlsFor(ref)) return setup(entry.model);
      resume({ ...draft, ...ref });
    };
  });
}

function editVoice(p, i, draft, back, { copy = false, sources = new Map(), origins = new Map() } = {}) {
  const inLibrary = isStudio(viewState.page);
  const root = dialog;
  const v = draft ||
    state.voices[i] || { id: uid(), name: '', active_custom_tts_id: '', tts_provider_id: '', voice_id: '' };
  const m = modelFor(v), controls = controlsFor(v);
  const serverPath = remoteSovits(controls);
  const original = state.voices[i];
  const users = original ? voiceUsers(i) : [];

  const profile = effectiveProfile(v);
  const min = profile?.speed_min ?? 0.25;
  const max = profile?.speed_max ?? 2;
  const volumeSupported = !!profile?.volume;
  const [volumeMin, volumeMax] = volumeRange(profile);
  const current = sourceKey(v);
  const needsText = usesText(cloneProtocol(v));
  const missing = current && !controls;
  const connections = serviceEntries();
  const resume = (d) => editVoice(p, i, d, back, { copy, sources, origins });
  if (!current && !original && !copy && !v.drafts) return startVoice(connections, v, resume, back);
  const count = state.voices.filter((o) => sourceKey(o) === current).length;
  const host = providerFor(v);
  const currentObj = connections.find((o) => o.key === current);
  const currentLabel = missing
    ? m ? m.name + '（需重选协议）' : (v.tts_provider_id || '原服务') + '（未找到）'
    : currentObj?.name || (connections.length ? '请选择语音服务' : '添加语音服务');
  const source = `<div class="field connection">
  <div class="source-label"><label for="model">语音服务</label>
    ${m ? action('modify', 'pen', '编辑语音服务') : host ? action('modify', 'pen', '设置语音服务模型') : ''}
  </div>
  <div class="sound">
   <button type="button" class="select fill ${!current ? 'unfilled' : ''}" id="model" aria-haspopup="dialog">
    <span class="cut">${esc(currentLabel)}</span>
    ${icon('down')}
   </button>
  </div>
  <small>${missing ? (m ? '原协议暂不支持，点右侧编辑重选协议或换服务。' : '请重选语音服务') : current ? '模型 · ' + esc(sharedModel(v) || '默认') + (count ? ' · ' + count + ' 个声音共用' : '') + (host ? ' · AstrBot 托管' : '') : '请选择或添加语音服务。'}</small>
 </div>`;

  const tunable = profile?.speed || profile?.volume || profile?.pitch;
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
  ${tunable ? tuningFields(profile, v) : '<small>当前模型不可调语速、音量、音调。</small>'}
  <details class="extra-params voice-advanced">
    <summary>音频格式${extraSection ? '与高级设置' : ''}<small></small>${icon('down')}</summary>
    <div class="voice-options-extra">
     ${audioFields(profile, v)}
     ${extraSection}
    </div>
  </details>
 </div>`
    : '';
  const showOrigin = !!original || copy;
  const supportsClips = ['instant', 'cloud'].includes(profile?.cloning);
  const modeSelector = `<div class="segments" id="toneMode" role="group" aria-label="音色来源" ${supportsClips ? '' : 'hidden'}>
    <button type="button" data-kind="id">音色 ID</button><button type="button" data-kind="clip">克隆音色</button>
  </div>`;
  const fields = `<section class="voice-fields">
    ${showOrigin ? `<div class="voice-origin">
      <div><small class="cut"></small><strong class="cut"></strong></div>
      ${modeSelector}
    </div>` : ''}
    ${!original && p ? `<small class="for-plan">用于方案「${esc(p.name)}」</small>` : ''}
    ${source}
    <div class="voice-identity${showOrigin ? ' source-summary' : ''}">
      <div class="source-label">
        <span class="gather"><label for="voiceId"></label>${supportsClips ? help('tone') : ''}</span>
        ${showOrigin ? '' : modeSelector}
      </div>
      ${toneInput(serverPath)}
      <div class="select-wrap" id="recordingField" hidden>
        <select id="voiceRecording" aria-label="选择克隆音色"></select>${icon('down')}
      </div>
      <div id="clipActions" hidden>
        <button type="button" class="link" id="importClip">${icon('upload')}导入录音</button>
        <button type="button" class="btn soft" id="cloneClip" hidden>${icon('mic')}创建云端音色</button>
      </div>
      <div class="tone-status">
        <small id="sourceStatus" role="status"></small>
        ${controls && controls.protocol !== 'gpt_sovits' ? '<button class="link" type="button" id="toneDefault">服务默认</button>' : ''}
      </div>
    </div>
    <label class="field" id="transcriptField" hidden>
      <span>录音原文 <small>${needsText ? '必填' : '选填'}</small></span>
      <textarea id="voiceTranscript" maxlength="2000" rows="3" placeholder="填写参考录音中说的话"></textarea>
    </label>
    ${field('声音名称', 'voice-name', v.name, 255)}
    ${impact('受影响的方案', users)}
  </section>
  <section class="voice-tuning${inLibrary ? ' editor-dock' : ''}">
    <div class="source-label"><strong>个性化调音</strong>
      ${inLibrary ? `<button type="button" class="link" id="editorDock" aria-expanded="false">
        ${icon('sliders')}调音与试听${icon('up')}</button>` : ''}
      ${tunable ? '<button type="button" class="link" id="resetTuning" data-reset-tuning title="仅恢复语速、音量和音调">' + icon('reset') + '恢复默认</button>' : ''}
    </div>
    ${params || '<small>选择服务后可设置音频参数。</small>'}
    <div class="listen-editor"></div></section>`;
  popup(
    copy ? '复制声音' : original ? '编辑声音' : '添加声音',
    `<div class="studio-page">${fields}</div>` + errorBox,
    `<small class="voice-save-note">${icon('shield')}<span><span id="voiceState"></span>保存后同步到 AstrBot</span></small>` +
      ok(original ? '保存修改' : p ? '保存并选用' : '保存声音'),
    inLibrary ? () => closeVoiceEditor(i == null, commit) : back
  );
  const nameField = $('#voice-name');
  const saveButton = dialog.querySelector('[data-a=ok]');
  if (!mobile.matches) {
    const next = !controls ? $('#model') : original || v.voice_id || v.sample_id ? nameField : $('#voiceId');
    next.focus({ preventScroll: true });
  }
  if (inLibrary) {
    saveButton.id = 'saveVoice';
    // Explicit cancellation drops just this draft. Escape/backdrop still guard edits.
    dialog.querySelector('.action [data-a=cancel]').onclick = event => {
      event.stopPropagation();
      dialog.close();
    };
  }
  if (controls) {
    bindAudio(root, profile, v);
    const fmtEl = root.querySelector('#audioFormat');
    const syncFormatExtras = () => {
      const curFmt = fmtEl?.value || '';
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
    if (fmtEl) fmtEl.addEventListener('input', syncFormatExtras);
    syncFormatExtras();
  }
  bindTuning(root);
  const dock = $('#editorDock');
  function expandTuning(show) {
    dock.setAttribute('aria-expanded', String(show));
    dock.closest('.editor-dock').classList.toggle('expanded', show);
  }
  if (dock) {
    expandTuning(!!original);
    dock.onclick = () => expandTuning(dock.getAttribute('aria-expanded') !== 'true');
  }
  $('#voice-name').placeholder = '留空使用' + numbered('声音', state.voices, state.voices[i]);
  let useDefault = !!v.use_default_tone,
    missingTone = !!v.tone_missing,
    toneId = v.voice_id || '',
    sampleId = v.sample_id || '',
    sampleText = v.sample_text || '';
  const sourceFields = root.querySelector('.voice-identity');
  const origin = root.querySelector('.voice-origin');
  const idField = $('#voiceId');
  const recording = $('#voiceRecording');
  const service = toneServices(connections).find(s => s.key === current);
  const assets = state.library.filter(t => t.mime);
  const cloneIssue = profile?.cloning === 'cloud' ? '创建云端音色后会自动填入音色 ID。' : '';
  const lookupTone = bindToneInput(idField, service);
  const transcript = $('#voiceTranscript');
  // Keep inactive inputs local to this editor and this service. Only the
  // current source is included in read(), for both preview and saving.
  const scope = JSON.stringify([current, controls?.protocol, m?.base_url, host?.revision, profile?.cloning]);
  const remembered = sources.get(scope) || { texts: new Map() };
  sources.set(scope, remembered);
  let selectedClip = recordingFor(v);
  if (selectedClip) remembered.texts.set(selectedClip, sampleText);
  // An empty or cloud-only recording picker has no sample_id to serialize.
  const resumeClips = remembered.clips && !toneId && !useDefault && !missingTone;
  if (resumeClips && !selectedClip) selectedClip = assets.find(t => t.id === remembered.clip)?.id || '';
  // A legacy recording may no longer work on this model. Keep it intact
  // until the user explicitly supplies an ID or chooses another service.
  let clips = supportsClips && !!(selectedClip || resumeClips);

  const paintTone = () => {
    remembered.clips = clips;
    if (clips) remembered.clip = selectedClip;
    else {
      remembered.toneId = toneId;
      remembered.useDefault = useDefault;
    }
    idField.parentElement.hidden = clips;
    idField.disabled = !controls;
    if (idField.value !== toneId) idField.value = toneId;
    const sourceLabel = sourceFields.querySelector('label');
    sourceLabel.htmlFor = clips ? assets.length ? 'voiceRecording' : 'importClip' : 'voiceId';
    $('#recordingField').hidden = !clips || !assets.length;
    if (clips) {
      recording.disabled = !controls || !assets.length;
      recording.innerHTML = opt('', '选择已有录音', !selectedClip) + assets.map(clip =>
        opt(clip.id, clip.name + ' · ' + cloneChoice(clip, service).label, selectedClip === clip.id)).join('');
    }
    for (const btn of root.querySelectorAll('#toneMode button')) {
      btn.disabled = !supportsClips;
      btn.classList.toggle('on', clips === (btn.dataset.kind === 'clip'));
      btn.setAttribute('aria-pressed', String(btn.classList.contains('on')));
    }
    const clip = clips && assets.find(t => t.id === selectedClip);
    const instant = clip && sampleId && profile?.cloning === 'instant';
    $('#clipActions').hidden = !clips;
    $('#cloneClip').hidden = !clip || profile?.cloning !== 'cloud';
    sourceLabel.textContent = serverPath ? '服务端参考音频路径'
      : !origin && supportsClips ? '源音色' : clips ? '参考录音' : '音色 ID';
    $('#transcriptField').hidden = !instant || !(needsText || controls.protocol === 'gpt_sovits');
    transcript.value = instant ? sampleText : '';
    const id = toneId.trim();
    const match = lookupTone(id);
    const key = toneKey(current, id);
    if (match?.onlineOrigin) origins.set(key, match.onlineOrigin);
    else if (match) origins.delete(key);
    if (origin) {
      const kind = clips ? '克隆音色' : serverPath ? '服务端录音' : useDefault ? '服务默认' : match?.kind || '音色 ID';
      const title = clips ? clip?.name : useDefault ? currentLabel : match?.name || id;
      const name = origin.querySelector('strong');
      origin.querySelector('small').textContent = '源音色 · ' + kind;
      name.title = name.textContent = title || '待配置';
    }
    let label = '';
    if (!controls) label = '请先选择语音服务';
    else if (serverPath) label = '远程 GPT-SoVITS 仅读取服务器上的文件，不能选用本机录音。';
    else if (sampleId && !supportsClips) label = '当前模型不支持原录音，请改用音色 ID 或切换服务。';
    else if (instant) label = '合成时会向 ' + service.name + ' 发送录音' + ($('#transcriptField').hidden ? '' : '和填写的原文');
    else if (clips) label = cloneIssue;
    else if (useDefault) label = '使用服务默认音色';
    else if (match && !origin) label = '已匹配 · ' + match.name;
    else if (id && !match) label = '将使用此音色 ID';
    $('#sourceStatus').textContent = label;
    $('#sourceStatus').hidden = !label;
    if ($('#toneDefault')) $('#toneDefault').hidden = clips;
  };
  function applyTone(voice, sample, text, useServiceDefault = false) {
    useDefault = useServiceDefault;
    toneId = voice;
    sampleId = sample;
    sampleText = text;
    missingTone = false;
    paintTone();
    sourceFields.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function selectClip(id) {
    const clip = assets.find(t => t.id === id);
    const tone = clip && cloneChoice(clip, service).tone;
    selectedClip = clip?.id || '';
    const text = tone && (needsText || controls.protocol === 'gpt_sovits')
      ? remembered.texts.get(id) ?? tone.sample_text : '';
    applyTone('', tone?.sample_id || '', text);
  }
  recording.onchange = () => selectClip(recording.value);
  $('#importClip').onclick = () => {
    endSample();
    let uploadedId;
    const box = importRecording({ services: [], uploaded: (_, id) => { uploadedId = id; } });
    // An optional transcript is written after the clip. Wait until the
    // upload dialog closes before using the latest saved text.
    box.addEventListener('close', () => {
      const clip = state.library.find(t => t.mime && t.id === uploadedId);
      if (!clip || !recording.isConnected) return;
      assets.unshift(clip);
      selectClip(clip.id);
    }, { once: true });
  };
  $('#cloneClip').onclick = () => {
    const clip = assets.find(t => t.id === selectedClip);
    if (!clip) return;
    endSample();
    createClone({ row: { clip }, service, source: current, choose: (_, id) => {
      if (!recording.isConnected) return;
      clips = false;
      applyTone(id, '', '');
    } });
  };
  transcript.oninput = () => {
    sampleText = transcript.value.trim();
    remembered.texts.set(selectedClip, sampleText);
  };
  $('#toneMode').onclick = e => {
    const kind = e.target.dataset.kind;
    if (!kind || clips === (kind === 'clip')) return;
    clips = !clips;
    if (clips) selectClip(remembered.clip);
    else applyTone(remembered.toneId || '', '', '', remembered.useDefault);
  };
  if ($('#toneDefault')) $('#toneDefault').onclick = () => applyTone('', '', '', true);
  idField.oninput = () => {
    toneId = idField.value;
    sampleId = sampleText = '';
    useDefault = missingTone = false;
    paintTone();
  };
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
      const rate = $('#sampleRate').selectedOptions[0]?.textContent.split(' · ')[0];
      const badge = advanced.querySelector('.extra-badge');
      if (badge) badge.textContent = count ? '已设 ' + count + ' 项' : '全部默认';
      advanced.querySelector('summary small').textContent = [
        (advanced.querySelector('#audioFormat')?.value || activeFmt).toUpperCase(),
        rate === '自动' ? '默认采样率' : rate, count && '自定义参数',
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
  paintTone();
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
    // The editor shows the playable level. A rename must not overwrite an older preference.
    if (profile.volume && saved.volume != null && Number(voice.volume) === playbackVolume(profile, saved.volume))
      voice.volume = saved.volume;
    return voice;
  }
  const readDraft = () => retainPreferences(read(), v);
  const initial = inLibrary && viewState.desk?.id === v.id ? viewState.desk.initial : original || v;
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
  // 在同一份编辑草稿中，切换模型再返回时恢复该模型的音色参数。
  const choose = (d, key, model) => {
    const drafts = d.drafts || new Map();
    drafts.set(sourceKey(d), {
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
    const recording = (clips || sampleId) && assets.find(t => t.id === selectedClip);
    const next = toneServices(serviceEntries()).find(s => s.key === key);
    const carry = recording && next && cloneChoice(recording, next).tone;
    resume({
      ...d,
      drafts,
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
  const showError = (reason, scroll = false) => {
    $('#error').textContent = reason;
    if (scroll) {
      if (dock) expandTuning(!!root.querySelector('.voice-tuning :invalid'));
      $('#error').scrollIntoView({ block: 'nearest' });
    }
    return false;
  };
  const onExpired = (reason, saving = false) => {
    applyTone('', '', '');
    return showError(reason, saving);
  };
  const buildVoice = (saving = false) => {
    const warn = reason => showError(reason, saving);
    const d = read();
    if (!controls) return warn('请先选择或添加语音服务');
    const onlineOrigin = origins.get(toneKey(current, d.voice_id.trim()));
    if (onlineOrigin && onlineOrigin !== directories.get(current)?.origin)
      return onExpired('该在线音色已失效，请重新选择音色。', saving);
    if (serverPath && (d.sample_id || !d.voice_id.trim())) return warn('请填写 GPT-SoVITS 服务端参考音频路径。');
    if (clips && cloneIssue) return warn(cloneIssue);
    if (clips && !d.sample_id) return warn('请先选择可用录音。');
    if (d.sample_id && needsText && !d.sample_text) return warn('请填写录音原文。');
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
    if (saving) retainPreferences(voice, state.voices[i]);
    return rememberOnlineOrigin(voice, onlineOrigin || onlineOriginFor(voice));
  };
  viewState.audition = mountAudition($('.listen-editor'), { draft: read, buildVoice, onExpired });
  const resetPreview = event => {
    if (event.target !== nameField && !event.target.closest('.listen-editor'))
      viewState.audition?.refreshDraft();
  };
  root.querySelector('.studio-page').oninput = resetPreview;
  const changed = () => i == null || signature(readDraft()) !== signature(initial) || !!root.querySelector(':invalid');
  let checking = false;
  const commit = async () => {
    if (checking) return false;
    if (!changed()) return;
    const voice = buildVoice(true);
    if (!voice) return false;
    const origin = host && onlineOriginFor(voice);
    if (origin) {
      const before = signature(readDraft());
      const stillEditing = () => dialog.open && saveButton.isConnected && !$('#leaveVoice').open &&
        !root.querySelector(':invalid') && signature(readDraft()) === before;
      checking = saveButton.disabled = true;
      try {
        await liveHostedProvider(voice, origin);
        if (!stillEditing()) return false;
        voice.host_revision = origin.hostRevision;
      } catch (error) {
        if (!stillEditing()) return false;
        if (!(error instanceof OnlineToneExpired)) return showError('无法核对托管服务，请稍后重试。', true);
        discardOnlineDirectory(voice, origin);
        return onExpired(error.message, true);
      } finally {
        checking = false;
        if (saveButton.isConnected) saveButton.disabled = inLibrary && !changed();
      }
    }
    const index = i ?? state.voices.length;
    state.voices[index] = voice;
    if (!original && p) p.voice = index;
    voiceUsers(index).forEach(refresh);
    viewState.desk = null;
    if (inLibrary) {
      syncState.pendingVoiceSave = voice;
      tabs.voices.reveal = { key: voice.id };
      if (viewState.page === 'library') location.hash = '/studio';
    }
    endSample();
    state.test.voice = index;
    flushChanges();
  };
  if (inLibrary) {
    viewState.desk = { id: v.id, initial };
    if (host) viewState.desk.refreshHost = () => {
      const live = providerFor(v);
      if (nameField.isConnected && (
        live?.model !== host.model || live?.protocol !== host.protocol || live?.default_voice !== host.default_voice
      )) resume(viewState.desk.changed ? readDraft() : v);
    };
    const update = e => {
      if (e?.target.closest('.listen-editor')) return;
      viewState.desk.changed = changed();
      $('#error').textContent = '';
      $('#voiceState').textContent = viewState.desk.changed ? '未保存' : '';
      saveButton.disabled = checking || !controls || !viewState.desk.changed;
    };
    const form = root.querySelector('.studio-page');
    form.addEventListener('input', update);
    form.addEventListener('change', update);
    update();
  }
  saveButton.onclick = async () => {
    if (await commit() !== false) dialog.close();
  };
}

function closeVoiceEditor(isNew, commit) {
  if (!viewState.desk?.changed) return dialog.close();
  const leave = $('#leaveVoice');
  if (leave.open) return;
  leave.querySelector('#leave-title').textContent = isNew ? '新建声音尚未保存' : '声音有未保存的修改';
  leave.querySelector('.dialog-body p').textContent = isNew ? '离开前要先保存这个新声音，还是直接放弃？' : '要先保存这次调音吗？';
  leave.querySelector('[value="discard"]').textContent = isNew ? '放弃新建' : '放弃修改';
  endSample();
  leave.showModal();
  // Autofocus is blocked by sandboxed dashboards.
  leave.querySelector('[value="save"]').focus({ preventScroll: true });
  leave.onclick = event => {
    if (event.target !== leave) return;
    const box = leave.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)
      leave.close('');
  };
  leave.addEventListener('close', async () => {
    const choice = leave.returnValue;
    leave.returnValue = '';
    if (choice === 'save') {
      if (await commit() === false) return;
    } else if (choice !== 'discard') return;
    viewState.desk = null;
    dialog.close();
  }, { once: true });
}

export { editVoice };
