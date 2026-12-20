import {
  $,
  action,
  confirmRemoval,
  dialog,
  esc,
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
import { renderGeneral } from './access.js';
import { bounded, bridge } from './bridge.js';
import { displayVoice } from './studio.js';
const tendencies = [
  ['应邀', '只有对方明确要求发语音或念出来时才开口。'],
  ['偶尔', '通常在安慰、撒娇或吐槽等情绪明显的互动中开口。'],
  ['日常', '问候、闲聊和表达心情时开口，长篇解释通常只发文字。'],
  ['主动', '大多数对话都开口，包括简短问答和确认。'],
  ['总是', '适合朗读时尽量开口，长回答也配一句短台词。'],
];
const probSnaps = [0, 25, 50, 75, 100];
function snapProb(val) {
  const v = Math.max(0, Math.min(100, Math.round(Number(val))));
  for (const n of probSnaps) if (Math.abs(v - n) <= 3) return n;
  return v;
}
function probSummary(prob) {
  return prob
    ? `每轮有 ${prob}% 的概率请求语音，不根据聊天内容评分。明确要求时直接触发。`
    : '仅在明确要求发语音时触发。';
}
function frequency(p) {
  const [label, effect] = tendencies[p.tendency / 25];
  const summary = p.smart ? label + ' · ' + effect : probSummary(p.prob);
  const segment = (a, k, selected, title) =>
    `<button type="button" data-a="${a}" data-n="${k}" aria-pressed="${selected}" class="${selected ? 'on' : ''}">${title}</button>`;
  const badge = p.smart
    ? esc(label)
    : `<label class="exact"><input type="number" inputmode="numeric" aria-label="精确触发概率" data-exact min="0" max="100" step="1" value="${p.prob}">%</label>`;
  const body = p.smart
    ? `<div class="segments">${tendencies.map(([name], i) => segment('tendency', i * 25, p.tendency === i * 25, name)).join('')}</div>`
    : `<div class="prob-slider-box">
   <div class="prob-track-wrap" style="--pct:${p.prob}%">
    <div class="prob-ticks" aria-hidden="true">${probSnaps.map((n) => `<span style="left:${n}%"></span>`).join('')}</div>
    <input class="slider prob-range" type="range" min="0" max="100" step="1" value="${p.prob}" data-prob="1" aria-label="触发概率百分比">
   </div>
   <div class="prob-marks">${probSnaps.map((n) => `<button type="button" class="prob-mark ${p.prob === n ? 'on' : ''}" data-a="prob" data-n="${n}" aria-pressed="${p.prob === n}">${n}%</button>`).join('')}</div>
  </div>`;
  return `<div class="speak-card">
  <div class="speak-head">
   <div class="speak-title"><span class="lab">发声策略</span><span class="speak-badge" data-speak-badge>${badge}</span></div>
   <div class="segments speak-mode">${segment('smart', 1, p.smart, '智能判断')}${segment('smart', 0, !p.smart, '按概率')}</div>
  </div>
  <div class="speak-body">${body}
   <small class="effect" data-speak-effect aria-live="polite">${summary}</small>
  </div>
 </div>`;
}
function card(p) {
  const open = openSet.has(p.id),
    v = state.voices[p.voice];
  const t = p.targets;
  const groups = [t.filter((i) => i < targetIndex.people), t.filter((i) => i >= targetIndex.people)].filter(
    (a) => a.length
  );
  const wide = groups
    .map(
      (a) =>
        icon(targetIcon(a[0])) +
        '<span class="cut">' +
        esc(
          a.length === 1
            ? targetIndex.labels[a[0]]
            : a.length + (a[0] < targetIndex.people ? ' 个人格' : ' 个会话')
        ) +
        '</span>'
    )
    .join('<span></span>');
  const narrow = groups
    .map(
      (a) =>
        icon(targetIcon(a[0])) +
        esc(t.length === 1 && targetIndex.labels[t[0]].length <= 4 ? targetIndex.labels[t[0]] : a.length)
    )
    .join('<span></span>');
  const who = t.length
    ? '<span class="wide">' + wide + '</span><span class="compact">' + narrow + '</span>'
    : '未选择目标';
  const missing = missingFields(p);
  const caption = missing.length
    ? `<span class="pending" title="缺少${missing.join('、')}，暂不发声"><b>!</b><span class="cut">缺少${missing.join('、')}</span></span>`
    : p.muted
      ? '仅发文字'
      : open
        ? `${icon('wave')}<span class="cut">${esc(v?.name || '未选声音')}</span><span class="sep"></span><span class="cut">${esc(p.lang)}</span><span class="output-summary"><span class="sep"></span>${p.out}</span>`
        : `${who}<span class="sep"></span>${icon('wave')}<span class="cut">${esc(v?.name || '未选声音')} · ${esc(p.lang)}</span>`;
  return `<article class="card ${open ? 'open' : ''} ${p.enabled ? '' : 'disabled'}" data-id="${p.id}">
 <div class="head" data-a="fold">
 ${action('drag', 'grip', '拖动排序，或按上下键移动', 'handle')}
 ${wave(p.id)}
 <div class="fill">
 <button class="name" data-a="rename" title="${open ? '修改名称' : '展开方案'}"><span class="cut" title="${esc(p.name)}">${esc(p.name)}</span>${icon('pen')}</button>
 <div class="caption">${caption}</div></div>
 <div class="tools">${toggle('enabled', p.enabled, '启用此方案')}${action('deletePlan', 'bin', '删除方案', 'icon trash')}${action('fold', 'down', open ? '收起方案' : '展开方案', 'icon fold', `aria-expanded="${open}"`)}</div>
 </div>
 <div class="slide editor ${open ? 'shown' : ''}" ${open ? '' : 'inert'}><div class="inner"><div class="body">
 <div class="group"><div class="lab"><span class="step" aria-hidden="true">1</span>目标${help('targets')}</div>
 <div class="tags">${t.map((i) => `<span class="chip ${i >= targetIndex.people ? 'chat' : ''}">${icon(targetIcon(i))}<span class="cut">${esc(targetIndex.labels[i])}</span>${action('remove', 'x', '移除' + targetIndex.labels[i], '', `data-i="${i}"`)}</span>`).join('')}
 <button class="add" data-a="targets">${icon('plus')}${t.length ? '添加' : '选择人格或会话'}</button></div></div>
 ${
   p.muted
     ? ''
     : `<div class="group"><div class="lab"><span class="step" aria-hidden="true">2</span>声音</div><div class="sound">
 <button class="select fill ${!v && !p.muted ? 'unfilled' : ''}" data-a="voices"><span class="miniwave">${icon('wave')}</span><span class="cut">${esc(v?.name || '选择声音')}</span><small>${esc(v?.model || '')}</small>${icon('down')}</button>
 ${v ? action('audition', 'headphones', '试听与调音', 'btn listen') : ''}
 </div></div>
 <div class="group"><div class="lab"><span class="step" aria-hidden="true">3</span>规则</div><div class="sound">
 <button class="select fill ${!ruleFor(p) && !p.muted ? 'unfilled' : ''}" data-a="rules" aria-haspopup="dialog"><span class="miniwave">${icon('rule')}</span><span class="cut">${esc(ruleFor(p)?.name || '选择规则')}</span>${icon('down')}</button>
 </div></div>
`
 }
 <div class="two pair delivery">
 <div class="control" ${p.muted ? 'hidden' : ''}><span class="lab">语音语言</span>${select('语音语言', 'lang', [...new Set([...languages, p.lang, '自定义…'])], p.lang)}</div>
 <div class="control"><span class="lab">输出方式</span>${select('输出方式', 'out', [...Object.keys(outputs), '仅发文字'], p.muted ? '仅发文字' : p.out)}</div></div>
 <div class="more">${
   p.muted
     ? '<small class="effect">匹配此方案后只发送文字，不再继续匹配其他方案。</small>'
     : `
 ${frequency(p)}
 <div class="two pair"><label class="control"><span class="lab">字数上限</span><input type="number" min="10" max="2000" data-key="limit" value="${esc(p.limit)}"></label>
 <label class="control"><span class="lab">冷却（秒）</span><input type="number" min="0" max="3600" data-key="cooldown" value="${esc(p.cooldown)}"></label></div>
 <div class="switches">
 <div class="control"><span class="lab">简单模式</span>${toggle('simple', !p.advanced, '简单模式')}</div>
 <small>开启后对话模型不使用工具，无法根据语境自动调节情绪和语速，可以略微节省 token。</small>
 </div>`
 }</div>
 <div class="foot"><button data-a="collapse">${icon('up')}收起方案</button>
 <div class="gather">${action('copy', 'copy', '复制方案')}${action('options', 'more', '更多操作')}</div></div>
 </div></div></div></article>`;
}
function render() {
  $('#top').innerHTML =
    `<div class="row"><span class="brand">${icon('logo')}</span><h1>更好的 TTS</h1><small id="version"></small></div>
 <div class="top-right"><small id="sync" role="status"></small>
 <div class="gather master">语音${toggle('master', state.enabled, '语音总开关')}</div></div>`;
  $('nav').innerHTML = Object.entries(pages)
    .map(
      ([id, title], i) =>
        `<a href="#/${id}" data-page="${id}">${icon(['layers', 'wave', 'copy', 'sliders'][i])}${title}${id === 'general' ? '<i id="settingsDot" hidden></i>' : ''}</a>`
    )
    .join('');
  $('#count').textContent = state.plans.length;
  $('#help').innerHTML = help('rank');
  $('#new').innerHTML = icon('plus') + '新建方案';
  $('#empty').innerHTML =
    `<div class="steps">${icon('chat')}${icon('right')}${icon('wave')}${icon('right')}${icon('check')}</div>
 <h3>创建第一个语音方案</h3><p>选择目标、声音和规则，修改会自动保存。</p>
 <div class="start-actions"><button class="btn soft" data-a="startVoice">${icon('wave')}先建声音</button>
 <button class="btn primary" data-a="new">${icon('plus')}新建方案</button></div>`;
  list.innerHTML = state.plans.map(card).join('');
  renderGeneral();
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
function chooseTargets(p, create) {
  let draft = new Set(p.targets);
  popup(
    create ? '新建方案 · 选择目标' : '选择目标',
    `<div class="tabs segments"><button class="on" id="tab0">人格</button><button id="tab1">会话</button></div>
 <input type="search" id="search" placeholder="搜索人格"><div id="choices"></div><div class="row" id="manual" hidden><input placeholder="完整会话 UMO" maxlength="1024"><button class="btn">添加</button></div>`,
    '<button id="reloadTargets" class="link">刷新列表</button>' + ok('确定')
  );
  let tab = 0;
  function update() {
    $('#manual').hidden = !tab;
    const filter = $('#search').value.toLowerCase();
    $('#choices').innerHTML =
      targetIndex.labels
        .map((name, i) => {
          if (
            i >= targetIndex.people !== Boolean(tab) ||
            !(name + ' ' + targetIndex.keys[i]).toLowerCase().includes(filter)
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
    dialog.querySelector('[data-a=ok]').textContent =
      (create ? (draft.size ? '创建方案' : '稍后选目标') : '确定') +
      (draft.size ? ' (' + draft.size + ')' : '');
  }
  for (let j = 0; j < 2; j++)
    $('#tab' + j).onclick = () => {
      tab = j;
      $('#tab0').classList.toggle('on', !j);
      $('#tab1').classList.toggle('on', !!j);
      $('#search').value = '';
      $('#search').placeholder = j ? '搜索群聊或私聊' : '搜索人格';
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
      renderGeneral();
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
    const i = Number(e.target.value);
    if (e.target.checked) draft.add(i);
    else draft.delete(i);
    numbers();
  };
  update();
  finish(() => {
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
  const temp = document.createElement('template');
  temp.innerHTML = card(plan);
  node.querySelector('.caption').innerHTML = temp.content.querySelector('.caption').innerHTML;
  expand(node.querySelector('.editor'), yes);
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
          enabled: true,
          muted: false,
          personas: [],
          sessions: [],
          settings: fresh(),
        },
        targetIndex.next++
      );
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
        .querySelector(p.targets.length ? '[data-a=voices]' : '[data-a=targets]')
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
  probSummary,
  move,
  flip,
  syncOrder,
};
