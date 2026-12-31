import { describeClip } from './analysis.js';
import { bounded, bridge } from './bridge.js';
import { copyFieldSelection, esc, icon, opt } from './components.js';
import { libraryBusy, libraryWrite, reloadLibrary, saveTranscript } from './library-actions.js';
import {
  cloneProtocol, connectionName, controlsFor, effectiveProfile, impactedPlans, modelFor, providerFor,
  sharedModel, sourceKey,
} from './models.js';
import { endSample } from './player.js';
import { connectionChecks, state, textDrafts, viewState } from './store.js';
import { directoryVersion } from './voice-directory.js';

// A single-item dialog leaves the parent editor, scroll position and playback intact.
function assetForm(title, content, submit = '') {
  const box = document.createElement('dialog');
  box.id = 'assetForm';
  box.setAttribute('aria-label', title);
  box.innerHTML = `<div class="dialog-title"><h3>${esc(title)}</h3>
      <button type="button" class="icon" aria-label="关闭">${icon('x')}</button></div>
    <div class="dialog-body">
      ${content}
      <div id="assetMessage" role="status"></div>
    </div>
    <div class="action">
      <button type="button" class="btn" id="assetCancel">取消</button>${submit}
    </div>`;
  const get = selector => box.querySelector(selector);
  const message = get('#assetMessage');
  const form = {
    box, get,
    tell(text) {
      message.textContent = text;
      message.scrollIntoView({ block: 'nearest' });
    },
    close() {
      if (!box.isConnected || libraryBusy()) return;
      viewState.assetBack = null;
      box.close();
      box.remove();
      form.dispose?.();
    },
    async run(task) {
      if (libraryBusy() || box.inert) return;
      box.inert = true;
      try {
        await task();
      } catch (error) {
        form.tell(error.message || '操作未完成，请检查后重试。');
      } finally {
        box.inert = false;
      }
    },
  };
  viewState.assetBack = form.close;
  get('#assetCancel').onclick = get('.dialog-title button').onclick = form.close;
  box.oncancel = e => {
    e.preventDefault();
    form.close();
  };
  box.onclick = e => {
    if (e.target !== box) return;
    const rect = box.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom)
      form.close();
  };
  document.body.append(box);
  box.showModal();
  return form;
}

const assetButton = (id, label, style = 'primary') =>
  `<button type="button" class="btn ${style}" id="${id}">${label}</button>`;
const clipById = id => state.library.find(item => item.mime && item.id === id);
const transcriptField = (id, label) => `<label class="field">${label}
  <textarea id="${id}" rows="3" maxlength="2000" placeholder="填写录音中说的话"></textarea></label>`;

function savedPreset(result, source, voice) {
  return result.items?.find(item => item.voice === voice && item.source === source &&
    (!result.id || item.id === result.id));
}

export function addPreset({ services, source, voice = '', name = '', valid, done }) {
  const choice = services ? `<label class="field">语音服务<span class="select-wrap"><select id="manualSource">
    ${services.map(s => opt(s.key, s.name, s.key === source)).join('')}</select>${icon('down')}</span></label>` : '';
  const form = assetForm(services ? '手动添加音色' : '存为预设',
    `${choice}<label class="field">音色 ID
       <input id="manualId" maxlength="200" autocomplete="off" ${voice ? 'readonly' : ''} value="${esc(voice)}"></label>
     <label class="field">音色名称（可选）
       <input id="manualName" maxlength="80" placeholder="留空自动编号" value="${esc(name.slice(0, 80))}"></label>`,
    assetButton('manualSave', '保存预设'));
  const { get } = form;
  get('#manualSave').onclick = () => form.run(async () => {
    const id = get('#manualId').value.trim();
    const key = get('#manualSource')?.value || source;
    const label = get('#manualName').value.trim();
    if (!id) throw Error('请填写音色 ID。');
    if (!key) throw Error('请选择语音服务。');
    if (state.library.some(t => t.source === key && t.voice === id && (!label || t.name === label)))
      throw Error('已保存此音色。要另存为别名，请填写不同名称。');
    form.tell('正在保存预设…');
    const result = await libraryWrite({ action: 'preset', source: key, voice: id, name: label }, { valid });
    const saved = savedPreset(result, key, id);
    if (!saved || result.changed) throw Error('请刷新页面，核对原语音服务下的预设。');
    form.close();
    done?.(saved);
  });
  get(voice ? '#manualName' : '#manualId').select();
}

function deletionImpact(item) {
  if (!item.mime) return '<p>仅移除本地预设。已保存的声音仍使用原 ID，云端音色不会删除。</p>';
  const users = state.voices.filter(v => v.sample_id === item.id);
  const plans = impactedPlans(users);
  const names = list => list.map(row => esc(row.name)).join('、');
  return `<p>这会删除录音及库内原文。已创建的云端音色不受影响。</p>
    ${users.length ? `<p>以下声音需重选音色：${names(users)}。</p>` : ''}
    ${plans.length ? `<p>以下方案将保留文字，暂停发声：${names(plans)}。</p>` : ''}
    ${textDrafts.has(item.id) ? '<p>此录音未保存的原文也会删除。</p>' : ''}`;
}

export function editAsset({ item, action, done }) {
  const deleting = action === 'delete';
  const text = action === 'transcript';
  const type = item.mime ? '录音' : '预设';
  const title = deleting ? '删除' + type + '？' : text ? '编辑录音原文' : '修改' + type + '名称';
  const body = deleting ? deletionImpact(item) : text ?
    transcriptField('referenceText', '录音原文') + '<small>留空可清除库内原文。已保存的声音不会改变。</small>' :
    '<label class="field">名称<input id="assetName" maxlength="80" placeholder="留空自动编号"></label>';
  const form = assetForm(title,
    `<strong>${esc(item.name)}</strong>${item.voice ? `<small>${esc(item.voice)}</small>` : ''}${body}`,
    assetButton('editOK', deleting ? '确认删除' : '保存', deleting ? 'destructive' : 'primary'));
  const { get } = form;
  if (!deleting) {
    const field = get(text ? '#referenceText' : '#assetName');
    field.value = text ? textDrafts.get(item.id) ?? item.transcript ?? '' : item.name;
    field.select();
  }
  get('#editOK').onclick = () => form.run(async () => {
    const result = text ? await saveTranscript(item.id, get('#referenceText').value) :
      await libraryWrite({ action, id: item.id, ...(deleting ? {} : { name: get('#assetName').value.trim() }) });
    if (result.delete_failed) {
      // Keep the dialog open for a second, local-only deletion attempt.
      form.dispose = () => done?.(item, action, result);
      let status = result.detached ? '引用已解除，录音仍在。' : type + '仍在。';
      try {
        await reloadLibrary();
        if (!state.library.some(row => row.id === item.id)) {
          form.close();
          return;
        }
      } catch {
        status += '重新读取声音库失败。';
      }
      form.tell(status + '请检查主机存储后重试删除。');
      get('#editOK').textContent = '重试删除';
      return;
    }
    form.dispose = null;
    form.close();
    done?.(state.library.find(row => row.id === item.id) || item, action, result);
  });
}

const validRecording = file => file && /\.(mp3|wav)$/i.test(file.name) && file.size > 0 && file.size <= 4194304;
function encodedFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(Error('无法读取文件，请重新选择。'));
    reader.readAsDataURL(file);
  });
}

export function importRecording({ file, done, changed }) {
  const form = assetForm('导入录音', `
    <input type="file" id="clipInput" accept=".mp3,.wav,audio/mpeg,audio/wav" hidden>
    <button class="clip-drop" type="button">
      ${icon('mic')}<strong>选择录音文件</strong><small>可拖入 MP3 或 WAV，最大 4 MiB</small>
    </button>
    <div class="clip-preview" hidden>
      <div class="gather"><strong class="fill"></strong><button type="button" class="link">更换文件</button></div>
      <audio controls preload="metadata" aria-label="本机预听"></audio>
      <small role="status"></small>
    </div>
    <label class="field">录音名称<input id="clipName" maxlength="80" placeholder="留空自动编号"></label>
    ${transcriptField('clipTranscript', '录音原文（可选）')}
    <small>请使用已获授权的录音。上传后保存在 AstrBot 主机，合成或创建云端音色时可能发往语音服务商。</small>`,
    assetButton('uploadClip', '上传录音'));
  const { box, get } = form;
  const preview = get('.clip-preview');
  const audio = get('audio');
  const drop = get('.clip-drop');
  const input = get('#clipInput');
  const submit = get('#uploadClip');
  const transcript = get('#clipTranscript');
  const label = get('#clipName');
  const replace = get('.clip-preview button');
  const report = get('.clip-preview small');
  let selected, url, uploaded, finished = false;
  submit.disabled = true;
  audio.onplay = () => endSample(audio);
  function release() {
    selected = null;
    if (!url) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    URL.revokeObjectURL(url);
    url = '';
  }
  form.dispose = () => {
    release();
    if (uploaded && !finished) changed?.();
  };
  async function choose(next) {
    if (uploaded || !next || box.inert) return;
    release();
    submit.disabled = true;
    drop.hidden = false;
    preview.hidden = true;
    if (!validRecording(next)) return form.tell('请选择非空且不超过 4 MiB 的 MP3 或 WAV 文件。');
    selected = next;
    form.tell('');
    drop.hidden = true;
    preview.hidden = false;
    submit.disabled = false;
    get('.clip-preview strong').textContent = next.name;
    audio.src = url = URL.createObjectURL(next);
    report.textContent = '正在本机检查录音…';
    try {
      const context = new OfflineAudioContext(1, 1, 16000);
      const decoded = await bounded(context.decodeAudioData(await next.arrayBuffer()), 10000);
      if (selected === next) report.textContent = describeClip(decoded);
    } catch {
      if (selected === next) report.textContent = '浏览器无法分析此文件，仍可尝试回听或上传。';
    }
  }
  drop.onclick = replace.onclick = () => input.click();
  input.onchange = () => {
    choose(input.files[0]);
    input.value = '';
  };
  box.ondragover = event => {
    event.preventDefault();
    if (!uploaded) drop.classList.add('over');
  };
  box.ondragleave = () => drop.classList.remove('over');
  box.ondrop = event => {
    event.preventDefault();
    drop.classList.remove('over');
    choose(event.dataTransfer.files[0]);
  };
  if (file) choose(file);
  submit.onclick = () => form.run(async () => {
    if (!uploaded) {
      form.tell('正在上传至 AstrBot 主机…');
      const body = { action: 'upload', name: label.value.trim() };
      const receipt = await libraryWrite(body, { prepare: async () => { body.audio = await encodedFile(selected); } });
      uploaded = receipt.id;
      if (!uploaded) throw Error('未收到录音 ID，请先刷新并核对声音库。');
      label.disabled = replace.disabled = input.disabled = true;
    }
    if (!clipById(uploaded)) throw Error('录音已不存在，请关闭后重新导入。');
    const text = transcript.value.trim();
    if (text) {
      textDrafts.set(uploaded, text);
      form.tell('录音已上传，正在保存原文…');
      try {
        await saveTranscript(uploaded, text);
      } catch (error) {
        submit.textContent = '仅保存原文';
        transcript.oninput = () => textDrafts.set(uploaded, transcript.value);
        throw Error('录音已上传，原文未保存。' + error.message);
      }
    }
    const recording = clipById(uploaded);
    if (!recording) throw Error('录音已不存在，请关闭后重新导入。');
    textDrafts.delete(uploaded);
    finished = true;
    form.close();
    done?.(recording);
  });
}

const requirements = {
  minimax: { min: 10, max: 300, hint: '录音需 10 秒至 5 分钟。首次使用可能另收克隆费。' },
  elevenlabs: { min: 1, max: 180, hint: '需 Starter 或更高订阅。录音需 1 秒至 3 分钟，建议至少 10 秒、无噪音。' },
  openai: { min: 0, max: 60, hint: '参考录音与本人声明录音须为同一人，每段不超过 60 秒。' },
  dashscope: { min: 5, max: 60, hint: '录音需 5–60 秒，建议 10–20 秒、至少 16 kHz。新音色与当前模型绑定。' },
  stepfun: { min: 3, max: 15, hint: '建议使用 5–10 秒的清晰单人录音，2.5 模型最短 3 秒。' },
};

function checkDuration(file, { min, max }) {
  return new Promise((resolve, reject) => {
    const audio = new Audio();
    const url = URL.createObjectURL(file);
    const finish = error => {
      clearTimeout(timer);
      audio.onerror = audio.onloadedmetadata = null;
      audio.removeAttribute('src');
      audio.load();
      URL.revokeObjectURL(url);
      if (error) reject(Error(error));
      else resolve();
    };
    const failed = () => finish('无法读取录音时长，请检查文件。');
    const timer = setTimeout(failed, 7000);
    audio.onerror = failed;
    audio.onloadedmetadata = () => {
      const duration = audio.duration;
      if (!Number.isFinite(duration) || duration <= 0) return failed();
      finish(duration < min || duration > max
        ? `录音约 ${duration.toFixed(1)} 秒，${min ? '需 ' + min + '–' : '不得超过 '}${max} 秒。` : '');
    };
    audio.preload = 'metadata';
    audio.src = url;
  });
}

function cloudFields(protocol) {
  switch (protocol) {
    case 'openai':
      return `<label class="field">声明记录 ID
          <input id="consentId" placeholder="填写已有 ID，或上传下方录音" maxlength="200"></label>
        <div id="consentPanel">
          <label class="field">本人声明录音语言
            <span class="select-wrap"><select id="consentLang"><option value="zh">中文</option>
              <option value="en">English</option></select>${icon('down')}</span>
          </label>
          <small>请按 <a href="https://developers.openai.com/api/docs/guides/custom-voices" target="_blank"
            rel="noopener noreferrer">OpenAI 官方示例 ↗</a> 录制，限 4 MiB 内的 MP3 或 WAV。</small>
          <input aria-label="本人声明录音" id="consentFile" type="file" accept=".mp3,.wav,audio/mpeg,audio/wav">
        </div>`;
    case 'stepfun':
      return `<label class="field">随录音上传原文（可选）
        <textarea rows="2" maxlength="500" id="stepfunText" placeholder="留空自动识别，最多 500 字"></textarea></label>`;
    case 'elevenlabs':
      return '<label class="key-reset"><input type="checkbox" id="elNoise">移除背景噪音</label>';
    case 'dashscope':
      return '<label class="key-reset"><input type="checkbox" id="dsPreprocess">音频预处理（降噪与人声增强）</label>';
    default:
      return '';
  }
}

function destination(voice) {
  const model = modelFor(voice);
  if (!model) return (providerFor(voice)?.label || voice.tts_provider_id) + ' · AstrBot 托管';
  let origin;
  try {
    origin = new URL(model.base_url).origin;
  } catch {
    origin = '';
  }
  return [connectionName(model), origin].filter(Boolean).join(' · ');
}

// The selected service, connection and model are frozen for the whole operation,
// including the local duration check. Closing this task releases consent files.
export function mountCloudVoice({ container, voice, recording, done }) {
  const source = sourceKey(voice);
  const protocol = cloneProtocol(voice);
  const model = sharedModel(voice);
  const service = controlsFor(voice);
  const limit = requirements[protocol];
  if (!limit || effectiveProfile(voice)?.cloning !== 'cloud') {
    container.textContent = '此模型不支持云端创建，请改用音色 ID 或选择其他语音服务。';
    return () => {};
  }
  const revision = providerFor(voice)?.revision;
  const hosted = source.startsWith('p:');
  const version = directoryVersion(source);
  const valid = () => container.isConnected && !disposed && sourceKey(voice) === source &&
    !!clipById(recording.id) && directoryVersion(source) === version &&
    (hosted ? revision && revision === providerFor(voice)?.revision : service === controlsFor(voice)) &&
    model === sharedModel(voice) && protocol === cloneProtocol(voice) &&
    effectiveProfile(voice)?.cloning === 'cloud';
  const target = destination(voice);
  container.innerHTML = `<div class="cloud-fields">
    <div class="cloud-target">
      <strong>${esc(target)}</strong>
      <span>模型 · ${esc(model || '服务默认')}</span>
      <span>录音 · ${esc(recording.name)}</span>
    </div>
    <small>${limit.hint}</small>
    <label class="field">云端音色名称<input id="cloneName" maxlength="80" placeholder="留空使用录音名称"></label>
    ${cloudFields(protocol)}
    <small>每次创建都会将录音${protocol === 'openai' ? '和声明材料' : ''}上传至该服务，可能计费。取消调音不会撤销创建。</small>
    <div id="cloudMessage" role="status"></div>
    ${assetButton('cloudCreate', '创建云端音色')}
  </div>`;
  const get = selector => container.querySelector(selector);
  const create = get('#cloudCreate');
  const output = get('#cloudMessage');
  const consent = get('#consentId');
  const transcript = get('#stepfunText');
  if (transcript && recording.transcript?.length <= 500) transcript.value = recording.transcript;
  if (consent) consent.oninput = () => {
    get('#consentPanel').hidden = !!consent.value.trim();
    if (get('#consentPanel').hidden) get('#consentFile').value = '';
  };
  let disposed = false;
  function tell(text) {
    output.textContent = text;
    output.scrollIntoView({ block: 'nearest' });
  }
  function onChanged() {
    if (valid() || disposed) return;
    create.disabled = true;
    if (consent) {
      consent.value = '';
      get('#consentFile').value = '';
    }
    const returned = output.querySelector('input');
    if (returned) returnedId(returned.value, true);
    else tell((hosted ? '托管服务' : '语音服务') + '已变更，请刷新后重新选择。');
  }
  connectionChecks.add(onChanged);
  onChanged();
  const parent = container.closest('dialog') || container;
  async function run(task) {
    if (libraryBusy() || parent.inert || disposed) return;
    if (!valid()) return onChanged();
    parent.inert = true;
    try {
      await task();
    } catch (error) {
      if (!disposed) tell(error.message || '请检查录音和语音服务。');
    } finally {
      parent.inert = false;
    }
  }

  function complete(preset) {
    parent.inert = false;
    done(preset);
  }
  function returnedId(id, pending, name) {
    create.hidden = true;
    tell(pending
      ? '请先到原语音服务后台确认创建结果，勿重复提交。就绪后可手动添加此 ID。'
      : '云端已创建，本地预设未保存。请核对上方服务后仅保存预设。');
    const field = document.createElement('input');
    field.readOnly = true;
    field.value = id;
    field.setAttribute('aria-label', pending ? '待确认的音色 ID' : '已创建的音色 ID');
    field.onclick = () => field.select();
    const copy = document.createElement('button');
    copy.className = 'link';
    copy.type = 'button';
    copy.textContent = '复制 ID';
    copy.onclick = () => {
      copy.textContent = copyFieldSelection(field) ? '已复制' : '请手动复制';
    };
    output.append(field, copy);
    if (pending) return;
    const save = document.createElement('button');
    save.id = 'saveReturnedId';
    save.type = 'button';
    save.className = 'btn primary';
    save.textContent = '仅保存预设';
    const status = document.createElement('span');
    output.append(save, status);
    save.onclick = () => run(async () => {
      try {
        const result = await libraryWrite({ action: 'preset', source, voice: id, name }, { valid });
        const preset = savedPreset(result, source, id);
        if (result.changed || !preset) {
          save.remove();
          status.textContent = '请刷新并核对原服务下的预设。';
          return;
        }
        complete(preset);
      } catch (error) {
        status.textContent = error.message || '本地保存失败。';
      }
    });
  }

  create.onclick = () => run(async () => {
    const body = {
      action: 'clone', source, protocol, id: recording.id,
      name: get('#cloneName').value.trim(), target_model: model,
    };
    if (hosted) {
      body.host_revision = revision;
      if (state.voices.some(v => v.id === voice.id && sourceKey(v) === source)) body.preset_id = voice.id;
    }
    const file = get('#consentFile')?.files[0];
    if (consent) {
      body.consent = consent.value.trim();
      if (body.consent && !/^[A-Za-z0-9_-]{4,200}$/.test(body.consent)) throw Error('请输入有效的声明记录 ID。');
      if (!body.consent && !validRecording(file)) throw Error('请填写已有声明 ID，或提供不超过 4 MiB 的本人声明录音。');
      body.language = get('#consentLang').value;
    }
    if (transcript?.value.trim()) body.sample_text = transcript.value.trim();
    if (get('#elNoise')?.checked) body.remove_background_noise = true;
    if (get('#dsPreprocess')?.checked) body.enable_preprocess = true;
    let submitting = false;
    tell('正在检查录音…');
    const prepare = async () => {
      const ref = await bounded(bridge.apiPost('library', {
        action: 'read', id: recording.id, source, host_revision: revision, target_model: model,
      }));
      if (!ref?.audio) throw Error(ref?.error || '无法读取参考录音，请刷新后重试。');
      const bytes = Uint8Array.from(atob(ref.audio), c => c.charCodeAt(0));
      await checkDuration(new Blob([bytes], { type: ref.mime }), limit);
      if (consent && !body.consent) {
        await checkDuration(file, limit);
        body.recording = await encodedFile(file);
        if (body.recording === ref.audio) throw Error('请分别提供本人声明录音和参考录音。');
      }
    };
    const onSubmit = () => {
      submitting = true;
      tell('正在创建音色，请勿重复提交…');
    };
    let result;
    try {
      result = await libraryWrite(body, { valid, prepare, onSubmit });
      if (!result.voice) throw Error('未返回音色 ID。');
    } catch (error) {
      if (!submitting || error.conflict) throw error;
      create.hidden = true;
      throw Error((error.message || '创建结果未知。').replace('请重试', '请核对结果') +
        ' 请先核对语音服务后台，避免重复创建。');
    }
    if (disposed) return;
    if (result.pending || result.changed || result.target_changed || !valid()) return returnedId(result.voice, true);
    const preset = savedPreset(result, source, result.voice);
    if (result.unsaved || !preset) return returnedId(result.voice, false, body.name || recording.name);
    complete(preset);
  });
  return () => {
    disposed = true;
    connectionChecks.delete(onChanged);
    container.replaceChildren();
  };
}

export function createCloudVoice({ voice, recording, done }) {
  const form = assetForm('云端创建', '<div class="cloud-form"></div>');
  form.dispose = mountCloudVoice({
    container: form.get('.cloud-form'), voice, recording,
    done(item) {
      form.close();
      done?.(item);
    },
  });
  const button = form.get('#cloudCreate');
  if (button) form.get('.action').append(button);
}
