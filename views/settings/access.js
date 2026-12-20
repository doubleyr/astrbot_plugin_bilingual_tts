import { state, syncState } from './store.js';
import {
  $,
  action,
  dialog,
  errorBox,
  esc,
  finish,
  help,
  icon,
  ok,
  popup,
  toggle,
  warn,
} from './components.js';
import { bounded, bridge } from './bridge.js';
import { mergeSessions } from './models.js';
function settingsSnapshot() {
  return {
    enable_whitelist: state.white,
    enable_blacklist: state.black,
    whitelist_users: [...state.cfg.whitelist_users],
    blacklist_users: [...state.cfg.blacklist_users],
    advanced: { ...state.cfg.advanced, auto_clean_cache: state.clean },
  };
}
function settingsChanged() {
  return (
    syncState.reviewLists || JSON.stringify(settingsSnapshot()) !== JSON.stringify(syncState.savedSettings)
  );
}
function updateSettings() {
  const changed = settingsChanged();
  $('#settingsActions').hidden = !changed;
  $('#save').disabled = !!syncState.requestedSettings || syncState.savingSettings || syncState.conflict;
  $('#undo').disabled = $('#save').disabled;
  $('#settingsDot').hidden = !changed;
}
function userLabel(uid) {
  const found = (state.users || []).find((u) => u.user_id === uid);
  return found && found.name && found.name !== uid ? `${found.name} (${uid})` : uid;
}
function accessSection(k, title) {
  const entries = state.cfg[k + 'list_users'] || [];
  const chips = entries
    .map((uid, i) => {
      const label = userLabel(uid);
      return `<span class="chip" title="${esc(uid)}"><span class="cut">${esc(label)}</span>
   ${action('removeAccess', 'x', '移除' + label, '', `data-k="${k}" data-i="${i}"`)}</span>`;
    })
    .join('');
  return `<div class="control"><span class="lab">${title}${k === 'black' ? help('global') : ''}</span>${toggle(k, state[k], title)}</div>
 <div class="access" id="${k}-users" ${state[k] ? '' : 'hidden'}>
  <small>${k === 'black' ? '这些 QQ 号用户只收文字（群聊与私聊均生效），黑名单优先。' : entries.length ? '只对这些 QQ 号用户发语音（群聊与私聊均生效）。' : '白名单为空时，所有用户都只收文字。'}</small>
  <button class="select" data-a="${k}list">${icon('user')}管理用户 QQ 号${entries.length ? `<small>已选 ${entries.length} 人</small>` : ''}${icon('right')}</button>
  ${chips ? `<div class="tags">${chips}</div>` : ''}
 </div>`;
}
function renderGeneral() {
  $('#general').innerHTML = `<div class="heading"><h2>设置</h2></div>
 <div class="bottom">
 <div>${accessSection('black', '黑名单')}</div><div>${accessSection('white', '白名单')}</div>
 <div class="control">自动清理缓存${toggle('clean', state.clean, '自动清理缓存')}</div>
 </div>
 <div id="settingsActions" hidden><button id="undo" class="btn" data-a="undo">撤销更改</button>
 <button id="save" class="btn primary" data-a="save">${icon('save')}保存设置</button></div>`;
  if (syncState.savedSettings) updateSettings();
}
function access(k) {
  const key = k + 'list_users',
    draft = new Set(state.cfg[key] || []);
  popup(
    (k === 'white' ? '白名单' : '黑名单') + ' · 用户 QQ 号',
    `
  <label class="field">添加用户 QQ 号
   <textarea id="entries" rows="3" aria-label="添加用户 QQ 号" placeholder="每行一个 QQ 号，也支持用空格或逗号分隔"></textarea>
  </label>
  <input type="search" id="search" aria-label="搜索用户" placeholder="搜索已选或最近发言的用户昵称 / QQ 号">
  <div id="choices"></div>${errorBox}`,
    '<button id="reloadTargets" class="link">刷新用户</button>' + ok('确定')
  );
  function update() {
    const q = $('#search').value.trim().toLowerCase();
    const all = new Map((state.users || []).map((u) => [u.user_id, u.name || u.user_id]));
    for (const uid of draft) if (!all.has(uid)) all.set(uid, uid);
    $('#choices').innerHTML =
      [...all]
        .map(([uid, name]) => {
          if (!(name + ' ' + uid).toLowerCase().includes(q)) return '';
          return `<label class="choice">${icon('user')}<span>${esc(name)}${name !== uid ? `<small>${esc(uid)}</small>` : ''}</span>
    <input type="checkbox" value="${esc(uid)}" ${draft.has(uid) ? 'checked' : ''}></label>`;
        })
        .join('') ||
      `<small class="empty-library">${q ? '未找到匹配的用户' : '暂无最近发言记录，可直接在上方输入框填写 QQ 号。'}</small>`;
    count();
  }
  function count() {
    dialog.querySelector('[data-a=ok]').textContent = '确定' + (draft.size ? ' (' + draft.size + ')' : '');
  }
  $('#choices').onchange = ({ target }) => {
    if (target.checked) draft.add(target.value);
    else draft.delete(target.value);
    count();
  };
  $('#search').oninput = update;
  $('#reloadTargets').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const data = await bounded(bridge.apiGet('sessions'));
      if (!btn.isConnected || !dialog.open) return;
      if (Array.isArray(data.users)) state.users = data.users;
      mergeSessions(data.sessions);
      renderGeneral();
      update();
      btn.textContent = '已刷新';
    } catch {
      btn.textContent = '重试';
    } finally {
      btn.disabled = false;
    }
  };
  update();
  finish(() => {
    const raw = $('#entries')
      .value.split(/[\s,，;；]+/)
      .map((v) => v.trim())
      .filter(Boolean);
    const bad = raw.find((v) => !/^\d{1,20}$/.test(v));
    if (bad) return warn('QQ 号必须为纯数字，请检查：' + bad.slice(0, 24));
    const entries = [...new Set([...draft, ...raw])];
    if (entries.length > 500) return warn('最多 500 个用户');
    state.cfg[key] = entries;
    renderGeneral();
  });
}

export { settingsSnapshot, updateSettings, settingsChanged, renderGeneral, access };
