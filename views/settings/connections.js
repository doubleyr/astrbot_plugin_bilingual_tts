import { serviceImpact } from './bindings.js';
import { flushChanges } from './sync.js';
import { $, action, dialog, errorBox, esc, field, icon, ok, opt, popup, warn } from './components.js';
import { state } from './store.js';
import {
  CTTS_PRESETS,
  connectionKey,
  connectionName,
  sameKeyTarget,
  sourceKey,
  supportedService,
  modelUsers,
  impactedPlans,
  protocols,
  serviceProfile,
  uid,
} from './models.js';
import { bounded, bridge } from './bridge.js';
import { refresh } from './plans.js';
import { endSample } from './player.js';
import { directories } from './voice-directory.js';
import { invalidateServicePreviews } from './preview-audio.js';
// Both entry points group exactly the same services. IDs from the two
// registries can coincide, so keep their namespaces separate.
export function serviceEntries() {
  return [
    ...state.models.map(model => ({ key: 'm:' + model.id, name: connectionName(model), model })),
    ...state.providers.filter(o => o.protocol).map(host => ({ key: 'p:' + host.id, name: host.label || host.id, host })),
  ];
}
export function serviceInfo({ model, host }) {
  const voices = model ? modelUsers(model) : state.voices.filter(v => v.tts_provider_id === host.id);
  const protocol = (model || host).protocol;
  const supported = supportedService(model || host);
  const current = model ? model.model : state.hostModels.get(host.id) || host.model;
  const summary = [supported ? protocols[protocol] : '需重选协议', current].filter(Boolean).join(' · ');
  return { voices, supported, summary, current };
}
function openConnectionPicker({
  current = '',
  onSelect,
  onAdd,
  onEditModel,
  onDeleteModel,
  onEditHost,
  back = null,
}) {
  const entries = serviceEntries();
  const sections = [];
  for (const hosted of [false, true]) {
    const rows = entries.filter(e => !!e.host === hosted).map(entry => {
      const { key, name } = entry;
      const { voices, summary } = serviceInfo(entry);
      const selected = key === current;
      const label = [summary, voices.length ? voices.length + ' 个声音共用' : '暂未绑定声音'].join(' · ');
      return `<div class="option-row ${selected ? 'selected' : ''}">
        <button type="button" class="option-main" data-conn="${esc(key)}" aria-pressed="${selected}">
          <span class="tile ${hosted ? 'hosted' : ''}">${icon(hosted ? 'layers' : 'server')}</span>
          <span class="option-copy"><strong class="cut">${esc(name)}</strong><small class="cut">${esc(label)}</small></span>
        </button>
        <div class="option-tools">${hosted
          ? action('editHostConn', 'pen', '设置语音服务模型')
          : action('editConn', 'pen', '编辑语音服务') + action('delConn', 'bin', '删除语音服务', 'icon trash')}
        </div></div>`;
    });
    if (rows.length) sections.push(`<div class="conn-group"><small class="conn-title">${hosted
      ? 'AstrBot 托管（请在 AstrBot 后台增删）' : '插件直连'}</small>${rows.join('')}</div>`);
  }
  popup(
    '选择语音服务',
    sections.join('') ||
      '<small class="empty-library">暂无可用的语音服务。</small>',
    `<button type="button" class="btn primary" id="connAdd">${icon('plus')}添加语音服务</button>`,
    back
  );
  $('#connAdd').onclick = () => onAdd();
  dialog.querySelectorAll('[data-conn]').forEach((btn) => {
    const key = btn.dataset.conn, row = btn.parentElement;
    const { model: cm, host: ch } = entries.find(e => e.key === key);
    btn.onclick = () => cm && !supportedService(cm) ? onEditModel(cm) : onSelect(key, cm, ch);
    const eBtn = row.querySelector('[data-a=editConn]');
    if (eBtn && cm) eBtn.onclick = () => onEditModel(cm);
    const dBtn = row.querySelector('[data-a=delConn]');
    if (dBtn && cm) dBtn.onclick = () => onDeleteModel(cm);
    const hBtn = row.querySelector('[data-a=editHostConn]');
    if (hBtn && ch) hBtn.onclick = () => onEditHost(ch);
  });
}
const knownModels = {
  openai: [CTTS_PRESETS.openai.model, 'gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'],
  fish_audio: [CTTS_PRESETS.fish.model, 's3-pro-free', 'drama-3', 's2.1-pro', 's2-pro'],
  minimax: ['speech-2.8-hd', 'speech-2.8-turbo', 'speech-02-hd', 'speech-02-turbo'],
  mimo: ['mimo-v2.5-tts', 'mimo-v2.5-tts-voicedesign'],
  elevenlabs: ['eleven_multilingual_v2', 'eleven_flash_v2_5', 'eleven_v3', 'eleven_v4', 'eleven_v4_turbo'],
  volcengine: ['seed-tts-2.0', 'seed-tts-1.0', 'seed-tts-1.0-concurr', 'seed-icl-2.0', 'volc.seedicl.default'],
  dashscope: [
    'cosyvoice-v3-flash',
    'cosyvoice-v3-plus',
    'cosyvoice-v3.5-flash',
    'cosyvoice-v3.5-plus',
    'cosyvoice-v2',
    'qwen-audio-3.1-tts-flash',
    'qwen-audio-3.1-tts-plus',
    'qwen3-tts-flash',
  ],
  gpt_sovits: ['api_v2'],
  edge_tts: ['edge-tts'],
  azure: ['azure-neural'],
  gemini: [
    'gemini-3.8-flash-tts',
    'gemini-3.8-flash-lite-tts',
    'gemini-2.5-flash-preview-tts',
    'gemini-2.5-pro-preview-tts',
    'gemini-3.1-flash-tts-preview',
  ],
  stepfun: ['stepaudio-3-tts', 'stepaudio-2.5-tts', 'step-tts-2', 'step-tts-mini'],
  deepseek: ['deepseek-tts'],
};
const protocolHints = {
  fish_audio: '支持社区音色与 10–30 秒即时克隆。',
  openai: '支持官方及兼容接口（如硅基流动）。',
  minimax: '默认国内站；国际站填 https://api.minimax.io/v1。',
  mimo: '填小米开放平台 Key，支持免原文克隆，不可调语速/音量/音调。',
  elevenlabs: '填 xi-api-key；v4 不支持调语速。',
  volcengine: '填单密钥或 AppID:AccessKey。',
  dashscope: 'CosyVoice / Qwen-Audio 支持调参与复刻；Qwen3-TTS 固定 WAV。',
  gpt_sovits: '无默认音色，需指定参考录音。',
  edge_tts: '免费免 Key；直连异常可在高级设置填代理。',
  azure: '把地址中 eastus 改为实际区域，Key 填订阅密钥。',
  gemini: '填 AI Studio Key，固定 24 kHz WAV，高级参数支持双人对话。',
  stepfun: 'Step Plan 地址填 https://api.stepfun.com/step_plan/v1。',
  deepseek: '内置 stella / tide，不支持变速。',
};
const presetOptionLabels = {
  edge_tts: 'Edge TTS（免费免 Key · 推荐）',
  fish: 'Fish Audio 官方（支持转发）',
  siliconflow: '硅基流动 CosyVoice2（国内直连）',
  minimax: 'MiniMax T2A v2（国内直连）',
  dashscope: '阿里云百炼 DashScope（国内直连）',
  mimo: '小米 MiMo TTS（国内直连）',
  deepseek: 'DeepSeek TTS（国内直连）',
  stepfun: '阶跃星辰 StepFun（国内直连）',
  openai: 'OpenAI 官方 TTS（海外接口）',
  elevenlabs: 'ElevenLabs 官方（海外接口）',
  gemini: 'Google Gemini TTS（海外接口）',
  volcengine: '火山引擎豆包 TTS（需开通并按格式填密钥）',
  azure: '微软 Azure AI Speech（需先建资源并改区域）',
  gpt_sovits: 'GPT-SoVITS (api_v2 · 需自建服务)',
  relay: '自定义中转兼容（手动填写）',
};
function protocolNotice(proto, url = '', proxy = '') {
  const lowUrl = String(url || '').trim().toLowerCase();
  const hasProxy = !!String(proxy || '').trim();
  if (proto === 'gpt_sovits') {
    return {
      warn: true,
      title: '需自建服务',
      body: '先启动 api_v2.py（默认 9880）；仅本机可直接上传录音，远程在「音色 ID」填服务端路径。',
    };
  }
  if (proto === 'azure') {
    return {
      warn: true,
      title: '需改区域',
      body: '在 Azure 建语音资源拿订阅密钥，把上方地址里的 eastus 改为实际区域。',
    };
  }
  if (proto === 'volcengine') {
    return {
      warn: true,
      title: '控制台配置',
      body: '旧版 v1 填 https://openspeech.bytedance.com/api/v1/tts（密钥 AppID:AccessKey:Cluster）；克隆需先拿 S_ 开头 ID。',
    };
  }
  if (proto === 'edge_tts') {
    return {
      warn: false,
      title: '依赖说明',
      body: '手动安装缺依赖时执行 pip install edge-tts 并重启。',
    };
  }
  if (proto === 'fish_audio' && !hasProxy && (!lowUrl || lowUrl.includes('api.fish.audio'))) {
    return {
      warn: false,
      title: '支持免费转发',
      body: '直连失败点「没有 API？」部署免费转发，地址末尾加 /fishaudio。',
    };
  }
  if (proto === 'openai' && !hasProxy && (!lowUrl || lowUrl.includes('api.openai.com'))) {
    return {
      warn: false,
      title: '支持免费转发',
      body: '直连失败点「没有 API？」部署免费转发，地址末尾加 /openai。',
    };
  }
  if (proto === 'elevenlabs' && !hasProxy && (!lowUrl || lowUrl.includes('api.elevenlabs.io'))) {
    return {
      warn: false,
      title: '支持免费转发',
      body: '直连失败点「没有 API？」部署免费转发（末尾加 /elevenlabs）；复刻需 Starter+。',
    };
  }
  if (proto === 'gemini' && !hasProxy && (!lowUrl || lowUrl.includes('generativelanguage.googleapis.com'))) {
    return {
      warn: false,
      title: '支持免费转发',
      body: '直连失败点「没有 API？」部署免费转发，地址末尾加 /gemini。',
    };
  }
  return null;
}
function renderNoticeHtml(notice) {
  if (!notice) return '';
  return `<div class="conn-warn${notice.warn ? ' is-warn' : ''}" role="${notice.warn ? 'alert' : 'status'}"><strong>${esc(notice.title)}</strong><span>${esc(notice.body)}</span></div>`;
}
const probeHint = '测试连接不合成语音。';
export function bindProbe(btn, status, request, fill) {
  let generation = 0;
  const reset = () => {
    generation++;
    btn.disabled = false;
    status.textContent = probeHint;
    delete status.dataset.probeState;
    fill?.();
  };
  btn.onclick = async () => {
    const ticket = ++generation;
    btn.disabled = true;
    status.hidden = false;
    status.textContent = '正在测试连接…';
    delete status.dataset.probeState;
    try {
      const result = await bounded(bridge.apiPost('tts/catalog', request()), 52000);
      if (!btn.isConnected || ticket !== generation) return;
      if (!result?.ok || !['models', 'voices', 'reachable'].includes(result.scope) || !result.detail)
        throw Error(result?.error?.message || result?.message || '未收到有效结果，请刷新设置页。');
      fill?.(result.scope === 'models' ? result.models : []);
      status.dataset.probeState = result.scope === 'reachable' ? 'warning' : 'success';
      status.textContent = result.detail;
    } catch (err) {
      if (!btn.isConnected || ticket !== generation) return;
      fill?.();
      status.dataset.probeState = 'error';
      status.textContent = '连接失败。' + (err?.response?.data?.message || err?.message || '请检查服务地址和网络。');
    } finally {
      if (ticket === generation && btn.isConnected) {
        btn.disabled = false;
        status.scrollIntoView({ block: 'nearest' });
      }
    }
  };
  return reset;
}
function modelFields(value = '') {
  return `<div class="field" id="modelField"><label for="catalog">语音模型</label>
  <div class="select-wrap"><select id="catalog"></select>${icon('down')}</div>
  <input id="modelId" aria-label="自定义模型 ID" maxlength="120" placeholder="输入模型 ID" value="${esc(value)}">
  </div><small id="modelNotice" hidden></small><small id="probeStatus" role="status">${probeHint}</small>`;
}
function bindCatalog(protocol, request, selected = () => $('#modelId').value.trim()) {
  const picker = $('#catalog'),
    input = $('#modelId');
  function modelNotice() {
    const notice = $('#modelNotice');
    const model = selected();
    let message = '';
    if (protocol() === 'openai') {
      if (/^gpt-realtime(?:-|$)/i.test(model))
        message = 'Realtime 需支持 WebSocket，输出 24 kHz WAV，语速最高 1.5 倍。朗读可能改词。原用 fable、nova、onyx 的声音需另选音色。';
      else if (/^fishaudio\/fish-speech-1\.[45]$/i.test(model))
        message = '硅基流动中国站已下线此模型，请改用 CosyVoice2 并重新选择音色。国际站请以当地目录为准。';
      else if (!model || /^(tts-1(-hd)?|gpt-4o-mini-tts(-2025-(03-20|12-15))?)$/.test(model))
        message = 'OpenAI 官方计划于 2027 年 1 月 6 日停用此模型，可改用 ' + CTTS_PRESETS.openai.model + '。兼容服务请以服务商为准。';
    } else if (protocol() === 'fish_audio') {
      if (model === 's1') message = 'Fish Audio 官方已将 s1 请求转至 s3-pro，旧情绪标记需改用方括号。';
      else if (model === 's3-pro-free' || model === 's2.1-pro-free') message = '免费开发版固定语速和音量。';
      else if (!model || model === 's3-pro' || model === 'speech-1.5')
        message = 'Fish Audio 官方默认按 S3 Pro 计费，免费开发版请选择 s3-pro-free。';
    }
    notice.textContent = message;
    notice.hidden = !message;
  }
  function fill(ids = []) {
    const choices = [...new Set([...ids, ...(knownModels[protocol()] || [])])];
    const custom = !choices.includes(input.value);
    picker.innerHTML =
      choices
        .map((id, n) => opt(id, id + (ids.length && n >= ids.length ? '（预设）' : ''), id === input.value))
        .join('') + opt('', '手动输入模型 ID', custom);
    input.hidden = !custom;
    modelNotice();
  }
  input.oninput = modelNotice;
  $('#followHost')?.addEventListener('change', modelNotice);
  picker.onchange = () => {
    input.hidden = !!picker.value;
    input.value = picker.value;
    modelNotice();
    if (!input.hidden) input.focus();
  };
  const reset = bindProbe($('#ping'), $('#probeStatus'), () => {
    $('#error').textContent = '';
    return request();
  }, fill);
  for (const el of dialog.querySelectorAll('#url,#key,#proxy,#preset,#protocol,#clearKey')) {
    el.addEventListener('input', reset);
    el.addEventListener('change', reset);
  }
  reset();
}

export function detachConnection(model, draft) {
  const affected = modelUsers(model);
  state.models = state.models.filter((m) => m.id !== model.id);
  directories.delete('m:' + model.id);
  draft?.drafts?.delete('m:' + model.id);
  const targets = [...affected, ...(draft ? [draft] : [])];
  for (const v of targets) {
    if (v.active_custom_tts_id !== model.id) continue;
    v.active_custom_tts_id = '';
    v.voice_id = '';
    for (const k of ['sample_id', 'sample_text', 'tone_missing', 'use_default_tone', 'format', 'sample_rate', 'speed', 'volume', 'pitch', 'extra']) delete v[k];
  }
  impactedPlans(affected).forEach(refresh);
  flushChanges();
}

// Never transfer a recording or a service-specific voice to a different endpoint.
function detachTones(key, voices, draft, samplesOnly = false) {
  const targets = [...voices, sourceKey(draft) === key && draft, draft?.drafts?.get(key)]
    .filter((v) => v && (v.sample_id || (!samplesOnly && (v.voice_id || v.use_default_tone))));
  if (!targets.length) return true;
  const error = $('#error');
  if (!error.querySelector('[data-detach]:checked')) {
    error.innerHTML =
      '<label class="key-reset"><input type="checkbox" data-detach>确认清空受影响的音色选择。录音保留，关联方案暂停发声。</label>';
    error.scrollIntoView({ block: 'nearest' });
    return false;
  }
  for (const v of targets) {
    v.voice_id = '';
    v.tone_missing = true;
    for (const k of ['use_default_tone', 'sample_id', 'sample_text']) delete v[k];
  }
  endSample();
  return true;
}
function editHost(host, v, back) {
  const { voices: used, current } = serviceInfo({ host });
  const hostNotice = renderNoticeHtml(protocolNotice(host.protocol));
  const inherited = !state.hostModels.has(host.id);
  popup(
    '语音服务设置',
    `<p>${esc(host.label || host.id)} · ${esc(protocols[host.protocol])}</p>
  <small>API 地址和 Key 由 AstrBot 管理。</small>
  ${hostNotice}
  <label class="key-reset"><input type="checkbox" id="followHost" ${inherited ? 'checked' : ''}>
    跟随 AstrBot 的模型${host.model ? '（' + esc(host.model) + '）' : ''}</label>
  ${modelFields(current)}
  ${serviceImpact(used, !!v)}${errorBox}`,
    '<button class="btn soft" id="ping">测试连接</button>' + ok('保存共享服务'),
    back
  );
  const follow = $('#followHost');
  const selected = () => follow.checked ? host.model || '' : $('#modelId').value.trim();
  follow.onchange = () => { $('#modelField').hidden = follow.checked; };
  follow.onchange();
  bindCatalog(
    () => host.protocol,
    () => ({ tts_provider_id: host.id, model_id: selected() }),
    selected
  );
  dialog.querySelector('[data-a=ok]').onclick = () => {
    const value = selected();
    if (!value && !follow.checked) return warn('请选择模型或输入模型 ID');
    if (follow.checked === inherited && (inherited || value === current)) return back();
    if (
      serviceProfile(host.protocol, value)?.cloning !== 'instant' &&
      !detachTones('p:' + host.id, used, v, true)
    )
      return;
    // Audio preferences stay on the voice. The editor and request resolve
    // the formats supported by the selected model without erasing them.
    if (follow.checked) state.hostModels.delete(host.id);
    else state.hostModels.set(host.id, value);
    if (value !== current) directories.delete('p:' + host.id);
    impactedPlans(used).forEach(refresh);
    flushChanges();
    back();
  };
}
function editModel(existing, done, back, draft) {
  const m = existing || { ...CTTS_PRESETS.edge_tts, id: uid(), api_key: '' };
  const hasKey = !!(m.has_api_key || m.api_key);
  const knownAddress = Object.values(CTTS_PRESETS).some(o =>
    o.protocol === m.protocol && o.base_url === m.base_url && o !== CTTS_PRESETS.relay
  );
  popup(
    existing ? '编辑语音服务' : '添加语音服务',
    `
 ${
   existing
     ? ''
     : '<label class="field">服务商或接口类型<div class="select-wrap"><select id="preset">' +
       Object.entries(CTTS_PRESETS)
         .map(([id, o]) => opt(id, presetOptionLabels[id] || o.name, id === 'edge_tts'))
         .join('') +
       '</select>' +
       icon('down') +
       '</div></label>'
 }
 ${field('服务名称', 'm-name', m.name, 80)}
 <small id="connHint" class="conn-hint"></small>
 <div id="serverFields"></div>
 <small id="officialAddress"></small>
 ${field('API Key', 'key', '', 500, 'password')}
 ${hasKey ? '<label class="key-reset"><input type="checkbox" id="clearKey"> 清除原密钥</label>' : ''}
 ${modelFields(m.model)}
 <details class="service-advanced" ${m.proxy || !supportedService(m) ? 'open' : ''}>
  <summary>高级设置</summary>
  <div id="connectionFields">
   <label class="field">协议<div class="select-wrap"><select id="protocol">
     ${supportedService(m) ? '' : `<option value="" disabled selected>${esc(m.protocol)}（暂不支持）</option>`}
     ${Object.entries(protocols).map(([id, label]) => opt(id, label, id === m.protocol)).join('')}
   </select>${icon('down')}</div></label>
   <div class="field" id="urlField">
    <div class="conn-url-head"><label for="url">API 地址 / 转发反代地址</label><a class="link conn-guide-link" href="https://github.com/doubleyr/astrbot_plugin_bilingual_tts/blob/refactor/README.md#没有-api语音服务选型" target="_blank" rel="noopener noreferrer">没有 API？↗</a></div>
    <input autocomplete="off" type="url" maxlength="500" id="url" value="${esc(m.base_url)}">
   </div>
  </div>
  ${field('代理地址（选填，留空跟随系统）', 'proxy', m.proxy || '', 300, 'url')}
 </details>
 <div id="connWarnSlot"></div>
 ${existing ? serviceImpact(modelUsers(m), !!draft) : draft ? serviceImpact([]) : ''}
 ${errorBox}`,
    '<button class="btn soft" id="ping">测试连接</button>' + ok(existing ? '保存共享服务' : '添加服务'),
    back
  );
  $('#proxy').placeholder = '如 http://127.0.0.1:7890';
  const target = () => ({
    protocol: $('#protocol').value,
    base_url: $('#protocol').value === 'edge_tts' ? CTTS_PRESETS.edge_tts.base_url : $('#url').value.trim(),
    proxy: $('#proxy').value.trim(),
  });
  let previousTarget = target();
  const layout = () => {
    const proto = $('#protocol').value;
    const preset = $('#preset')?.value;
    const edge = proto === 'edge_tts';
    const advanced = dialog.querySelector('.service-advanced');
    const custom = !proto || preset === 'relay' || (existing && (!knownAddress || proto !== m.protocol));
    const addressRequired = custom || ['azure', 'gpt_sovits'].includes(proto);
    const fields = $('#connectionFields');
    if (addressRequired) $('#serverFields').append(fields);
    else advanced.querySelector('summary').after(fields);
    $('#urlField').hidden = edge;
    $('#key').closest('.field').hidden = edge;
    $('#modelField').hidden = edge;
    $('#officialAddress').hidden = addressRequired || edge;
    $('#protocol').closest('.field').hidden = !existing && !custom;
    $('#serverFields').hidden = !addressRequired;
  };
  const syncProtoUI = () => {
    const proto = $('#protocol').value;
    const isEdge = proto === 'edge_tts';
    const urlInput = $('#url'),
      keyInput = $('#key'),
      proxyInput = $('#proxy'),
      hint = $('#connHint'),
      warnSlot = $('#connWarnSlot');
    urlInput.disabled = isEdge;
    urlInput.closest('.field').setAttribute('aria-disabled', String(isEdge));
    if (isEdge && !urlInput.value.trim()) urlInput.value = CTTS_PRESETS.edge_tts.base_url;
    urlInput.placeholder = isEdge
      ? '免填地址'
      : proto === 'fish_audio'
        ? '默认 https://api.fish.audio，或 Worker 地址 + /fishaudio'
        : '官方地址或兼容中转/反代地址';
    // Show the destination before a key is entered, even when its URL field is folded.
    $('#officialAddress').textContent = '服务地址 · ' + urlInput.value.trim();
    const keyDisabled = isEdge || !!$('#clearKey')?.checked;
    const current = target();
    if (keyDisabled || !sameKeyTarget(previousTarget, current)) keyInput.value = '';
    previousTarget = current;
    keyInput.disabled = keyDisabled;
    keyInput.closest('.field').setAttribute('aria-disabled', String(isEdge));
    if (isEdge) {
      keyInput.placeholder = '免费接口无需填写';
    } else if ($('#clearKey')?.checked) {
      keyInput.placeholder = '保存后清除';
    } else if (hasKey) {
      keyInput.placeholder = sameKeyTarget(m, current) ? '留空继续使用原密钥' : '请重新填写密钥或清除原密钥';
    } else if (proto === 'volcengine') {
      keyInput.placeholder = 'X-Api-Key 或 AppID:AccessKey';
    } else if (proto === 'gpt_sovits') {
      keyInput.placeholder = '本地部署通常留空';
    } else {
      keyInput.placeholder = '';
    }
    hint.textContent = proto ? protocolHints[proto] || '' : '原有设置已保留。请先选择支持的协议，再测试或修改此服务。';
    hint.hidden = !hint.textContent;
    const notice = protocolNotice(proto, urlInput.value, proxyInput.value);
    warnSlot.innerHTML = renderNoticeHtml(notice);
    warnSlot.hidden = !notice;
  };
  $('#key').autocomplete = 'new-password';
  if (hasKey) $('#clearKey').onchange = syncProtoUI;
  $('#url').addEventListener('input', syncProtoUI);
  $('#proxy').addEventListener('input', syncProtoUI);
  $('#protocol').onchange = () => {
    const proto = $('#protocol').value;
    $('#modelId').value = (knownModels[proto] || [''])[0];
    if (!existing) {
      const preset = CTTS_PRESETS[proto] || Object.values(CTTS_PRESETS).find((o) => o.protocol === proto);
      if (preset && $('#preset')?.value !== 'relay' && $('#url').value !== preset.base_url) {
        $('#url').value = preset.base_url;
        $('#key').value = '';
      }
    }
    layout();
    syncProtoUI();
  };
  if ($('#preset'))
    $('#preset').onchange = (e) => {
      const o = CTTS_PRESETS[e.target.value];
      $('#m-name').value = o.name;
      $('#protocol').value = o.protocol;
      $('#url').value = o.base_url;
      $('#modelId').value = o.model;
      $('#key').value = '';
      layout();
      syncProtoUI();
    };
  layout();
  syncProtoUI();
  const read = () => {
    const current = target();
    const entered = sameKeyTarget(previousTarget, current) ? $('#key').value.trim() : '';
    return {
      id: m.id,
      name: $('#m-name').value.trim(),
      ...current,
      ...connectionKey(m, current, entered, $('#clearKey')?.checked),
      model: $('#modelId').value.trim(),
    };
  };
  const validationError = (o) => {
    if (!supportedService(o)) return '请选择支持的协议。';
    if (o.protocol === 'edge_tts' && hasKey && !$('#clearKey')?.checked)
      return 'Edge TTS 无需密钥，请先勾选清除原密钥。';
    if (hasKey && !$('#clearKey')?.checked && !o.api_key && !sameKeyTarget(m, o))
      return '地址、协议或 HTTP 服务代理已改，请重填或清除原密钥。';
    if (!o.name) return '请填写服务名称';
    if (o.protocol !== 'edge_tts' && !/^https?:\/\/[^/\s]+/i.test(o.base_url))
      return '请填写有效的 API 地址';
    if (o.proxy && !/^https?:\/\/[^/\s]+/i.test(o.proxy))
      return '代理地址格式无效，请以 http:// 或 https:// 开头';
  };
  bindCatalog(
    () => $('#protocol').value,
    () => {
      const o = read();
      const error = validationError(o);
      if (error) throw Error(error);
      return { custom_tts_model: o };
    }
  );
  dialog.querySelector('[data-a=ok]').onclick = () => {
    const o = read();
    const error = validationError(o);
    if (error) return warn(error);
    if (!o.model) return warn('请选择模型或输入模型 ID');
    if (existing) {
      const endpointChanged =
        o.protocol !== existing.protocol ||
        o.base_url.replace(/\/+$/, '') !== existing.base_url.replace(/\/+$/, '');
      const incompatible = o.model !== existing.model && serviceProfile(o.protocol, o.model)?.cloning !== 'instant';
      if (
        (endpointChanged || incompatible) &&
        !detachTones('m:' + existing.id, modelUsers(existing), draft, !endpointChanged)
      )
        return;
    }
    if (!existing && state.models.length >= 30) return warn('最多可添加 30 个语音服务');
    if (existing && existing.protocol !== o.protocol) {
      const key = 'm:' + existing.id;
      const saved = draft?.drafts?.get(key);
      for (const v of [...modelUsers(existing), sourceKey(draft) === key && draft, saved]) {
        if (!v) continue;
        for (const k of ['format', 'sample_rate', 'volume', 'speed', 'pitch', 'extra']) delete v[k];
      }
    }
    if (existing) {
      const credentialsChanged = !sameKeyTarget(existing, o) ||
        (existing.api_key || '') !== o.api_key || !!existing.has_api_key !== o.has_api_key;
      if (credentialsChanged) invalidateServicePreviews(existing.id);
      if (credentialsChanged || existing.model !== o.model || (existing.proxy || '') !== o.proxy)
        directories.delete('m:' + existing.id);
      Object.assign(existing, o);
    } else state.models.push(o);
    endSample();
    state.plans.forEach(refresh);
    flushChanges();
    done(o);
  };
}

export { openConnectionPicker, editHost, editModel };
