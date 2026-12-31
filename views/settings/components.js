import { state, viewState } from './store.js';
import { impactedPlans, outputs } from './models.js';
import guideSource from './guide-source.js';
const $ = (s) => document.querySelector(s);

function guideLinks(source) {
  // Local packages carry the actual files. Never interpret a Worker or Markdown as executable HTML.
  if (typeof source === 'object') {
    const text = value => URL.createObjectURL(new Blob([value], { type: 'text/plain;charset=utf-8' }));
    const start = source.readme.indexOf('## 没有 API？语音服务选型');
    return {
      worker: text(source.worker),
      readme: text(source.readme),
      services: text(source.readme.slice(Math.max(0, start))),
    };
  }
  const ref = /^[0-9a-f]{40}$/.test(source) ? source : 'refactor';
  const root = `https://github.com/doubleyr/astrbot_plugin_bilingual_tts/blob/${ref}/`;
  const readme = root + 'README.md';
  return { worker: root + 'docs/tts-worker.mjs', readme, services: readme + '#没有-api语音服务选型' };
}
export const guides = guideLinks(guideSource);

// Embedded plugin views may only support the synchronous clipboard command.
export function copyFieldSelection(field) {
  try {
    field.focus({ preventScroll: true });
    field.select();
    field.setSelectionRange(0, field.value.length);
    return document.execCommand('copy');
  } catch {
    return false;
  }
}

const paths = {
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  rule: 'M6 4h2m8 0h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M8 2h8v5H8zM8 12h8m-8 5h5',
  reset: 'M4 5v6h6M4 11a8 8 0 1 1 2 6',
  bookmark: 'M5 3h14v18l-7-5-7 5z',
  compass: 'M2 12a10 10 0 1 1 20 0 10 10 0 1 1-20 0M16 8l-2.5 5.5L8 16l2.5-5.5z',
  mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6',
  filter: 'M3 5h18M6 12h12M10 19h4',
  hash: 'M10 3 6 21M18 3l-4 18M4 9h17M3 15h17',
  search: 'M17 17l4 4M3 10.5a7.5 7.5 0 1 1 15 0 7.5 7.5 0 1 1-15 0',
  pause: 'M6 5h4v14H6zM14 5h4v14h-4z',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
  eye: 'M2 12q10-16 20 0-10 16-20 0Zm13 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  shield: 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM8.5 11.5l2.5 2.5 4.5-5',
  layers: 'm12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
  server:
    'M5 4h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM5 13h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2ZM7 7.5h.1M7 16.5h.1',
  spark: 'M10 3c1 6 2 8 8 9-6 1-7 3-8 9-1-6-2-8-8-9 6-1 7-3 8-9ZM19 2v6M16 5h6',
  logo: 'M2 11v2M6 7v10M10 3v18M14 8v8M18 5v14M22 10v4',
  headphones:
    'M3 14v-2a9 9 0 0 1 18 0v2M3 14a2 2 0 0 1 2-2h2a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H6a3 3 0 0 1-3-3zM21 14a2 2 0 0 0-2-2h-2a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h1a3 3 0 0 0 3-3z',
  save: 'M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM7 3v6h9V3M7 21v-8h10v8',
  plus: 'M12 5v14M5 12h14',
  down: 'm6 9 6 6 6-6',
  up: 'm6 15 6-6 6 6',
  x: 'M6 6l12 12M18 6 6 18',
  question:
    'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9 9a3 3 0 1 1 4.6 2.5c-1.4.8-1.6 1.2-1.6 2.5M12 17h.01',
  pen: 'm15 5 4 4M4 20l4.5-1L21 6.5 17.5 3 5 15.5Z',
  stop: 'M6 6h12v12H6z',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4.5 21v-2a5 5 0 0 1 5-5h5a5 5 0 0 1 5 5v2',
  chat: 'M21 13a5 5 0 0 1-5 5h-5l-6 3v-4a5 5 0 0 1-2-4V9a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5ZM8 11h.1M12 11h.1M16 11h.1',
  wave: 'M3 10v4M7.5 6v12M12 3v18M16.5 8v8M21 10v4',
  wave2: 'M3 10v4M7.5 8v8M12 5v14M16.5 3v18M21 9v6',
  wave3: 'M3 9v6M7.5 4v16M12 8v8M16.5 6v12M21 10v4',
  sliders:
    'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M11 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM17 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM11 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  play: 'M7 4v16l12-8Z',
  copy: 'M10 9h9q2 0 2 2v9q0 1-2 1h-9q-1 0-1-1V11q0-2 1-2ZM5 15H4q-1 0-1-2V5q0-2 2-2h8q2 0 2 2v1',
  bin: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7',
  check: 'm4 12 5 5L20 6',
  right: 'm9 6 6 6-6 6',
  left: 'm15 18-6-6 6-6',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
};
function icon(k) {
  const inside =
    k === 'grip'
      ? [6, 12, 18].map((y) => [9, 15].map((x) => `<circle cx="${x}" cy="${y}" r="1.65"/>`).join('')).join('')
      : `<path d="${paths[k]}" ${k === 'more' ? 'stroke-width="3.5"' : ''}/>`;
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${inside}</svg>`;
}
const esc = (v) =>
  String(v)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const action = (a, k, title, cls = 'icon', extra = '') =>
  `<button class="${cls}" data-a="${a}" title="${esc(title)}" aria-label="${esc(title)}" ${extra}>${icon(k)}</button>`;
const help = (k) => action('hint', 'question', info[k][0] + '说明', 'help', `data-key="${k}"`);
const toggle = (a, on, title, off = false) =>
  `<button class="switch" role="switch" aria-label="${title}" data-a="${a}" aria-checked="${on}" ${off ? 'disabled' : ''}></button>`;
const wave = (n) =>
  `<span class="wave" style="--accent:${['#6155ea', '#e27a4f', '#189c92', '#b366bf'][n % 4]}">${icon(['wave', 'wave2', 'wave3'][n % 3])}</span>`;
const select = (label, key, choices, value, display = x => x) =>
  `<div class="select-wrap"><select aria-label="${label}" data-key="${key}">${choices.map(x => opt(x, display(x), x === value)).join('')}</select>${icon('down')}</div>`;
let timer;
const info = {
  language: ['语音语言', [['', '可与正文不同语种，单轮直出，无需翻译模型。']]],
  tone: ['选择音色', [
    ['音色 ID', '选内置音色或手填服务商音色 ID。'],
    ['参考音频', '录音存 AstrBot 主机，用于即时克隆或创建云端音色。'],
  ]],
  mode: ['语音模式', [['', '默认走语音工具；模型不支持工具时切「简单模式」。']]],
  output: ['输出方式', Object.values(outputs).map(({ label, hint }) => [label, hint])],
};
const openSet = new Set();
const list = $('#list'),
  dialog = $('#dialog');
const getPlan = (id) => state?.plans.find((p) => p.id === Number(id));
const message = (t) => {
  clearTimeout(timer);
  $('#toast').textContent = t;
  $('#toast').hidden = false;
  timer = setTimeout(() => ($('#toast').hidden = true), 2300);
};
function dismiss() {
  if (viewState.dialogBack) viewState.dialogBack();
  else dialog.close();
}
dialog.addEventListener('cancel', (e) => {
  if (viewState.dialogBack) {
    e.preventDefault();
    dismiss();
  }
});
function popup(title, content, footer = '', back = null) {
  beforeDialog();
  viewState.dialogBack = back;
  dialog.innerHTML = `<div class="dialog-title"><h3 id="dialog-title">${esc(title)}</h3>${action('cancel', 'x', '关闭')}</div><div class="dialog-body">${content}</div>${footer ? `<div class="action">${footer}</div>` : ''}`;
  if (!dialog.open) dialog.showModal();
  else if (!mobile.matches) fadeIn(dialog.querySelector('.dialog-body'));
  dialog.querySelector('.dialog-body').scrollTop = 0;
  updateBackTop();
}
const ok = (label) =>
  `<button class="btn" data-a="cancel">取消</button><button class="btn primary" data-a="ok">${label}</button>`;
function finish(fn) {
  dialog.querySelector('[data-a=ok]').onclick = () => {
    if (fn() !== false) dialog.close();
  };
}
function numbered(prefix, rows, except) {
  const taken = new Set(rows.filter((o) => o !== except).map((o) => o.name));
  let i = 1;
  while (taken.has(prefix + i)) i++;
  return prefix + i;
}
const reduce = matchMedia('(prefers-reduced-motion:reduce)');
const fadeIn = (node) => {
  if (!reduce.matches)
    node.animate(
      [
        { opacity: 0.2, transform: 'translateY(4px)' },
        { opacity: 1, transform: 'none' },
      ],
      { duration: 220, easing: 'ease-out' }
    );
};
function expand(node, yes) {
  node.classList.toggle('shown', yes);
  node.inert = !yes;
}
const studio = $('#studio');
const mobile = matchMedia('(max-width:940px)');
function optionRow(kind, index, selected, badge, title, subtitle, editable = true) {
  const type = kind === 'model' ? '模型' : '声音';
  const tools = `<div class="option-tools">
  ${editable ? action('modify', 'pen', '编辑' + type + '「' + title + '」') : ''}
  ${action('removeItem', 'bin', '删除' + type + '「' + title + '」', 'icon trash')}
 </div>`;
  return `<div class="option-row ${selected ? 'selected' : ''}">
  <button class="option-main" data-${kind}="${index}" aria-pressed="${selected}">
   ${badge}<span class="option-copy"><strong class="cut">${esc(title)}</strong><small class="cut">${esc(subtitle)}</small></span>
  </button>${tools}</div>`;
}
function confirmRemoval(type, name, users, remove, back, after = back) {
  const connection = type === '语音服务';
  const plans = connection ? impactedPlans(users) : users;
  const impact = users.length
    ? `<p>${connection ? '以下 ' + users.length + ' 个声音将清空服务和音色，关联的 ' + plans.length + ' 个方案暂不发声。' : '以下 ' + users.length + ' 个方案的' + type + '将留空，暂不发声。'}</p>
  <div class="rule-users"><div class="tags">${users.map((p) => `<span class="cut" title="${esc(p.name)}">${esc(p.name)}</span>`).join('')}</div></div>`
    : '';
  popup(
    '删除' + type + '？',
    `<p>确定删除「${esc(name)}」吗？</p>${impact}${connection ? '<p>已上传的录音和云端音色不会删除。</p>' : ''}`,
    ok('确认删除'),
    back
  );
  const confirm = dialog.querySelector('[data-a=ok]');
  confirm.className = 'btn destructive';
  confirm.onclick = () => {
    remove();
    after();
  };
}
const opt = (value, label, selected) =>
  `<option value="${esc(value)}" ${selected ? 'selected' : ''}>${esc(label)}</option>`;
const field = (text, id, val = '', limit = 200, type = 'text') =>
  `<label class="field">${text}<input autocomplete="off" type="${type}" maxlength="${limit}" id="${id}" value="${esc(val)}"></label>`;
const errorBox = '<div id="error" role="alert" class="danger"></div>';
function warn(msg) {
  $('#error').textContent = msg;
  $('#error').scrollIntoView({ block: 'nearest' });
  return false;
}
const backTopBtn = $('#backTop');
function updateBackTop() {
  if (!backTopBtn) return;
  const show = window.scrollY > 140 && !dialog.open && !$('#leaveVoice').open;
  backTopBtn.hidden = !show;
  if (show) {
    const label = '回到顶部';
    if (backTopBtn.dataset.label !== label) {
      backTopBtn.dataset.label = label;
      backTopBtn.setAttribute('aria-label', label);
      backTopBtn.title = label;
      backTopBtn.innerHTML = icon('up');
    }
  }
}
let beforeDialog;
export function configureDialogs(callback) {
  beforeDialog = callback;
}

export {
  $,
  openSet,
  dialog,
  message,
  dismiss,
  popup,
  ok,
  finish,
  updateBackTop,
  esc,
  icon,
  action,
  help,
  toggle,
  wave,
  select,
  list,
  reduce,
  numbered,
  studio,
  opt,
  confirmRemoval,
  optionRow,
  expand,
  getPlan,
  mobile,
  field,
  errorBox,
  warn,
  fadeIn,
  info,
  backTopBtn,
};
