import { $, esc, field, icon } from './components.js';
import { libraryWritten } from './library-refresh.js';
import { bounded, bridge } from './bridge.js';
import { state, syncState, viewState } from './store.js';
import { flushChanges, showConflict, snapshot } from './sync.js';
import { impactedPlans } from './models.js';
import { refresh } from './plans.js';

// One operation at a time. Keep navigation and repeat submissions locked only during a write.
export function toneAction({ title, content, confirm, className = '', cancel = '取消', conflict, onDismiss, inline = false }) {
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
  q('#closeToneAction').onclick = q('#doneToneAction').onclick = dismiss;
  box.oncancel = e => {
    e.preventDefault();
    dismiss();
  };
  box.onclick = e => {
    if (e.target !== box || busy()) return;
    const r = box.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dismiss();
  };
  box.onclose = () => {
    if (!box.isConnected) return;
    viewState.checkLibraryConnection = null;
    box.querySelectorAll('audio').forEach(a => a.pause());
    box.remove();
    if (!inline) viewState.refreshServices?.();
  };
  if (inline) {
    // Keep the inspector and the current audition usable during discovery.
    $('.tone-picker').append(box);
    box.onkeydown = event => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        dismiss();
      }
    };
    box.show();
  } else {
    document.body.append(box);
    box.showModal();
  }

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
    if (inline) locked.push($('#studioHead'), $('#toneDetail'));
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
