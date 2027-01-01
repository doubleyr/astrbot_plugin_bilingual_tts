import { describeClip } from './analysis.js';
import { bounded, bridge } from './bridge.js';
import { esc, icon, message, opt } from './components.js';
import { cloneProtocol, effectiveProfile, modelFor, providerFor, sharedModel, sourceKey } from './models.js';
import { state, viewState } from './store.js';
import { toneAction } from './tone-action.js';

const accept = '.mp3,.wav,audio/mpeg,audio/wav';
const validFile = file => file && /\.(mp3|wav)$/i.test(file.name) && file.size > 0 && file.size <= 4194304;
const fileName = file => Array.from(file.name.replace(/\.(mp3|wav)$/i, '').trim()).slice(0, 80).join('');

// A plugin frame may block window.confirm. Preserve the editor, its file and
// the active recording until the user explicitly discards the transcript.
function dismissRecording(box) {
  if (!viewState.transcriptDirty) return box.close();
  if (document.getElementById('discardTranscript')) return;
  const prompt = document.createElement('dialog');
  prompt.id = 'discardTranscript';
  prompt.setAttribute('aria-labelledby', 'discardTranscriptTitle');
  prompt.innerHTML = `<div class="dialog-title"><h3 id="discardTranscriptTitle">录音原文尚未保存</h3></div>
    <div class="dialog-body"><p>放弃修改后，刚才编辑的原文会丢失。</p></div>
    <div class="action"><button type="button" class="btn destructive" value="discard">放弃修改</button>
      <button type="button" class="btn primary" value="continue">继续编辑</button></div>`;
  prompt.onclick = e => {
    const button = e.target.closest('button');
    if (button) prompt.close(button.value);
  };
  prompt.onclose = () => {
    prompt.remove();
    if (prompt.returnValue === 'discard') box.close();
    else box.querySelector('textarea')?.focus();
  };
  document.body.append(prompt);
  prompt.showModal();
  prompt.querySelector('[value=continue]').focus({ preventScroll: true });
}

function watchTranscript(box, input) {
  const original = input.value;
  input.oninput = () => { viewState.transcriptDirty = input.value !== original; };
  box.addEventListener('close', () => { viewState.transcriptDirty = false; }, { once: true });
}

function encode(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(Error('录音读取失败，请重新选择文件。'));
    reader.readAsDataURL(file);
  });
}

export function bindRecordingDrop(target, select) {
  target.ondragover = e => {
    e.preventDefault();
    target.classList.add('over');
  };
  target.ondragleave = () => target.classList.remove('over');
  target.ondrop = e => {
    e.preventDefault();
    target.classList.remove('over');
    const file = e.dataTransfer.files[0];
    if (file) select(file);
  };
}

export function importRecording({ services, source, file, uploaded }) {
  const { box, q, submit, request, msg } = toneAction({
    title: '导入克隆音色', className: 'recording-action', confirm: '确认上传', onDismiss: dismissRecording,
    content: `<input type="file" id="clipInput" accept="${accept}" hidden>
      <button type="button" id="uploadClip">${icon('upload')}<strong class="cut">选择录音或拖放到这里</strong>
        <small>MP3 / WAV · 最大 4 MiB · 建议使用单人干声</small></button>
      <audio controls hidden preload="metadata" id="clipPreview" aria-label="试听待上传的录音"></audio>
      <label class="field">音色名称<input type="text" id="clipName" maxlength="80" placeholder="留空自动编号"></label>
      <label class="field"><span>录音原文 <small>选填，部分即时克隆服务需要</small></span>
        <textarea id="referenceText" rows="3" maxlength="2000" placeholder="逐字填写录音中的话，可稍后补充"></textarea>
      </label>
      ${services.length ? `<label class="field">导入后选用的服务<span class="select-wrap">
        <select id="librarySource">${services.map(s => opt(s.key, s.name, s.key === source)).join('')}</select>
        ${icon('down')}</span></label>` : ''}
      <small class="recording-note">${icon('shield')}请使用本人或已获授权的录音。上传到 AstrBot 主机后可跨服务复用。</small>`,
  });
  const name = q('#clipName'), preview = q('#clipPreview'), pick = q('#uploadClip'), input = q('#clipInput');
  const hint = q('#uploadClip small'), transcript = q('#referenceText');
  let selected, savedId;
  watchTranscript(box, transcript);
  submit.id = 'confirmUpload';
  submit.disabled = true;
  function release() {
    preview.pause();
    preview.onloadedmetadata = null;
    if (preview.src) URL.revokeObjectURL(preview.src);
    preview.removeAttribute('src');
    preview.hidden = true;
  }
  function stage(next) {
    if (!next || savedId || box.dataset.busy === 'true') return;
    release();
    if (!name.value || (selected && name.value === fileName(selected))) name.value = fileName(next);
    selected = next;
    pick.title = next.name + ' · 点击更换';
    q('#uploadClip strong').textContent = next.name;
    hint.textContent = Math.ceil(next.size / 1024) + ' KiB · 点击更换';
    submit.disabled = !validFile(next);
    msg.textContent = submit.disabled ? '请选择不超过 4 MiB 的 MP3 或 WAV 文件。' : '';
    if (submit.disabled) return;
    preview.onloadedmetadata = () => {
      if (Number.isFinite(preview.duration)) hint.textContent = preview.duration.toFixed(1) + ' 秒 · ' + hint.textContent;
    };
    preview.src = URL.createObjectURL(next);
    preview.hidden = false;
  }
  box.addEventListener('close', release, { once: true });
  pick.onclick = () => input.click();
  input.onchange = () => {
    stage(input.files[0]);
    input.value = '';
  };
  bindRecordingDrop(pick, stage);
  stage(file);
  submit.onclick = async () => {
    if (!validFile(selected)) return;
    const text = transcript.value.trim();
    if (!savedId) {
      const body = { action: 'upload', name: name.value.trim() };
      const service = q('#librarySource');
      await request(body, result => {
        if (!result.id || !state.library.some(t => t.id === result.id && t.mime))
          throw Error('未收到新录音信息，请先核对录音列表。');
        savedId = result.id;
        uploaded(service?.value || '', savedId);
        if (service) service.disabled = true;
        name.disabled = pick.disabled = true;
      }, async () => { body.audio = await encode(selected); });
      if (!savedId) return;
    }
    if (!text) return box.close();

    // A transcript is a separate write. A retry must never re-upload the recording.
    submit.textContent = '保存原文';
    await request({ action: 'transcript', id: savedId, text }, () => box.close());
    if (box.open) msg.textContent = '录音已上传，原文未保存。' + msg.textContent;
  };
  return box;
}

const requirements = {
  cosy: '3–10 秒单人干声，即时克隆需填写原文。',
  fish_audio: '10–30 秒单人录音，即时克隆需填写原文。',
  gpt_sovits: '3–10 秒单人干声，原文选填。',
  minimax: '录音时长 10 秒至 5 分钟，首次使用还可能收取克隆费。',
  openai: '录音与本人声明须为同一人，时长各不超过 60 秒。',
  elevenlabs: '需 Starter+ 订阅，建议使用 10 秒至 3 分钟的单人干声。',
  dashscope: '录音时长 5–60 秒，推荐 10–20 秒、采样率至少 16 kHz。音色与当前模型绑定。',
  stepfun: '建议使用 5–10 秒录音，2.5 版最短 3 秒。',
};
function recordingInfo(clip, protocol) {
  return `<div class="recording-heading"><strong>${esc(clip.name)}</strong>
    <button type="button" class="link" id="inspectClip">${icon('wave')}检查录音</button></div>
    ${requirements[protocol] ? `<small>${requirements[protocol]}</small>` : ''}
    <div id="audioReport" class="notice" hidden role="status"></div>`;
}
function inspectRecording({ box, q }, clip, protocol) {
  const inspect = q('#inspectClip'), report = q('#audioReport');
  inspect.onclick = async () => {
    inspect.disabled = true;
    report.hidden = false;
    report.textContent = '正在本机检查录音…';
    try {
      const blob = await readRecording({ id: clip.id });
      if (!box.open) return;
      const ctx = new OfflineAudioContext(1, 1, 16000);
      const audio = await bounded(ctx.decodeAudioData(await blob.arrayBuffer()), 10000);
      report.textContent = describeClip(audio, protocol);
    } catch {
      report.textContent = '无法读取或分析录音，请检查文件格式。';
    } finally {
      inspect.disabled = false;
    }
  };
}

export function editTranscript({ row, source }) {
  const { clip } = row;
  const service = row.bindings.find(b => b.service.key === source)?.service;
  const protocol = service && cloneProtocol(service.ref);
  const action = toneAction({
    title: '录音原文', className: 'recording-action', confirm: '保存原文', onDismiss: dismissRecording,
    content: `${recordingInfo(clip, protocol)}
      <label class="field">参考录音原文<textarea rows="5" maxlength="2000" id="referenceText"
        placeholder="逐字填写录音中说的话"></textarea></label>
      <small>修改原文只影响之后创建的声音，已保存的声音保留各自的原文。</small>`,
  });
  const { box, q, submit, request } = action;
  inspectRecording(action, clip, protocol);
  const input = q('#referenceText');
  const original = clip.transcript || '';
  input.value = original;
  watchTranscript(box, input);
  submit.id = 'saveText';
  submit.onclick = () => {
    const text = input.value.trim();
    if (text === original) return box.close();
    request({ action: 'transcript', id: clip.id, text }, () => box.close());
  };
  return box;
}

async function readRecording(target) {
  const result = await bounded(bridge.apiPost('library', { action: 'read', ...target }));
  if (!result?.audio) throw Error(result?.error || '无法读取参考录音，请刷新后重试。');
  const bytes = Uint8Array.from(atob(result.audio), c => c.charCodeAt(0));
  return new Blob([bytes], { type: result.mime });
}

async function checkLength(file, protocol) {
  const [min, max] = { minimax: [10, 300], elevenlabs: [1, 180], dashscope: [5, 60],
    stepfun: [3, 15] }[protocol] || [0, 60];
  const player = new Audio();
  const url = URL.createObjectURL(file);
  try {
    const length = await bounded(new Promise((resolve, reject) => {
      player.onloadedmetadata = () => resolve(player.duration);
      player.onerror = () => reject(Error('无法读取录音，请检查文件。'));
      player.preload = 'metadata';
      player.src = url;
    }), 7000);
    if (!(length > 0 && length >= min && length <= max)) throw Error('录音时长不符合当前模型要求，请检查文件。');
  } finally {
    player.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

function cloneFields(protocol) {
  switch (protocol) {
    case 'openai':
      return `<label class="field">声明记录 ID<input id="consentId" maxlength="200" placeholder="填写已有 ID 或上传下方录音"></label>
        <div id="consentPanel">
          <label class="field">声明语言<span class="select-wrap">
            <select id="consentLang"><option value="zh">中文</option><option value="en">English</option></select>
            ${icon('down')}</span></label>
          <label class="field">本人声明录音<input id="consentFile" type="file" accept="${accept}"></label>
          <small>按 <a href="https://developers.openai.com/api/docs/guides/custom-voices" target="_blank" rel="noopener noreferrer">OpenAI 官方示例 ↗</a>
            录制，支持 MP3 或 WAV，最大 4 MiB。</small>
        </div>`;
    case 'stepfun':
      return `<label class="field">录音原文（选填）<textarea rows="3" maxlength="500" id="stepfunText"
        placeholder="留空自动识别"></textarea></label>`;
    case 'elevenlabs':
      return '<label class="key-reset"><input type="checkbox" id="elNoise">移除背景噪音</label>';
    case 'dashscope':
      return '<label class="key-reset"><input type="checkbox" id="dsPreprocess">启用音频预处理（降噪与人声增强）</label>';
    default:
      return '';
  }
}

export function createClone({ row, source, service, choose }) {
  if (!service || service.key !== source || service.profile.cloning !== 'cloud')
    return message('请选择支持云端创建的语音服务。');
  const { clip } = row;
  const { ref, protocol, model, base } = service;
  const hosted = source.startsWith('p:');
  // The recording can be sent only to the destination shown when this dialog opened.
  const target = { source, id: clip.id, target_model: model };
  if (hosted) target.host_revision = providerFor(ref)?.revision;
  const changed = () => sourceKey(ref) !== source || sharedModel(ref) !== model ||
    cloneProtocol(ref) !== protocol || effectiveProfile(ref)?.cloning !== 'cloud' ||
    (hosted ? providerFor(ref)?.revision !== target.host_revision : (modelFor(ref)?.base_url || '') !== base);
  let destination = 'AstrBot 托管';
  if (!hosted) {
    try { destination = new URL(base).origin; }
    catch { destination = '请核对连接地址'; }
  }
  const action = toneAction({
    title: '创建云端音色', className: 'recording-action', confirm: '创建云端音色', onDismiss: dismissRecording,
    content: `${recordingInfo(clip, protocol)}
      <div class="recording-warning"><strong>${esc(service.name)} · ${esc(model || '默认模型')}</strong>
        <small>${esc(destination)}</small>确认后会把录音上传给该服务，每次创建都可能单独计费。</div>
      <label class="field">克隆音色名称<input id="cloneName" maxlength="80" placeholder="留空使用录音名称"></label>
      ${cloneFields(protocol)}`,
  });
  const { box, q, msg, submit, request } = action;
  inspectRecording(action, clip, protocol);
  if (protocol === 'stepfun') watchTranscript(box, q('#stepfunText'));
  if (protocol === 'openai')
    q('#consentId').oninput = e => { q('#consentPanel').hidden = !!e.target.value.trim(); };
  submit.id = 'cloudCreate';
  const changedMessage = hosted ? '托管服务已变更，请重新选择服务。' : '语音服务已变更，请重新选择服务。';
  submit.onclick = () => {
    if (changed()) {
      msg.textContent = changedMessage;
      return;
    }
    const body = { ...target, action: 'clone', protocol, name: q('#cloneName').value.trim() };
    const consent = q('#consentFile')?.files[0];
    if (protocol === 'openai') {
      body.consent = q('#consentId').value.trim();
      if (!body.consent && !validFile(consent)) {
        msg.textContent = '请提供声明记录 ID 或不超过 4 MiB 的本人声明录音。';
        return;
      }
      body.language = q('#consentLang').value;
    }
    const text = q('#stepfunText')?.value.trim();
    if (text) body.sample_text = text;
    if (q('#elNoise')?.checked) body.remove_background_noise = true;
    if (q('#dsPreprocess')?.checked) body.enable_preprocess = true;
    request(body, result => {
      if (!result.voice) throw Error('未返回云端音色 ID，请先核对语音服务后台');
      viewState.transcriptDirty = false;
      const stale = result.target_changed || changed();
      const saved = result.items?.some(t => t.source === source && t.voice === result.voice);
      if (!stale && !result.pending && !result.unsaved && saved) {
        choose(source, result.voice);
        box.close();
        return;
      }
      // The remote write succeeded. Preserve its ID without selecting it or offering a second write.
      submit.hidden = true;
      submit.disabled = true;
      q('#doneToneAction').textContent = '完成';
      const note = document.createElement('p');
      note.textContent = stale ? '服务已变更，未选用返回的音色。请先复制原服务返回的 ID。'
        : result.pending ? '已提交创建，请复制 ID，稍后到服务后台确认就绪。请勿重复创建。'
        : '云端创建成功，但本地未保存。请复制 ID，稍后手动添加。';
      const id = document.createElement('input');
      id.readOnly = true;
      id.setAttribute('aria-label', result.pending ? '待确认的音色 ID' : '云端返回的音色 ID');
      id.value = result.voice;
      id.onclick = () => id.select();
      q('.dialog-body').replaceChildren(note, id);
    }, async () => {
      await checkLength(await readRecording(target), protocol);
      if (protocol === 'openai' && !body.consent) {
        await checkLength(consent, protocol);
        body.recording = await encode(consent);
      }
      if (changed()) throw Error(changedMessage);
    });
  };
  return box;
}
