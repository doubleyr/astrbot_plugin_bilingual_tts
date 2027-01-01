import {
  $,
  action,
  backTopBtn,
  configureDialogs,
  copyFieldSelection,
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
  mergeTargets,
  ruleFor,
  suggestPreviewLanguage,
} from './models.js';
import { isStudio, loadState, state, syncState, targetIndex, viewState } from './store.js';
import { restoreFavoriteOrigins } from './voice-directory.js';
import { dirty, flushChanges, retryChanges, setBaseline, updateNotices } from './sync.js';
import { showPage, loadStudio, voiceTools } from './navigation.js';
import {
  addPlan,
  chooseTargets,
  controlPlan,
  deletePlan,
  move,
  options,
  chooseSegment,
  paintOutput,
  paintProbability,
  removeTarget,
  snapProb,
  togglePlan,
  refresh,
  rename,
  render,
} from './plans.js';
import { bounded, bridge } from './bridge.js';
import { chooseRule, editRule } from './rules.js';
import { drop } from './drag.js';
import { tuningPosition, tuningValue } from './tuning-scale.js';
// The track is an inert surface. Only a horizontal drag starting on the thumb
// changes a range. Native inputs retain keyboard and assistive technology support.
document.addEventListener('pointerdown', (e) => {
  const wrap = e.target.closest('.slider-wrap, .prob-track-wrap');
  if (!wrap || !e.isPrimary || e.button !== 0 || wrap.hasAttribute('data-held')) return;
  const slider = wrap.querySelector('input[type=range]');
  if (slider.disabled) return;
  const box = slider.getBoundingClientRect();
  const min = Number(slider.min), span = Number(slider.max) - min;
  const start = Number(slider.value), travel = box.width - 18;
  const tuning = slider.hasAttribute('data-center');
  const position = tuning ? tuningPosition(slider) : (start - min) / span;
  const center = box.left + 9 + travel * position;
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
    slider.value = String(tuning
      ? tuningValue(slider, position + dx / travel)
      : snapProb(start + dx * span / travel));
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
  if (cfg?.config_version !== 4) throw Error('配置格式已更新，请刷新设置页。旧版配置请先备份，再重新配置。');
  if (!r?.rule_template || !data.audio_profiles || !data.preview_samples?.['日语']) throw Error('请重载插件并刷新页面');
  mergeTargets(data, r.voice_plans);
  loadState({
    audioProfiles: data.audio_profiles,
    audioOverrides: data.audio_overrides.map(o => ({ ...o, pattern: new RegExp(o.pattern, 'i') })),
    extraSchemas: data.extra_schemas || {},
    library: data.library || [],
    users: Array.isArray(data.users) ? data.users : [],
    enabled: cfg.enable,
    cfg: { tts_concurrency: cfg.tts_concurrency },
    hostModels: new Map((cfg.provider_models || []).map((o) => [o.id, o.model])),
    providers: data.tts_providers,
    models: cfg.custom_tts_models,
    voices: r.voice_presets,
    rules: r.voice_rules,
    template: r.rule_template,
    samples: data.preview_samples,
    test: { voice: r.voice_presets.length ? 0 : -1, language: data.preview_samples.中文 ? '中文' : '日语', text: '' },
  });
  restoreFavoriteOrigins();
  state.plans = r.voice_plans.map(makePlan);
  targetIndex.next = state.plans.length;
  openSet.clear();
  if (state.plans.length) openSet.add(state.plans[0].id);
  if (state.plans[0]?.voice >= 0) state.test.voice = state.plans[0].voice;
  suggestPreviewLanguage(state.plans[0]?.lang);
  render();
  $('#alert').hidden = !data.native_tts_enabled;
  if ($('#masterOff')) $('#masterOff').hidden = state.enabled;
  $('#version').textContent = 'v' + data.version;
  setBaseline();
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
    // Closing the saved voice's read-only details keeps the same player
    // mounted. Only changing the selection should discard its tuning.
    const keepPlayer = dialog.querySelector('[data-keep-player]');
    if (!keepPlayer && !dialog.querySelector('[data-keep-recording]')) voiceTools?.endSample();
    dialog.replaceChildren();
    viewState.dialogBack = null;
    viewState.audition?.dispose();
    viewState.audition = null;
    viewState.desk = null;
    if (!keepPlayer && isStudio(viewState.page)) voiceTools.displayVoice();
    updateBackTop();
  }
});
async function copyWorkerCode(button) {
  const field = $('#workerCode');
  try {
    await navigator.clipboard.writeText(field.value);
  } catch {
    if (!copyFieldSelection(field)) return message('请手动复制 Worker 代码');
    button.focus({ preventScroll: true });
  }
  message('Worker 代码已复制');
}
async function copyWorkerPrompt() {
  const code = $('#workerPrompt');
  try {
    await navigator.clipboard.writeText(code.textContent);
  } catch {
    const selection = window.getSelection();
    selection.selectAllChildren(code);
    if (!document.execCommand?.('copy')) return message('请手动复制部署指令');
    selection.removeAllRanges();
  }
  message('部署指令已复制');
}
function showExternalLink(url) {
  const note = document.createElement('dialog');
  note.setAttribute('aria-label', '外部链接');
  note.innerHTML = `<div class="dialog-title"><h3>复制链接到浏览器打开</h3>${action('closeLink', 'x', '关闭')}</div>
    <div class="dialog-body">
      <p>沙箱限制无法直接跳转，请复制链接到浏览器打开。</p>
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
    const copied = copyFieldSelection(field);
    if (!copied && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(
        () => {
          status.textContent = '已复制，粘贴到浏览器打开。';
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
      status.textContent = copied ? '已复制，粘贴到浏览器打开。' : '请手动复制上方网址。';
      if (copied) copyBtn.textContent = '再次复制';
    }
  };
  note.onkeydown = (ev) => ev.stopPropagation();
  note.showModal();
  const initial = copyField();
  status.textContent = initial ? '已自动复制。' : '点下方按钮或长按复制。';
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
  if (e.target.matches('input,select,textarea')) return;
  const btn = e.target.closest('[data-a]');
  if (!btn || btn.disabled) return;
  const p = getPlan(btn.closest('article')?.dataset.id),
    a = btn.dataset.a;
  if (a === 'cancel') return dismiss();
  if (a === 'copyWorkerCode') return copyWorkerCode(btn);
  if (a === 'copyWorkerPrompt') return copyWorkerPrompt();
  if (a === 'retry' && syncState.conflict) {
    // Do not destroy a voice editor's unsaved controls while explaining a conflict.
    viewState.dialogBack = null;
    dialog.innerHTML =
      '<div class="dialog-title"><h3 id="dialog-title">配置已在别处修改</h3></div><div class="dialog-body"><p>重载会覆盖本页未保存修改（已上传音频保留），请先记下要留的内容。</p></div><div class="action">' +
      ok('放弃本页修改并重载') +
      '</div>';
    dialog.showModal();
    finish(() => {
      syncState.allowReload = true;
      location.reload();
    });
    return;
  }
  if (a === 'retry') return retryChanges();
  if (a === 'startVoice') {
    location.hash = '/studio';
    return;
  }
  if (a === 'useVoice') {
    const index = state.test.voice;
    if (dialog.open) dialog.close();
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
  if (a === 'editPlanRule') return editRule(ruleFor(p), p);
  if (a === 'rules') return state.rules.length ? chooseRule(p) : editRule(null, p);
  if (a === 'master') {
    state.enabled = !state.enabled;
    const sw = $('#top .switch[data-a="master"]');
    if (sw) sw.setAttribute('aria-checked', String(state.enabled));
    if (!state.enabled && syncState.failed && !syncState.conflict) return retryChanges();
    return flushChanges();
  }
  if (!p) return;
  if (a === 'fold' || (a === 'rename' && !openSet.has(p.id))) return controlPlan(p, 'fold');
  if (a === 'rename') return rename(p);
  if (a === 'collapse') return controlPlan(p, 'collapse');
  if (a === 'mode' || a === 'threshold' || a === 'smart') return chooseSegment(btn, p);
  if (a === 'enabled') return togglePlan(p);
  if (a === 'remove') return removeTarget(p, btn.dataset.group, Number(btn.dataset.i));
  if (a === 'targets') {
    const tab = btn.dataset.tab != null ? Number(btn.dataset.tab) : undefined;
    return chooseTargets(p, false, tab);
  }
  if (a === 'voices' || a === 'audition') {
    btn.disabled = true;
    const name = btn.querySelector('.cut');
    const title = name?.textContent;
    if (name) name.textContent = '正在加载声音面板…';
    loadStudio().then(tools => {
      btn.disabled = false;
      if (name) name.textContent = title;
      if (!tools || !btn.isConnected || dialog.open || viewState.page !== 'plans' || !openSet.has(p.id)) return;
      suggestPreviewLanguage(p.lang);
      if (a === 'audition' && state.voices[p.voice]) tools.editVoice(p, p.voice);
      else if (state.voices.length) tools.chooseSound(p);
      else tools.editVoice(p);
    });
    return;
  }
  if (a === 'deletePlan') return deletePlan(p);
  if (a === 'copy') return addPlan(p);
  if (a === 'options') return options(p);
});
list.addEventListener('input', (e) => {
  if (e.target.matches('[data-exact]')) {
    e.target.style.setProperty('--digits', Math.max(1, Math.min(3, e.target.value.length)));
    return;
  }
  if (!e.target.matches('[data-prob]')) return;
  const p = getPlan(e.target.closest('article').dataset.id);
  p.prob = e.target.valueAsNumber;
  paintProbability(e.target.closest('.speak-card'), p);
});
list.addEventListener('change', (e) => {
  if (e.target.matches('[data-prob],[data-exact]')) {
    const plan = getPlan(e.target.closest('article').dataset.id);
    if (e.target.matches('[data-exact]')) {
      if (e.target.value !== '' && e.target.validity.valid) plan.prob = Number(e.target.value);
      else message('请填写 0 到 100 的整数，已保留原概率');
      paintProbability(e.target.closest('.speak-card'), plan);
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
    return;
  } else {
    p[k] = e.target.value;
    if (k === 'out') paintOutput(e.target.closest('article'), p);
    else refresh(p);
  }
  flushChanges();
});
document.addEventListener('keydown', (e) => {
  if ($('#leaveVoice').open || $('#toneAction[open]')) return;
  if (e.target.matches('[data-exact]') && !e.isComposing && e.key === 'Enter') {
    e.target.blur();
    return;
  }
  if (dialog.open) {
    if (dialog.querySelector('.studio-page')) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        dialog.querySelector('[data-a=ok]')?.click();
      }
      return;
    }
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
    flushChanges();
  }
  if (e.target.closest('.handle') && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault();
    move(getPlan(e.target.closest('article').dataset.id), e.key === 'ArrowUp' ? -1 : 1);
  }
});
if (backTopBtn) {
  backTopBtn.onclick = () => window.scrollTo({ top: 0, behavior: reduce.matches ? 'instant' : 'smooth' });
}
window.addEventListener('scroll', updateBackTop, { passive: true });
window.addEventListener('resize', updateBackTop);
window.addEventListener('beforeunload', (e) => {
  if (!syncState.allowReload && (dirty() || $('#toneAction')?.dataset.busy === 'true')) {
    e.preventDefault();
    e.returnValue = '';
  }
});
configureDialogs(({ keepRecording }) => {
  viewState.audition?.dispose();
  viewState.audition = null;
  if (!keepRecording) voiceTools?.endSample();
  drop(true);
});
init();
