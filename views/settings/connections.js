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
  protocols,
  sharedModel,
  syncModels,
  uid,
} from './models.js';
import { bounded, bridge } from './bridge.js';
import { refresh } from './plans.js';
import { displayVoice } from './studio.js';
import { endSample } from './player.js';
import { invalidateServicePreviews } from './preview-audio.js';
function openConnectionPicker({
  current = '',
  onSelect,
  onAdd,
  onEditModel,
  onDeleteModel,
  onEditHost,
  back = null,
}) {
  const customRows = state.models
    .map((model) => {
      const key = 'm:' + model.id,
        sel = current === key,
        users = modelUsers(model).length;
      const sub = [supportedService(model) ? protocols[model.protocol] : '需重选协议', model.model, users ? users + ' 个声音共用' : '暂未绑定声音']
        .filter(Boolean)
        .join(' · ');
      return `<div class="option-row ${sel ? 'selected' : ''}">
   <button type="button" class="option-main" data-conn="${esc(key)}" aria-pressed="${sel}">
    <span class="tile">${icon('server')}</span>
    <span class="option-copy"><strong class="cut">${esc(connectionName(model))}</strong><small class="cut">${esc(sub)}</small></span>
   </button>
   <div class="option-tools">
    ${action('editConn', 'pen', '编辑语音服务')}
    ${action('delConn', 'bin', '删除语音服务', 'icon trash')}
   </div></div>`;
    })
    .join('');
  const hostList = state.providers.filter((o) => o.protocol);
  const hostRows = hostList
    .map((h) => {
      const key = 'p:' + h.id,
        sel = current === key;
      const users = state.voices.filter((o) => o.tts_provider_id === h.id).length;
      const hModel = state.hostModels.get(h.id) || h.model;
      const sub = [protocols[h.protocol], hModel, users ? users + ' 个声音共用' : '', 'AstrBot 托管']
        .filter(Boolean)
        .join(' · ');
      return `<div class="option-row ${sel ? 'selected' : ''}">
   <button type="button" class="option-main" data-conn="${esc(key)}" aria-pressed="${sel}">
    <span class="tile hosted">${icon('layers')}</span>
    <span class="option-copy"><strong class="cut">${esc(h.label || h.id)}</strong><small class="cut">${esc(sub)}</small></span>
   </button>
   <div class="option-tools">
    ${action('editHostConn', 'pen', '设置语音服务模型')}
   </div></div>`;
    })
    .join('');
  const sections = [];
  if (customRows)
    sections.push(
      `<div class="conn-group"><small class="conn-title">插件直连</small>${customRows}</div>`
    );
  if (hostRows)
    sections.push(
      `<div class="conn-group"><small class="conn-title">AstrBot 后台语音服务（请在 AstrBot 后台增删）</small>${hostRows}</div>`
    );
  popup(
    '选择语音服务',
    sections.join('') ||
      '<small class="empty-library">暂无可用的语音服务。</small>',
    `<button type="button" class="btn primary" id="connAdd">${icon('plus')}添加语音服务</button>`,
    back
  );
  $('#connAdd').onclick = () => onAdd();
  dialog.querySelectorAll('[data-conn]').forEach((btn) => {
    const key = btn.dataset.conn,
      row = btn.parentElement;
    const cm = key.startsWith('m:') ? state.models.find((o) => 'm:' + o.id === key) : null;
    const ch = key.startsWith('p:') ? hostList.find((o) => 'p:' + o.id === key) : null;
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
  openai: ['gpt-4o-mini-tts', 'tts-1', 'tts-1-hd'],
  fish_audio: ['s1', 's3-pro', 's2-pro', 'speech-1.5'],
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
  fish_audio: '免费额度高，支持社区音色 ID 与 10–30 秒即时克隆；直连失败可填代理，或改填 Cloudflare 免费转发地址（后缀 /fish）。',
  openai: '支持 OpenAI 官方及兼容接口（如硅基流动）；gpt-4o-mini-tts 支持情绪指令，tts-1 系列不支持。',
  minimax: '填国内站 Key（国际站地址改填 api.minimax.io/v1），支持调参与云端复刻。',
  mimo: '填小米开放平台 Key，支持情绪指令与免原文即时克隆；不支持调语速、音量、音调。',
  elevenlabs: 'Key 填 xi-api-key；v4 系列不支持调语速，v2 / flash 不支持情绪标签。',
  volcengine: 'Key 填单密钥或「AppID:AccessKey」；旧版 v1 地址改填 .../api/v1/tts。',
  dashscope: '填阿里云百炼 Key；CosyVoice / Qwen-Audio 支持调参与复刻，Qwen3-TTS 固定 WAV。',
  gpt_sovits: '对接 GPT-SoVITS api_v2.py（默认本机 9880），本地部署一般无需 Key。',
  edge_tts: '免费免 Key，无需填地址；直连异常时可在下方填代理（留空自动跟随系统代理）。',
  azure: '把地址中的 eastus 改为你的资源区域，Key 填订阅密钥。',
  gemini: '填 Google AI Studio Key，固定输出 24 kHz WAV，高级参数支持双人对话。',
  stepfun: '填阶跃星辰 Key；Step Plan 订阅地址改填 https://api.stepfun.com/step_plan/v1。',
  deepseek: '填 DeepSeek Key，内置 stella（女声）/ tide（男声），不支持变速与情绪。',
};
const presetOptionLabels = {
  edge_tts: 'Edge TTS（免费免 Key · 推荐）',
  fish: 'Fish Audio 官方（免费额度高 · 支持转发）',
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
      body: '无云端官方接口，须先启动 GPT-SoVITS 的 api_v2.py（默认 9880）。仅本机部署可直接上传参考音频，远程或跨容器需在「音色 ID」填服务端音频路径。',
    };
  }
  if (proto === 'azure') {
    return {
      warn: true,
      title: '需先配置区域',
      body: '先在 Azure 门户建语音资源拿订阅密钥，并把上方地址里的 eastus 改为实际区域，否则鉴权失败。',
    };
  }
  if (proto === 'volcengine') {
    return {
      warn: true,
      title: '需先在控制台开通',
      body: '先在火山控制台开通豆包语音合成；旧版 v1 地址用 .../api/v1/tts、密钥填 AppID:AccessKey:Cluster；克隆需先拿 S_ 开头 Speaker ID。',
    };
  }
  if (proto === 'edge_tts') {
    return {
      warn: false,
      title: '免 Key 说明',
      body: '市场或 WebUI 安装会自动装好 edge-tts；手动解压安装请执行 pip install edge-tts 并重启。',
    };
  }
  if (proto === 'fish_audio' && !hasProxy && (!lowUrl || lowUrl.includes('api.fish.audio'))) {
    return {
      warn: false,
      title: '海外接口 · 支持免费转发',
      body: '直连失败点「没有 API？」看免费转发教程，Worker 地址末尾加 /fish。',
    };
  }
  if (proto === 'openai' && !hasProxy && (!lowUrl || lowUrl.includes('api.openai.com'))) {
    return {
      warn: false,
      title: '海外接口 · 支持免费转发',
      body: '直连失败点「没有 API？」看免费转发教程，Worker 地址末尾加 /openai。',
    };
  }
  if (proto === 'elevenlabs' && !hasProxy && (!lowUrl || lowUrl.includes('api.elevenlabs.io'))) {
    return {
      warn: false,
      title: '海外接口 · 支持免费转发',
      body: '直连失败点「没有 API？」看免费转发教程，末尾加 /elevenlabs；云端复刻需 Starter 及以上订阅。',
    };
  }
  if (proto === 'gemini' && !hasProxy && (!lowUrl || lowUrl.includes('generativelanguage.googleapis.com'))) {
    return {
      warn: false,
      title: '海外接口 · 支持免费转发',
      body: '直连失败点「没有 API？」看免费转发教程，末尾加 /gemini。',
    };
  }
  return null;
}
function renderNoticeHtml(notice) {
  if (!notice) return '';
  return `<div class="conn-warn${notice.warn ? ' is-warn' : ''}" role="${notice.warn ? 'alert' : 'status'}"><strong>${esc(notice.title)}</strong><span>${esc(notice.body)}</span></div>`;
}
const probeHint = '可手填模型 ID，或点「测试连接」获取列表。测试时可能会试读“你好”并产生费用。';
function modelFields(value = '') {
  return `<div class="field"><label for="catalog">语音模型</label>
  <div class="select-wrap"><select id="catalog"></select>${icon('down')}</div>
  <input id="modelId" aria-label="自定义模型 ID" maxlength="120" placeholder="输入模型 ID" value="${esc(value)}">
  <small id="probeStatus" role="status">${probeHint}</small></div>`;
}
function bindCatalog(protocol, request) {
  const picker = $('#catalog'),
    input = $('#modelId'),
    status = $('#probeStatus'),
    btn = $('#ping');
  let generation = 0;
  function fill(ids = []) {
    const choices = [...new Set([...ids, ...(knownModels[protocol()] || [])])];
    const custom = !choices.includes(input.value);
    picker.innerHTML =
      choices
        .map((id, n) => opt(id, id + (ids.length && n >= ids.length ? '（预设）' : ''), id === input.value))
        .join('') + opt('', '手动输入模型 ID', custom);
    input.hidden = !custom;
  }
  picker.onchange = () => {
    input.hidden = !!picker.value;
    input.value = picker.value;
    if (!input.hidden) input.focus();
  };
  const reset = () => {
    generation++;
    btn.disabled = false;
    status.textContent = probeHint;
    fill();
  };
  for (const el of dialog.querySelectorAll('#url,#key,#proxy,#preset,#protocol,#clearKey')) {
    el.addEventListener('input', reset);
    el.addEventListener('change', reset);
  }
  btn.onclick = async () => {
    const body = request();
    if (!body) return;
    const ticket = ++generation;
    btn.disabled = true;
    status.textContent = '正在测试连接…';
    $('#error').textContent = '';
    try {
      const result = await bounded(bridge.apiPost('tts/ping', body), 52000);
      if (!btn.isConnected || ticket !== generation) return;
      const ids = result.models || [];
      fill(ids);
      status.textContent = ids.length
        ? '已获取 ' + ids.length + ' 个模型，语音相关项优先。请试听确认支持。'
        : '连接成功' + (result.detail ? '（' + result.detail + '）' : '，可选预设或手填模型。');
      picker.scrollIntoView({ block: 'nearest' });
    } catch (err) {
      if (ticket === generation) status.textContent = err.message || '连接失败';
    } finally {
      if (ticket === generation) btn.disabled = false;
    }
  };
  reset();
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
  state.plans.forEach(refresh);
  return true;
}
function editHost(host, v, back) {
  const used = state.voices.filter((o) => o.tts_provider_id === host.id);
  const conflict = new Set(used.map(sharedModel)).size > 1;
  const hostNotice = renderNoticeHtml(protocolNotice(host.protocol));
  popup(
    '语音服务设置',
    `<p>${esc(host.label || host.id)} · ${esc(protocols[host.protocol])}</p>
  <small>API 地址和 Key 由 AstrBot 管理。</small>
  ${hostNotice}
  ${modelFields(v.tts_provider_id === host.id ? sharedModel(v) : state.hostModels.get(host.id) || host.model)}
  <small class="usage">${conflict ? '旧声音使用了不同模型。确认后将统一模型。' : ''}此设置影响共用服务的 ${used.length} 个声音。</small>${errorBox}`,
    '<button class="btn soft" id="ping">测试连接</button>' + ok('确定'),
    back
  );
  bindCatalog(
    () => host.protocol,
    () => ({ tts_provider_id: host.id, model_id: $('#modelId').value.trim() })
  );
  dialog.querySelector('[data-a=ok]').onclick = () => {
    const value = $('#modelId').value.trim();
    if (!value) return warn('请选择模型或输入模型 ID');
    if (
      host.protocol === 'openai' &&
      value !== CTTS_PRESETS.siliconflow.model &&
      !detachTones('p:' + host.id, used, v, true)
    )
      return;
    // Audio preferences stay on the voice. The editor and request resolve
    // the formats supported by the selected model without erasing them.
    state.hostModels.set(host.id, value);
    flushChanges();
    back();
  };
}
function editModel(existing, done, back, draft) {
  const m = existing || { ...CTTS_PRESETS.edge_tts, id: uid(), api_key: '' };
  const hasKey = !!(m.has_api_key || m.api_key);
  popup(
    existing ? '编辑语音服务' : '添加语音服务',
    `
 ${
   existing
     ? ''
     : '<label class="field">接口预设<div class="select-wrap"><select id="preset">' +
       Object.entries(CTTS_PRESETS)
         .map(([id, o]) => opt(id, presetOptionLabels[id] || o.name, id === 'edge_tts'))
         .join('') +
       '</select>' +
       icon('down') +
       '</div></label>'
 }
 <small id="connHint" class="conn-hint"></small>
 <div class="conn-row">
  ${field('服务名称', 'm-name', m.name, 80)}
  <label class="field">协议<div class="select-wrap"><select id="protocol">
    ${supportedService(m) ? '' : `<option value="" disabled selected>${esc(m.protocol)}（暂不支持）</option>`}
    ${Object.entries(protocols)
    .map(([id, label]) => opt(id, label, id === m.protocol))
    .join('')}</select>${icon('down')}</div></label>
 </div>
 <div class="field" id="urlField">
  <div class="conn-url-head"><label for="url">API 地址 / 转发反代地址</label><button type="button" class="link conn-guide-link" data-jump-about="about-no-api">没有 API？</button></div>
  <input autocomplete="off" type="url" maxlength="500" id="url" value="${esc(m.base_url)}">
 </div>
 ${field('API Key', 'key', '', 500, 'password')}
 ${hasKey ? '<label class="key-reset"><input type="checkbox" id="clearKey"> 清除原密钥</label>' : ''}
 ${modelFields(m.model)}
 ${field('代理地址（选填，留空自动跟随系统代理）', 'proxy', m.proxy || '', 300, 'url')}
 <div id="connWarnSlot"></div>
 ${existing ? '<small>修改服务设置会影响共用此服务的 ' + modelUsers(m).length + ' 个声音。</small>' : ''}
 ${errorBox}`,
    '<button class="btn soft" id="ping">测试连接</button>' + ok('确定'),
    back
  );
  $('#proxy').placeholder = '如 http://127.0.0.1:7890（支持 HTTP/HTTPS 代理）';
  const target = () => ({
    protocol: $('#protocol').value,
    base_url: $('#protocol').value === 'edge_tts' ? CTTS_PRESETS.edge_tts.base_url : $('#url').value.trim(),
    proxy: $('#proxy').value.trim(),
  });
  let previousTarget = target();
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
        ? '默认 https://api.fish.audio，或填 Worker 地址并加 /fish'
        : '官方地址或兼容中转/反代地址';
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
      if (preset && $('#url').value !== preset.base_url) {
        $('#url').value = preset.base_url;
        $('#key').value = '';
      }
    }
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
      syncProtoUI();
    };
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
  const valid = (o) => {
    if (!supportedService(o)) return warn('请选择支持的协议。');
    if (o.protocol === 'edge_tts' && hasKey && !$('#clearKey')?.checked)
      return warn('Edge TTS 无需密钥。请确认清除原服务的密钥后再切换。');
    if (hasKey && !$('#clearKey')?.checked && !o.api_key && !sameKeyTarget(m, o))
      return warn('地址、协议或明文 HTTP 代理已更改，请重新填写密钥，或选择清除已保存的密钥。');
    if (!o.name) return warn('请填写服务名称');
    if (o.protocol !== 'edge_tts' && !/^https?:\/\/[^/\s]+/i.test(o.base_url))
      return warn('请填写有效的 API 地址');
    if (o.proxy && !/^https?:\/\/[^/\s]+/i.test(o.proxy))
      return warn('代理地址格式无效，请以 http:// 或 https:// 开头');
    return true;
  };
  bindCatalog(
    () => $('#protocol').value,
    () => {
      const o = read();
      return valid(o) ? { custom_tts_model: o } : null;
    }
  );
  dialog.querySelector('[data-a=ok]').onclick = () => {
    const o = read();
    if (!valid(o)) return;
    if (!o.model) return warn('请选择模型或输入模型 ID');
    if (existing) {
      const endpointChanged =
        o.protocol !== existing.protocol ||
        o.base_url.replace(/\/+$/, '') !== existing.base_url.replace(/\/+$/, '');
      const incompatible = o.protocol === 'openai' && o.model !== existing.model;
      if (
        (endpointChanged || incompatible) &&
        !detachTones('m:' + existing.id, modelUsers(existing), draft, !endpointChanged)
      )
        return;
    }
    if (!existing && state.models.length >= 30) return warn('最多可添加 30 个语音服务');
    if (existing && (existing.protocol !== o.protocol || existing.model !== o.model)) {
      const key = 'm:' + existing.id;
      const saved = draft?.drafts?.get(key);
      for (const v of [...modelUsers(existing), sourceKey(draft) === key && draft, saved]) {
        if (!v) continue;
        if (existing.protocol !== o.protocol) {
          for (const k of ['format', 'sample_rate', 'volume', 'speed', 'pitch', 'extra']) delete v[k];
        } else {
          // Model changed within the same protocol (e.g. DashScope CosyVoice -> Qwen3-TTS): clear format/rate so they re-snap cleanly.
          delete v.format;
          delete v.sample_rate;
        }
      }
    }
    if (existing && ((existing.api_key || '') !== o.api_key || !!existing.has_api_key !== o.has_api_key))
      invalidateServicePreviews(existing.id);
    if (existing) Object.assign(existing, o);
    else state.models.push(o);
    syncModels();
    endSample();
    displayVoice();
    state.plans.forEach(refresh);
    flushChanges();
    done(o);
  };
}

export { openConnectionPicker, editHost, editModel };
