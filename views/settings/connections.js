import { $, action, dialog, errorBox, esc, field, icon, ok, opt, popup, warn } from './components.js';
import { state } from './store.js';
import {
  CTTS_PRESETS,
  connectionName,
  isCosy,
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
      const sub = [protocols[model.protocol], model.model, users ? users + ' 个声音共用' : '暂未绑定声音']
        .filter(Boolean)
        .join(' · ');
      return `<div class="option-row ${sel ? 'selected' : ''}">
   <button type="button" class="option-main" data-conn="${esc(key)}" aria-pressed="${sel}">
    <span class="tile">${icon('server')}</span>
    <span class="option-copy"><strong class="cut">${esc(connectionName(model))}</strong><small class="cut">${esc(sub)}</small></span>
   </button>
   <div class="option-tools">
    ${action('editConn', 'pen', '编辑共享连接')}
    ${action('delConn', 'bin', '删除连接', 'icon trash')}
   </div></div>`;
    })
    .join('');
  const hostList = state.providers.filter((o) => o.protocol);
  const hostRows = hostList
    .map((h) => {
      const key = 'p:' + h.id,
        sel = current === key;
      const users = state.voices.filter((o) => o.tts_provider_id === h.id).length;
      const hModel =
        state.hostModels.get(h.id) ||
        Object.values(CTTS_PRESETS).find((o) => o.protocol === h.protocol)?.model ||
        '';
      const sub = [protocols[h.protocol], hModel, users ? users + ' 个声音共用' : '', 'AstrBot 托管']
        .filter(Boolean)
        .join(' · ');
      return `<div class="option-row ${sel ? 'selected' : ''}">
   <button type="button" class="option-main" data-conn="${esc(key)}" aria-pressed="${sel}">
    <span class="tile hosted">${icon('layers')}</span>
    <span class="option-copy"><strong class="cut">${esc(h.label || h.id)}</strong><small class="cut">${esc(sub)}</small></span>
   </button>
   <div class="option-tools">
    ${action('editHostConn', 'pen', '设置供应商模型')}
   </div></div>`;
    })
    .join('');
  const sections = [];
  if (customRows)
    sections.push(
      `<div class="conn-group"><small class="conn-title">插件直连 API</small>${customRows}</div>`
    );
  if (hostRows)
    sections.push(
      `<div class="conn-group"><small class="conn-title">AstrBot 后台供应商（请在 AstrBot 后台增删）</small>${hostRows}</div>`
    );
  popup(
    '选择供应商',
    sections.join('') ||
      '<small class="empty-library">还没有可用的供应商，点击下方「接入新 API」添加。</small>',
    `<button type="button" class="btn primary" id="connAdd">${icon('plus')}接入新 API</button>`,
    back
  );
  $('#connAdd').onclick = () => onAdd();
  dialog.querySelectorAll('[data-conn]').forEach((btn) => {
    const key = btn.dataset.conn,
      row = btn.parentElement;
    const cm = key.startsWith('m:') ? state.models.find((o) => 'm:' + o.id === key) : null;
    const ch = key.startsWith('p:') ? hostList.find((o) => 'p:' + o.id === key) : null;
    btn.onclick = () => onSelect(key, cm, ch);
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
  fish_audio: ['s1', 's2-pro', 'speech-1.5'],
  minimax: ['speech-2.8-hd', 'speech-2.8-turbo', 'speech-02-hd', 'speech-02-turbo'],
  mimo: ['mimo-v2.5-tts', 'mimo-v2.5-tts-voicedesign'],
};
function modelFields(value) {
  return `<div class="field"><label for="catalog">语音模型</label>
  <div class="select-wrap"><select id="catalog"></select>${icon('down')}</div>
  <input id="modelId" aria-label="自定义模型 ID" maxlength="120" placeholder="输入模型 ID" value="${esc(value)}">
  <small id="probeStatus" role="status">测试连接可读取模型列表，部分接口可能产生合成费用。</small></div>`;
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
    status.textContent = '测试连接可读取模型列表，部分接口可能产生合成费用。';
    fill();
  };
  for (const el of dialog.querySelectorAll('#url,#key,#preset,#protocol')) {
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
      const result = await bounded(bridge.apiPost('tts/ping', body), 22000);
      if (!btn.isConnected || ticket !== generation) return;
      const ids = result.models || [];
      fill(ids);
      status.textContent = ids.length
        ? '已获取 ' + ids.length + ' 个模型，语音相关项优先。请试听确认支持。'
        : '连接成功，接口未返回模型列表，可选预设或手填。';
      picker.scrollIntoView({ block: 'nearest' });
    } catch (err) {
      if (ticket === generation) status.textContent = err.message || '连接失败';
    } finally {
      if (ticket === generation) btn.disabled = false;
    }
  };
  reset();
}
function editHost(host, v, back) {
  const used = state.voices.filter((o) => o.tts_provider_id === host.id);
  const conflict = new Set(used.map(sharedModel)).size > 1;
  popup(
    '供应商设置',
    `<p>${esc(host.label || host.id)} · ${esc(protocols[host.protocol])}</p>
  <small>API 地址和 Key 由 AstrBot 管理。</small>
  ${modelFields(sharedModel(v))}
  <small class="usage">${conflict ? '旧声音使用了不同模型。确认后将统一模型。' : ''}此设置影响共用连接的 ${used.length} 个声音。</small>${errorBox}`,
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
    if (used.some((v) => v.sample_id && isCosy(v)) && value !== CTTS_PRESETS.siliconflow.model)
      return warn('请先解除 CosyVoice2 声音的参考音频。');
    state.hostModels.set(host.id, value);
    back();
  };
}
function editModel(existing, done, back) {
  const m = existing || { ...CTTS_PRESETS.fish, id: uid(), api_key: '' };
  const formats = {
    fish_audio: ['mp3', 'wav', 'opus'],
    minimax: ['mp3', 'wav', 'flac'],
    openai: ['mp3', 'wav', 'opus', 'flac'],
    mimo: ['wav', 'mp3', 'pcm16'],
  };
  popup(
    existing ? '编辑共享连接' : '接入新 API',
    `
 ${
   existing
     ? ''
     : '<label class="field">接口预设<div class="select-wrap"><select id="preset">' +
       Object.entries(CTTS_PRESETS)
         .map(([id, o]) => opt(id, o.name, false))
         .join('') +
       '</select>' +
       icon('down') +
       '</div></label>'
 }
 ${field('连接名称', 'm-name', m.name, 80)}
 <label class="field">协议<div class="select-wrap"><select id="protocol">${Object.entries(protocols)
   .map(([id, label]) => opt(id, label, id === m.protocol))
   .join('')}</select>${icon('down')}</div></label>
 ${field('API 地址', 'url', m.base_url, 500, 'url')}${field('API Key', 'key', m.api_key || '', 500, 'password')}
 ${m.has_api_key ? '<label class="key-reset"><input type="checkbox" id="clearKey"> 清除已保存的密钥</label>' : ''}
 ${modelFields(m.model)}
 <label class="field">音频格式<div class="select-wrap"><select id="format"></select>${icon('down')}</div></label>
 ${existing ? '<small>修改连接设置会影响共用此连接的 ' + modelUsers(m).length + ' 个声音。</small>' : ''}
 ${errorBox}`,
    '<button class="btn soft" id="ping">测试连接</button>' + ok('确定'),
    back
  );
  const formatsFor = (fmt) => {
    $('#format').innerHTML = formats[$('#protocol').value].map((f) => opt(f, f, f === fmt)).join('');
  };
  formatsFor(m.format);
  if (m.has_api_key) {
    $('#key').placeholder = '已保存，留空继续使用';
    $('#key').autocomplete = 'new-password';
    $('#clearKey').onchange = () => {
      $('#key').disabled = $('#clearKey').checked;
      $('#key').placeholder = $('#clearKey').checked ? '保存后清除' : '已保存，留空继续使用';
    };
  }
  $('#protocol').onchange = () => {
    formatsFor('');
    $('#modelId').value = knownModels[$('#protocol').value][0];
  };
  if ($('#preset'))
    $('#preset').onchange = (e) => {
      const o = CTTS_PRESETS[e.target.value];
      $('#m-name').value = o.name;
      $('#protocol').value = o.protocol;
      $('#url').value = o.base_url;
      $('#modelId').value = o.model;
      $('#key').value = '';
      formatsFor(o.format);
    };
  const read = () => ({
    id: m.id,
    name: $('#m-name').value.trim(),
    protocol: $('#protocol').value,
    base_url: $('#url').value.trim(),
    api_key: $('#clearKey')?.checked ? '' : $('#key').value.trim(),
    has_api_key: !!m.has_api_key && !$('#clearKey')?.checked,
    model: $('#modelId').value.trim(),
    format: $('#format').value,
  });
  const valid = (o) => {
    if (o.has_api_key && !o.api_key && (o.base_url !== m.base_url || o.protocol !== m.protocol))
      return warn('地址或协议已更改，请重新填写密钥，或选择清除已保存的密钥。');
    if (!o.name || !/^https?:\/\/[^/\s]+/i.test(o.base_url)) return warn('请填写名称和有效的 API 地址');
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
    if (
      existing &&
      modelUsers(existing).some((v) => v.sample_id) &&
      (o.protocol !== existing.protocol ||
        existing.base_url !== o.base_url ||
        (o.protocol === 'openai' && o.model !== existing.model))
    )
      return warn('有克隆声音使用此连接，请先解除音频引用或新建连接。');
    if (!existing && state.models.length >= 30) return warn('最多可添加 30 个连接');
    if (existing) Object.assign(existing, o);
    else state.models.push(o);
    syncModels();
    endSample();
    displayVoice();
    state.plans.forEach(refresh);
    done(o);
  };
}

export { openConnectionPicker, editHost, editModel };
