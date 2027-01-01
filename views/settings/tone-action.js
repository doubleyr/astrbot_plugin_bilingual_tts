import { $, backdropClick, dialog, errorBox, esc, field, icon, message, ok, opt, popup } from './components.js';
import { libraryWritten } from './library-refresh.js';
import { bounded, bridge } from './bridge.js';
import { state, syncState, viewState } from './store.js';
import { flushChanges, showConflict, snapshot } from './sync.js';
import { impactedPlans } from './models.js';
import { refresh } from './plans.js';
import { directories, discardOnlineDirectory } from './voice-directory.js';
import { savedPreset } from './voice-search.js';

// One operation at a time. Keep navigation and repeat submissions locked only during a write.
export function toneAction({ title, content, confirm, className = '', cancel = '取消', conflict, onDismiss }) {
  const box = document.createElement('dialog');
  box.id = 'toneAction';
  box.className = className;
  box.setAttribute('aria-labelledby', 'toneActionTitle');
  box.innerHTML = `<div class="dialog-title"><h3 id="toneActionTitle">${esc(title)}</h3>
      <button type="button" class="icon" id="closeToneAction" aria-label="关闭">${icon('x')}</button></div>
    <div class="dialog-body">${content}</div>
    <div class="tone-msg" role="status"></div>
    <div class="action"><button class="btn" id="doneToneAction">${esc(cancel)}</button>
      <button class="btn primary" id="confirmToneAction">${esc(confirm)}</button></div>`;
  const q = selector => box.querySelector(selector);
  const submit = q('#confirmToneAction'), msg = q('.tone-msg');
  const busy = () => box.dataset.busy === 'true';
  function dismiss() {
    if (busy()) return;
    if (onDismiss) onDismiss(box);
    else box.close();
  }
  q('#doneToneAction').onclick = dismiss;
  q('#closeToneAction').onclick = dismiss;
  box.oncancel = e => {
    e.preventDefault();
    dismiss();
  };
  box.onclick = e => { if (backdropClick(e, box)) dismiss(); };
  box.onclose = () => {
    if (!box.isConnected) return;
    box.querySelectorAll('audio').forEach(a => a.pause());
    box.remove();
    viewState.refreshServices?.();
  };
  document.body.append(box);
  box.showModal();

  async function request(body, done, prepare) {
    if (busy() || !box.open) return;
    const remove = body.action === 'delete';
    const cloud = body.action === 'clone' || body.action === 'add_shared';
    if (remove || cloud) {
      if (syncState.failed || syncState.saving || syncState.deleting || snapshot() !== syncState.baseline) {
        msg.textContent = '请先完成顶部的配置保存，再继续操作。';
        return;
      }
      body.revision = syncState.revision;
    }
    if (remove) syncState.deleting = true;
    box.dataset.busy = 'true';
    const locked = [...box.querySelectorAll('.dialog-title, .dialog-body, .action')];
    for (const node of locked) node.inert = true;
    msg.textContent = ({
      upload: '正在上传…', clone: '正在检查录音并创建音色，请勿重复提交…',
      add_shared: '正在加入 ElevenLabs 账号…', delete: '正在删除…',
    })[body.action] || '正在保存…';
    try {
      if (prepare) await prepare();
      if (!box.open) return;
      const result = await bounded(bridge.apiPost('library', body), body.action === 'clone' ? 105000 : 35000);
      if (!box.open) return;
      if (result?.conflict) {
        conflict?.();
        showConflict();
        msg.textContent = '设置已更新，本次操作已取消。';
        return;
      }
      if (!result || result.error) throw Error(result?.error || '未收到操作结果');
      if (result.revision) syncState.revision = result.revision;
      if (result.items) libraryWritten(result.items);
      msg.textContent = '';
      if (!result.delete_failed || result.detached) await done?.(result);
      if (result.delete_failed) {
        msg.textContent = (result.detached ? '已解除声音引用。' : '') + '删除失败，请检查存储后再试。';
      }
    } catch (e) {
      msg.textContent = body.action === 'clone'
        ? (e.message || '创建失败').replace('请重试', '请核对结果') +
          '。若请求已提交，请先查语音服务后台，避免重复创建。'
        : e.message || '操作失败，请重试。';
    } finally {
      if (remove) {
        syncState.deleting = false;
        flushChanges();
      }
      box.dataset.busy = 'false';
      for (const node of locked) node.inert = false;
    }
  }
  return { box, q, msg, submit, request };
}

export function editTone(item, remove) {
  const kind = item.mime ? '录音' : '音色';
  const users = item.mime ? state.voices.filter(v => v.sample_id === item.id) : [];
  const plans = impactedPlans(users);
  const impact = !item.mime ? '<p>仅移除本地预设。已保存的声音仍使用原 ID，云端音色不会删除。</p>'
    : users.length ? `<p>以下声音需要重选音色：${users.map(v => esc(v.name)).join('、')}。关联的 ${plans.length} 个方案暂不发声，其他设置保留。</p>` : '';
  const { box, submit, q, request } = toneAction({
    title: (remove ? '删除' : '重命名') + kind,
    content: remove ? `<p>确定删除「${esc(item.name)}」吗？</p>${impact}` : field(kind + '名称', 'toneName', item.name, 80),
    confirm: remove ? '确认删除' : '保存',
  });
  const name = q('#toneName');
  if (remove) submit.className = 'btn destructive';
  else {
    name.select();
    name.oninput = () => { submit.disabled = !name.value.trim() || name.value.trim() === item.name; };
    name.oninput();
  }
  submit.onclick = () => request({
    action: remove ? 'delete' : 'rename', id: item.id, name: name?.value.trim(),
    source: item.source || '', voice: item.voice || '',
  }, result => {
    if (remove && item.mime) {
      for (const voice of users) {
        delete voice.sample_id;
        delete voice.sample_text;
        voice.voice_id = '';
        voice.tone_missing = true;
      }
      plans.forEach(refresh);
    }
    if (!result.delete_failed) box.close();
  });
}

export function manualTone({ services, preferred, choose }) {
  popup('手动添加音色', `<label class="field">语音服务<span class="select-wrap"><select id="manualSource">
      ${services.map(s => opt(s.key, s.name, preferred === s.key)).join('')}
    </select>${icon('down')}</span></label>
    ${field('音色 ID', 'manualId')}${field('<span>音色名称 <small>选填</small></span>', 'manualName', '', 80)}
    <small id="manualHint" role="status"></small>${errorBox}`, ok('添加音色'));
  const save = dialog.querySelector('[data-a=ok]');
  const service = $('#manualSource'), id = $('#manualId'), label = $('#manualName');
  id.placeholder = '粘贴服务商提供的音色 ID';
  label.placeholder = '默认使用音色 ID';
  const existing = () => savedPreset(service.value, id.value.trim());
  function update() {
    const match = existing();
    $('#error').textContent = '';
    $('#manualHint').textContent = match ? '该 ID 已属于「' + match.name + '」，可直接基于它创建声音。' :
      '添加后可基于同一音色创建多个声音。';
    save.textContent = match ? '查看已有音色' : '添加音色';
    label.disabled = !!match;
    save.disabled = !id.value.trim();
  }
  id.oninput = service.onchange = update;
  update();
  id.focus();
  save.onclick = async () => {
    const source = service.value;
    const voice = id.value.trim();
    if (existing()) {
      choose(source, voice, true);
      return dialog.close();
    }
    const name = label.value.trim() || Array.from(voice).slice(0, 80).join('');
    save.disabled = service.disabled = id.disabled = label.disabled = true;
    try {
      const data = await bounded(bridge.apiPost('library', { action: 'preset', source, voice, name }));
      libraryWritten(data?.items);
      if (!save.isConnected || !dialog.open) return $('#toneRows') && viewState.refreshServices?.();
      choose(source, voice);
      dialog.close();
    } catch {
      if (save.isConnected) {
        $('#error').textContent = '保存失败，请核对音色库后重试。';
        save.disabled = service.disabled = id.disabled = label.disabled = false;
      }
    }
  };
}

export function returnedVoiceId(result) {
  const id = document.createElement('input');
  id.readOnly = true;
  id.setAttribute('aria-label', result.pending ? '待确认的音色 ID' : '云端返回的音色 ID');
  id.value = result.voice;
  id.onclick = () => id.select();
  return id;
}

const sharedKey = item => JSON.stringify([item.public_owner_id, item.voice]);
export function sharedVoice(row) {
  if (row.service?.protocol !== 'elevenlabs') return;
  const directory = directories.get(row.service.key);
  return directory?.items.find(item => item.voice === row.id && item.can_add &&
    !directory.origin.joined?.has(sharedKey(item)));
}

// Joining a provider account is always explicit and independent of stars.
export function joinAccount(row, choose) {
  const item = sharedVoice(row);
  const { key, ref } = row.service;
  const origin = directories.get(key)?.origin;
  if (!item || !origin) return message('该在线音色已失效，请重新搜索。');
  const invalidate = () => discardOnlineDirectory(ref, origin);
  const { box, submit, request, msg } = toneAction({
    title: '加入 ElevenLabs 账号', confirm: '加入账号', conflict: invalidate,
    content: `<p>将「${esc(row.name)}」加入当前服务的账号，并在插件内保存返回的音色 ID。</p>`,
  });
  submit.onclick = () => {
    if (directories.get(key)?.origin !== origin) return box.close();
    const body = { action: 'add_shared', source: key, voice: item.voice, name: item.name, public_owner_id: item.public_owner_id };
    if (key.startsWith('p:')) body.host_revision = origin.hostRevision;
    request(body, result => {
      if (!result.voice) throw Error('未返回音色 ID');
      submit.disabled = true;
      if (result.target_changed || directories.get(key)?.origin !== origin) {
        invalidate();
        msg.textContent = '连接已变更，请核对原服务返回的音色 ID。';
      } else {
        (origin.joined ??= new Set()).add(sharedKey(item));
        if (!result.unsaved) {
          choose(key, result.voice);
          dialog.close();
          return box.close();
        }
        msg.textContent = '已加入 ElevenLabs 账号，本地保存失败。';
      }
      msg.append(returnedVoiceId(result));
    });
  };
}
