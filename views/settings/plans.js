import { flushChanges } from './sync.js';
import {
  $,
  action,
  confirmRemoval,
  dialog,
  esc,
  errorBox,
  warn,
  expand,
  fadeIn,
  finish,
  getPlan,
  help,
  icon,
  list,
  message,
  numbered,
  ok,
  openSet,
  popup,
  reduce,
  select,
  toggle,
  wave,
} from './components.js';
import {
  fresh,
  languages,
  makePlan,
  serializePlan,
  uid,
  broadensTargets,
  addSession,
  selectSession,
  mergeTargets,
  missingFields,
  outputs,
  ruleFor,
  serviceLabel,
  hasTargets,
} from './models.js';
import { pages, state, targetIndex } from './store.js';
import { mountDiagnostics } from './diagnostics.js';
import { bounded, bridge } from './bridge.js';
// Same five levels as SPEAK_TENDENCY_TIERS, described through typical conversations.
const tendencies = [
  ['极少', '只在表达强烈情绪或撒娇时考虑发声。'],
  ['偶尔', '表达明显情绪、关心、安慰或吐槽时考虑发声。'],
  ['日常', '问候、闲聊或情绪交流时考虑发声。'],
  ['主动', '大多数对话都考虑发声，包括简短问答和确认。'],
  ['频繁', '各类对话都考虑发声，包括信息说明和长回答。'],
];
const probSnaps = [0, 25, 50, 75, 100];
function snapProb(val) {
  const v = Math.max(0, Math.min(100, Math.round(Number(val))));
  for (const n of probSnaps) if (Math.abs(v - n) <= 3) return n;
  return v;
}
function strategyHint({ smart, threshold, prob }) {
  if (smart) return tendencies[5 - threshold][1];
  const hint = '模型同轮生成正文和台词，不按场景评分。';
  if (!prob) return hint + '概率为 0%，只发文字，不合成语音。';
  if (prob === 100) return hint + '有可用台词时，每轮都尝试合成语音。';
  return hint + `插件收到台词后，按 ${prob}% 的概率决定是否合成语音。`;
}
const modeHint = p => p.advanced
  ? '模型调用工具提交正文与台词。'
  : '模型用隐藏标签提交台词，无需调用工具。';
const segment = (a, k, selected, title) =>
  `<button type="button" data-a="${a}" data-n="${k}" aria-pressed="${selected}" class="${selected ? 'on' : ''}">${title}</button>`;
function frequency(p) {
  return `<div class="speak-card" data-smart="${p.smart}">
    <div class="speak-head">
      <span class="lab">发声策略</span>
      <div class="segments speak-mode glide" role="group" aria-label="发声策略">${segment('smart', 1, p.smart, '智能判断')}${segment('smart', 0, !p.smart, '按概率')}</div>
    </div>
    <div class="speak-body">
      <div class="segments smart-side" role="group" aria-label="发声频率">${tendencies.map(([name], i) => segment('threshold', 5 - i, p.threshold === 5 - i, name)).join('')}</div>
      <div class="prob-slider-box prob-side">
       <div class="prob-track-wrap" style="--pct:${p.prob}%">
        <div class="prob-ticks" aria-hidden="true">${probSnaps.map((n) => `<span style="left:${n}%"></span>`).join('')}</div>
        <input class="slider prob-range" type="range" min="0" max="100" step="1" value="${p.prob}" data-prob aria-label="触发概率百分比">
       </div>
       <div class="prob-marks" aria-hidden="true">${probSnaps.map(n => `<span style="left:${n}%" class="prob-mark ${p.prob === n ? 'on' : ''}" data-n="${n}">${n}%</span>`).join('')}</div>
      </div>
      <label class="exact prob-side"><input type="number" inputmode="numeric" aria-label="精确触发概率" data-exact style="--digits:${String(p.prob).length}" min="0" max="100" step="1" value="${p.prob}">%</label>
    </div>
    <small class="effect" aria-live="polite">${strategyHint(p)}</small>
  </div>`;
}
// Update just the changed control. Replacing the card here would discard
// an uncommitted custom language and move keyboard focus away from the user.
function chooseSegment(btn, p) {
  const { a, n } = btn.dataset;
  const key = a === 'mode' ? 'advanced' : a;
  const value = key === 'threshold' ? Number(n) : n === '1';
  if (p[key] === value) return;
  p[key] = value;
  for (const item of btn.parentElement.children) {
    item.classList.toggle('on', item === btn);
    item.setAttribute('aria-pressed', String(item === btn));
  }
  const root = btn.closest('.switches, .speak-card');
  if (a === 'smart') root.dataset.smart = String(p.smart);
  root.querySelector('.effect').textContent = a === 'mode' ? modeHint(p) : strategyHint(p);
  flushChanges();
}
function paintProbability(root, p) {
  const exact = root.querySelector('[data-exact]');
  exact.value = String(p.prob);
  exact.style.setProperty('--digits', exact.value.length);
  root.querySelector('[data-prob]').value = String(p.prob);
  root.querySelector('.prob-track-wrap').style.setProperty('--pct', p.prob + '%');
  for (const mark of root.querySelectorAll('.prob-mark'))
    mark.classList.toggle('on', Number(mark.dataset.n) === p.prob);
  root.querySelector('.effect').textContent = strategyHint(p);
}
function paintOutput(card, p) {
  card.querySelector('.caption').innerHTML = planCaption(p);
  card.querySelector('.output-hint').textContent = outputs[p.out].hint;
}
function parseUserTarget(target) {
  const value = String(target || '');
  if (value.startsWith('@') && value.includes('/')) {
    const i = value.indexOf('/');
    const rawInstance = value.slice(1, i);
    let instance = rawInstance;
    try {
      instance = decodeURIComponent(rawInstance);
    } catch {}
    return { instance, uid: value.slice(i + 1) };
  }
  return { instance: '', uid: value };
}
function userDisplay(target) {
  const entry = state.users.find((u) => (u.target || u.user_id) === target);
  const parsed = parseUserTarget(target);
  const uid = entry?.user_id || parsed.uid;
  const name = entry?.name && entry.name !== uid ? entry.name : '';
  const compact = uid.length > 14 ? uid.slice(0, 6) + '…' + uid.slice(-4) : uid;
  const text = name || compact;
  const title = [name ? `${name} (${uid})` : uid, entry?.platform_label, entry?.instance || parsed.instance]
    .filter(Boolean)
    .join(' · ');
  return { text, title };
}
function targetGroupsHtml(p) {
  const { users } = p;
  const hasAny = hasTargets(p);
  const emptyTag = (anyLabel) =>
    hasAny
      ? `<span class="any-tag">${anyLabel}（不限）</span>`
      : '<span class="any-tag is-empty">未指定</span>';
  const row = (label, tab, chips, anyLabel) => `<div class="target-row">
    <span class="target-label">${label}</span>
    <div class="tags">${chips || emptyTag(anyLabel)}
      <button class="add" data-a="targets" data-tab="${tab}">${icon('plus')}${chips ? '添加' : hasAny ? '限定' : '选择'}</button>
    </div>
  </div>`;
  const chips = (group, key) => p[group].map((id, i) => {
    const { label } = targetIndex[group].get(id);
    return `<span class="chip ${key === 'chat' ? 'chat' : ''}">${icon(key)}<span class="cut">${esc(label)}</span>${action('remove', 'x', '移除' + label, '', `data-group="${group}" data-i="${i}"`)}</span>`;
  }).join('');
  const userChips =
    users
      .slice(0, 4)
      .map((uid, i) => {
        const u = userDisplay(uid);
        return `<span class="chip qq" title="${esc(u.title)}">${icon('user')}<span class="cut">${esc(u.text)}</span>${action('remove', 'x', '移除 ' + uid, '', `data-group="users" data-i="${i}"`)}</span>`;
      })
      .join('') +
    (users.length > 4
      ? `<button class="chip qq" data-a="targets" data-tab="2">共 ${users.length} 人</button>`
      : '');
  const hint = hasAny
    ? '留空表示不限。选了多个分组时，需同时满足。'
    : '请至少在一个分组中选择目标（三组全空时本方案不生效）。';
  return `<small class="effect target-hint">${hint}</small>
  <div class="target-groups">
    ${row('人格', 0, chips('personas', 'user'), '全部人格')}
    ${row('会话', 1, chips('sessions', 'chat'), '全部会话')}
    ${row('发言人', 2, userChips, '全部成员')}
  </div>`;
}
function planCaption(p, missing = missingFields(p)) {
  const open = openSet.has(p.id),
    v = state.voices[p.voice];
  const { personas, sessions, users } = p;
  const wideParts = [];
  const narrowParts = [];
  function summarize(items, group, symbol, suffix, other) {
    if (!items.length) return;
    const label = items.length === 1 ? group.get(items[0]).label : items.length + suffix;
    const short = !other.length && !users.length && label.length <= 4 && items.length === 1;
    wideParts.push(icon(symbol) + '<span class="cut">' + esc(label) + '</span>');
    narrowParts.push(icon(symbol) + esc(short ? label : items.length));
  }
  summarize(personas, targetIndex.personas, 'user', ' 个人格', sessions);
  summarize(sessions, targetIndex.sessions, 'chat', ' 个会话', personas);
  if (users.length) {
    wideParts.push(
      icon('user') +
        '<span class="cut">' +
        esc(users.length === 1 ? userDisplay(users[0]).text : users.length + ' 位发言人') +
        '</span>'
    );
    narrowParts.push(icon('user') + esc(users.length + '人'));
  }
  const who = wideParts.length
    ? '<span class="wide">' + wideParts.join('<span></span>') + '</span><span class="compact">' + narrowParts.join('<span></span>') + '</span>'
    : '未选择目标';
  const draft = p.status === 'draft' ? '<span class="draft-label">草稿</span>' : '';
  return draft + (missing.length
    ? `<span class="pending" title="缺少${missing.join('、')}，暂不发声"><span class="cut">待选${missing.join('、')}</span></span>`
    : open
      ? `${icon('wave')}<span class="cut">${esc(v?.name || '未选声音')}</span><span class="sep"></span><span class="cut">${esc(p.lang)}</span><span class="output-summary"><span class="sep"></span>${outputs[p.out].label}</span>`
      : `${who}<span class="sep"></span>${icon('wave')}<span class="cut">${esc(v?.name || '未选声音')} · ${esc(p.lang)}</span>`);
}
function card(p) {
  const open = openSet.has(p.id);
  const missing = missingFields(p);
  const incomplete = p.status !== 'enabled' && missing.length > 0;
  const power = p.status === 'draft'
    ? `<button type="button" class="btn soft launch" data-a="enabled" ${incomplete ? 'disabled' : ''}>启用</button>`
    : toggle('enabled', p.status === 'enabled', '启用此方案', incomplete);
  return `<article class="card ${open ? 'open' : ''} ${p.status === 'enabled' ? '' : 'disabled'}" data-id="${p.id}">
 <div class="head" data-a="fold">
 ${action('drag', 'grip', '拖动排序，或按上下键移动', 'handle')}
 ${wave(p.id)}
 <div class="fill">
 <button class="name" data-a="rename" title="${open ? '修改名称' : '展开方案'}"><span class="cut" title="${esc(p.name)}">${esc(p.name)}</span>${icon('pen')}</button>
 <div class="caption">${planCaption(p, missing)}</div></div>
 <div class="tools">${power}${action('deletePlan', 'bin', '删除方案', 'icon trash')}${action('fold', 'down', open ? '收起方案' : '展开方案', 'icon fold', `aria-expanded="${open}"`)}</div>
 </div>
 <div class="slide editor ${open ? 'shown' : ''}" ${open ? '' : 'inert'}><div class="inner">${open ? planBody(p, missing) : ''}</div></div></article>`;
}
// The card body is replaced on edits and released on collapse. Keep disclosure
// state per plan, separate from the saved tool mode (p.advanced).
const advancedOpen = new WeakMap();
function rememberAdvanced(node, plan) {
  const details = node.querySelector('.plan-advanced');
  if (details) advancedOpen.set(plan, details.open);
}
function advancedSettings(p, rule) {
  const open = advancedOpen.get(p) ?? !rule;
  const label = rule?.name || (state.rules.length ? '选择规则' : '新建规则');
  return `<details class="plan-advanced" ${open ? 'open' : ''}>
 <summary>高级设置${rule ? '' : '<small class="rule-required">待选规则</small>'}${icon('down')}</summary>
 <div class="plan-columns">
 <div>
 <div class="group"><div class="lab">语音规则</div><div class="sound">
 <button class="select fill ${!rule ? 'unfilled' : ''}" data-a="rules" aria-haspopup="dialog"><span class="miniwave">${icon('rule')}</span><span class="cut">${esc(label)}</span>${icon('down')}</button>
 ${state.rules.length ? action('editPlanRule', rule ? 'pen' : 'plus', rule ? '编辑当前方案的规则' : '为当前方案新建规则', 'btn listen') : ''}
 </div></div>
 <div class="switches">
   <div class="control"><span class="lab">语音模式${help('mode')}</span>
   <div class="segments glide" role="group" aria-label="语音模式">${segment('mode',1,p.advanced,'工具模式')}${segment('mode',0,!p.advanced,'简单模式')}</div></div>
   <small class="effect" aria-live="polite">${modeHint(p)}</small>
 </div>
 </div>
 <div>
 <div class="limits-card">
 <label class="control"><span class="lab">台词字数上限</span><input type="number" min="10" max="2000" data-key="limit" value="${esc(p.limit)}"></label>
 <label class="control"><span class="lab">群聊合成间隔（秒）</span><input type="number" min="0" max="3600" data-key="cooldown" value="${esc(p.cooldown)}"></label>
 <small class="effect">从开始合成计时，失败也计入。填 0 不限。</small></div>
 </div>
 </div>
 </details>`;
}
function planBody(p, missing = missingFields(p)) {
  const v = state.voices[p.voice];
  const rule = ruleFor(p);
  const hint = p.status === 'draft'
    ? '草稿不参与匹配。配置完成后，点「启用」。'
    : p.status === 'enabled' && hasTargets(p) && missing.length
      ? '方案配置不完整。命中时只发文字，不再匹配后面的方案。'
      : '';
  const ruleHint = rule ? '' : `缺少语音规则。<button data-a="rules" aria-haspopup="dialog">${state.rules.length ? '选择或新建规则' : '新建规则'}</button>`;
  return `<div class="body">
 ${hint || ruleHint ? `<small class="effect plan-hint">${hint}${ruleHint}</small>` : ''}
 <div class="plan-columns">
 <div>
 <div class="group"><div class="lab"><span class="step" aria-hidden="true">1</span>目标</div>
 ${targetGroupsHtml(p)}
 </div>
 <div class="group"><div class="lab"><span class="step" aria-hidden="true">2</span>声音</div><div class="sound">
 <button class="select fill ${!v ? 'unfilled' : ''}" data-a="voices"><span class="miniwave">${icon('wave')}</span><span class="cut">${esc(v?.name || '选择声音')}</span><small>${esc(v ? serviceLabel(v) : '')}</small>${icon('down')}</button>
 ${v ? action('audition', 'headphones', '试听与调音（仅当前方案）', 'btn listen') : ''}
 </div>
 </div>
 </div>
 <div>
 <div class="delivery">
 <div class="control"><span class="lab">语音语言${help('language')}</span>${select('语音语言', 'lang', [...new Set([...languages, p.lang, '自定义…'])], p.lang)}</div>
 <div class="control"><span class="lab">输出方式${help('output')}</span>${select('输出方式', 'out', Object.keys(outputs), p.out, key => outputs[key].label)}</div></div>
 <small class="effect output-hint" aria-live="polite">${outputs[p.out].hint}</small>
 ${frequency(p)}
 </div>
 </div>
 ${advancedSettings(p, rule)}
 <div class="foot"><button data-a="collapse">${icon('up')}收起方案</button>
 <div class="gather">${action('copy', 'copy', '复制方案')}${action('options', 'more', '更多操作')}</div></div>
 </div>`;
}
function render() {
  $('#top').innerHTML =
    `<div class="row"><span class="brand">${icon('logo')}</span><h1>更好的 TTS</h1><small id="version"></small></div>
 <div id="voiceBar">
  <button type="button" class="btn primary" id="quickSave" disabled>保存</button>
 </div>
 <div class="top-right"><small id="sync" role="status"></small>
 <div class="gather master">语音${toggle('master', state.enabled, '语音总开关')}</div></div>`;
  $('nav').innerHTML = Object.entries(pages)
    .map(
      ([id, title], i) =>
        `<a href="#/${id}" data-page="${id}">${icon(['layers', 'wave', 'sliders', 'book'][i])}${title}</a>`
    )
    .join('');
  $('#count').textContent = state.plans.length;
  $('#new').innerHTML = icon('plus') + '新建方案';
  $('#empty').innerHTML =
    `<div class="steps">${icon('chat')}${icon('right')}${icon('wave')}${icon('right')}${icon('check')}</div>
 <h3>创建第一个语音方案</h3><p></p>
 <div class="start-actions"><button class="btn soft" data-a="startVoice">${icon('wave')}打开声音库</button>
 <button class="btn primary" data-a="new">${icon('plus')}新建方案</button></div>`;
  list.innerHTML = state.plans.map(card).join('');
  mountDiagnostics($('#general'));
}
function refresh(p) {
  const node = list.querySelector('[data-id="' + p.id + '"]');
  rememberAdvanced(node, p);
  const animate = !reduce.matches && openSet.has(p.id) && !$('#plans').hidden;
  const before = animate && node.offsetHeight;
  const fragment = document.createElement('template');
  fragment.innerHTML = card(p);
  node.classList.toggle('disabled', p.status !== 'enabled');
  node.replaceChildren(...fragment.content.firstElementChild.childNodes);
  if (!animate) return;
  const after = node.offsetHeight;
  if (before !== after)
    node.animate([{ height: before + 'px' }, { height: after + 'px' }], {
      duration: 260,
      easing: 'cubic-bezier(.2,.78,.24,1)',
    });
}
function rename(p) {
  popup(
    '方案名称',
    `<input id="title" maxlength="255" aria-label="方案名称" value="${esc(p.name)}">`,
    ok('确定')
  );
  $('#title').select();
  finish(() => {
    p.name = $('#title').value.trim() || numbered('方案', state.plans, p);
    refresh(p);
    flushChanges();
  });
}
function togglePlan(p) {
  if (p.status !== 'enabled') {
    const missing = missingFields(p);
    if (missing.length) {
      refresh(p);
      return message('启用前请先配置' + missing.join('、'));
    }
  }
  p.status = p.status === 'enabled' ? 'disabled' : 'enabled';
  refresh(p);
  list.querySelector(`[data-id="${p.id}"] [data-a=enabled]`).focus({ preventScroll: true });
  flushChanges();
}
function scopeSummary(targets) {
  if (!hasTargets(targets)) return '未选择目标，不参与匹配';
  const group = (key, label, any) => {
    const ids = targets[key];
    if (!ids.length || (key === 'sessions' && ids.includes(''))) return any;
    const names = ids.map(id => {
      if (key === 'users') return userDisplay(id).title;
      const name = targetIndex[key].get(id)?.label;
      return name && name !== id ? `${name}（${id}）` : id;
    });
    return label + ' ' + names.join('、');
  };
  return [
    group('personas', '人格', '全部人格'),
    group('sessions', '会话', '全部会话'),
    group('users', '发言人', '全部发言人'),
  ].join(' · ');
}
// The editor and the inline remove buttons both stage a proposed scope. Never
// expose it to an in-flight autosave before the administrator has confirmed it.
function applyTargets(p, next, create = false) {
  function commit() {
    next.sessions.filter(Boolean).forEach(addSession);
    Object.assign(p, next);
    if (create) return insertPlan(p);
    refresh(p);
    flushChanges();
  }
  const clearing = hasTargets(p) && !hasTargets(next);
  if (p.status !== 'enabled' || (!clearing && !broadensTargets(p, next))) return commit();
  const effect = clearing
    ? '将不再匹配，排在后面的其他方案可能接替。'
    : '可能匹配到新的人格、会话或发言人。命中后将不再尝试后面的方案。';
  popup(
    clearing ? '确认清空目标？' : '确认扩大发声范围？',
    `<p>「${esc(p.name)}」${effect}</p>
     <div class="scope-summary"><p><strong>修改前</strong><br>${esc(scopeSummary(p))}</p>
     <p><strong>修改后</strong><br>${esc(scopeSummary(next))}</p></div>`,
    ok(clearing ? '确认清空' : '确认扩大范围')
  );
  finish(commit);
  dialog.querySelector('.action [data-a=cancel]').focus();
  return false;
}
function removeTarget(p, group, index) {
  applyTargets(p, {
    personas: p.personas, sessions: p.sessions, users: p.users,
    [group]: p[group].filter((_, i) => i !== index),
  });
}
function chooseTargets(p, create, initialTab) {
  const personas = new Set(p.personas);
  const sessions = new Set(p.sessions);
  const manualSessions = new Map();
  const users = new Set(p.users);
  popup(
    create ? '新建草稿 · 选择目标' : '选择目标',
    `<small class="effect target-dialog-hint">只想在某个群里使用，就选「会话」。留空的分组不限，选了多个分组时需同时满足。</small><div class="tabs segments"><button class="on" id="tab0">人格</button><button id="tab1">会话</button><button id="tab2">发言人</button></div>
 <div id="qqEntry" hidden>
 <small>从列表选择会绑定平台实例。只填 QQ 号时默认匹配 OneBot，其他平台请指定实例或限定具体会话。</small>
 <textarea rows="2" id="entries" aria-label="添加发言人用户 ID" placeholder="QQ 号或 @实例ID/用户ID，多个用空格分隔"></textarea></div>${errorBox}
 <input type="search" id="search" aria-label="搜索目标" placeholder="搜索人格"><div id="choices"></div><div class="row" id="manual" hidden><input placeholder="完整会话 UMO" maxlength="1024"><button class="btn">添加</button></div>`,
    '<button id="reloadTargets" class="link">刷新列表</button>' + ok('确定')
  );
  let tab = Number.isInteger(initialTab) && initialTab >= 0 && initialTab <= 2 ? initialTab : 0;
  function update() {
    $('#manual').hidden = tab !== 1;
    $('#qqEntry').hidden = tab !== 2;
    const filter = $('#search').value.toLowerCase();
    if (tab === 2) {
      const people = new Map(
        state.users.map((u) => [
          u.target || u.user_id,
          { name: u.name || u.user_id, uid: u.user_id, platform: [u.platform_label || u.platform, u.instance].filter(Boolean).join(' · ') },
        ])
      );
      for (const id of users) {
        if (!people.has(id)) {
          const parsed = parseUserTarget(id);
          people.set(id, { name: parsed.uid, uid: parsed.uid, platform: parsed.instance });
        }
      }
      $('#choices').innerHTML = [...people].filter(([id, info]) =>
        (id + ' ' + info.name + ' ' + info.platform).toLowerCase().includes(filter)
      ).map(([id, info]) => {
        const sub = [info.platform, info.name !== info.uid ? info.uid : ''].filter(Boolean).join(' · ');
        return `<label class="choice">${icon('user')}<span>${esc(info.name)}${sub ? `<small>${esc(sub)}</small>` : ''}</span>
        <input type="checkbox" value="${esc(id)}" ${users.has(id) ? 'checked' : ''}></label>`;
      }).join('')
        || '<small class="empty-library">没有匹配的用户，可直接填写用户 ID。</small>';
      numbers();
      return;
    }
    const options = tab === 0 ? targetIndex.personas : new Map([...manualSessions, ...targetIndex.sessions]);
    const selected = tab === 0 ? personas : sessions;
    $('#choices').innerHTML = [...options]
      .filter(([id, {label, detail = ''}]) => (label + ' ' + id + ' ' + detail).toLowerCase().includes(filter))
      .map(([id, {label, detail = ''}]) =>
        `<label class="choice">${icon(tab === 0 ? 'user' : 'chat')}<span>${esc(label)}<small>${esc(detail)}</small></span>
          <input type="checkbox" value="${esc(id)}" ${selected.has(id) ? 'checked' : ''}></label>`
      ).join('') || '<p style="text-align:center;padding:22px">无匹配结果</p>';
    numbers();
  }
  function numbers() {
    $('#tab0').textContent = '人格' + (personas.size ? ' · ' + personas.size : '');
    $('#tab1').textContent = '会话' + (sessions.size ? ' · ' + sessions.size : '');
    const count = new Set([...users, ...typed()]).size;
    $('#tab2').textContent = '发言人' + (count ? ' · ' + count : '');
    const size = personas.size + sessions.size + count;
    dialog.querySelector('[data-a=ok]').textContent =
      (create ? (size ? '创建草稿' : '先建草稿') : '确定') + (size ? ' (' + size + ')' : '');
  }
  const typed = () => $('#entries').value.split(/[\s,，;；]+/).filter(Boolean);
  $('#entries').oninput = () => {
    $('#error').textContent = '';
    numbers();
  };
  for (let j = 0; j < 3; j++)
    $('#tab' + j).onclick = () => {
      tab = j;
      for (let i = 0; i < 3; i++) $('#tab' + i).classList.toggle('on', i === j);
      $('#search').value = '';
      $('#search').placeholder = ['搜索人格','搜索群聊、私聊或平台','搜索昵称、平台或用户 ID'][j];
      update();
    };
  $('#reloadTargets').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const data = await bounded(bridge.apiGet('config'));
      if (!btn.isConnected || !dialog.open) return;
      mergeTargets(data);
      state.users = data.users || [];
      state.providers = data.tts_providers;
      state.plans.forEach(refresh);
      update();
      btn.textContent = '已刷新';
    } catch {
      btn.textContent = '重试';
    } finally {
      btn.disabled = false;
    }
  };
  $('#manual button').onclick = () => {
    const val = $('#manual input').value.trim();
    if (!/^[^:]+:[^:]+:.+/.test(val)) {
      const input = $('#manual input');
      input.setCustomValidity('请填写 实例:消息类型:会话 ID');
      input.reportValidity();
      input.oninput = () => input.setCustomValidity('');
      return;
    }
    manualSessions.set(val, { label: val });
    selectSession(sessions, val);
    $('#manual input').value = '';
    $('#search').value = val;
    update();
  };
  $('#search').oninput = update;
  $('#choices').onchange = (e) => {
    const selected = [personas, sessions, users][tab];
    const value = e.target.value;
    if (!e.target.checked) selected.delete(value);
    else if (selected === sessions) selectSession(sessions, value);
    else selected.add(value);
    if (selected === sessions) {
      for (const box of $('#choices').querySelectorAll('input:checked')) box.checked = sessions.has(box.value);
    }
    numbers();
  };
  $('#tab' + tab).click();
  finish(() => {
    const ids = [...new Set([...users, ...typed()])];
    const invalid = ids.some((v) => {
      const scoped = v.startsWith('@') && v.includes('/');
      const i = v.indexOf('/');
      if (scoped && !/^(?:[A-Za-z0-9_.~-]|%[0-9A-F]{2}){1,1024}$/.test(v.slice(1, i))) return true;
      return !/^[^\s\x00-\x1f\x7f]{1,128}$/u.test(scoped ? v.slice(i + 1) : v);
    });
    if (invalid || ids.length > 500) {
      $('#tab2').click();
      $('#entries').focus();
      return warn(invalid ? '用户 ID 不能包含空白字符且长度应为 1 至 128 位' : '每个方案最多选择 500 位用户');
    }
    return applyTargets(p, { users: ids, personas: [...personas], sessions: [...sessions] }, create);
  });
}
function setPlanOpen(plan, yes) {
  const node = list.querySelector('[data-id="' + plan.id + '"]');
  if (!node) return;
  if (yes) openSet.add(plan.id);
  else openSet.delete(plan.id);
  node.classList.toggle('open', yes);
  const fold = node.querySelector('.fold');
  node.querySelector('.name').title = yes ? '修改名称' : '展开方案';
  fold.title = yes ? '收起方案' : '展开方案';
  fold.setAttribute('aria-label', fold.title);
  fold.setAttribute('aria-expanded', String(yes));
  node.querySelector('.caption').innerHTML = planCaption(plan);
  const editor = node.querySelector('.editor');
  const inner = editor.firstElementChild;
  clearTimeout(editor.releaseTimer);
  if (yes && !inner.firstElementChild) inner.innerHTML = planBody(plan);
  expand(editor, yes);
  if (!yes) {
    rememberAdvanced(node, plan);
    // Keep the body through the closing animation. Reopening cancels disposal.
    editor.releaseTimer = setTimeout(() => {
      if (editor.inert) inner.replaceChildren();
    }, reduce.matches ? 0 : 350);
  }
}
function controlPlan(p, block) {
  const yes = !openSet.has(p.id);
  if (yes) {
    for (const otherId of [...openSet]) {
      if (otherId !== p.id) {
        const other = getPlan(otherId);
        if (other) setPlanOpen(other, false);
        else openSet.delete(otherId);
      }
    }
  }
  setPlanOpen(p, yes);
  if (block === 'collapse') {
    const node = list.querySelector('[data-id="' + p.id + '"]');
    node?.querySelector('.fold')?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: 'start' });
  }
}
function flip(mutate, skip = null) {
  const nodes = [...list.children].filter((x) => x !== skip);
  const prev = nodes.map((n) => n.getBoundingClientRect().top);
  mutate();
  if (reduce.matches) return;
  nodes.forEach((n) => n._shift?.cancel());
  const ys = nodes.map((n) => n.getBoundingClientRect().top);
  nodes.forEach((n, i) => {
    const delta = prev[i] - ys[i];
    if (Math.abs(delta) > 0.5)
      n._shift = n.animate([{ transform: 'translateY(' + delta + 'px)' }, { transform: 'translateY(0)' }], {
        duration: 255,
        easing: 'cubic-bezier(.19,.8,.2,1)',
      });
  });
}
function syncOrder() {
  flip(() => state.plans.forEach((p) => list.appendChild(list.querySelector('[data-id="' + p.id + '"]'))));
}
function move(p, step) {
  const index = state.plans.indexOf(p);
  const dest = index + step;
  if (dest < 0 || dest >= state.plans.length) return;
  state.plans.splice(index, 1);
  state.plans.splice(dest, 0, p);
  syncOrder();
  flushChanges();
  list.querySelector('[data-id="' + p.id + '"] .handle').focus({ preventScroll: true });
}
function options(p) {
  const i = state.plans.indexOf(p);
  popup(
    p.name,
    `<button class="choice" id="raise" ${i === 0 ? 'disabled' : ''}>${icon('up')}上移</button>
 <button class="choice" id="lower" ${i === state.plans.length - 1 ? 'disabled' : ''}>${icon('down')}下移</button>
 <button class="choice" id="edit">${icon('pen')}重命名</button>
`
  );
  $('#raise').onclick = () => {
    dialog.close();
    move(p, -1);
  };
  $('#lower').onclick = () => {
    dialog.close();
    move(p, 1);
  };
  $('#edit').onclick = () => rename(p);
}
function deletePlan(p) {
  confirmRemoval(
    '方案',
    p.name,
    [],
    () => {
      state.plans.splice(state.plans.indexOf(p), 1);
      openSet.delete(p.id);

      list.querySelector('[data-id="' + p.id + '"]').remove();
      $('#count').textContent = state.plans.length;
      flushChanges();
    },
    () => dialog.close()
  );
}
function addPlan(copy, voiceIndex) {
  const base = copy ? structuredClone(serializePlan(copy)) : {
    rule_id: state.rules.find(r => r.id === 'default')?.id || '',
    preset_id: '',
    personas: [],
    sessions: [],
    users: [],
    all_sessions: false,
    settings: fresh(),
  };
  const p = makePlan({
    ...base, plan_id: uid(), name: numbered('方案', state.plans), status: 'draft',
  }, targetIndex.next++);
  if (Number.isInteger(voiceIndex)) p.voice = voiceIndex;
  if (!copy) return chooseTargets(p, true);
  insertPlan(p, copy);
}
function insertPlan(p, copy) {
  if (copy) state.plans.splice(state.plans.indexOf(copy) + 1, 0, p);
  else state.plans.unshift(p);
  $('#count').textContent = state.plans.length;
  const slot = copy ? list.querySelector('[data-id="' + copy.id + '"]') : list;
  slot.insertAdjacentHTML(copy ? 'afterend' : 'afterbegin', card(p));
  const node = list.querySelector('[data-id="' + p.id + '"]');
  fadeIn(node);
  controlPlan(p, 'fold');
  flushChanges();
  if (!copy) {
    requestAnimationFrame(() => {
      node
        .querySelector(hasTargets(p) ? '[data-a=voices]' : '[data-a=targets]')
        .focus({ preventScroll: true });
      node.scrollIntoView({ block: 'start', behavior: reduce.matches ? 'instant' : 'smooth' });
    });
    return;
  }
  node.scrollIntoView({ block: 'nearest', behavior: reduce.matches ? 'instant' : 'smooth' });
  const btn = node.querySelector('.name');
  const input = document.createElement('input');
  input.value = p.name;
  input.maxLength = 255;
  input.setAttribute('aria-label', '方案名称');
  btn.replaceWith(input);
  input.select();
  input.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') input.value = p.name;
    if (['Escape', 'Enter'].includes(e.key)) input.blur();
  };
  input.onblur = () => {
    p.name = input.value.trim() || numbered('方案', state.plans, p);
    btn.querySelector('.cut').textContent = p.name;
    btn.querySelector('.cut').title = p.name;
    input.replaceWith(btn);
    flushChanges();
  };
}

export {
  render,
  refresh,
  rename,
  chooseTargets,
  removeTarget,
  togglePlan,
  controlPlan,
  options,
  deletePlan,
  addPlan,
  snapProb,
  chooseSegment,
  paintProbability,
  paintOutput,
  move,
  flip,
  syncOrder,
};
