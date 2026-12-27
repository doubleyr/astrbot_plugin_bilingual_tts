import { $, confirmRemoval, dialog, esc, icon } from './components.js';
import { editHost, editModel, probeService, serviceEntries, serviceInfo } from './connections.js';
import { impactedPlans } from './models.js';
import { serviceImpact } from './bindings.js';
import { detachConnection } from './voices.js';

// A manager entry operates on a service alone. The same editors are also
// used from a voice, where they have an explicit draft to return to.
function serviceCard(entry) {
  const { key, name, host, model } = entry;
  const { voices, supported, summary, current, conflict } = serviceInfo(entry);
  const node = document.createElement('div');
  node.className = 'service-card';
  node.dataset.service = key;
  node.innerHTML = `<div class="service-row">
    <span class="tile ${host ? 'hosted' : ''}">${icon(host ? 'layers' : 'server')}</span>
    <div class="service-info"><strong>${esc(name)}</strong><small>${esc(summary)}</small></div>
    <div class="gather service-actions">
      <button class="btn" data-edit>${host ? '模型设置' : '编辑'}</button>
      <button class="btn soft" data-probe ${supported ? '' : 'disabled'}>测试连接</button>
      ${model ? `<button class="icon trash" data-remove title="删除服务" aria-label="删除服务 ${esc(name)}">${icon('bin')}</button>` : ''}
    </div>
  </div>
  ${voices.length ? `<details class="service-impact"><summary>关联 ${voices.length} 个声音 · ${impactedPlans(voices).length} 个方案</summary>
    ${serviceImpact(voices, false)}</details>` : '<small>尚未关联声音</small>'}
  <small role="status" hidden></small>`;
  const done = () => { dialog.close(); mountServices(); };
  const close = () => dialog.close();
  node.querySelector('[data-edit]').onclick = () => host
    ? editHost(host, null, done)
    : editModel(model, done, close);
  if (model) node.querySelector('[data-remove]').onclick = () => {
    confirmRemoval('语音服务', name, voices, () => detachConnection(model), close, done);
  };
  const probe = node.querySelector('[data-probe]');
  const status = node.querySelector('[role=status]');
  probe.onclick = async () => {
    probe.disabled = true;
    status.hidden = false;
    status.classList.remove('danger');
    status.textContent = '正在查询服务目录…';
    try {
      const result = await probeService(host
        ? { tts_provider_id: host.id, model_id: conflict ? host.model : current }
        : { custom_tts_model: model });
      status.textContent = result.detail;
    } catch (err) {
      status.classList.add('danger');
      status.textContent = err.message || '查询失败';
    } finally {
      probe.disabled = false;
    }
  };
  return node;
}

export function mountServices() {
  const root = $('#serviceDesk');
  if (!root) return;
  $('#newService').onclick = () => editModel(null, () => { dialog.close(); mountServices(); }, () => dialog.close());
  root.innerHTML = '<small>修改服务会同步影响关联声音。测试连接只查询目录，确认实际效果请到「我的声音」试听。</small>';
  const entries = serviceEntries();
  for (const hosted of [false, true]) {
    const items = entries.filter(entry => !!entry.host === hosted);
    const section = document.createElement('section');
    section.innerHTML = `<div class="gather"><h3>${hosted ? 'AstrBot 托管' : '插件直连'}</h3><span class="count">${items.length}</span></div>
      ${hosted ? '<small>在 AstrBot 中增删服务和管理密钥，此处只调整插件使用的模型。</small>' : ''}`;
    if (items.length) section.append(...items.map(serviceCard));
    else {
      const empty = document.createElement('p');
      empty.className = 'empty-library';
      empty.textContent = hosted ? '未发现可用的托管服务' : '点「添加服务」配置直连。首次使用可选免密钥的 Edge TTS。';
      section.append(empty);
    }
    root.append(section);
  }
}
