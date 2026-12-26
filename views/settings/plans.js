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
  mergeSessions,
  missingFields,
  outputs,
  ruleFor,
  syncModels,
  targetIcon,
} from './models.js';
import { pages, state, targetIndex } from './store.js';
import { mountDiagnostics } from './diagnostics.js';
import { bounded, bridge } from './bridge.js';
import { displayVoice } from './studio.js';
import { expressionPanel } from './expression.js';
const tendencies = [
  ['应邀', '仅在明确请求语音时触发。'],
  ['偶尔', '模型评 1–5 分，基础门槛 4 分，随对话节奏调整。'],
  ['日常', '模型评 1–5 分，基础门槛 3 分，随对话节奏调整。'],
  ['主动', '模型评 1–5 分，基础门槛 2 分，随对话节奏调整。'],
  ['总是', '评分达到 1 分即可发声，纯代码等内容除外。'],
];
const probSnaps = [0, 25, 50, 75, 100];
function snapProb(val) {
  const v = Math.max(0, Math.min(100, Math.round(Number(val))));
  for (const n of probSnaps) if (Math.abs(v - n) <= 3) return n;
  return v;
}
function probSummary(prob) {
  if (!prob) return '仅在明确请求语音时触发。';
  if (prob === 100) return '每轮都请求生成语音。';
  return '明确要求发语音时，不受概率限制。';
}
const segment = (a, k, selected, title) =>
  `<button type="button" data-a="${a}" data-n="${k}" aria-pressed="${selected}" class="${selected ? 'on' : ''}">${title}</button>`;
function frequency(p) {
  const [label, effect] = tendencies[p.tendency / 25];
  return `<div class="speak-card" data-smart="${p.smart}">
    <div class="speak-head">
      <div class="speak-title"><span class="lab">发声策略</span>
       <div class="swap">
        <span class="speak-badge smart-side">${label}</span>
        <label class="exact prob-side"><input type="number" inputmode="numeric" aria-label="精确触发概率" data-exact style="--digits:${String(p.prob).length}" min="0" max="100" step="1" value="${p.prob}">%</label>
       </div>
      </div>
      <div class="segments speak-mode glide">${segment('smart', 1, p.smart, '智能判断')}${segment('smart', 0, !p.smart, '按概率')}</div>
    </div>
    <div class="swap speak-body">
      <div class="segments smart-side">${tendencies.map(([name], i) => segment('tendency', i * 25, p.tendency === i * 25, name)).join('')}</div>
      <div class="prob-slider-box prob-side">
       <div class="prob-track-wrap" style="--pct:${p.prob}%">
        <div class="prob-ticks" aria-hidden="true">${probSnaps.map((n) => `<span style="left:${n}%"></span>`).join('')}</div>
        <input class="slider prob-range" type="range" min="0" max="100" step="1" value="${p.prob}" data-prob aria-label="触发概率百分比">
       </div>
       <div class="prob-marks" aria-hidden="true">${probSnaps.map(n => `<span style="left:${n}%" class="prob-mark ${p.prob === n ? 'on' : ''}" data-n="${n}">${n}%</span>`).join('')}</div>
      </div>
    </div>
    <div class="swap" aria-live="polite">
      <small class="effect smart-side">${effect}</small>
      <small class="effect prob-side">${probSummary(p.prob)}</small>
    </div>
  </div>`;
}
function paintFrequency(root, p) {
  root.dataset.smart = String(p.smart);
  const [label, effect] = tendencies[p.tendency / 25];
  root.querySelector('.speak-badge').textContent = label;
  root.querySelector('.effect.smart-side').textContent = effect;
  root.querySelector('.effect.prob-side').textContent = probSummary(p.prob);
  const exact = root.querySelector('[data-exact]');
  exact.value = String(p.prob);
  exact.style.setProperty('--digits', exact.value.length);
  root.querySelector('[data-prob]').value = String(p.prob);
  root.querySelector('.prob-track-wrap').style.setProperty('--pct', p.prob + '%');
  for (const item of root.querySelectorAll('[data-n]')) {
    const key = item.dataset.a;
    const value = key === 'smart' ? Number(p.smart) : key === 'tendency' ? p.tendency : p.prob;
    const on = Number(item.dataset.n) === value;
    item.classList.toggle('on', on);
    if (key) item.setAttribute('aria-pressed', String(on));
  }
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
  const personas = p.targets.filter((i) => i < targetIndex.people);
  const sessions = p.targets.filter((i) => i >= targetIndex.people);
  const users = p.users;
  const hasAny = Boolean(personas.length || sessions.length || users.length);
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
  const personaChips = personas
    .map(
      (i) =>
        `<span class="chip">${icon('user')}<span class="cut">${esc(targetIndex.labels[i])}</span>${action('remove', 'x', '移除' + targetIndex.labels[i], '', `data-i="${i}"`)}</span>`
    )
    .join('');
  const sessionChips = sessions
    .map(
      (i) =>
        `<span class="chip chat">${icon('chat')}<span class="cut">${esc(targetIndex.labels[i])}</span>${action('remove', 'x', '移除' + targetIndex.labels[i], '', `data-i="${i}"`)}</span>`
    )
    .join('');
  const userChips =
    users
      .slice(0, 4)
      .map((uid, i) => {
        const u = userDisplay(uid);
        return `<span class="chip qq" title="${esc(u.title)}">${icon('user')}<span class="cut">${esc(u.text)}</span>${action('removeUser', 'x', '移除 ' + uid, '', `data-i="${i}"`)}</span>`;
      })
      .join('') +
    (users.length > 4
      ? `<button class="chip qq" data-a="targets" data-tab="2">共 ${users.length} 人</button>`
      : '');
  const hint = hasAny
    ? '留空分组默认不限；已填分组须同时满足，列表越靠上越优先。'
    : '请至少在一个分组中选择目标（三组全空时本方案不生效）。';
  return `<small class="effect target-hint">${hint}</small>
  <div class="target-groups">
    ${row('人格', 0, personaChips, '全部人格')}
    ${row('会话', 1, sessionChips, '全部会话')}
    ${row('发言人', 2, userChips, '全部成员')}
  </div>`;
}
function planCaption(p) {
  const open = openSet.has(p.id),
    v = state.voices[p.voice];
  const personas = p.targets.filter((i) => i < targetIndex.people);
  const sessions = p.targets.filter((i) => i >= targetIndex.people);
  const users = p.users;
  const wideParts = [];
  const narrowParts = [];
  if (personas.length) {
    wideParts.push(
      icon('user') +
        '<span class="cut">' +
        esc(personas.length === 1 ? targetIndex.labels[personas[0]] : personas.length + ' 个人格') +
        '</span>'
    );
    narrowParts.push(
      icon('user') +
        esc(
          personas.length === 1 && !sessions.length && !users.length && targetIndex.labels[personas[0]].length <= 4
            ? targetIndex.labels[personas[0]]
            : personas.length
        )
    );
  }
  if (sessions.length) {
    wideParts.push(
      icon('chat') +
        '<span class="cut">' +
        esc(sessions.length === 1 ? targetIndex.labels[sessions[0]] : sessions.length + ' 个会话') +
        '</span>'
    );
    narrowParts.push(
      icon('chat') +
        esc(
          sessions.length === 1 && !personas.length && !users.length && targetIndex.labels[sessions[0]].length <= 4
            ? targetIndex.labels[sessions[0]]
            : sessions.length
        )
    );
  }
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
  const missing = missingFields(p);
  const ex = p.expression;
  const exLabel = state.expressionCatalog?.levels
    ? !p.advanced
      ? '简单模式 · 固定'
      : ex?.mode === 'fixed'
          ? '固定演绎'
          : ex && state.expressionCatalog.levels[ex.level]
            ? state.expressionCatalog.levels[ex.level].name + '演绎'
            : ''
    : '';
  const exTail = exLabel ? `<span class="output-summary ex-cap-tag"><span class="sep"></span>${esc(exLabel)}</span>` : '';
  return missing.length
    ? `<span class="pending" title="缺少${missing.join('、')}，暂不发声"><span class="cut">待选${missing.join('、')}</span></span>`
    : p.muted
      ? `${who}<span class="sep"></span>仅发文字`
      : open
        ? `${icon('wave')}<span class="cut">${esc(v?.name || '未选声音')}</span><span class="sep"></span><span class="cut">${esc(p.lang)}</span><span class="output-summary"><span class="sep"></span>${p.out}</span>${exTail}`
        : `${who}<span class="sep"></span>${icon('wave')}<span class="cut">${esc(v?.name || '未选声音')} · ${esc(p.lang)}</span>${exTail}`;
}
function card(p) {
  const open = openSet.has(p.id);
  return `<article class="card ${open ? 'open' : ''} ${p.enabled ? '' : 'disabled'}" data-id="${p.id}">
 <div class="head" data-a="fold">
 ${action('drag', 'grip', '拖动排序，或按上下键移动', 'handle')}
 ${wave(p.id)}
 <div class="fill">
 <button class="name" data-a="rename" title="${open ? '修改名称' : '展开方案'}"><span class="cut" title="${esc(p.name)}">${esc(p.name)}</span>${icon('pen')}</button>
 <div class="caption">${planCaption(p)}</div></div>
 <div class="tools">${toggle('enabled', p.enabled, '启用此方案')}${action('deletePlan', 'bin', '删除方案', 'icon trash')}${action('fold', 'down', open ? '收起方案' : '展开方案', 'icon fold', `aria-expanded="${open}"`)}</div>
 </div>
 <div class="slide editor ${open ? 'shown' : ''}" ${open ? '' : 'inert'}><div class="inner">${open ? planBody(p) : ''}</div></div></article>`;
}
function planBody(p) {
  const v = state.voices[p.voice];
  return `<div class="body">
 <div class="group"><div class="lab"><span class="step" aria-hidden="true">1</span>目标</div>
 ${targetGroupsHtml(p)}
 </div>
 ${
   p.muted
     ? ''
     : `<div class="group"><div class="lab"><span class="step" aria-hidden="true">2</span>声音</div><div class="sound">
 <button class="select fill ${!v && !p.muted ? 'unfilled' : ''}" data-a="voices"><span class="miniwave">${icon('wave')}</span><span class="cut">${esc(v?.name || '选择声音')}</span><small>${esc(v?.model || '')}</small>${icon('down')}</button>
 ${v ? action('audition', 'headphones', '前往声音库试听与调音', 'btn listen') : ''}
 </div>
 </div>
 <div class="group"><div class="lab"><span class="step" aria-hidden="true">3</span>规则</div><div class="sound">
 <button class="select fill ${!ruleFor(p) && !p.muted ? 'unfilled' : ''}" data-a="rules" aria-haspopup="dialog"><span class="miniwave">${icon('rule')}</span><span class="cut">${esc(ruleFor(p)?.name || '选择规则')}</span>${icon('down')}</button>
 ${action('editPlanRule', 'pen', ruleFor(p) ? '编辑当前方案的规则' : '为当前方案新建规则', 'btn listen')}
 </div></div>
`
 }
 <div class="two pair delivery">
 <div class="control" ${p.muted ? 'hidden' : ''}><span class="lab">语音语言${help("language")}</span>${select('语音语言', 'lang', [...new Set([...languages, p.lang, '自定义…'])], p.lang)}</div>
 <div class="control"><span class="lab">输出方式${help('output')}</span>${select('输出方式', 'out', [...Object.keys(outputs), '仅发文字'], p.muted ? '仅发文字' : p.out)}</div></div>
 <div class="more">${
   p.muted
     ? '<small class="effect">命中后只发文字，不再往下匹配。</small>'
     : `
 ${frequency(p)}
 <div class="switches" data-tool="${p.advanced}">
   <div class="control"><span class="lab">语音模式</span>
   <div class="segments glide">${segment('mode',1,p.advanced,'工具模式')}${segment('mode',0,!p.advanced,'简单模式')}</div></div>
   <div class="swap">
     <small class="effect tool-side">模型调用工具提交正文与台词，可选固定或动态演绎。</small>
     <small class="effect simple-side">模型用隐藏标签提交台词，固定语气，无需调用工具。</small>
   </div>
 </div>
 ${expressionPanel(p, v)}
 <div class="limits-card"><div class="two pair"><label class="control"><span class="lab">台词字数上限</span><input type="number" min="10" max="2000" data-key="limit" value="${esc(p.limit)}"></label>
 <label class="control"><span class="lab">群冷却（秒 · 0 不限）</span><input type="number" min="0" max="3600" data-key="cooldown" value="${esc(p.cooldown)}"></label></div></div>`
 }</div>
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
 <h3>创建第一个语音方案</h3><p>选好目标和声音即可生效，修改自动保存。</p>
 <div class="start-actions"><button class="btn soft" data-a="startVoice">${icon('wave')}打开声音库</button>
 <button class="btn primary" data-a="new">${icon('plus')}新建方案</button></div>`;
  list.innerHTML = state.plans.map(card).join('');
  mountDiagnostics($('#general'));
}
function refresh(p) {
  const node = list.querySelector('[data-id="' + p.id + '"]');
  const before = node.offsetHeight;
  const fragment = document.createElement('template');
  fragment.innerHTML = card(p);
  node.replaceChildren(...fragment.content.firstElementChild.childNodes);
  const after = node.offsetHeight;
  if (!reduce.matches && before !== after)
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
  });
}
function chooseTargets(p, create, initialTab) {
  let draft = new Set(p.targets);
  const users = new Set(p.users);
  popup(
    create ? '新建方案 · 选择目标' : '选择目标',
    `<small class="effect target-dialog-hint">分组留空即不限；多组都填须同时满足，同组任一命中即可。</small><div class="tabs segments"><button class="on" id="tab0">人格</button><button id="tab1">会话</button><button id="tab2">发言人</button></div>
 <div id="qqEntry" hidden>
 <small>从列表选择会绑定平台实例。旧裸 ID 请重选或限定具体会话，裸数字默认匹配 OneBot。旧静音规则继续生效。</small>
 <textarea rows="2" id="entries" aria-label="添加发言人用户 ID" placeholder="QQ 号或 @实例ID/用户ID，多个用空格分隔"></textarea></div>${errorBox}
 <input type="search" id="search" placeholder="搜索人格"><div id="choices"></div><div class="row" id="manual" hidden><input placeholder="完整会话 UMO" maxlength="1024"><button class="btn">添加</button></div>`,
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
    $('#choices').innerHTML =
      targetIndex.labels
        .map((name, i) => {
          if (
            i >= targetIndex.people !== Boolean(tab) ||
            !(name + ' ' + targetIndex.keys[i] + ' ' + targetIndex.details[i]).toLowerCase().includes(filter)
          )
            return '';
          return `<label class="choice">${icon(targetIcon(i))}<span>${esc(name)}<small>${esc(targetIndex.details[i])}</small></span><input type="checkbox" value="${i}" ${draft.has(i) ? 'checked' : ''}></label>`;
        })
        .join('') || '<p style="text-align:center;padding:22px">无匹配结果</p>';
    numbers();
  }
  function numbers() {
    const a = [...draft].filter((i) => i < targetIndex.people).length;
    $('#tab0').textContent = '人格' + (a ? ' · ' + a : '');
    $('#tab1').textContent = '会话' + (draft.size - a ? ' · ' + (draft.size - a) : '');
    const count = new Set([...users, ...typed()]).size;
    $('#tab2').textContent = '发言人' + (count ? ' · ' + count : '');
    const size = draft.size + count;
    dialog.querySelector('[data-a=ok]').textContent =
      (create ? (size ? '创建方案' : '稍后选目标') : '确定') + (size ? ' (' + size + ')' : '');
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
      // 插入新人格时同步平移所有会话索引，保留未确认的勾选和其他方案草稿。
      const incoming = (data.personas || []).filter(
        (k) => !targetIndex.keys.slice(0, targetIndex.people).includes(k)
      );
      if (incoming.length) {
        const shift = (i) => (i < targetIndex.people ? i : i + incoming.length);
        for (const plan of state.plans) plan.targets = plan.targets.map(shift);
        draft = new Set([...draft].map(shift));
        targetIndex.keys.splice(targetIndex.people, 0, ...incoming);
        targetIndex.labels.splice(targetIndex.people, 0, ...incoming);
        targetIndex.details.splice(targetIndex.people, 0, ...incoming.map(() => ''));
        targetIndex.people += incoming.length;
      }
      if (data.personas)
        for (let i = 0; i < targetIndex.people; i++) {
          targetIndex.labels[i] =
            targetIndex.keys[i] === 'default'
              ? '默认人格'
              : targetIndex.keys[i] + (data.personas.includes(targetIndex.keys[i]) ? '' : '（未找到）');
        }
      mergeSessions(data.sessions);
      state.users = data.users || [];
      state.providers = data.tts_providers;
      syncModels();
      displayVoice();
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
    let i = targetIndex.keys.indexOf(val, targetIndex.people + 1);
    if (i === -1) {
      i = targetIndex.keys.length;
      targetIndex.keys.push(val);
      targetIndex.labels.push(val);
      targetIndex.details.push('');
    }
    draft.add(i);
    $('#manual input').value = '';
    $('#search').value = val;
    update();
  };
  $('#search').oninput = update;
  $('#choices').onchange = (e) => {
    const collection = tab === 2 ? users : draft;
    const i = tab === 2 ? e.target.value : Number(e.target.value);
    if (e.target.checked) collection.add(i);
    else collection.delete(i);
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
    p.targetMode = 'and';
    p.users = ids;
    p.targets = [...draft].sort((a, b) => a - b);
    if (!create) {
      refresh(p);
      return;
    }
    p.name = numbered('方案', state.plans);
    insertPlan(p);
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
    },
    () => dialog.close()
  );
}
function addPlan(copy, voiceIndex) {
  const p = copy
    ? { ...structuredClone(copy), id: targetIndex.next++, name: numbered('方案', state.plans) }
    : makePlan(
        {
          name: numbered('方案', state.plans),
          rule_id: state.rules.find(r => r.id === 'default')?.id || '',
          enabled: true,
          muted: false,
          personas: [],
          sessions: [],
          settings: fresh(),
        },
        targetIndex.next++
      );
  if (!copy) p.expression = structuredClone(state.expressionCatalog?.defaults ?? null);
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
  if (!copy) {
    requestAnimationFrame(() => {
      node
        .querySelector(p.targets.length || p.users.length ? '[data-a=voices]' : '[data-a=targets]')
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
  };
}

export {
  render,
  refresh,
  rename,
  chooseTargets,
  controlPlan,
  options,
  deletePlan,
  addPlan,
  snapProb,
  paintFrequency,
  move,
  flip,
  syncOrder,
};
