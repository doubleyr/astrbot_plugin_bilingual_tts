import {
  $,
  action,
  backTopBtn,
  configureDialogs,
  dialog,
  dismiss,
  esc,
  finish,
  getPlan,
  info,
  list,
  message,
  ok,
  openSet,
  popup,
  reduce,
  updateBackTop,
} from './components.js';
import {
  languages,
  makePlan,
  mergeSessions,
  normalizeProb,
  ruleFor,
  ruleUsers,
  sharedModel,
  syncModels,
} from './models.js';
import { loadState, state, syncState, targetIndex, viewState } from './store.js';
import { dirty, flushChanges, snapshot, updateNotices } from './sync.js';
import { adjustExpression } from './expression.js';
import { auditionExpression } from './audition.js';
import { jumpToAbout, showPage } from './navigation.js';
import {
  addPlan,
  chooseTargets,
  controlPlan,
  deletePlan,
  move,
  options,
  paintFrequency,
  snapProb,
  refresh,
  rename,
  render,
} from './plans.js';
import { displayVoice, guardVoice, inlineStudio, setVoiceDeleter, setVoiceEditor, setupStudio } from './studio.js';
import { bounded, bridge } from './bridge.js';
import { drawWave, endSample } from './player.js';
import { addFromSource, chooseSound, deleteVoice } from './voices.js';
import { editVoice } from './editor.js';
import { chooseRule, editRule } from './rules.js';
import { drag, drop } from './drag.js';
// The track is an inert surface. Only a horizontal drag starting on the thumb
// changes a range. Native inputs retain keyboard and assistive technology support.
document.addEventListener('pointerdown', (e) => {
  const wrap = e.target.closest('.slider-wrap, .prob-track-wrap, .aud-single-wrap, .pause-track');
  if (!wrap || !e.isPrimary || e.button !== 0 || wrap.hasAttribute('data-held')) return;
  const slider = wrap.querySelector('input[type=range]');
  if (slider.disabled) return;
  const box = slider.getBoundingClientRect();
  const min = Number(slider.min), span = Number(slider.max) - min;
  const start = Number(slider.value), travel = box.width - 18;
  const center = box.left + 9 + travel * (start - min) / span;
  if (travel <= 0 || Math.abs(e.clientX - center) > (e.pointerType === 'touch' ? 15 : 10)) return;
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let moving = false;
  wrap.dataset.held = '';
  wrap.setPointerCapture(e.pointerId);
  function finishDrag(ev) {
    if (ev.pointerId !== e.pointerId) return;
    controller.abort();
    delete wrap.dataset.held;
    if (wrap.hasPointerCapture(e.pointerId)) wrap.releasePointerCapture(e.pointerId);
    if (start !== Number(slider.value)) slider.dispatchEvent(new Event('change', { bubbles: true }));
  }
  wrap.addEventListener('pointermove', ev => {
    if (ev.pointerId !== e.pointerId) return;
    const dx = ev.clientX - e.clientX, dy = ev.clientY - e.clientY;
    if (!moving) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < (e.pointerType === 'touch' ? 6 : 2)) return;
      if (Math.abs(dx) <= Math.abs(dy)) return finishDrag(ev);
      moving = true;
      slider.focus({ preventScroll: true });
    }
    const raw = start + dx * span / travel;
    slider.value = String(slider.hasAttribute('data-prob') ? snapProb(raw) : raw);
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  }, options);
  for (const event of ['pointerup','pointercancel','lostpointercapture'])
    wrap.addEventListener(event, finishDrag, options);
});
function loadData(data) {
  if (!data?.revision?.body || !data?.revision?.access) throw Error('请先重载新版插件，再刷新页面');
  syncState.revision = data.revision;
  $('#libraryWarning').hidden = !data.library_unavailable;
  const cfg = data.config,
    r = data.routing;
  if (!r?.rule_template || !data.audio_profiles || !data.preview_samples?.['日语']) throw Error('请重载插件并刷新页面');
  const known = data.personas || ['default'];
  targetIndex.keys = Array.from(new Set([...known, ...r.voice_plans.flatMap((x) => x.personas)]));
  targetIndex.people = targetIndex.keys.length;
  targetIndex.labels = targetIndex.keys.map((k) =>
    k === 'default' ? '默认人格' : known.includes(k) ? k : k + '（未找到）'
  );
  targetIndex.details = targetIndex.keys.map(() => '');
  targetIndex.keys.push('');
  targetIndex.labels.push('全部会话');
  targetIndex.details.push('');
  mergeSessions(data.sessions);
  for (const row of r.voice_plans)
    for (const umo of row.sessions) {
      if (!targetIndex.keys.includes(umo, targetIndex.people + 1)) mergeSessions([{ umo }]);
    }
  loadState({
    diagnostics: data.diagnostics,
    audioProfiles: data.audio_profiles,
    extraSchemas: data.extra_schemas || {},
    library: data.library || [],
    users: Array.isArray(data.users) ? data.users : [],
    enabled: cfg.enable !== false,
    cfg,
    hostModels: new Map((cfg.provider_models || []).map((o) => [o.id, o.model])),
    providers: data.tts_providers,
    models: cfg.custom_tts_models,
    voices: r.voice_presets,
    rules: r.voice_rules,
    expressionCatalog: data.expression_catalog,
    template: r.rule_template,
    samples: data.preview_samples,
    test: { voice: r.voice_presets.length ? 0 : -1, words: '', language: '日语' },
  });
  for (const host of state.providers) {
    const ids = new Set(state.voices.filter((v) => v.tts_provider_id === host.id).map(sharedModel));
    if (ids.size === 1 && !state.hostModels.has(host.id)) state.hostModels.set(host.id, [...ids][0]);
  }
  syncModels();
  state.plans = r.voice_plans.map(makePlan);
  targetIndex.next = state.plans.length;
  openSet.clear();
  if (state.plans.length) openSet.add(state.plans[0].id);
  if (state.plans[0]?.voice >= 0) state.test.voice = state.plans[0].voice;
  render();
  setupStudio();
  $('#alert').hidden = !data.native_tts_enabled;
  if ($('#masterOff')) $('#masterOff').hidden = state.enabled;
  $('#version').textContent = 'v' + data.version;
  syncState.baseline = snapshot();
  showPage();
  updateNotices();
}
async function init() {
  try {
    if (!bridge) throw Error('请从 AstrBot 侧栏打开设置页');
    await bounded(bridge.ready());
    const data = await bounded(bridge.apiGet('config'));
    loadData(data);
    $('#loading').hidden = true;
    $('main').hidden = false;
  } catch (e) {
    const loading = $('#loading');
    loading.textContent = (e.message || '读取失败') + ' ';
    const retry = document.createElement('button');
    retry.className = 'btn';
    retry.textContent = '重新加载';
    retry.onclick = () => {
      loading.textContent = '正在重新连接…';
      init();
    };
    loading.append(retry);
  }
}
dialog.addEventListener('close', () => {
  if (!dialog.open) {
    endSample();
    dialog.replaceChildren();
    viewState.dialogBack = null;
    if (viewState.page === 'studio' && !$('#previewSlot').childElementCount) inlineStudio();
    updateBackTop();
  }
});
function showExternalLink(url) {
  const note = document.createElement('dialog');
  note.setAttribute('aria-label', '外部链接');
  note.innerHTML = `<div class="dialog-title"><h3>复制链接到浏览器打开</h3>${action('closeLink', 'x', '关闭')}</div>
    <div class="dialog-body">
      <p>AstrBot 插件页运行在安全沙箱中，无法直接跳转到外部网页。</p>
      <input type="text" readonly aria-label="外部链接地址" value="${esc(url)}">
      <small class="effect" role="status" style="margin-top:8px"></small>
    </div>
    <div class="action">
      <button type="button" class="btn" data-a="closeLink">关闭</button>
      <button type="button" class="btn primary" data-a="copyLink">复制链接</button>
    </div>`;
  document.body.append(note);
  const field = note.querySelector('input');
  const status = note.querySelector('[role=status]');
  const copyBtn = note.querySelector('[data-a=copyLink]');
  function copyField() {
    field.focus({ preventScroll: true });
    field.select();
    field.setSelectionRange(0, field.value.length);
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    if (!copied && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(
        () => {
          status.textContent = '已复制链接，请粘贴到浏览器打开。';
          copyBtn.textContent = '再次复制';
        },
        () => {}
      );
    }
    return copied;
  }
  note.onclose = () => note.remove();
  note.onclick = (ev) => {
    ev.stopPropagation();
    if (ev.target.closest('[data-a=closeLink]') || ev.target === note) {
      note.close();
      return;
    }
    if (ev.target.closest('[data-a=copyLink]')) {
      const copied = copyField();
      status.textContent = copied ? '已复制链接，请粘贴到浏览器打开。' : '请直接复制选中的网址到浏览器打开。';
      if (copied) copyBtn.textContent = '再次复制';
    }
  };
  note.onkeydown = (ev) => ev.stopPropagation();
  note.showModal();
  const initial = copyField();
  status.textContent = initial
    ? '已自动复制链接，可直接粘贴到浏览器打开。'
    : '请点击下方按钮或长按网址复制后在浏览器打开。';
  if (initial) copyBtn.textContent = '再次复制';
}
document.addEventListener('click', (e) => {
  if (e.target === dialog) {
    const box = dialog.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
      dismiss();
    return;
  }
  const link = e.target.closest('a[href^="http://"], a[href^="https://"]');
  if (link) {
    if (window.origin === 'null') {
      e.preventDefault();
      showExternalLink(link.href);
    } else if (window.self !== window.top) {
      e.preventDefault();
      const opened = window.open(link.href, '_blank');
      if (opened) opened.opener = null;
      else showExternalLink(link.href);
    }
    return;
  }
  const jumpBtn = e.target.closest('[data-jump-about]');
  if (jumpBtn) {
    e.preventDefault();
    jumpToAbout(jumpBtn.dataset.jumpAbout || 'about-no-api');
    return;
  }
  if (e.target.matches('input,select,textarea')) return;
  const btn = e.target.closest('[data-a]');
  if (!btn || btn.disabled) return;
  const p = getPlan(btn.closest('article')?.dataset.id),
    a = btn.dataset.a;
  if (a === 'cancel') return dismiss();
  if (a === 'retry' && syncState.conflict) {
    // Do not destroy a voice editor's unsaved controls while explaining a conflict.
    viewState.dialogBack = null;
    dialog.innerHTML =
      '<div class="dialog-title"><h3 id="dialog-title">保护其他管理员的修改</h3></div><div class="dialog-body"><p>请先记下本页要保留的改动。重新加载会丢弃本页未保存的内容，已上传的音频不受影响。</p></div><div class="action">' +
      ok('放弃本页修改并重载') +
      '</div>';
    dialog.showModal();
    finish(() => {
      syncState.allowReload = true;
      location.reload();
    });
    return;
  }
  if (a === 'retry') {
    syncState.failed = false;
    $('#failure').hidden = true;
    $('#sync').textContent = '';
    $('#sync').dataset.state = '';
    return flushChanges();
  }
  if (a === 'startVoice') {
    window.addEventListener(
      'hashchange',
      () => {
        if (viewState.page === 'studio' && !state.voices.length) $('#another').click();
      },
      { once: true }
    );
    location.hash = '/studio';
    return;
  }
  if (a === 'useVoice') {
    const index = state.test.voice;
    window.addEventListener(
      'hashchange',
      () => {
        if (viewState.page === 'plans') addPlan(null, index);
      },
      { once: true }
    );
    location.hash = '/plans';
    return;
  }
  if (a === 'new') return addPlan();
  if (a === 'another')
    return guardVoice(() => {
      viewState.studioAdding = true;
      const seed = state.voices[state.test.voice];
      displayVoice();
      if (seed) addFromSource(null, seed);
      $('#previewSlot').scrollIntoView({ block: 'nearest', behavior: reduce.matches ? 'instant' : 'smooth' });
    });
  if (a === 'hint') {
    const [title, content] = info[btn.dataset.key];
    // A separate dialog keeps the editor, focus and unsaved controls intact.
    const note = document.createElement('dialog');
    note.setAttribute('aria-label', title);
    note.innerHTML = `<div class="dialog-title"><h3>${esc(title)}</h3>${action('closeHint', 'x', '关闭')}</div>
      <div class="dialog-body">${content.map(([label, text]) =>
        '<p>' + (label ? '<strong>' + esc(label) + '</strong><br>' : '') + esc(text) + '</p>').join('')}</div>`;
    document.body.append(note);
    note.onclose = () => note.remove();
    note.onclick = ev => {
      if (ev.target.closest('[data-a=closeHint]') || ev.target === note) note.close();
    };
    note.onkeydown = ev => ev.stopPropagation();
    note.showModal();
    return;
  }
  if (a === 'tryExpression') {
    return auditionExpression();
  }
  if (p && ['exLevel', 'exAdvanced'].includes(a))
    return adjustExpression(p, a, btn.dataset.level, refresh);
  if (a === 'editPlanRule') {
    const r = ruleFor(p);
    if (!r) return editRule(null, p);
    const shared = r.id === 'default' || ruleUsers(r).length > 1;
    return editRule(shared ? null : r, p, null, shared ? r : null, true);
  }
  if (a === 'rules') return state.rules.length ? chooseRule(p) : editRule(null, p);
  if (a === 'master') {
    state.enabled = !state.enabled;
    const sw = $('#top .switch[data-a="master"]');
    if (sw) sw.setAttribute('aria-checked', String(state.enabled));
    if ($('#masterOff')) $('#masterOff').hidden = state.enabled;
    return;
  }
  if (!p) return;
  if (a === 'fold' || (a === 'rename' && !openSet.has(p.id))) return controlPlan(p, 'fold');
  if (a === 'rename') return rename(p);
  if (a === 'collapse') return controlPlan(p, 'collapse');
  if (a === 'mode') {
    p.advanced = btn.dataset.n === '1';
    refresh(p);
    return;
  }
  if (a === 'removeUser') {
    p.users.splice(Number(btn.dataset.i), 1);
    refresh(p);
    return;
  }
  if (a === 'enabled') {
    p.enabled = !p.enabled;
    btn.setAttribute('aria-checked', String(p.enabled));
    btn.closest('.card').classList.toggle('disabled', !p.enabled);
    return;
  }
  if (a === 'remove') {
    p.targets = p.targets.filter((i) => i !== Number(btn.dataset.i));
    refresh(p);
    return;
  }
  if (a === 'targets') {
    const tab = btn.dataset.tab != null ? Number(btn.dataset.tab) : undefined;
    return chooseTargets(p, false, tab);
  }
  if (a === 'voices') return state.voices.length ? chooseSound(p) : editVoice(p);
  if (a === 'audition') {
    state.test.voice = p.voice;
    viewState.studioAdding = false;
    location.hash = '/studio';
    return;
  }
  if (a === 'deletePlan') return deletePlan(p);
  if (a === 'copy') return addPlan(p);
  if (a === 'options') return options(p);
  if (a === 'tendency' || a === 'smart') {
    if (a === 'smart') p.smart = btn.dataset.n === '1';
    else p.tendency = Number(btn.dataset.n);
    paintFrequency(btn.closest('.speak-card'), p);
  }
});
list.addEventListener('input', (e) => {
  if (e.target.matches('[data-exact]')) {
    e.target.style.setProperty('--digits', Math.max(1, Math.min(3, e.target.value.length)));
    return;
  }
  if (!e.target.matches('[data-prob]')) return;
  const p = getPlan(e.target.closest('article').dataset.id);
  p.prob = normalizeProb(e.target.value, p.prob);
  paintFrequency(e.target.closest('.speak-card'), p);
});
list.addEventListener('change', (e) => {
  if (e.target.matches('[data-prob],[data-exact]')) {
    const plan = getPlan(e.target.closest('article').dataset.id);
    if (e.target.matches('[data-exact]')) {
      if (e.target.value !== '' && e.target.validity.valid) plan.prob = Number(e.target.value);
      else message('请填写 0 到 100 的整数，已保留原概率');
      e.target.value = String(plan.prob);
      const slider = e.target.closest('article').querySelector('[data-prob]');
      slider.value = e.target.value;
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }
    flushChanges();
    return;
  }
  const k = e.target.dataset.key;
  if (!k) return;
  const p = getPlan(e.target.closest('article').dataset.id);
  if (e.target.type === 'number') {
    const parsed = Number(e.target.value);
    if (e.target.value !== '' && Number.isFinite(parsed)) {
      p[k] = Math.max(Number(e.target.min), Math.min(Number(e.target.max), Math.round(parsed)));
    }
    e.target.value = p[k];
  } else if (k === 'out') {
    p.muted = e.target.value === '仅发文字';
    if (!p.muted) p.out = e.target.value;
    refresh(p);
  } else if (k === 'lang' && e.target.value === '自定义…') {
    const wrap = e.target.closest('.select-wrap');
    wrap.hidden = true;
    const line = document.createElement('div');
    line.className = 'language-edit';
    line.innerHTML = `<input aria-label="语言或方言" maxlength="64" placeholder="语言或方言" value="${esc(languages.includes(p.lang) ? '' : p.lang)}">
   ${action('applyLang', 'check', '确定语言')}${action('cancelLang', 'x', '取消输入')}`;
    wrap.after(line);
    const input = line.querySelector('input');
    const finishLang = (apply) => {
      const val = input.value.trim();
      if (apply && (!val || val === '自定义…')) {
        input.focus();
        return;
      }
      if (apply) p.lang = val;
      refresh(p);
      flushChanges();
    };
    line.querySelector('[data-a=applyLang]').onclick = () => finishLang(true);
    line.querySelector('[data-a=cancelLang]').onclick = () => finishLang(false);
    input.onkeydown = (ev) => {
      if (ev.isComposing) return;
      if (['Enter', 'Escape'].includes(ev.key)) {
        ev.preventDefault();
        finishLang(ev.key === 'Enter');
      }
    };
    input.focus();
    input.select();
  } else {
    p[k] = e.target.value;
    refresh(p);
  }
});
document.addEventListener('keydown', (e) => {
  if ($('#leaveVoice').open) return;
  if (e.target.matches('[data-exact]') && !e.isComposing && e.key === 'Enter') {
    e.target.blur();
    return;
  }
  if (dialog.open) {
    if (dialog.querySelector('.studio-page')) return;
    if (e.key === 'Enter' && !e.isComposing && e.target.closest('#manual')) {
      e.preventDefault();
      $('#manual button').click();
      return;
    }
    if (e.key === 'Enter' && !e.isComposing && e.target.tagName === 'INPUT' && e.target.type === 'text')
      dialog.querySelector('[data-a=ok]')?.click();
    return;
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    document.activeElement.blur();
    if (viewState.page === 'studio') $('#saveVoice')?.click();
    else flushChanges();
  }
  if (e.target.closest('.handle') && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault();
    move(getPlan(e.target.closest('article').dataset.id), e.key === 'ArrowUp' ? -1 : 1);
  }
});
let dirtyTimer;
for (const event of ['click', 'change', 'pointerup', 'keydown', 'focusout']) {
  document.addEventListener(
    event,
    (e) => {
      if (e.type === 'keydown' && !e.target.closest('.handle')) return;
      if (dialog.open && e.type !== 'click') return;
      if (e.type === 'pointerup' && !drag) return;
      clearTimeout(dirtyTimer);
      dirtyTimer = setTimeout(flushChanges, 0);
    },
    true
  );
}
if (backTopBtn) {
  backTopBtn.onclick = () => window.scrollTo({ top: 0, behavior: reduce.matches ? 'instant' : 'smooth' });
}
window.addEventListener('scroll', updateBackTop, { passive: true });
window.addEventListener('resize', () => {
  updateBackTop();
  if (viewState.page === 'studio' || dialog.open) drawWave();
});
window.addEventListener('beforeunload', (e) => {
  if (!syncState.allowReload && (dirty() || viewState.desk?.changed || $('#cloneManager')?.dataset.busy === 'true')) {
    e.preventDefault();
    e.returnValue = '';
  }
});
configureDialogs(() => {
  // popup() removes the editor before the dialog opens. Detach all readers first.
  if (viewState.page === 'studio') {
    viewState.syncDock = null;
    viewState.exprController?.dispose();
    viewState.exprController = null;
  }
  endSample();
  drop(true);
});
setVoiceEditor(editVoice);
setVoiceDeleter(deleteVoice);
init();
